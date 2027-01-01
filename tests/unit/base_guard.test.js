// The block guard on a stand-in bot: what is refused, what reaches the bot's own functions, and what the
// pathfinder is told. tests/agent/guard.tests.js does the same against a real world.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { createRequire } from 'module';
import { Vec3 } from 'vec3';
import { makeSandbox } from '../../src/agent/library/sandbox.js';
import { makeCompartment, lockdown } from '../../src/agent/library/lockdown.js';
import { guardMovements, installGuard, keptByZone } from '../../src/fork/base/guard.js';

const require = createRequire(import.meta.url);
const registry = require('minecraft-data')('1.21.1');

// protected: x 0..10, y 60..70, z 0..10
const home = { name: 'home', kind: 'protected', dimension: 'overworld', box: [[0, 60, 0], [10, 70, 10]] };
const field = { name: 'field', kind: 'farm', crop: 'wheat', dimension: 'overworld', box: [[2, 63, 2], [4, 64, 4]] };

const FULL = [[0, 0, 0, 1, 1, 1]];
const SOFT = /air$|water|lava|grass$|torch|wheat|carrots|snow$/;

const FUNCTIONS = ['dig', 'placeBlock', '_placeBlockWithOptions', '_genericPlace', 'placeEntity', '_placeEntityWithOptions',
    'activateBlock', 'activateItem', 'consume'];

/** A bot whose world is a map of blocks, air wherever nothing is set, and which notes what reaches its functions. */
function makeBot(zones = [home], { injected = true } = {}) {
    const bot = new EventEmitter();
    const blocks = new Map();
    bot.calls = [];
    bot.registry = registry;
    bot.game = { dimension: 'overworld' };
    bot.entity = { position: new Vec3(-2.5, 64, 5.5), yaw: 0, pitch: 0 };
    bot.inventory = { slots: [] };
    bot.heldItem = null;
    bot.sneaking = false;
    bot.getControlState = () => bot.sneaking;
    bot.set = (x, y, z, name, properties = {}, metadata = 0) => blocks.set(`${x},${y},${z}`, { name, properties, metadata });
    bot.blockAt = (point) => {
        const p = point.floored();
        const { name, properties, metadata } = blocks.get(`${p.x},${p.y},${p.z}`) ?? { name: 'air', properties: {}, metadata: 0 };
        const soft = SOFT.test(name);
        return { name, metadata, position: p, boundingBox: soft ? 'empty' : 'block', shapes: soft ? [] : FULL, getProperties: () => properties };
    };
    bot.block = (x, y, z) => bot.blockAt(new Vec3(x, y, z));
    bot.inject = () => {
        for (const name of FUNCTIONS) {
            const note = function (...args) { bot.calls.push({ name, args, self: this }); return `${name} done`; };
            bot[name] = name === 'activateItem' ? note : function (...args) { return Promise.resolve(note.apply(this, args)); };
        }
    };
    if (injected) bot.inject();
    installGuard(bot, () => zones);
    return bot;
}

const held = (bot, name) => { bot.heldItem = name ? { name } : null; };
// inside the farm, what it allows is said as well
const REFUSED = /^Error: Refused: \(-?\d+, -?\d+, -?\d+\) is inside the protected zone "home"(; the farm zone "field" allows [a-z ]+, not [a-z_]+)?\. Ask the owner to unmark it if this is wanted\.$/;
const REFUSED_IN_LOT = /the lumber zone "lot" allows planting saplings, not bone_meal\. /;
const reached = (bot) => bot.calls.map(call => call.name);

test('a dig inside a protected zone is refused and never reaches the bot, one just outside does', async () => {
    const bot = makeBot();
    bot.set(10, 64, 5, 'stone');
    bot.set(11, 64, 5, 'stone');
    await assert.rejects(bot.dig(bot.block(10, 64, 5)), REFUSED);
    assert.deepEqual(reached(bot), []);
    const outside = bot.block(11, 64, 5);
    assert.equal(await bot.dig(outside, true, 'raycast'), 'dig done');
    assert.deepEqual(bot.calls[0].args, [outside, true, 'raycast']);
    assert.equal(bot.calls[0].self, bot);
});

test('the original gets the this it was called with', async () => {
    const bot = makeBot();
    const other = {};
    await bot.dig.call(other, bot.block(20, 64, 5));
    assert.equal(bot.calls[0].self, other);
});

test('a refusal nobody waits for does not end the process', async () => {
    const bot = makeBot();
    bot.dig(bot.block(5, 64, 5));
    // an unhandled rejection would fail this test
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(reached(bot), []);
});

test('the zones are read at every call', async () => {
    const zones = [];
    const bot = makeBot(zones);
    await bot.dig(bot.block(5, 64, 5));
    zones.push(home);
    await assert.rejects(bot.dig(bot.block(5, 64, 5)), REFUSED);
    zones.length = 0;
    await bot.dig(bot.block(5, 64, 5));
    assert.equal(bot.calls.length, 2);
});

test('a second install does not wrap again, it changes where the zones come from', async () => {
    const bot = makeBot([]);
    const wrapped = FUNCTIONS.map(name => bot[name]);
    let asked = 0;
    installGuard(bot, () => { asked++; return [home]; });
    assert.deepEqual(FUNCTIONS.map(name => bot[name]), wrapped);
    await assert.rejects(bot.dig(bot.block(5, 64, 5)), REFUSED);
    assert.equal(asked, 1);
});

test('installed before mineflayer has added its functions, they are wrapped when it has', async () => {
    const bot = makeBot([home], { injected: false });
    // mineflayer's own listener is added first, when the bot is made
    bot.prependListener('inject_allowed', () => bot.inject());
    bot.emit('inject_allowed');
    await assert.rejects(bot.dig(bot.block(5, 64, 5)), REFUSED);
    held(bot, 'water_bucket');
    bot.entity.position = new Vec3(5.5, 65, 5.5);
    bot.entity.pitch = -Math.PI / 2;
    bot.set(5, 64, 5, 'stone');
    assert.throws(() => bot.activateItem(), REFUSED);
    assert.deepEqual(reached(bot), []);
});

test('a placement is judged where the new block appears, not at the block clicked', async () => {
    const bot = makeBot();
    held(bot, 'cobblestone');
    bot.set(11, 64, 5, 'stone');
    bot.set(10, 64, 5, 'stone');
    const west = new Vec3(-1, 0, 0), east = new Vec3(1, 0, 0);
    // against a block outside, into the zone
    await assert.rejects(bot.placeBlock(bot.block(11, 64, 5), west), REFUSED);
    // against a block of the zone, out of it
    assert.equal(await bot.placeBlock(bot.block(10, 64, 5), east), 'placeBlock done');
    // above the top of the zone
    bot.set(5, 70, 5, 'stone');
    await bot.placeBlock(bot.block(5, 70, 5), new Vec3(0, 1, 0));
    await assert.rejects(bot.placeBlock(bot.block(5, 70, 5), new Vec3(0, -1, 0)), REFUSED);
    assert.deepEqual(reached(bot), ['placeBlock', 'placeBlock']);
});

test('every way of placing is guarded', async () => {
    const bot = makeBot();
    held(bot, 'cobblestone');
    bot.set(11, 64, 5, 'stone');
    for (const name of ['placeBlock', '_placeBlockWithOptions', '_genericPlace', 'placeEntity', '_placeEntityWithOptions'])
        await assert.rejects(bot[name](bot.block(11, 64, 5), new Vec3(-1, 0, 0), {}), REFUSED, name);
    assert.deepEqual(reached(bot), []);
});

test('a face vector of any size is judged as the side the server is sent', async () => {
    const bot = makeBot();
    held(bot, 'cobblestone');
    bot.set(11, 64, 5, 'stone');
    await assert.rejects(bot.placeBlock(bot.block(11, 64, 5), new Vec3(-100, 0, 0)), REFUSED);
    bot.set(5, 71, 5, 'stone');
    await assert.rejects(bot.placeBlock(bot.block(5, 71, 5), new Vec3(0, -100, 0)), REFUSED);
});

test('a block put into grass or onto its own kind goes where the clicked block is', async () => {
    const bot = makeBot();
    held(bot, 'cobblestone');
    bot.set(10, 64, 5, 'short_grass');
    await assert.rejects(bot.placeBlock(bot.block(10, 64, 5), new Vec3(1, 0, 0)), REFUSED);
    held(bot, 'stone_slab');
    bot.set(10, 66, 5, 'stone_slab');
    await assert.rejects(bot.placeBlock(bot.block(10, 66, 5), new Vec3(1, 0, 0)), REFUSED);
});

test('a door, a bed or falling sand put outside may not reach in', async () => {
    const bot = makeBot();
    // the upper half of a door set below the zone
    held(bot, 'oak_door');
    bot.set(5, 58, 5, 'stone');
    await assert.rejects(bot.placeBlock(bot.block(5, 58, 5), new Vec3(0, 1, 0)), REFUSED);
    // the head of a bed beside it
    held(bot, 'red_bed');
    bot.set(11, 63, 5, 'stone');
    await assert.rejects(bot.placeBlock(bot.block(11, 63, 5), new Vec3(0, 1, 0)), REFUSED);
    // sand over air that reaches down into the zone, and over a roof just above it
    held(bot, 'sand');
    bot.set(6, 75, 5, 'stone');
    await assert.rejects(bot.placeBlock(bot.block(6, 75, 5), new Vec3(1, 0, 0)), REFUSED);
    bot.set(7, 74, 5, 'stone');
    await bot.placeBlock(bot.block(6, 75, 5), new Vec3(1, 0, 0));
    assert.deepEqual(reached(bot), ['placeBlock']);
});

test('digging one half of a door or bed that reaches into the zone is refused', async () => {
    const bot = makeBot();
    bot.set(5, 59, 5, 'oak_door', { half: 'lower' });
    bot.set(5, 60, 5, 'oak_door', { half: 'upper' });
    await assert.rejects(bot.dig(bot.block(5, 59, 5)), REFUSED);
    bot.set(11, 64, 5, 'red_bed', { part: 'foot', facing: 'west' });
    bot.set(10, 64, 5, 'red_bed', { part: 'head', facing: 'west' });
    await assert.rejects(bot.dig(bot.block(11, 64, 5)), REFUSED);
    assert.deepEqual(reached(bot), []);
});

test('a block object that lies about its name does not pass for a crop', async () => {
    const bot = makeBot([home, field]);
    bot.set(3, 64, 3, 'stone');
    await assert.rejects(bot.dig({ name: 'wheat', position: new Vec3(3, 64, 3) }), REFUSED);
});

test('a position that is not a whole block is refused while anything is protected', async () => {
    const bot = makeBot();
    await assert.rejects(bot.dig({ position: new Vec3(-0.5, 64, 5) }), /not a whole block position/);
    assert.deepEqual(reached(bot), []);
});

test('in a farm inside the zone a crop is dug and sown and soil tilled, the block beside is not', async () => {
    const bot = makeBot([home, field]);
    bot.set(3, 63, 3, 'farmland');
    bot.set(3, 64, 3, 'wheat');
    bot.set(4, 63, 3, 'dirt');
    bot.set(5, 64, 3, 'wheat');
    await bot.dig(bot.block(3, 64, 3));
    await assert.rejects(bot.dig(bot.block(3, 63, 3)), /; the farm zone "field" allows digging wheat, not farmland\. /);
    await assert.rejects(bot.dig(bot.block(5, 64, 3)), REFUSED);
    held(bot, 'iron_hoe');
    await bot.activateBlock(bot.block(4, 63, 3));
    held(bot, 'wheat_seeds');
    await bot.activateBlock(bot.block(3, 63, 3));
    await bot.placeBlock(bot.block(3, 63, 3), new Vec3(0, 1, 0));
    held(bot, 'bone_meal');
    await bot.activateBlock(bot.block(3, 64, 3));
    held(bot, 'carrot');
    await assert.rejects(bot.activateBlock(bot.block(3, 63, 3)), REFUSED);
    held(bot, 'iron_shovel');
    await assert.rejects(bot.activateBlock(bot.block(4, 63, 3)), REFUSED);
    assert.deepEqual(reached(bot), ['dig', 'activateBlock', 'activateBlock', 'placeBlock', 'activateBlock']);
});

test('using a block is not changing it', async () => {
    const bot = makeBot();
    for (const [x, name] of [[1, 'chest'], [2, 'oak_door'], [3, 'crafting_table'], [4, 'lever'], [5, 'red_bed'], [6, 'furnace']]) {
        bot.set(x, 64, 5, name);
        for (const item of [null, 'cobblestone', 'iron_axe', 'water_bucket']) {
            held(bot, item);
            await bot.activateBlock(bot.block(x, 64, 5));
        }
    }
    // an item that changes nothing, and no item at all, on any block
    bot.set(7, 64, 5, 'stone');
    for (const item of [null, 'iron_pickaxe', 'bread', 'wheat', 'stick', 'milk_bucket']) {
        held(bot, item);
        await bot.activateBlock(bot.block(7, 64, 5));
    }
    assert.equal(bot.calls.length, 30);
});

test('a right click that would change or add a block is refused', async () => {
    const bot = makeBot();
    bot.set(7, 64, 5, 'grass_block');
    for (const item of ['cobblestone', 'iron_hoe', 'iron_shovel', 'iron_axe', 'shears', 'flint_and_steel', 'bone_meal',
        'water_bucket', 'wheat_seeds', 'redstone', 'armor_stand', 'oak_boat', 'red_dye']) {
        held(bot, item);
        await assert.rejects(bot.activateBlock(bot.block(7, 64, 5)), REFUSED, item);
    }
    // an iron door does not open to a hand, so the block goes beside it
    bot.set(5, 64, 5, 'iron_door');
    held(bot, 'cobblestone');
    await assert.rejects(bot.activateBlock(bot.block(5, 64, 5)), REFUSED);
    // sneaking, a door is not opened but built against
    bot.set(6, 64, 5, 'oak_door');
    bot.sneaking = true;
    await assert.rejects(bot.activateBlock(bot.block(6, 64, 5)), REFUSED);
    assert.deepEqual(reached(bot), []);
    // from outside, pointing in
    bot.sneaking = false;
    bot.set(11, 64, 5, 'stone');
    await assert.rejects(bot.activateBlock(bot.block(11, 64, 5), new Vec3(-1, 0, 0)), REFUSED);
    await bot.activateBlock(bot.block(11, 64, 5), new Vec3(1, 0, 0));
});

test('a bucket is judged along the line of sight, also when consume would pour it', async () => {
    const bot = makeBot();
    // looking east, into the zone, at a wall just inside it
    bot.entity.position = new Vec3(-2.5, 64, 5.5);
    bot.entity.yaw = -Math.PI / 2;
    bot.set(0, 65, 5, 'stone');
    held(bot, 'water_bucket');
    assert.throws(() => bot.activateItem(), REFUSED);
    await assert.rejects(bot.consume(), REFUSED);
    bot.inventory.slots[45] = { name: 'lava_bucket' };
    assert.throws(() => bot.activateItem(true), REFUSED);
    // looking west, away from it
    bot.entity.yaw = Math.PI / 2;
    bot.set(-5, 65, 5, 'stone');
    bot.activateItem();
    // what is no bucket is used as ever, whatever it points at
    bot.entity.yaw = -Math.PI / 2;
    for (const item of ['bread', 'shield', 'bow', 'milk_bucket']) {
        held(bot, item);
        bot.activateItem();
    }
    assert.deepEqual(reached(bot), Array(5).fill('activateItem'));
});

test('an empty bucket may not take water from a protected zone', () => {
    const bot = makeBot();
    bot.entity.position = new Vec3(5.5, 65, 5.5);
    bot.entity.pitch = -Math.PI / 2;
    bot.set(5, 64, 5, 'water');
    held(bot, 'bucket');
    assert.throws(() => bot.activateItem(), REFUSED);
    bot.entity.position = new Vec3(20.5, 65, 5.5);
    bot.set(20, 64, 5, 'water');
    bot.activateItem();
    assert.deepEqual(reached(bot), ['activateItem']);
});

test('generated code, through the sandbox, reaches only the guarded functions', async () => {
    const bot = makeBot();
    bot.version = '1.21.1';
    bot.output = '';
    lockdown();
    const sandbox = makeSandbox(bot);
    const run = makeCompartment({ ...sandbox.endowments, bot: sandbox.bot }).evaluate(
        '(async () => { const dig = bot.dig; await dig.call({}, bot.blockAt(new Vec3(5, 64, 5))); })');
    await assert.rejects(run(), /protected zone "home"/);
    assert.deepEqual(reached(bot), []);
});

// ---- the pathfinder ----

test('in a mine zone stone is dug and a torch put up, planks, water and a bucket are not', async () => {
    const bot = makeBot([home, { ...field, name: 'pit', kind: 'mine', crop: undefined }]);
    bot.set(3, 63, 3, 'stone');
    bot.set(3, 64, 3, 'oak_planks');
    bot.set(4, 64, 3, 'water');
    await bot.dig(bot.block(3, 63, 3));
    await assert.rejects(bot.dig(bot.block(3, 64, 3)),
        /the mine zone "pit" allows digging natural stone, dirt and ore, not oak_planks\. /);
    held(bot, 'torch');
    await bot.placeBlock(bot.block(2, 63, 2), new Vec3(0, 1, 0));
    // pouring onto the ground beside, and scooping the water up
    bot.set(4, 63, 2, 'stone');
    held(bot, 'water_bucket');
    bot.entity.position = new Vec3(4.5, 64, 2.5);
    bot.entity.pitch = -Math.PI / 2;
    assert.throws(() => bot.activateItem(), /not water_bucket/);
    held(bot, 'bucket');
    bot.entity.position = new Vec3(4.5, 65, 3.5);
    assert.throws(() => bot.activateItem(), /allows digging natural stone, dirt and ore, not water\. /);
    assert.deepEqual(reached(bot), ['dig', 'placeBlock']);
});

test('in a lumber zone a sapling is planted and bone-mealed and a log cut, a placed hedge and an axe are refused', async () => {
    // tall enough for the sapling to grow in
    const bot = makeBot([home, { ...field, name: 'lot', kind: 'lumber', crop: undefined, box: [[2, 63, 2], [4, 66, 4]] }]);
    bot.set(3, 63, 3, 'dirt');
    bot.set(3, 64, 3, 'oak_sapling');
    bot.set(4, 63, 3, 'oak_log');
    bot.set(4, 64, 3, 'oak_leaves', { persistent: true });
    bot.set(2, 64, 3, 'oak_leaves', { persistent: false });
    held(bot, 'oak_sapling');
    await bot.activateBlock(bot.block(3, 63, 3));
    held(bot, 'bone_meal');
    await bot.activateBlock(bot.block(3, 64, 3));
    await assert.rejects(bot.activateBlock(bot.block(3, 63, 3)), REFUSED_IN_LOT);
    held(bot, 'iron_axe');
    await assert.rejects(bot.activateBlock(bot.block(4, 63, 3)), /not iron_axe/);
    await bot.dig(bot.block(4, 63, 3));
    await bot.dig(bot.block(2, 64, 3));
    await assert.rejects(bot.dig(bot.block(4, 64, 3)), /not oak_leaves that a player placed\. /);
    assert.deepEqual(reached(bot), ['activateBlock', 'activateBlock', 'dig', 'dig']);
});

test('in a mine zone a block with water or lava above or beside it is left, until the liquid is walled off', async () => {
    const bot = makeBot([home, { ...field, name: 'pit', kind: 'mine', crop: undefined }]);
    bot.set(3, 63, 3, 'iron_ore');
    for (const [x, y, z, name, properties] of [[3, 64, 3, 'lava'], [4, 63, 3, 'water'], [3, 63, 2, 'kelp'],
        [2, 63, 3, 'stone_stairs', { waterlogged: true }]]) {
        bot.set(x, y, z, name, properties);
        await assert.rejects(bot.dig(bot.block(3, 63, 3)), /not iron_ore with water or lava against it\. /, name);
        assert.ok(keptByZone(bot, new Vec3(3, 63, 3)), name);
        bot.set(x, y, z, 'dirt');
    }
    // water under it stays where it is
    bot.set(3, 62, 3, 'water');
    await bot.dig(bot.block(3, 63, 3));
    assert.deepEqual(reached(bot), ['dig']);
});

const lot = { ...field, name: 'lot', kind: 'lumber', crop: undefined, box: [[2, 63, 2], [4, 66, 4]] };
const pit = { ...field, name: 'pit', kind: 'mine', crop: undefined };

test('a guest\'s errand, or an action a guest\'s words may have asked for, uses no work area but a farm', async () => {
    for (const options of [{ mayTunnel: () => false }, { mayUseWorkAreas: () => false }]) {
        const bot = makeBot([home, lot, pit, field]);
        installGuard(bot, () => [home, lot, pit, { ...field, box: [[6, 63, 6], [8, 64, 8]] }], options);
        bot.set(3, 63, 3, 'stone');
        bot.set(3, 65, 3, 'oak_log');
        bot.set(7, 64, 7, 'wheat');
        const why = JSON.stringify(Object.keys(options));
        await assert.rejects(bot.dig(bot.block(3, 63, 3)), REFUSED, why);
        await assert.rejects(bot.dig(bot.block(3, 65, 3)), REFUSED, why);
        assert.ok(keptByZone(bot, new Vec3(3, 63, 3)), why);
        held(bot, 'torch');
        await assert.rejects(bot.placeBlock(bot.block(3, 63, 3), new Vec3(0, 1, 0)), REFUSED, why);
        await bot.dig(bot.block(7, 64, 7));
        assert.deepEqual(reached(bot), ['dig'], why);
    }
});

test('water or lava that sand or gravel would let down counts, and so does what can\'t be seen', async () => {
    const bot = makeBot([home, { ...pit, box: [[2, 60, 2], [4, 70, 4]] }]);
    const ore = bot.block.bind(bot, 3, 62, 3);
    bot.set(3, 62, 3, 'iron_ore');
    bot.set(3, 63, 3, 'gravel');
    bot.set(3, 64, 3, 'sand');
    for (const [x, y, z, liquid] of [[3, 65, 3, 'water'], [4, 63, 3, 'water'], [3, 64, 2, 'lava']]) {
        bot.set(x, y, z, liquid);
        await assert.rejects(bot.dig(ore()), /not iron_ore with water or lava against it\. /, `${x}, ${y}, ${z}`);
        bot.set(x, y, z, 'air');
    }
    // beside what stays put it is no matter
    bot.set(3, 65, 3, 'stone');
    bot.set(3, 66, 3, 'water');
    await bot.dig(ore());
    const seen = bot.blockAt.bind(bot);
    bot.blockAt = (point) => point.y === 64 ? null : seen(point);
    await assert.rejects(bot.dig(ore()), /with water or lava against it/);
    assert.deepEqual(reached(bot), ['dig']);
});

test('in a lumber zone water beside a trunk is fine, lava and a waterlogged root are not', async () => {
    const bot = makeBot([home, lot]);
    bot.set(3, 64, 3, 'oak_log');
    bot.set(4, 64, 3, 'water');
    await bot.dig(bot.block(3, 64, 3));
    bot.set(4, 64, 3, 'lava');
    await assert.rejects(bot.dig(bot.block(3, 64, 3)), /not oak_log that would let water or lava out\. /);
    bot.set(4, 64, 3, 'air');
    bot.set(3, 64, 3, 'mangrove_roots', { waterlogged: true });
    await assert.rejects(bot.dig(bot.block(3, 64, 3)), /not mangrove_roots that would let water or lava out\. /);
    assert.deepEqual(reached(bot), ['dig']);
});

test('bone meal on a sapling just under protected ground is refused: the tree would grow into it', async () => {
    const bot = makeBot([{ ...home, box: [[0, 60, 0], [10, 70, 10]] }]);
    held(bot, 'bone_meal');
    bot.set(3, 59, 3, 'oak_sapling');
    for (const face of [undefined, new Vec3(1, 0, 0), new Vec3(0, -1, 0)])
        await assert.rejects(bot.activateBlock(bot.block(3, 59, 3), face), REFUSED);
    bot.set(3, 40, 3, 'oak_sapling');
    await bot.activateBlock(bot.block(3, 40, 3));
    assert.deepEqual(reached(bot), ['activateBlock']);
});

class Movements {
    constructor(bot, neighbors = []) {
        this.bot = bot;
        this.neighbors = neighbors;
    }
    exclusionBreak() { return 0; }
    getNeighbors() { return this.neighbors; }
}
guardMovements(Movements);
guardMovements(Movements);

const move = (extra) => ({ x: 20, y: 64, z: 5, toBreak: [], toPlace: [], ...extra });

test('no step of a path digs through a block that holds things, zone or not', () => {
    const bot = makeBot([home]);
    const names = ['barrel', 'trapped_chest', 'oxidized_copper_chest', 'red_shulker_box', 'hopper', 'blast_furnace'];
    names.forEach((name, i) => bot.set(30 + i, 64, 5, name));
    bot.set(40, 64, 5, 'stone');
    const through = names.map((_, i) => move({ toBreak: [new Vec3(30 + i, 64, 5)] }));
    const stone = move({ toBreak: [new Vec3(40, 64, 5)] });
    const movements = new Movements(bot);
    movements.neighbors = [...through, stone];
    assert.deepEqual(movements.getNeighbors({}), [stone]);
});

test('no step of a path digs or places in a protected zone', () => {
    const bot = makeBot([home, field]);
    bot.set(3, 64, 3, 'wheat');
    const allowed = [
        move({}),
        move({ toBreak: [new Vec3(11, 64, 5)] }),
        move({ toPlace: [{ x: 10, y: 64, z: 5, dx: 1, dy: 0, dz: 0 }] }),
        // opening a door of the zone
        move({ toPlace: [{ x: 5, y: 64, z: 5, dx: 0, dy: 0, dz: 0, useOne: true }] }),
        // landing on farmland outside it
        move({ x: 20, y: 64, z: 5, trampling: true }),
    ];
    const refused = [
        move({ toBreak: [new Vec3(11, 64, 5), new Vec3(10, 64, 5)] }),
        // the farm is no exception for a walk
        move({ toBreak: [new Vec3(3, 64, 3)] }),
        move({ toPlace: [{ x: 11, y: 64, z: 5, dx: -1, dy: 0, dz: 0 }] }),
        move({ toPlace: [{ x: 5, y: 59, z: 5, dx: 0, dy: 1, dz: 0, jump: true }] }),
        move({ x: 3, y: 64, z: 3, trampling: true }),
    ];
    assert.deepEqual(new Movements(bot, [...allowed, ...refused]).getNeighbors({}), allowed);
});

test('on an errand that may only walk, no step digs or places anywhere', () => {
    const bot = makeBot([home]);
    let may_tunnel = false;
    installGuard(bot, () => [home], { mayTunnel: () => may_tunnel });
    const walking = [
        move({}),
        move({ toPlace: [{ x: 50, y: 64, z: 50, dx: 0, dy: 0, dz: 0, useOne: true }] }), // a door
    ];
    const tunnelling = [
        move({ toBreak: [new Vec3(50, 64, 50)] }),
        move({ toPlace: [{ x: 50, y: 64, z: 50, dx: 1, dy: 0, dz: 0 }] }),
    ];
    assert.deepEqual(new Movements(bot, [...walking, ...tunnelling]).getNeighbors({}), walking);
    may_tunnel = true; // asked at every search, so the next one digs again
    assert.deepEqual(new Movements(bot, [...walking, ...tunnelling]).getNeighbors({}), [...walking, ...tunnelling]);
    // and with nothing protected at all
    may_tunnel = false;
    installGuard(bot, () => [], { mayTunnel: () => may_tunnel });
    assert.deepEqual(new Movements(bot, [...walking, ...tunnelling]).getNeighbors({}), walking);
    // installed again without the option, it is gone
    installGuard(bot, () => []);
    assert.deepEqual(new Movements(bot, tunnelling).getNeighbors({}), tunnelling);
});

test('a mine zone makes its stone safe to break, and no step of a path digs there all the same', () => {
    const bot = makeBot([home, { ...field, name: 'pit', kind: 'mine', crop: undefined }]);
    bot.set(3, 64, 3, 'iron_ore');
    const movements = new Movements(bot, [move({ x: 3, z: 3, toBreak: [new Vec3(3, 64, 3)] })]);
    assert.equal(movements.exclusionBreak(bot.block(3, 64, 3)), 0);
    assert.deepEqual(movements.getNeighbors({}), []);
});

test('a block of a protected zone is not safe to break, a farm\'s crop is', () => {
    const bot = makeBot([home, field]);
    bot.set(3, 64, 3, 'wheat');
    const movements = new Movements(bot);
    assert.equal(movements.exclusionBreak(bot.block(5, 64, 5)), 100);
    assert.equal(movements.exclusionBreak(bot.block(3, 64, 3)), 0);
    assert.equal(movements.exclusionBreak(bot.block(20, 64, 5)), 0);
    assert.equal(keptByZone(bot, new Vec3(5, 64, 5)), true);
    assert.equal(keptByZone(bot, new Vec3(20, 64, 5)), false);
});

test('a bot without a guard is not touched', () => {
    const bot = { blockAt: () => assert.fail('asked') };
    const moves = [move({ toBreak: [new Vec3(5, 64, 5)] })];
    assert.deepEqual(new Movements(bot, moves).getNeighbors({}), moves);
    assert.equal(new Movements(bot).exclusionBreak({ position: new Vec3(5, 64, 5) }), 0);
    assert.equal(keptByZone(bot, new Vec3(5, 64, 5)), false);
});

test('installing guards the real pathfinder\'s Movements', () => {
    const { Movements: Real } = require('mineflayer-pathfinder');
    const bot = makeBot();
    bot.pathfinder = {};
    const real = new Real(bot);
    assert.equal(real.exclusionBreak(bot.block(5, 64, 5)), 100);
    assert.equal(real.exclusionBreak(bot.block(20, 64, 5)), 0);
});
