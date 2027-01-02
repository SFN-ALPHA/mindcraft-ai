// When the bot is in the game (presence/policy.js): what a ping's answer says of the owners, and what follows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    DEFAULTS, decide, initialState, observe, presenceConfig, startedByHand, stoppedByHand,
} from '../../src/fork/presence/policy.js';

const who = { owners: ['Steve'], bot_name: 'TestBot' };
const player = name => ({ name, id: `id-${name}` });
const status = (online, ...names) => ({ players: { online, sample: names.map(player) } });

const LEAVE = 180000;
const STEP = 15000;

// observations one check apart, and the actions they led to
function run(state, observations, from = 0) {
    const actions = [];
    let now = from;
    for (const observation of observations) {
        const result = decide(state, observation, now, LEAVE);
        state = result.state;
        if (result.action) actions.push([result.action, now]);
        now += STEP;
    }
    return { state, actions, now };
}
const times = (count, observation) => Array(count).fill(observation);
const up = () => run(initialState(), ['present']).state;

test('it is off unless enabled, with a wait of 180 s and a look every 15 s', () => {
    assert.deepEqual(presenceConfig(undefined), { config: DEFAULTS, problems: [] });
    assert.deepEqual(DEFAULTS, { enabled: false, leave_after_seconds: 180, check_seconds: 15 });
    assert.deepEqual(presenceConfig({ enabled: true, leave_after_seconds: 60 }).config,
        { enabled: true, leave_after_seconds: 60, check_seconds: 15 });
    const profile = JSON.parse(readFileSync(new URL('../../profiles/jarvis.json', import.meta.url), 'utf8'));
    assert.deepEqual(profile.presence, DEFAULTS);
});

test('a bad value is named in a sentence and not used', () => {
    const { config, problems } = presenceConfig({ enabled: 'yes', leave_after_seconds: -1, check_seconds: '5' });
    assert.deepEqual(config, DEFAULTS);
    assert.equal(problems.length, 3);
    assert.match(problems[0], /presence\.enabled/);
    assert.match(problems[1], /presence\.leave_after_seconds/);
    assert.match(problems[2], /presence\.check_seconds/);
    assert.match(presenceConfig([true]).problems[0], /presence must be an object/);
});

test('an owner named in the answer is present, however it is written', () => {
    assert.equal(observe(status(2, 'TestBot', 'steve'), who), 'present');
    assert.equal(observe(status(30, 'Alex', 'Steve'), who), 'present'); // in a list that was cut short too
});

test('absent is said only of an answer that names everyone online', () => {
    assert.equal(observe({ players: { online: 0 } }, who), 'absent');
    assert.equal(observe(status(2, 'TestBot', 'Alex'), who), 'absent');
    assert.equal(observe(status(13, 'Alex'), who), 'unknown'); // servers cap the list
    assert.equal(observe({ players: { online: 2 } }, who), 'unknown');
    assert.equal(observe({ players: {} }, who), 'unknown');
    assert.equal(observe({}, who), 'unknown');
    assert.equal(observe(null, who), 'unknown');
});

test('a player the server counts and does not name could be an owner', () => {
    const hidden = { name: 'Anonymous Player', id: '00000000-0000-0000-0000-000000000000' };
    assert.equal(observe({ players: { online: 2, sample: [player('TestBot'), hidden] } }, who), 'unknown');
    assert.equal(observe({ players: { online: 1, sample: [{ id: 'x' }] } }, who), 'unknown');
});

test('the bot\'s own name is never an owner\'s', () => {
    assert.equal(observe(status(1, 'TestBot'), { owners: ['testbot', 'Steve'], bot_name: 'TestBot' }), 'absent');
});

test('at the program\'s start it waits, and starts at the first sight of an owner', () => {
    const waiting = run(initialState(), times(40, 'absent'));
    assert.deepEqual(waiting.actions, []);
    assert.equal(waiting.state.up, false);
    assert.deepEqual(run(initialState(), ['present']).actions, [['start', 0]]);
});

test('it stops after 180 s in which every observation was absent', () => {
    assert.deepEqual(run(up(), times(12, 'absent')).actions, []);
    assert.deepEqual(run(up(), times(13, 'absent')).actions, [['stop', 12 * STEP]]);
    assert.deepEqual(run(up(), times(30, 'absent')).actions.length, 1);
});

test('one sight of an owner starts the count again', () => {
    const { actions } = run(up(), [...times(12, 'absent'), 'present', ...times(12, 'absent')]);
    assert.deepEqual(actions, []);
});

test('unknown neither stops nor starts, and its time is not counted', () => {
    assert.deepEqual(run(up(), ['absent', ...times(100, 'unknown'), 'absent']).actions, []);
    assert.deepEqual(run(initialState(), times(100, 'unknown')).actions, []);
    // 6 steps of absence, a gap, and 6 more: 180 s of it in all, the gap not among them
    const first = run(up(), times(7, 'absent'));
    const gap = run(first.state, times(50, 'unknown'), first.now);
    const rest = run(gap.state, times(7, 'absent'), gap.now);
    assert.deepEqual([...first.actions, ...gap.actions], []);
    assert.deepEqual(rest.actions, [['stop', gap.now + 6 * STEP]]);
});

test('after it left, an owner brings it back at once', () => {
    const gone = run(up(), times(13, 'absent'));
    assert.deepEqual(run(gone.state, ['present'], gone.now).actions, [['start', gone.now]]);
});

test('a start by hand with no owner there is kept for one grace time from that start', () => {
    const waiting = run(initialState(), times(100, 'absent'));
    const started = startedByHand(waiting.state);
    const { actions } = run(started, times(20, 'absent'), waiting.now);
    assert.deepEqual(actions, [['stop', waiting.now + 12 * STEP]]);
});

test('a stop by hand lasts until an owner next goes from not there to there', () => {
    const stopped = stoppedByHand(up()); // while the owner is there
    const stayed = run(stopped, times(5, 'present'));
    assert.deepEqual(stayed.actions, []);
    const unsure = run(stayed.state, ['unknown', 'present']);
    assert.deepEqual(unsure.actions, []);
    const left = run(unsure.state, times(20, 'absent'));
    assert.deepEqual(left.actions, []);
    assert.deepEqual(run(left.state, ['present'], left.now).actions, [['start', left.now]]);
});

test('stopped by hand before anything was seen, an owner who is already there does not count as arriving', () => {
    const { state, actions } = run(initialState('hand'), ['present']);
    assert.deepEqual(actions, []);
    assert.deepEqual(run(state, ['absent', 'present']).actions, [['start', STEP]]);
});
