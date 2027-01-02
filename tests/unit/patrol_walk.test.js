import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { buildArea } from '../../src/fork/patrol/area.js';
import { shareSeen } from '../../src/fork/patrol/coverage.js';
import { standAt } from '../../src/fork/patrol/ground.js';
import { newRecord } from '../../src/fork/patrol/record.js';
import { makeRoute } from '../../src/fork/patrol/routes.js';
import { MAX_ANSWER, walkRoute } from '../../src/fork/patrol/walk.js';
import { FEET, flatBot, traveller } from './helpers/patrol.js';

function setup({ pattern = 'lawnmower', size = 24, watch = [], blocked, after, now = () => 0 } = {}) {
    const bot = flatBot();
    const ground = buildArea({ box: [[0, FEET, 0], [size - 1, FEET, size - 1]] }, standAt(bot), { start: bot.entity.position });
    const route = makeRoute(ground, pattern, { sight: 8, from: bot.entity.position });
    const record = newRecord({ area: {}, pattern, options: { sight: 8, watch }, ground, now: 0 });
    const { walked, travel } = traveller(bot, { blocked, after });
    const saves = [];
    const run = (options) => walkRoute(bot, record.route ?? route,
        { ground, record, travel, now, save: () => saves.push(record.passed), ...options });
    return { bot, ground, route, record, walked, saves, run };
}

const columns = (route) => route.waypoints.map(p => `${p.x},${p.z}`);

test('a lawnmower walk passes every waypoint in order, sees it all and saves as it goes', async () => {
    const { run, route, walked, ground, record, saves, bot } = setup();
    bot.output = 'before';
    const result = await run();
    assert.equal(result.reason, 'done');
    assert.deepEqual(walked, columns(route));
    assert.equal(shareSeen(ground, record.coverage), 1);
    assert.match(result.text, /^Done\. 1 round walked, 0 seconds\.\nAll of the area has been seen\.$/);
    assert.ok(saves.length > route.waypoints.length);
    assert.equal(record.ended, 'done');
    assert.equal(bot.output, 'before');
});

test('by default it walks without digging, building or trampling, and puts the movements back', async () => {
    const { run, bot, route, record } = setup({ size: 8 });
    const used = [];
    bot.registry = minecraftData('1.21.4');
    bot.pathfinder = {
        movements: 'the usual',
        setMovements: (movements) => used.push(movements),
        setGoal: () => {},
        goto: async (goal) => {
            await null;
            bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
        },
    };
    assert.equal((await run({ travel: undefined })).reason, 'done');
    assert.equal(record.passed, route.waypoints.length);
    const careful = used.filter(movements => movements !== 'the usual');
    assert.equal(careful.length, route.waypoints.length);
    assert.equal(used.at(-1), 'the usual');
    for (const { canDig, allow1by1towers, scafoldingBlocks, neverTrample } of careful)
        assert.deepEqual({ canDig, allow1by1towers, scafoldingBlocks, neverTrample },
            { canDig: false, allow1by1towers: false, scafoldingBlocks: [], neverTrample: true });
});

test('an unreachable waypoint is left out, noted and reported', async () => {
    const plain = setup();
    const bad = plain.route.waypoints[2];
    const { run, walked, record } = setup({ blocked: new Set([`${bad.x},${bad.z}`]) });
    const result = await run();
    assert.equal(result.reason, 'done');
    assert.ok(!walked.includes(`${bad.x},${bad.z}`));
    assert.equal(walked.at(-1), columns(plain.route).at(-1));
    assert.deepEqual(record.skipped.map(p => [p.x, p.z]), [[bad.x, bad.z]]);
    assert.match(result.text, new RegExp(`Skipped 1 waypoint I could not reach, such as \\(${bad.x}, ${FEET}, ${bad.z}\\)\\.`));
});

test('a bot that gets nowhere gives up instead of trying every waypoint', async () => {
    const { run, route } = setup({ size: 40 });
    const result = await run({ travel: () => false });
    assert.equal(result.reason, 'stuck');
    assert.ok(route.waypoints.length > 4);
    assert.match(result.text, /could not reach 4 waypoints in a row/);
});

test('an interrupt stops between waypoints, and the record lets the next call go on', async () => {
    let stop;
    const made = setup({ after: (count) => { if (count === 3) stop(); } });
    stop = () => { made.bot.interrupt_code = true; };
    const first = await made.run();
    assert.equal(first.reason, 'interrupted');
    // the walk that was cut short does not count as reached
    assert.equal(made.record.passed, 2);
    assert.equal(made.record.ended, 'interrupted');
    assert.match(first.text, /At waypoint 2 of \d+ in round 1,[^]*Call patrol again/);

    made.bot.interrupt_code = false;
    const before = made.walked.length;
    const second = await made.run();
    assert.equal(second.reason, 'done');
    assert.equal(made.walked[before], columns(made.route)[2]);
    assert.equal(made.walked.length - before, made.route.waypoints.length - 2);
});

test('rounds are counted, and the next route is asked for each', async () => {
    const asked = [];
    const { run, route, record, walked } = setup({ pattern: 'perimeter' });
    const result = await run({ rounds: 3, next: (round) => { asked.push(round); return route; } });
    assert.deepEqual(asked, [1, 2]);
    assert.equal(record.rounds, 3);
    assert.equal(walked.length, 3 * route.waypoints.length);
    assert.match(result.text, /3 rounds walked/);
});

test('a frontier patrol asks for the next unseen ground until there is none', async () => {
    const { run, ground, record, bot } = setup({ pattern: 'frontier', size: 48 });
    const next = () => makeRoute(ground, 'frontier', { sight: 8, coverage: record.coverage, from: bot.entity.position });
    const result = await run({ rounds: Infinity, untilSeen: true, next });
    assert.equal(result.reason, 'done');
    assert.equal(shareSeen(ground, record.coverage), 1);
});

test('the minutes end it', async () => {
    let clock = 0;
    const { run, route, walked } = setup({ pattern: 'perimeter', now: () => clock, after: () => { clock += 20000; } });
    const result = await run({ rounds: Infinity, minutes: 1, next: () => route });
    assert.equal(result.reason, 'time');
    assert.equal(walked.length, 3);
    assert.match(result.text, /^Stopped: the 1 minute is up\./);
});

test('stop on find ends at the first new sighting, and only a new one', async () => {
    const { run, record, bot, walked, route } = setup({ watch: ['gold_block'] });
    const last = route.waypoints.at(-1);
    bot.set(last.x, FEET - 1, last.z, 'gold_block');
    const result = await run({ stopOnFind: true });
    assert.equal(result.reason, 'found');
    assert.ok(walked.length < route.waypoints.length);
    assert.equal(result.found.length, 1);
    assert.match(result.text, new RegExp(`Seen:\\ngold_block at \\(${last.x}, ${FEET - 1}, ${last.z}\\)`));
    assert.equal((await run({ stopOnFind: true })).reason, 'done');
    assert.equal(record.sightings.length, 1);
});

test('a long list of sightings is cut to fit the answer', async () => {
    const { run, bot } = setup({ watch: ['diamond_ore'], size: 40 });
    for (let x = 0; x < 40; x += 6) for (let z = 0; z < 40; z += 6) bot.set(x, FEET - 1, z, 'diamond_ore');
    const result = await run();
    assert.ok(result.text.length <= MAX_ANSWER, result.text);
    assert.match(result.text, /and \d+ more, ask patrolStatus/);
});

test('a failing save or world is answered with a sentence, never a throw', async () => {
    const { run } = setup();
    assert.match((await run({ save: () => { throw new Error('disk full'); } })).text, /could not be saved \(disk full\)/);
    const broken = setup({ watch: ['gold_block'] });
    broken.bot.findBlocks = () => { throw new Error('no world'); };
    const result = await broken.run();
    assert.equal(result.ok, false);
    assert.equal(result.text, 'The patrol failed: no world');
});
