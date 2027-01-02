import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vec3 } from 'vec3';
import { columnsFor, raiseTo, readRecord, SURE_REACH, takeDown } from '../../src/fork/build/scaffold.js';

const NAME = 'tester';
const FLOOR = 63;
const start_dir = globalThis.process.cwd();
let dir;
before(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-scaffold-'));
    globalThis.process.chdir(dir);
});
after(() => {
    globalThis.process.chdir(start_dir);
    rmSync(dir, { recursive: true, force: true });
});

// flat stone to FLOOR, air above, and a bot that jumps, places, digs and falls
function setup(carried = { dirt: 64 }) {
    rmSync('bots', { recursive: true, force: true });
    const blocks = new Map();
    const stock = { ...carried };
    const nameAt = (p) => blocks.get(`${p.x},${p.y},${p.z}`) ?? (p.y <= FLOOR ? 'stone' : 'air');
    const set = (x, y, z, name) => blocks.set(`${x},${y},${z}`, name);
    const firm = (p) => !['air', 'short_grass'].includes(nameAt(p));
    let held = null;
    const bot = {
        username: NAME,
        game: { gameMode: 'survival', dimension: 'overworld' },
        interrupt_code: false,
        entity: { position: new Vec3(0.5, FLOOR + 1, 0.5), onGround: true, yaw: 0 },
        entities: {},
        inventory: { items: () => Object.entries(stock).filter(([, n]) => n > 0).map(([name, count]) => ({ name, count })) },
        blockAt: (p) => {
            const position = p.floored();
            return { name: nameAt(position), boundingBox: firm(position) ? 'block' : 'empty', position };
        },
        fall() {
            const cell = bot.entity.position.floored();
            while (!firm(cell.offset(0, -1, 0))) cell.y--;
            bot.entity.position = new Vec3(bot.entity.position.x, cell.y, bot.entity.position.z);
        },
        setControlState(control, on) {
            if (control !== 'jump') return;
            if (on) bot.entity.position = bot.entity.position.offset(0, 1.25, 0);
            else bot.fall();
        },
        equip: (item) => { held = item.name; return Promise.resolve(); },
        look: () => Promise.resolve(),
        lookAt: () => Promise.resolve(),
        waitForTicks: () => Promise.resolve(),
        _genericPlace: (reference, face) => {
            const cell = reference.position.plus(face);
            set(cell.x, cell.y, cell.z, held);
            stock[held]--;
            return Promise.resolve();
        },
        dig: (block) => {
            const { x, y, z } = block.position;
            stock[block.name] = (stock[block.name] ?? 0) + 1;
            set(x, y, z, 'air');
            bot.fall();
            return Promise.resolve();
        },
    };
    const goTo = (_, bases) => {
        bot.entity.position = bases[0].offset(0.5, 0, 0.5);
        return Promise.resolve(bases[0]);
    };
    return { bot, set, stock, nameAt, goTo, raise: (point, cells, options) => raiseTo(bot, point, cells, { goTo, ...options }) };
}

// the middle of a cell seven above the ground
const HIGH = new Vec3(4, FLOOR + 8, 4);
const MIDDLE = HIGH.offset(0.5, 0.5, 0.5);
const pillarOf = ({ base, height }) => Array.from({ length: height }, (_, i) => base.offset(0, i, 0));

test('a column is as low as reaches, and stays out of the planned cells and of air that is not free', () => {
    const { bot, set } = setup();
    const planned = [HIGH, new Vec3(1, FLOOR + 2, 4)];
    set(5, FLOOR + 3, 4, 'oak_planks'); // an eave over the column east of the cell
    const columns = columnsFor(bot, MIDDLE, planned);
    assert.ok(columns.length > 0);
    for (const column of columns) {
        const { base, height } = column;
        const eye = base.offset(0.5, height + 1.62, 0.5);
        assert.ok(eye.distanceTo(MIDDLE) <= SURE_REACH);
        // not through the eave, and nothing against a planned cell
        assert.ok(!(base.x === 5 && base.z === 4 && base.y === FLOOR + 1));
        for (const p of pillarOf(column)) {
            for (const c of planned) assert.ok(Math.abs(c.x - p.x) + Math.abs(c.y - p.y) + Math.abs(c.z - p.z) > 1, `${p} touches ${c}`);
        }
        for (const c of planned) assert.ok(!(c.x === base.x && c.z === base.z && c.y >= base.y && c.y <= base.y + height + 1));
    }
    // from the ground; the eave itself is a place to stand as it is
    assert.equal(Math.min(...columns.filter(c => c.base.y === FLOOR + 1).map(c => c.height)), 2);
    assert.ok(columns[0].height <= 4);
});

test('without blocks, or with only spoken for ones, it says how many to carry', async () => {
    const { raise } = setup({});
    const result = await raise(MIDDLE, [HIGH]);
    assert.equal(result.ok, false);
    assert.match(result.sentence, /^Carry about \d dirt to stand on, to get within reach of \(4, 71, 4\)\.$/);
    const spoken = setup({ dirt: 4, cobblestone: 9 });
    const other = await spoken.raise(MIDDLE, [HIGH], { spare: { dirt: 4 } });
    assert.equal(other.ok, true, other.sentence);
    assert.equal(other.block, 'cobblestone');
});

test('a pillar goes up with each block on record before it is placed, and comes down from the top', async () => {
    const { bot, raise, nameAt, stock } = setup();
    const place = bot._genericPlace;
    bot._genericPlace = (reference, face) => {
        const cell = reference.position.plus(face);
        assert.ok(readRecord(NAME).some(r => r.x === cell.x && r.y === cell.y && r.z === cell.z), 'on record first');
        return place(reference, face);
    };
    const up = await raise(MIDDLE, [HIGH]);
    assert.equal(up.ok, true, up.sentence);
    assert.equal(up.blocks.length, up.base ? readRecord(NAME).length : -1);
    assert.match(up.sentence, /^I stand at \(.*\), within reach of \(4, 71, 4\), on \d dirt placed from \(.*\) up\. removeScaffold takes them down\.$/);
    assert.equal(bot.entity.position.y, FLOOR + 1 + up.blocks.length);

    const down = await takeDown(bot);
    assert.equal(down.ok, true, down.sentence);
    assert.equal(down.removed.length, up.blocks.length);
    assert.deepEqual(down.removed.map(r => r.y), up.blocks.map(r => r.y).reverse());
    assert.deepEqual(readRecord(NAME), []);
    assert.ok(up.blocks.every(r => nameAt(new Vec3(r.x, r.y, r.z)) === 'air'));
    assert.equal(stock.dirt, 64);
    assert.equal((await takeDown(bot)).sentence, 'There is no scaffold on record.');
});

test('after a crash the record file is enough to take it down', async () => {
    const first = setup();
    const up = await first.raise(MIDDLE, [HIGH]);
    assert.equal(up.ok, true, up.sentence);
    // a new process: nothing but the file, and the bot where it was
    const down = await takeDown({ ...first.bot }, { name: NAME });
    assert.equal(down.removed.length, up.blocks.length, down.sentence);
    assert.deepEqual(readRecord(NAME), []);
});

test('a recorded cell that someone else changed is struck off and not dug; grown grass is still ours', async () => {
    const { bot, raise, set, nameAt } = setup();
    const up = await raise(MIDDLE, [HIGH]);
    const [low, next] = up.blocks;
    set(low.x, low.y, low.z, 'oak_planks');
    set(next.x, next.y, next.z, 'grass_block');
    const down = await takeDown(bot);
    assert.equal(down.changed.length, 1);
    assert.match(down.sentence, /1 recorded block had been changed by someone else and is left alone\./);
    assert.equal(nameAt(new Vec3(low.x, low.y, low.z)), 'oak_planks');
    assert.equal(nameAt(new Vec3(next.x, next.y, next.z)), 'air');
    assert.deepEqual(readRecord(NAME), []);
});

test('a refusal of the guard is passed on as a sentence and leaves nothing on record', async () => {
    const { bot, raise } = setup();
    bot._genericPlace = () => Promise.reject(new Error('Refused: it is inside a protected zone.'));
    const result = await raise(MIDDLE, [HIGH]);
    assert.equal(result.ok, false);
    assert.equal(result.sentence, 'Could not get within reach of (4, 71, 4): Refused: it is inside a protected zone.');
    assert.deepEqual(readRecord(NAME), []);
});

test('a refused dig is said, and the block stays on record', async () => {
    const { bot, raise } = setup();
    const up = await raise(MIDDLE, [HIGH]);
    bot.dig = () => Promise.reject(new Error('Refused: it is inside a protected zone.'));
    const down = await takeDown(bot);
    assert.equal(down.ok, false);
    assert.match(down.sentence, /^Still standing: dirt at \(.*\) \(Refused: it is inside a protected zone\)/);
    assert.equal(readRecord(NAME).length, up.blocks.length);
});

test('an interrupt stops the climb and the taking down, and both say what stands', async () => {
    const { bot, raise } = setup();
    const place = bot._genericPlace;
    bot._genericPlace = async (...args) => {
        await place(...args);
        bot.interrupt_code = true;
    };
    const up = await raise(MIDDLE, [HIGH]);
    assert.equal(up.ok, false);
    assert.match(up.sentence, /^I was stopped on the way up to \(4, 71, 4\)\. 1 scaffold block from .* still stand/);
    const down = await takeDown(bot);
    assert.equal(down.ok, false);
    assert.match(down.sentence, /^Still standing: dirt at \(.*\) \(I was stopped\)\.$/);
    assert.equal(readRecord(NAME).length, 1);
});
