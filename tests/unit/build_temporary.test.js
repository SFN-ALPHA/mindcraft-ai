import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Vec3 } from 'vec3';
import { readRecord, scaffoldFile, takeDown, writeRecord } from '../../src/fork/build/scaffold.js';
import { shelterRecord, shelterTidying, takeShelterDown, tendShelters } from '../../src/fork/build/temporary.js';

const NAME = 'tester';
const FLOOR = 63;
const start_dir = globalThis.process.cwd();
let dir, skills, modes, getCommand;
before(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-shelter-'));
    // loaded before the move: they read their data from the project's folder
    skills = await import('../../src/agent/library/skills.js');
    modes = await import('../../src/agent/modes.js');
    ({ getCommand } = await import('../../src/agent/commands/index.js'));
    globalThis.process.chdir(dir);
});
after(() => {
    globalThis.process.chdir(start_dir);
    rmSync(dir, { recursive: true, force: true });
});

// how often the record is written: each write ends in one rename
async function writesDuring(run) {
    const { renameSync } = fs;
    let writes = 0;
    fs.renameSync = (from, to) => {
        if (to.endsWith('scaffold.json')) writes++;
        renameSync(from, to);
    };
    syncBuiltinESMExports();
    try {
        await run();
    } finally {
        fs.renameSync = renameSync;
        syncBuiltinESMExports();
    }
    return writes;
}

// flat stone to FLOOR, air above, and a bot that walls in, digs and stays put
function setup(carried = { dirt: 12 }) {
    rmSync('bots', { recursive: true, force: true });
    const blocks = new Map();
    const stock = { ...carried };
    const listeners = {};
    const nameAt = (p) => blocks.get(`${p.x},${p.y},${p.z}`) ?? (p.y <= FLOOR ? 'stone' : 'air');
    const set = (p, name) => blocks.set(`${p.x},${p.y},${p.z}`, name);
    let held = null;
    const bot = {
        username: NAME,
        output: '',
        health: 20,
        food: 20,
        game: { gameMode: 'survival', dimension: 'overworld' },
        interrupt_code: false,
        registry: { blocksByName: { dirt: { hardness: 0.5 }, cobblestone: { hardness: 2 } } },
        entity: { position: new Vec3(0.5, FLOOR + 1, 0.5), onGround: true, yaw: 0 },
        entities: {},
        inventory: { items: () => Object.entries(stock).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })), slots: [] },
        blockAt: (p) => {
            const position = p.floored();
            const name = nameAt(position);
            return { name, boundingBox: name === 'air' ? 'empty' : 'block', position, diggable: true };
        },
        digTime: () => 5000,
        nearestEntity: (match) => Object.values(bot.entities).find(match) ?? null,
        pathfinder: { setGoal: () => {}, setMovements: () => {}, goto: () => Promise.resolve() },
        setControlState: () => {},
        lookAt: () => Promise.resolve(),
        equip: (item) => { held = item.name; return Promise.resolve(); },
        placeBlock: (against, face) => {
            set(against.position.plus(face), held);
            stock[held]--;
            return Promise.resolve();
        },
        dig: (block) => {
            stock[block.name] = (stock[block.name] ?? 0) + 1;
            set(block.position, 'air');
            bot.emit('diggingCompleted', bot.blockAt(block.position));
            return Promise.resolve();
        },
        on: (event, listener) => (listeners[event] ??= []).push(listener),
        emit: (event, ...args) => (listeners[event] ?? []).forEach(listener => listener(...args)),
    };
    return { bot, set, stock, nameAt };
}

const CELL = new Vec3(0, FLOOR + 1, 0);
const WALL = CELL.offset(1, 0, 0);
const enemy = (distance) => ({ name: 'zombie', type: 'hostile', position: new Vec3(0.5 + distance, FLOOR + 1, 0.5), isValid: true, height: 1.95, width: 0.6 });
const standingDirt = (nameAt) => readRecord(NAME).filter(one => nameAt(new Vec3(one.x, one.y, one.z)) === 'dirt').length;

// walls around the bot, on record, without digIn
function wallUp({ bot, set }, cells = [WALL, WALL.offset(0, 1, 0), CELL.offset(-1, 0, 0), CELL.offset(-1, 1, 0)]) {
    const walls = shelterRecord(bot);
    walls.plan(cells, [{ name: 'dirt', count: 64 }]);
    for (const cell of cells) {
        walls.using(cell, 'dirt');
        set(cell, 'dirt');
    }
    walls.settle();
    return cells;
}

test('a record from before there were kinds reads as scaffold', () => {
    setup();
    mkdirSync(path.dirname(scaffoldFile(NAME)), { recursive: true });
    writeFileSync(scaffoldFile(NAME), JSON.stringify({ blocks: [{ x: 1, y: 2, z: 3, block: 'dirt', dimension: 'overworld' }] }));
    assert.deepEqual(readRecord(NAME), [{ x: 1, y: 2, z: 3, block: 'dirt', dimension: 'overworld', kind: 'scaffold' }]);
});

test('digIn puts its walls on record in one write, before the first of them is placed', async () => {
    const { bot, nameAt } = setup();
    const place = bot.placeBlock;
    let recorded = null;
    bot.placeBlock = (...args) => {
        recorded ??= readRecord(NAME);
        return place(...args);
    };
    let closed;
    const writes = await writesDuring(async () => { closed = await skills.digIn(bot); });
    assert.equal(closed, true);
    assert.equal(writes, 1);
    // two on each side, the roof and what bears it
    assert.equal(recorded.length, 10);
    assert.deepEqual(readRecord(NAME), recorded);
    assert.ok(recorded.every(one => one.kind === 'shelter' && one.block === 'dirt' && one.dimension === 'overworld'));
    assert.equal(standingDirt(nameAt), 10);
});

test('what did not get placed is struck off in one write more, and another item is recorded as what it is', async () => {
    const { bot, nameAt } = setup({ dirt: 4, cobblestone: 6 });
    const place = bot.placeBlock;
    let placed = 0;
    bot.placeBlock = (...args) => {
        if (++placed === 3) bot.interrupt_code = true;
        return place(...args);
    };
    const writes = await writesDuring(() => skills.digIn(bot));
    assert.equal(writes, 2);
    assert.equal(readRecord(NAME).length, 3);
    assert.equal(standingDirt(nameAt), 3);

    const other = setup({ dirt: 4, cobblestone: 6 });
    await skills.digIn(other.bot);
    assert.equal(readRecord(NAME).length, 10);
    for (const one of readRecord(NAME)) assert.equal(other.nameAt(new Vec3(one.x, one.y, one.z)), one.block);
});

test('a wall the bot digs out itself is struck off', async () => {
    const { bot } = setup();
    await skills.digIn(bot);
    const before_dig = readRecord(NAME).length;
    await bot.dig(bot.blockAt(WALL.offset(0, 1, 0)));
    assert.equal(readRecord(NAME).length, before_dig - 1);
});

test('after a fight the shelter comes down and is said, and scaffold stays', async () => {
    const world = setup();
    const { bot, set, nameAt } = world;
    wallUp(world);
    const pillar = new Vec3(2, FLOOR + 1, 2);
    set(pillar, 'dirt');
    writeRecord(NAME, [...readRecord(NAME), { x: pillar.x, y: pillar.y, z: pillar.z, block: 'dirt', dimension: 'overworld', kind: 'scaffold' }]);
    await takeShelterDown(bot);
    assert.equal(bot.output, `Took down the shelter I had put up at (0, ${FLOOR + 1}, 0).\n`);
    assert.deepEqual(readRecord(NAME).map(one => one.kind), ['scaffold']);
    assert.equal(nameAt(pillar), 'dirt');
    assert.equal(nameAt(WALL), 'air');
});

test('an enemy near, an interrupt or a far off shelter leaves it for later', async () => {
    const world = setup();
    const { bot, nameAt } = world;
    wallUp(world);
    const kept = async () => {
        await takeShelterDown(bot);
        assert.equal(bot.output, '');
        assert.equal(readRecord(NAME).length, 4);
        assert.equal(nameAt(WALL), 'dirt');
    };
    bot.entities = { 1: enemy(20) };
    await kept();
    bot.entities = {};
    bot.interrupt_code = true;
    await kept();
    bot.interrupt_code = false;
    bot.entity.position = new Vec3(60.5, FLOOR + 1, 0.5);
    await kept();
});

test('taking down stops when an enemy comes near or the bot is hurt', async () => {
    for (const trouble of [(bot) => { bot.entities = { 1: enemy(11) }; }, (bot) => { bot.health = 15; }]) {
        const world = setup();
        const { bot } = world;
        wallUp(world);
        const dig = bot.dig;
        bot.dig = async (block) => {
            await dig(block);
            trouble(bot);
        };
        await takeShelterDown(bot);
        assert.equal(readRecord(NAME).length, 3);
        assert.match(bot.output, /^Took down part of the shelter I had put up at .*, 3 of its blocks still stand\.\n$/);
    }
});

test('a wall someone else changed is left alone, and an empty cell is struck off without a word', async () => {
    const world = setup();
    const { bot, set, nameAt } = world;
    const cells = wallUp(world);
    for (const cell of cells) set(cell, cell === cells[0] ? 'stone' : 'air');
    await takeShelterDown(bot);
    assert.equal(bot.output, '');
    assert.deepEqual(readRecord(NAME), []);
    assert.equal(nameAt(WALL), 'stone');
});

// the mode as modes.js runs it, with every other mode off
function idleAgent(bot, { busy = false, guest = false } = {}) {
    const runs = [];
    const agent = {
        name: NAME,
        bot,
        access: { work: { guestErrand: () => guest } },
        actions: { waiting: 0, currentActionLabel: '', runAction: (label, run) => {
            runs.push(run());
            return runs.at(-1).then(() => ({ message: '' }));
        } },
        self_prompter: { isActive: () => false },
        prompter: { getInitModes: () => null },
        openChat: () => {},
        isIdle: () => !busy,
    };
    modes.initModes(agent);
    for (const { name } of bot.modes.getList()) bot.modes.setOn(name, name === 'shelter_tidying');
    return { agent, runs };
}

// the mode looks every two seconds, so a test moves the clock on
let clock = Date.now();
async function tick(t, bot, runs = []) {
    clock += 5000;
    const now = t.mock.method(Date, 'now', () => clock);
    await bot.modes.update();
    now.mock.restore(); // the walking and waiting below go by the real clock
    await Promise.all(runs); // the update does not wait for what a mode starts
}

test('the idle bot takes a leftover shelter down and says so once', async (t) => {
    const world = setup();
    const { bot, nameAt } = world;
    wallUp(world);
    const { runs } = idleAgent(bot);
    await tick(t, bot, runs);
    assert.deepEqual(readRecord(NAME), []);
    assert.equal(nameAt(WALL), 'air');
    assert.match(bot.modes.behavior_log, /^Took down the shelter I had put up at /);
    await tick(t, bot, runs);
    assert.equal(runs.length, 1);
});

for (const [title, options, change] of [
    ['with an enemy near, also from inside the shelter', {}, (bot) => { bot.entities = { 1: enemy(20) }; }],
    ['while an action runs', { busy: true }, () => {}],
    ['while a guest\'s errand is held', { guest: true }, () => {}],
    ['in another dimension', {}, (bot) => { bot.game.dimension = 'the_nether'; }],
    ['from more than 48 blocks', {}, (bot) => { bot.entity.position = new Vec3(60.5, FLOOR + 1, 0.5); }],
]) {
    test(`the idle bot leaves a shelter alone ${title}`, async (t) => {
        const world = setup();
        const { bot, nameAt } = world;
        wallUp(world);
        const { runs } = idleAgent(bot, options);
        change(bot);
        await tick(t, bot, runs);
        assert.equal(runs.length, 0);
        assert.equal(readRecord(NAME).length, 4);
        assert.equal(nameAt(WALL), 'dirt');
    });
}

test('the idle bot never takes scaffold down', async (t) => {
    const { bot, set, nameAt } = setup();
    set(WALL, 'dirt');
    writeRecord(NAME, [{ x: WALL.x, y: WALL.y, z: WALL.z, block: 'dirt', dimension: 'overworld', kind: 'scaffold' }]);
    const { runs } = idleAgent(bot);
    await tick(t, bot, runs);
    assert.equal(runs.length, 0);
    assert.equal(nameAt(WALL), 'dirt');
    assert.equal(readRecord(NAME).length, 1);
});

test('removeScaffold takes down both kinds and says how many were shelter', async () => {
    const world = setup();
    const { bot, set } = world;
    wallUp(world, [WALL, WALL.offset(0, 1, 0)]);
    const pillar = CELL.offset(0, 0, 1);
    set(pillar, 'dirt');
    writeRecord(NAME, [...readRecord(NAME), { x: pillar.x, y: pillar.y, z: pillar.z, block: 'dirt', dimension: 'overworld', kind: 'scaffold' }]);
    const actions = { runAction: async (label, run) => { await run(); return { message: bot.output }; } };
    bot.game.gameMode = 'creative';
    const answer = await getCommand('!removeScaffold').perform({ name: NAME, bot, actions });
    assert.equal(answer, 'Took down 3 temporary blocks, 2 of them from a shelter.\n');
    assert.deepEqual(readRecord(NAME), []);
    assert.equal((await takeDown(bot)).sentence, 'There is no scaffold on record.');
});

test('at the start the model hears of old scaffold, not of a shelter, and the agent\'s name is the record\'s', () => {
    const world = setup();
    const { bot } = world;
    const added = [];
    const agent = { name: 'agent_name', bot, history: { add: (...args) => added.push(args) } };
    writeRecord('agent_name', [{ x: 1, y: 64, z: 1, block: 'dirt', dimension: 'overworld', kind: 'shelter' }]);
    tendShelters(agent);
    assert.deepEqual(added, []);
    writeRecord('agent_name', [{ x: 4, y: 70, z: 5, block: 'dirt', dimension: 'overworld' }]);
    tendShelters(agent);
    assert.deepEqual(added, [['system', '1 scaffold block you put up before still stand by the record, the first at (4, 70, 5). removeScaffold takes them down.']]);
    wallUp(world);
    assert.equal(readRecord('agent_name').length, 5);
    assert.deepEqual(readRecord(NAME), []);
});
