import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { Vec3 } from 'vec3';
import { makePatrolCommands } from '../../src/fork/commands/patrol.js';
import { standAt } from '../../src/fork/patrol/ground.js';
import { loadPatrol, patrolFile } from '../../src/fork/patrol/record.js';
import { FEET, flatBot, traveller } from './helpers/patrol.js';

const start = process.cwd();
const dir = mkdtempSync(path.join(tmpdir(), 'patrol-commands-'));
before(() => process.chdir(dir));
after(() => {
    process.chdir(start);
    rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => rmSync('bots', { recursive: true, force: true }));

const BOOK = {
    enabled: true,
    zones: () => [{ name: 'farm', kind: 'farm', dimension: 'overworld', box: [[0, 60, 0], [11, 70, 11]] }],
    findPlace: (name) => ({ home: { name: 'home', dimension: 'overworld', x: 2, y: FEET, z: 2 },
        gate: { name: 'gate', dimension: 'overworld', x: 9, y: FEET, z: 9 },
        portal: { name: 'portal', dimension: 'the_nether', x: 0, y: FEET, z: 0 } })[name.toLowerCase()] ?? null,
};

function setup(options = {}) {
    const bot = flatBot(options);
    const history = [];
    const walker = traveller(bot, { after: (count) => options.after?.(count, bot) });
    const commands = makePatrolCommands({ travel: (_, ...to) => walker.travel(...to), now: () => 1000 });
    const agent = {
        name: 'Jarvis', bot, base: BOOK, history: { add: (_, text) => history.push(text) },
        actions: { runAction: async (_, action) => {
            bot.output = '';
            await action();
            return { message: bot.output, interrupted: bot.interrupt_code, timedout: false };
        } },
    };
    const run = (name, ...args) => commands.find(c => c.name === name).perform(agent, ...args);
    return { bot, agent, history, walked: walker.walked, run };
}

test('unloaded columns are counted, not taken for walls', () => {
    const read = standAt(flatBot({ loaded: (x) => x < 6 }));
    assert.equal(read(0, 0, FEET), FEET);
    assert.equal(read(8, 0, FEET), null);
    assert.equal(read(8, 0, FEET), null);
    assert.deepEqual([...read.unloaded], ['8,0']);
});

test('a column is stood in on solid ground with room, never in water or on a fence', () => {
    const bot = flatBot();
    bot.set(1, FEET - 1, 0, 'water');
    bot.set(1, FEET - 2, 0, 'water');
    bot.set(2, FEET, 0, 'cactus');
    bot.set(3, FEET, 0, 'oak_fence');
    bot.set(4, FEET, 0, 'stone');
    const read = standAt(bot);
    assert.notEqual(read(1, 0, FEET), FEET - 1);
    for (const x of [2, 3]) assert.notEqual(read(x, 0, FEET), FEET + 1, `${x}`);
    assert.equal(read(4, 0, FEET), FEET + 1);
});

test('the plan walks nothing and gives the arguments to patrol with', () => {
    const { run, walked } = setup();
    const answer = run('!patrolPlan', 'farm', 'lawnmower');
    assert.match(answer, /^Plan for farm: 2 lanes .* 144 cells to walk\. To walk it, use patrol with area "farm", pattern "lawnmower"\.$/);
    assert.match(run('!patrolPlan', 'here', 'perimeter', 5, 2),
        /use patrol with area "0,0", pattern "perimeter", radius 5, margin 2\.$/);
    assert.deepEqual(walked, []);
    const far = setup({ loaded: (x) => x < 6 });
    assert.match(far.run('!patrolPlan', 'farm', 'lawnmower'), /72 columns are not loaded yet/);
});

test('bad arguments are answered with a sentence', async () => {
    const { run, walked } = setup();
    const cases = [
        [['farm', 'zigzag'], /^The patterns are perimeter, .*, not "zigzag"\.$/],
        [['mine', 'lawnmower'], /^I know no zone or place called "mine"\./],
        [['home', 'lawnmower'], /^For "home", give a radius/],
        [['here', 'lawnmower', 500], /give a radius, a whole number from 1 to 128/],
        [['portal', 'lawnmower', 4], /is in the_nether and I am in overworld/],
        [['farm', 'waypoints'], /give points/],
        [['farm', 'lawnmower', undefined, 'zombee'], /I know nothing called zombee/],
        [['farm', 'lawnmower', undefined, undefined, 0], /rounds is a whole number/],
        [['farm', 'lawnmower', undefined, undefined, undefined, undefined, true], /stop_on_find needs watch/],
    ];
    for (const [args, expected] of cases) assert.match(await run('!patrol', ...args), expected, String(args));
    assert.match(run('!patrolPlan', 'farm', 'waypoints', undefined, 1, 8, 'home, barn'), /no zone or place called "barn"/);
    assert.equal(run('!patrolStatus'), 'There is no patrol on record.');
    assert.deepEqual(walked, []);
});

test('a patrol is walked, reported and kept on record', async () => {
    const { run, bot } = setup();
    bot.set(5, FEET, 5, 'gold_block');
    const answer = await run('!patrol', 'farm', 'lawnmower', undefined, 'gold_block');
    assert.match(answer, /^Patrol of farm \(lawnmower\)\.\nDone\. 1 round walked/);
    assert.match(answer, /All of the area has been seen\.\nSeen:\ngold_block at \(5, 64, 5\)/);
    const status = run('!patrolStatus');
    assert.match(status, /^Patrol of farm \(lawnmower\), begun .*: finished, 1 round walked\./);
    assert.match(status, /Sightings, page 1 of 1, 1 in all:\ngold_block at \(5, 64, 5\)/);
    assert.match(run('!patrolStatus', 9), /only 1 page/);
});

test('every pattern can be planned and walked', async () => {
    const { run, walked } = setup();
    for (const pattern of ['perimeter', 'lawnmower', 'spiral', 'random', 'frontier']) {
        assert.match(run('!patrolPlan', 'farm', pattern), /^(Plan for farm: |Nothing )/, pattern);
        const before = walked.length;
        assert.match(await run('!patrol', 'farm', pattern, undefined, undefined, undefined, undefined, false, 1, 4),
            /^Patrol of farm \(\w+\)\.[^]*Done\./, pattern);
        assert.ok(walked.length > before, pattern);
    }
});

test('a named round walks between the places', async () => {
    const { run, walked } = setup();
    const answer = await run('!patrol', 'farm', 'waypoints', undefined, undefined, undefined, undefined, false, 1, 8, 'home,gate');
    assert.match(answer, /Done/);
    assert.ok(walked.includes('2,2') && walked.includes('9,9'), walked.join(' '));
});

test('a patrol stopped partway goes on, where a fresh one starts again', async () => {
    let stopped = false;
    const { run, walked, bot, history } = setup({ after: (count, on) => {
        if (count === 3 && !stopped) on.interrupt_code = stopped = true;
    } });
    assert.equal(await run('!patrol', 'farm', 'lawnmower'), undefined);
    assert.match(history[0], /Stopped: interrupted\. At waypoint 2 of/);
    const total = loadPatrol('Jarvis').record.route.waypoints.length;

    bot.interrupt_code = false;
    const before = walked.length;
    const answer = await run('!patrol', 'farm', 'lawnmower');
    assert.match(answer, /Going on with the patrol from waypoint 2 of/);
    assert.match(answer, /Done/);
    assert.equal(walked.length - before, total - 2);

    bot.entity.position = new Vec3(0.5, FEET, 0.5);
    assert.doesNotMatch(await run('!patrol', 'farm', 'lawnmower'), /Going on/);
});

test('a changed setting makes a new route, and says which', async () => {
    let stopped = false;
    const { run, bot } = setup({ after: (count, on) => {
        if (count === 3 && !stopped) on.interrupt_code = stopped = true;
    } });
    await run('!patrol', 'farm', 'lawnmower');
    bot.interrupt_code = false;
    const answer = await run('!patrol', 'farm', 'lawnmower', undefined, undefined, undefined, undefined, false, 1, 4);
    assert.match(answer, /on a new route, as sight changed, keeping what was seen\./);
});

test('"here" is the same area while the bot is still within it', async () => {
    let stopped = false;
    const { run, bot } = setup({ after: (count, on) => {
        if (count === 3 && !stopped) on.interrupt_code = stopped = true;
    } });
    await run('!patrol', 'here', 'perimeter', 6);
    bot.interrupt_code = false;
    assert.match(await run('!patrol', 'here', 'perimeter', 6), /Going on with the patrol/);
});

test('ground that cannot be walked to is said, and kept on record', async () => {
    const { run, bot } = setup();
    for (let z = 0; z < 12; z++) for (const y of [FEET, FEET + 1]) bot.set(8, y, z, 'stone');
    for (let z = 0; z < 12; z++) bot.set(8, FEET + 2, z, 'oak_fence');
    const answer = await run('!patrol', 'farm', 'lawnmower');
    assert.match(answer, /Not walked: \d+ cells I cannot walk to/);
    assert.match(run('!patrolStatus'), /Not walked: \d+ cells/);
});

test('from far off it goes to the area first', async () => {
    const { run, walked, bot } = setup();
    bot.entity.position = new Vec3(100.5, FEET, 100.5);
    const read = bot.blockAt;
    bot.blockAt = (p) => Math.abs(p.x - bot.entity.position.x) < 40 ? read(p) : null;
    const answer = await run('!patrol', 'farm', 'lawnmower');
    assert.equal(walked[0], '5,5');
    assert.match(answer, /Done/);
    assert.doesNotMatch(answer, /not loaded/);
});

test('a damaged record is said, and a new patrol writes over it', async () => {
    const { run } = setup();
    await run('!patrol', 'farm', 'perimeter');
    writeFileSync(patrolFile('Jarvis'), '{');
    assert.match(run('!patrolStatus'), /the file is damaged/);
    assert.match(await run('!patrol', 'farm', 'perimeter'), /Done/);
});

test('a bot with one cell to stand on and the rest out of reach is told it is closed in', async () => {
    const { closedInNote } = await import('../../src/fork/commands/patrol.js');
    assert.match(closedInNote({ size: 1, pockets: [{ size: 314 }, { size: 2 }] }), /closed in/);
    assert.equal(closedInNote({ size: 120, pockets: [{ size: 314 }] }), '');
    assert.equal(closedInNote({ size: 1, pockets: [] }), '');
});
