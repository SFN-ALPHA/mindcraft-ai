// What is said while the bot thinks and of a long answer, the notes of the thoughts, and the commands for them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { thinkingCommands } from '../../src/fork/commands/thinking.js';
import { refusalFor } from '../../src/fork/access/policy.js';
import { Notes } from '../../src/fork/thinking/notes.js';
import { DEEP_INSTRUCTION, Thinking } from '../../src/fork/thinking/service.js';
import { clipThought, splitSay } from '../../src/fork/thinking/text.js';

const quiet = { log() {}, warn() {} };

// timers that run only when the clock is moved
function clock() {
    let now = 0;
    let id = 0;
    const waiting = new Map();
    return {
        setTimeout(run, ms) { waiting.set(++id, { at: now + ms, run }); return id; },
        clearTimeout(timer) { waiting.delete(timer); },
        advance(ms) {
            const end = now + ms;
            for (;;) {
                const [timer, next] = [...waiting].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
                if (!next || next.at > end) break;
                waiting.delete(timer);
                now = next.at;
                next.run();
            }
            now = end;
        },
    };
}

function folder(t) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'thoughts-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function setup(t, { summary = 'Two rows of five, sir.', block = {} } = {}) {
    const said = [];
    const asked = [];
    const timers = clock();
    const prompter = {
        profile: { thinking: { say: { start: ['Let me think.'], long: ['One moment.'], still: 'Still thinking' }, ...block } },
        agent: { name: 'Helper', routeResponse: (to, line) => { said.push(line); } },
        checkCooldown: async () => {},
        chat_model: { sendRequest: turns => { asked.push(turns); return summary; } },
    };
    const notes = new Notes('Helper', { dir: folder(t), world: 'test', log: quiet });
    const thinking = new Thinking(prompter, { timers, log: quiet, notes });
    prompter.thinking = thinking;
    return { thinking, said, asked, timers, notes, agent: { prompter } };
}

// a call that is under way until ended
function start(thinking, turn, purpose = 'conversation') {
    const call = thinking.call(purpose, turn);
    let end;
    const done = call.run(() => new Promise(resolve => { end = resolve; }));
    return { call, end: async () => { end('ok'); await done; } };
}

test('a deep turn says it is thinking, once', async t => {
    const { thinking, said } = setup(t);
    const turn = thinking.turn('Steve', 'owner', 'plan it');
    await start(thinking, turn).end();
    await start(thinking, turn).end();
    assert.deepEqual(said, ['Let me think.']);
});

test('a long call says so once, then the still lines, five at most', async t => {
    const { thinking, said, timers } = setup(t);
    const turn = thinking.turn('Steve', 'owner', 'hello');
    const { call, end } = start(thinking, turn);
    timers.advance(19_000);
    assert.deepEqual(said, []);
    timers.advance(1_000);
    assert.deepEqual(said, ['One moment.']);
    call.thought = 'The chests fit along the north wall. Then';
    timers.advance(20_000);
    assert.equal(said.at(-1), 'Still thinking: The chests fit along the north wall.');
    timers.advance(1_000_000);
    assert.equal(said.length, 6);
    assert.equal(said.at(-1), 'Still thinking.');
    await end();
});

test('nothing is said of a thought to a guest, or on a turn nobody asked for, or after an abort', async t => {
    const { thinking, said, timers } = setup(t);
    const guest = start(thinking, thinking.turn('Alex', 'guest', 'plan it'));
    guest.call.thought = 'The owner keeps diamonds by the door.';
    timers.advance(40_000);
    assert.deepEqual(said, ['One moment.', 'Still thinking.']);
    await guest.end();
    said.length = 0;
    const own = start(thinking, thinking.turn('system', 'nobody', 'plan'));
    timers.advance(100_000);
    await own.end();
    const stopped = start(thinking, thinking.turn('Steve', 'owner', 'hello'));
    thinking.interrupt();
    timers.advance(100_000);
    await stopped.end();
    assert.deepEqual(said, []);
});

test('no long line once something was said in the turn', async t => {
    const { thinking, said, timers } = setup(t);
    const turn = thinking.turn('Steve', 'owner', 'hello');
    thinking.heard('Steve');
    const { end } = start(thinking, turn);
    timers.advance(30_000);
    await end();
    assert.deepEqual(said, []);
});

test('only a deep turn of a person is asked to write in full', t => {
    const { thinking } = setup(t);
    assert.equal(thinking.call('conversation', thinking.turn('Steve', 'owner', 'plan')).context('ctx'), `ctx\n${DEEP_INSTRUCTION}`);
    assert.equal(thinking.call('conversation', thinking.turn('Steve', 'owner', 'hi')).context(null), null);
    assert.equal(thinking.call('conversation', thinking.turn('Alex', 'guest', 'plan')).context(null), null);
});

test('the clipped thought is a whole sentence fit for chat', () => {
    assert.equal(clipThought('- **The north wall** holds ten chests.\nRun !goTo("a", 1) first of all now.\nshort.'),
        'The north wall holds ten chests.');
    assert.equal(clipThought('The room is 9.5 blocks wide in all. And then'), 'The room is 9.5 blocks wide in all.');
    assert.equal(clipThought('First I count the chests. Then I count the doors.', new Set(['Then I count the doors.'])),
        'First I count the chests.');
    assert.equal(clipThought('no end to this one'), null);
    assert.equal(clipThought(`${'a'.repeat(200)}.`), null);
});

test('the SAY: line is taken out of a reply', () => {
    assert.deepEqual(splitSay('Row one.\n**SAY:** Done, sir.'), { said: 'Done, sir.', rest: 'Row one.' });
    assert.deepEqual(splitSay('Say: no marker.'), { said: null, rest: 'Say: no marker.' });
});

test('a short reply is said as it is, a long one shortened and kept', async t => {
    const { thinking, notes, asked } = setup(t);
    const turn = thinking.turn('Steve', 'owner', 'plan the room');
    assert.equal(turn.chat('Right away, sir.'), 'Right away, sir.');
    assert.equal(await turn.chat('Row one.\nRow two.\nSAY: Two rows, sir.'), 'Two rows, sir. Details in thought 1.');
    assert.equal(asked.length, 0);
    const long = 'The first row goes north. '.repeat(20);
    assert.equal(await turn.chat(long), 'Two rows of five, sir. Details in thought 2.');
    assert.match(asked[0].at(-1).content, /^Say this in at most two short sentences/);
    assert.deepEqual(notes.list().map(n => n.text), [long.trim(), 'Row one.\nRow two.']);
    assert.equal(turn.chat('SAY: Nothing else.'), 'Nothing else.');
});

test('with no usable summary the first sentence is said', async t => {
    for (const summary of ['', 'My brain disconnected, try again.', 'x'.repeat(400)]) {
        const { thinking } = setup(t, { summary });
        const said = await thinking.turn('Steve', 'owner', 'q').chat('The first row goes north. '.repeat(20));
        assert.equal(said, 'The first row goes north. Details in thought 1.');
    }
});

test('a guest hears the whole reply, and nothing is kept', t => {
    const { thinking, notes } = setup(t);
    const turn = thinking.turn('Alex', 'guest', 'q');
    assert.equal(turn.chat('a '.repeat(400)), 'a '.repeat(400));
    assert.equal(turn.chat('Row one.\nSAY: Done.'), 'Row one.\nDone.');
    assert.deepEqual(notes.list(), []);
});

test('thoughts are numbered, capped at 30, and a damaged file is left alone', t => {
    const dir = folder(t);
    const notes = new Notes('Helper', { dir, world: 'test', log: quiet });
    for (let i = 0; i < 32; i++) notes.add({ who: 'Steve', asked: `q${i}`, said: 's', text: 't', level: 'deep' });
    const reopened = new Notes('Helper', { dir, world: 'test', log: quiet });
    assert.equal(reopened.list().length, 30);
    assert.deepEqual([reopened.list()[0].number, reopened.list().at(-1).number], [32, 3]);
    writeFileSync(reopened.file, '{ broken');
    assert.equal(reopened.add({ who: 'Steve', asked: 'q', said: 's', text: 't' }).ok, false);
    assert.equal(readFileSync(reopened.file, 'utf8'), '{ broken');
});

test('the commands answer', async t => {
    const { thinking, notes, agent } = setup(t);
    const [think, thoughts, thought] = thinkingCommands.map(command => command.perform);
    const turn = thinking.turn('Steve', 'owner', 'hi');
    assert.equal(await turn.run(() => think(agent, 'the roof.')), 'Thinking it through: the roof.');
    assert.equal(thinking.call('conversation', turn).level, 'deep');
    assert.equal(thinking.call('conversation', turn).level, 'normal');
    await turn.run(() => think(agent, 'it'));
    assert.equal(thinking.call('conversation', turn).level, 'deepest');
    assert.equal(await thoughts(agent), 'No thoughts are kept yet.');
    notes.add({ who: 'Steve', asked: 'plan the roof', said: 'A gable.', text: 'y'.repeat(4000), level: 'deep' });
    assert.match(await thoughts(agent), /^KEPT THOUGHTS.*\n1\. just now, asked "plan the roof": A gable\.$/s);
    assert.match(await thought(agent, 1), /^Thought 1, cut after 3000 of 4000 characters: y+\.\.\.$/);
    assert.match(await thought(agent, 9), /no thought 9/);
    writeFileSync(notes.file, 'broken');
    assert.match(await thoughts(agent), /^Could not list the thoughts/);
    assert.match(await thoughts({ prompter: {} }), /not set up/);
});

test('a long plan ahead of a command is kept for the owner only', t => {
    const { thinking } = setup(t);
    const owner = thinking.turn('Steve', 'owner', 'plan');
    assert.ok(owner.keeps('Row one.\nSAY: One row, sir.'));
    assert.ok(owner.keeps('Row one goes north. '.repeat(20)));
    assert.ok(!owner.keeps('One moment, sir.'));
    assert.ok(!owner.keeps(''));
    for (const other of [thinking.turn('Alex', 'guest', 'plan'), thinking.turn('system', 'nobody', 'plan')])
        assert.ok(!other.keeps('Row one.\nSAY: One row.'));
});

test('think does not overrule an owner who asked for speed', async t => {
    const { thinking, agent } = setup(t);
    const turn = thinking.turn('Steve', 'owner', 'a quick plan');
    assert.match(await turn.run(() => thinkingCommands[0].perform(agent, 'the roof')), /^Keeping it short/);
    assert.equal(thinking.call('conversation', turn).level, 'normal');
    assert.equal(turn.asks, 0);
});

test('a guest may not use them', () => {
    for (const command of ['!think', '!thoughts', '!thought'])
        assert.match(refusalFor(command, { role: 'guest', speaker: 'Alex', owners: ['Steve'] }), /^Refused/, command);
});
