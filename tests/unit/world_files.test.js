// The records that hold one world's coordinates and tasks (the conversation, the temporary blocks, the patrol) are
// kept per world, and a single file from before there were worlds is taken over once.
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { Vec3 } from 'vec3';
import { setSettings } from '../../src/agent/settings.js';
import { History } from '../../src/agent/history.js';
import { contextFiles, recordFile } from '../../src/fork/world_files.js';
import { readRecord, scaffoldFile, takeDown, writeRecord } from '../../src/fork/build/scaffold.js';
import { loadPatrol, newRecord, patrolFile, savePatrol } from '../../src/fork/patrol/record.js';
import { historyPage } from '../../src/mindcraft/bot_history.js';

const NAME = 'bo';
const folder = path.join('bots', NAME);
const single = (file) => path.join(folder, file);
const start = process.cwd();
const dir = mkdtempSync(path.join(tmpdir(), 'world-files-'));
const console_log = console.log, console_warn = console.warn;
before(() => {
    process.chdir(dir);
    console.log = console.warn = () => {};
});
after(() => {
    console.log = console_log;
    console.warn = console_warn;
    process.chdir(start);
    rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
    rmSync('bots', { recursive: true, force: true });
    setSettings({});
});

const inWorld = (world) => setSettings({ max_messages: 15, ...(world !== undefined && { world }) });

function put(file, value) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
}
const text = (file) => readFileSync(file, 'utf8');
const json = (file) => JSON.parse(text(file));

// an agent as it starts: its history is made and loaded before anything else is read
function startAgent({ goal = null, timers = [] } = {}) {
    const history = new History({ name: NAME, timers,
        self_prompter: { state: goal ? 1 : 0, isStopped: () => !goal, prompt: goal } });
    return { history, loaded: history.load() };
}

const ground = { minX: 0, minZ: 0, width: 4, depth: 4, reach: new Uint8Array(16).fill(1), ys: new Int32Array(16), size: 16 };
const patrol = (label) => newRecord({ area: { label, dimension: 'overworld', box: [[0, 64, 0], [3, 64, 3]] },
    pattern: 'lawnmower', options: { sight: 8, watch: ['hostiles'] }, ground, now: 5 });
const block = (x, kind = 'scaffold') => ({ x, y: 64, z: 0, block: 'dirt', dimension: 'overworld', kind });

const OLD_MEMORY = { memory: 'ACTIVE TASK: fix the house', turns: [{ role: 'user', content: 'Steve: hello' }],
    self_prompting_state: 1, self_prompt: 'fix the house', timers: [{ seconds: 60, message: 'look', at: 1 }] };
const oldPatrol = () => {
    savePatrol(NAME, patrol('farm')); // with no world named: the single file, as an earlier version wrote it
    return text(single('patrol.json'));
};

// dirt in the cell the bot stands on, which a take-down digs unless the record keeps it off
function fakeBot() {
    const dug = [];
    const bot = {
        username: NAME,
        game: { gameMode: 'creative', dimension: 'overworld' },
        entity: { position: new Vec3(0.5, 65, 0.5), onGround: true },
        blockAt: (p) => ({ name: dug.some(d => d.equals(p)) ? 'air' : 'dirt', position: p }),
        dig: (found) => Promise.resolve(dug.push(found.position)),
    };
    return { bot, dug };
}

test('with no world named, the files and what is in them are as they were', async () => {
    assert.equal(recordFile(NAME, 'history'), single('memory.json'));
    assert.equal(scaffoldFile(NAME), single('scaffold.json'));
    assert.equal(patrolFile(NAME), single('patrol.json'));

    const { history } = startAgent();
    assert.equal(history.memory_fp, single('memory.json'));
    history.memory = 'kept';
    await history.save();
    writeRecord(NAME, [block(1)]);
    savePatrol(NAME, patrol('farm'));

    assert.equal(text(single('memory.json')), JSON.stringify({ memory: 'kept', turns: [], self_prompting_state: 0,
        self_prompt: null, timers: [] }, null, 2));
    assert.equal(text(single('scaffold.json')), JSON.stringify({ blocks: [block(1)] }));
    assert.ok(!('world' in json(single('patrol.json'))));
    assert.deepEqual(readdirSync(folder).sort(), ['histories', 'memory.json', 'patrol.json', 'scaffold.json']);
});

test('with a world named and nothing on disk, each record is in a folder of its own, made when needed', async () => {
    inWorld('alpha');
    assert.equal(scaffoldFile(NAME), path.join(folder, 'scaffold', 'alpha.json'));
    assert.equal(patrolFile(NAME), path.join(folder, 'patrol', 'alpha.json'));

    const { history, loaded } = startAgent();
    assert.equal(loaded, null);
    assert.equal(history.memory_fp, path.join(folder, 'history', 'alpha.json'));
    await history.save();
    writeRecord(NAME, [block(1)]);
    savePatrol(NAME, patrol('farm'));

    assert.equal(json(history.memory_fp).world, 'alpha');
    assert.deepEqual(json(scaffoldFile(NAME)), { world: 'alpha', blocks: [{ ...block(1), world: 'alpha' }] });
    assert.equal(json(patrolFile(NAME)).world, 'alpha');
    assert.deepEqual(loadPatrol(NAME).record, patrol('farm'));
    assert.deepEqual(readdirSync(folder).sort(), ['histories', 'history', 'patrol', 'scaffold']);
});

test('the single files of before are taken over by the first world an agent starts in', () => {
    const patrol_text = oldPatrol();
    const memory_text = JSON.stringify(OLD_MEMORY);
    const blocks_text = JSON.stringify({ blocks: [block(1)] });
    put(single('memory.json'), memory_text);
    put(single('scaffold.json'), blocks_text);

    inWorld('alpha');
    const { history, loaded } = startAgent();
    // all three at the start, asked for or not: a later world must not find any of them
    for (const file of ['memory.json', 'scaffold.json', 'patrol.json']) assert.ok(!existsSync(single(file)), file);
    assert.deepEqual(loaded, OLD_MEMORY);
    assert.equal(history.memory, OLD_MEMORY.memory);
    // moved, not rewritten
    assert.equal(text(path.join(folder, 'history', 'alpha.json')), memory_text);
    assert.equal(text(path.join(folder, 'scaffold', 'alpha.json')), blocks_text);
    assert.equal(text(path.join(folder, 'patrol', 'alpha.json')), patrol_text);
    assert.deepEqual(readRecord(NAME), [block(1)]);
    assert.equal(loadPatrol(NAME).record.area.label, 'farm');

    inWorld('beta');
    assert.equal(startAgent().loaded, null);
    assert.deepEqual(readRecord(NAME), []);
    assert.equal(loadPatrol(NAME).ok, false);
});

test('a record asked for without an agent start is taken over too', () => {
    put(single('scaffold.json'), { blocks: [block(1)] });
    inWorld('alpha');
    assert.deepEqual(readRecord(NAME), [block(1)]);
    assert.ok(!existsSync(single('scaffold.json')));
});

test('a single file that names the world it is started in is taken over', () => {
    put(single('memory.json'), { ...OLD_MEMORY, world: 'alpha' });
    inWorld('alpha');
    assert.equal(startAgent().loaded.memory, OLD_MEMORY.memory);
    assert.ok(!existsSync(single('memory.json')));
});

test('a single file of another world is left where it is and not loaded', async () => {
    const files = {
        'memory.json': JSON.stringify({ ...OLD_MEMORY, world: 'beta' }),
        'scaffold.json': JSON.stringify({ world: 'beta', blocks: [block(1)] }),
        'patrol.json': JSON.stringify({ ...JSON.parse(oldPatrol()), world: 'beta' }),
    };
    for (const [file, content] of Object.entries(files)) put(single(file), content);

    inWorld('alpha');
    const { history, loaded } = startAgent();
    assert.equal(loaded, null);
    assert.equal(history.memory, '');
    assert.deepEqual(readRecord(NAME), []);
    assert.equal(loadPatrol(NAME).ok, false);
    await history.save();
    writeRecord(NAME, [block(2)]);
    savePatrol(NAME, patrol('mine'));
    for (const [file, content] of Object.entries(files)) assert.equal(text(single(file)), content, file);
});

test('a single file that cannot be read is left where it is', () => {
    for (const file of ['memory.json', 'scaffold.json', 'patrol.json']) put(single(file), '{"half');
    inWorld('alpha');
    assert.equal(startAgent().loaded, null);
    assert.deepEqual(readRecord(NAME), []);
    for (const file of ['memory.json', 'scaffold.json', 'patrol.json']) assert.equal(text(single(file)), '{"half', file);
});

test('nothing is taken over once the world has its own file', () => {
    inWorld('alpha');
    put(path.join(folder, 'history', 'alpha.json'), { memory: 'newer', turns: [], world: 'alpha' });
    put(path.join(folder, 'scaffold', 'alpha.json'), { blocks: [] });
    put(single('memory.json'), OLD_MEMORY);
    put(single('scaffold.json'), { blocks: [block(1)] });

    assert.equal(startAgent().loaded.memory, 'newer');
    assert.deepEqual(readRecord(NAME), []);
    assert.deepEqual(json(single('memory.json')), OLD_MEMORY);
    assert.ok(existsSync(single('scaffold.json')));
});

test('a file that cannot be moved is used where it is, and moved at a later start', async () => {
    put(single('memory.json'), OLD_MEMORY);
    put(single('history'), 'a file where the folder goes');
    inWorld('alpha');
    const first = startAgent();
    assert.equal(first.history.memory_fp, single('memory.json'));
    assert.equal(first.loaded.memory, OLD_MEMORY.memory);
    await first.history.save();
    assert.equal(json(single('memory.json')).world, 'alpha');

    rmSync(single('history'));
    assert.equal(startAgent().loaded.memory, OLD_MEMORY.memory);
    assert.ok(!existsSync(single('memory.json')));
});

test('a block record used where it is says whose it is, so no other world takes it over', () => {
    put(single('scaffold.json'), { blocks: [block(1)] });
    put(single('scaffold'), 'a file where the folder goes');
    inWorld('alpha');
    writeRecord(NAME, [...readRecord(NAME), block(2)]);
    assert.equal(json(single('scaffold.json')).world, 'alpha');

    rmSync(single('scaffold'));
    inWorld('beta');
    assert.deepEqual(readRecord(NAME), []);
    inWorld('alpha');
    assert.deepEqual(readRecord(NAME).map(one => one.x), [1, 2]);
    assert.ok(!existsSync(single('scaffold.json')));
});

test('from world alpha to beta and back, each finds its own and never the other\'s', async () => {
    const said = {
        alpha: { goal: 'fix the house', timers: [{ seconds: 600, message: 'oven', at: 1 }], x: 1 },
        beta: { goal: 'dig a pond', timers: [{ seconds: 60, message: 'sheep', at: 2 }], x: 2 },
    };
    for (const [world, mine] of Object.entries(said)) {
        inWorld(world);
        const { history, loaded } = startAgent(mine);
        assert.equal(loaded, null, world);
        assert.deepEqual(readRecord(NAME), [], world);
        assert.equal(loadPatrol(NAME).ok, false, world);
        history.memory = `summary of ${world}`;
        history.turns = [{ role: 'user', content: `Steve: in ${world}` }];
        await history.save();
        writeRecord(NAME, [block(mine.x)]);
        savePatrol(NAME, patrol(`farm of ${world}`));
    }
    for (const world of ['alpha', 'beta', 'alpha']) {
        inWorld(world);
        const { history, loaded } = startAgent();
        assert.equal(history.memory, `summary of ${world}`);
        assert.deepEqual(history.turns, [{ role: 'user', content: `Steve: in ${world}` }]);
        assert.equal(loaded.self_prompt, said[world].goal);
        assert.deepEqual(loaded.timers, said[world].timers);
        assert.deepEqual(readRecord(NAME), [{ ...block(said[world].x), world }]);
        assert.equal(loadPatrol(NAME).record.area.label, `farm of ${world}`);
    }
});

test('a temporary block of one world is not offered, dug or struck off in another', async () => {
    inWorld('alpha');
    writeRecord(NAME, [block(0), block(3, 'shelter')]);
    const file = scaffoldFile(NAME);
    const before_moving = text(file);

    inWorld('beta');
    const away = fakeBot();
    assert.deepEqual(readRecord(NAME), []);
    assert.equal((await takeDown(away.bot)).sentence, 'There is no scaffold on record.');
    assert.deepEqual(away.dug, []);
    assert.equal(text(file), before_moving);

    inWorld('alpha');
    assert.deepEqual(readRecord(NAME).map(one => one.x), [0, 3]);
    // the same bot does dig in the block's own world
    const home = fakeBot();
    await takeDown(home.bot, { only: [block(0)] });
    assert.deepEqual(home.dug, [new Vec3(0, 64, 0)]);
    assert.deepEqual(readRecord(NAME).map(one => one.x), [3]);
});

test('a record that names another world stays out of reach wherever the file lies', async () => {
    const foreign = { ...block(0), world: 'alpha' };
    inWorld('beta');
    put(scaffoldFile(NAME), { blocks: [foreign] });
    const { bot, dug } = fakeBot();
    assert.deepEqual(readRecord(NAME), []);
    await takeDown(bot);
    assert.deepEqual(dug, []);
    // a write of this world's blocks keeps it
    writeRecord(NAME, [block(5)]);
    assert.deepEqual(json(scaffoldFile(NAME)).blocks, [foreign, { ...block(5), world: 'beta' }]);

    // and with no world named, which world this is is not known
    inWorld();
    put(scaffoldFile(NAME), { blocks: [foreign] });
    assert.deepEqual(readRecord(NAME), []);
});

test('a world name that is not valid never reaches a path', async () => {
    for (const world of ['../x', '', 'Alpha', 'a b', 'a/b', '.', 7, null]) {
        inWorld(world);
        assert.equal(recordFile(NAME, 'history'), single('memory.json'), String(world));
        assert.equal(scaffoldFile(NAME), single('scaffold.json'), String(world));
        assert.equal(patrolFile(NAME), single('patrol.json'), String(world));
        const { history } = startAgent();
        await history.save();
        assert.ok(!('world' in json(single('memory.json'))), String(world));
    }
    assert.deepEqual(readdirSync(folder).sort(), ['histories', 'memory.json']);
    assert.deepEqual(readdirSync('bots'), [NAME]);
});

test('a bot name cannot lead out of its folder', () => {
    inWorld('alpha');
    for (const name of ['../x', 'a/b', '', '.', 7])
        assert.throws(() => recordFile(name, 'history'), /not a valid bot name/, String(name));
});

test('the history page reads what is in context in every world, the newest as the one in use', () => {
    const turn = (content) => ({ role: 'user', content });
    const write = (file, turns, age) => {
        put(file, Array.isArray(turns) && file.includes('histories') ? turns : { turns });
        const when = new Date(Date.now() - age * 1000);
        utimesSync(file, when, when);
    };
    write(path.join(folder, 'histories', 'one.json'), [turn('first')], 400);
    write(path.join(folder, 'history', 'alpha.json'), [turn('left in alpha')], 300);
    write(path.join(folder, 'histories', 'two.json'), [turn('later')], 200);
    write(path.join(folder, 'history', 'beta.json'), [turn('in beta now')], 100);

    const page = historyPage(folder);
    assert.deepEqual(page.turns.map(t => t.content), ['first', 'left in alpha', 'later', 'in beta now']);
    assert.deepEqual(page.turns.map(t => t.live), [false, false, false, true]);
    assert.deepEqual(contextFiles(folder).map(one => one.file),
        ['alpha.json', 'beta.json'].map(name => path.join(folder, 'history', name)));
});
