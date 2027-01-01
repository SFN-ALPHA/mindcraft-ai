import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    blockAt, captureTemplate, compareTemplate, describeComparison, describeTemplate, formatEntry, materialsFor,
    nonAirBlocks, parseEntry, validateTemplate,
} from '../../src/jarvis/templates/template.js';
import { scanBlocks } from '../../src/agent/library/world.js';

// a world described by a function from coordinates to a block name, [name, properties], or null for unloaded
function reader(world) {
    return (x, y, z) => {
        const block = world(x, y, z);
        if (block === null) return null;
        const [name, properties] = typeof block === 'string' ? [block, {}] : block;
        return { name, properties };
    };
}

// a world of the listed blocks, the rest is air
const only = (blocks) => (x, y, z) => blocks[`${x},${y},${z}`] ?? 'air';
const corner = (x, y, z) => ({ x, y, z });
const capture = (world, a, b, options = {}) => captureTemplate(reader(world), corner(...a), corner(...b), { name: 'test', dimension: 'overworld', ...options });

// a template with one block per position, given as palette entries in one row
const row = (...entries) => ({
    format: 1, name: 'row', size: { x: entries.length, y: 1, z: 1 }, palette: entries,
    blocks: entries.map((entry, i) => [1, i]),
    captured: { at: '2026-01-01T00:00:00.000Z', origin: { x: 0, y: 0, z: 0 }, dimension: 'overworld' }, notes: '',
});

test('capture orders blocks by y, then z, then x, and trims to what is not air', () => {
    const world = only({ '10,64,20': 'stone', '11,64,20': 'dirt', '10,64,21': 'gold_block', '10,65,20': 'glass' });
    const template = capture(world, [15, 70, 25], [5, 60, 15], { now: new Date(0), by: 'Steve' });
    assert.deepEqual(template.size, { x: 2, y: 2, z: 2 });
    assert.deepEqual(template.captured, { at: '1970-01-01T00:00:00.000Z', origin: { x: 10, y: 64, z: 20 }, dimension: 'overworld', by: 'Steve' });
    assert.deepEqual(template.palette, ['stone', 'dirt', 'gold_block', 'air', 'glass']);
    assert.deepEqual(template.blocks, [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [3, 3]]);
    assert.equal(template.signs, undefined);
    assert.deepEqual([...nonAirBlocks(template)].map(b => [b.x, b.y, b.z, b.name]),
        [[0, 0, 0, 'stone'], [1, 0, 0, 'dirt'], [0, 0, 1, 'gold_block'], [0, 1, 0, 'glass']]);
});

test('capture without trim keeps the box, and drops the dimension prefix', () => {
    const template = capture(only({ '1,0,0': 'stone' }), [0, 0, 0], [2, 0, 0], { trim: false, dimension: 'minecraft:the_nether' });
    assert.deepEqual(template.size, { x: 3, y: 1, z: 1 });
    assert.deepEqual(template.blocks, [[1, 0], [1, 1], [1, 0]]);
    assert.equal(template.captured.dimension, 'the_nether');
});

test('capture keeps every property in sorted order, and reads cave_air as air', () => {
    const stairs = ['oak_stairs', { waterlogged: false, shape: 'straight', half: 'bottom', facing: 'north' }];
    const template = capture((x) => [stairs, 'cave_air', 'void_air', stairs][x], [0, 0, 0], [3, 0, 0]);
    assert.deepEqual(template.palette, ['oak_stairs[facing=north,half=bottom,shape=straight,waterlogged=false]', 'air']);
    assert.deepEqual(template.blocks, [[1, 0], [2, 1], [1, 0]]);
    assert.equal(formatEntry('stone', {}), 'stone');
});

test('capture keeps sign text where there is any', () => {
    const read = (x) => ({ name: 'oak_sign', properties: {}, sign: x === 1 ? { front: 'Wheat', back: '' } : { front: '', back: '' } });
    const template = captureTemplate(read, corner(0, 0, 0), corner(1, 0, 0), { name: 'signs' });
    assert.deepEqual(template.signs, [{ x: 1, y: 0, z: 0, front: 'Wheat', back: '' }]);
    assert.deepEqual(validateTemplate(template), []);
});

test('capture refuses boxes that are too large, not loaded or empty', () => {
    assert.match(capture(() => 'stone', [0, 0, 0], [99, 99, 99]).error, /too large to capture \(1000000 blocks/);
    assert.match(capture((x) => x < 2 ? 'stone' : null, [0, 0, 0], [4, 0, 0]).error, /^3 of the 5 positions are not loaded.*Go closer/);
    assert.match(capture(() => 'air', [0, 0, 0], [2, 2, 2]).error, /nothing but air/);
});

test('a template read back from JSON has the same block at every position', () => {
    const kinds = ['air', 'stone', ['oak_log', { axis: 'x' }], ['oak_door', { half: 'upper', open: false }], ['water', { level: 3 }]];
    const world = (x, y, z) => x === 0 && y === 0 && z === 0 ? 'stone' : x === 3 && y === 2 && z === 4 ? 'dirt' : kinds[(x * 7 + y * 3 + z) % kinds.length];
    const template = JSON.parse(JSON.stringify(capture(world, [0, 0, 0], [3, 2, 4])));
    assert.deepEqual(validateTemplate(template), []);
    assert.deepEqual(template.size, { x: 4, y: 3, z: 5 });
    const read = reader(world);
    for (let y = 0; y < 3; y++) {
        for (let z = 0; z < 5; z++) {
            for (let x = 0; x < 4; x++) {
                const source = read(x, y, z);
                assert.deepEqual(blockAt(template, x, y, z), { name: source.name, properties: { ...source.properties } });
            }
        }
    }
    assert.equal(blockAt(template, 4, 0, 0), null);
});

test('validate finds each kind of damage', () => {
    const good = row('stone', 'dirt');
    assert.deepEqual(validateTemplate(good), []);
    const damaged = [
        [{ format: 2 }, /format/],
        [{ name: '' }, /no name/],
        [{ size: { x: 0, y: 1, z: 1 } }, /positive whole numbers/],
        [{ size: { x: 1.5, y: 1, z: 1 } }, /positive whole numbers/],
        [{ size: { x: 1000, y: 1000, z: 1000 } }, /over 100000/],
        [{ size: { x: 3, y: 1, z: 1 } }, /add up to 2 blocks, the size holds 3/],
        [{ blocks: [[5, 0]] }, /add up to 5/],
        [{ blocks: [[1, 0], [1, 2]] }, /outside the palette/],
        [{ blocks: [[0, 0], [2, 1]] }, /not a \[count, palette index\] pair/],
        [{ blocks: 'stone' }, /blocks are missing/],
        [{ palette: ['stone', 'Dirt [x]'] }, /is not a block/],
        [{ palette: [] }, /palette is missing/],
        [{ captured: undefined }, /capture information/],
        [{ signs: [{ x: 9, y: 0, z: 0, front: 'a', back: '' }] }, /signs/],
        [{ notes: 4 }, /notes/],
    ];
    for (const [change, expected] of damaged)
        assert.match(validateTemplate({ ...good, ...change }).join('; '), expected, JSON.stringify(change));
    for (const nothing of [null, 4, 'x', []]) assert.equal(validateTemplate(nothing).length, 1);
    assert.equal(parseEntry('stone['), null);
});

test('materials count one item for doors, beds and wall blocks, and two for double slabs', () => {
    const template = row(
        'oak_door[half=lower]', 'oak_door[half=upper]', 'tall_grass[half=upper]', 'red_bed[part=foot]', 'red_bed[part=head]',
        'oak_slab[type=double]', 'oak_slab[type=top]', 'chest[type=left]', 'oak_stairs[half=top]',
        'wall_torch[facing=north]', 'redstone_wall_torch', 'soul_wall_torch', 'oak_wall_sign', 'oak_wall_hanging_sign',
        'white_wall_banner', 'zombie_wall_head', 'skeleton_wall_skull', 'dead_tube_coral_wall_fan',
    );
    assert.deepEqual(materialsFor(template).items, {
        oak_door: 1, red_bed: 1, oak_slab: 3, chest: 1, oak_stairs: 1, torch: 1, redstone_torch: 1, soul_torch: 1,
        oak_sign: 1, oak_hanging_sign: 1, white_banner: 1, zombie_head: 1, skeleton_skull: 1, dead_tube_coral_fan: 1,
    });
});

test('materials keep what is not an item apart, counting only source blocks of water and lava', () => {
    const template = row('water[level=0]', 'water[level=3]', 'lava[level=0]', 'fire', 'soul_fire', 'air', 'piston_head', 'stone');
    const { items, not_items } = materialsFor(template, name => name !== 'piston_head');
    assert.deepEqual(items, { stone: 1 });
    assert.deepEqual(not_items, { water: 1, lava: 1, fire: 1, soul_fire: 1, air: 1, piston_head: 1 });
    assert.deepEqual(materialsFor(template).items, { piston_head: 1, stone: 1 });
});

test('describe draws the same map as scanBlocks, with layers counted from the bottom', () => {
    // a floor, the same again, an empty layer and two stairs facing different ways
    const world = (x, y, z) => {
        if (y < 2) return 'stone';
        if (y === 3 && z === 0) return ['oak_stairs', { facing: x === 0 ? 'north' : 'south', half: 'bottom', waterlogged: false }];
        return 'air';
    };
    const text = describeTemplate(capture(world, [0, 0, 0], [1, 3, 1]));
    assert.match(text, /2 x 4 x 2 \(x by y by z\), 10 blocks/);
    assert.match(text, /Materials: 8 stone, 2 oak_stairs/);
    assert.match(text, /at \(0, 0, 0\) in overworld/);
    assert.match(text, /layer 0:\nAA\nAA\nlayer 1: same as layer 0\nlayer 2: all air\nlayer 3:\nBC\n\.\./);
    const scan = scanBlocks({ blockAt: (pos) => {
        const block = world(pos.x, pos.y, pos.z);
        const [name, properties] = typeof block === 'string' ? [block, {}] : block;
        return { name, getProperties: () => properties };
    } }, 0, 0, 0, 1, 3, 1);
    assert.equal(text.match(/Map legend: .*/)[0], scan.match(/Map legend: .*/)[0]);
});

test('describe shows a large template one layer at a time', () => {
    const template = capture((x, y) => y === 0 ? 'stone' : 'dirt', [0, 0, 0], [49, 1, 49]);
    const whole = describeTemplate(template);
    assert.match(whole, /No map, the template is larger than 2048 blocks. Pass layer \(0 to 1\)/);
    assert.doesNotMatch(whole, /Map legend/);
    const layer = describeTemplate(template, { layer: 1 });
    assert.match(layer, /Map legend: \.=air A=dirt\n/);
    assert.match(layer, /layer 1:\nA{50}\n/);
    assert.doesNotMatch(layer, /layer 0:/);
    assert.match(describeTemplate(template, { layer: 2 }), /There is no layer 2: template "test" has layers 0 to 1/);
    assert.match(describeTemplate(template, { layer: -3 }), /There is no layer -3/);
});

test('describe falls back to one symbol per block name when there are too many states', () => {
    const template = capture((x) => ['note_block', { type: `t${x}` }], [0, 0, 0], [69, 0, 0]);
    assert.match(describeTemplate(template), /Map legend: \.=air A=note_block\n[^]*layer 0:\nA{70}$/);
});

test('compare finds missing, extra and wrong blocks, ignoring the properties that change by themselves', () => {
    const built = {
        '0,0,0': 'stone', '1,0,0': 'oak_planks', '2,0,0': ['oak_stairs', { facing: 'north' }],
        '3,0,0': ['oak_door', { facing: 'east', open: false, powered: false }],
    };
    const template = capture(only(built), [0, 0, 0], [5, 0, 0], { trim: false });
    const read = reader(only({
        '101,0,0': 'dirt', '102,0,0': ['oak_stairs', { facing: 'south' }],
        '103,0,0': ['oak_door', { facing: 'east', open: true, powered: true }], '104,0,0': 'torch', '105,0,0': 'cave_air',
    }));
    const result = compareTemplate(template, read, corner(100, 0, 0));
    assert.deepEqual([result.matching, result.missing, result.extra, result.wrong, result.unloaded], [2, 1, 1, 2, 0]);
    assert.deepEqual(result.differences[0], { x: 100, y: 0, z: 0, expected: 'stone', found: 'air', kind: 'missing' });
    const text = describeComparison(result);
    assert.match(text, /Found 4 differences/);
    assert.match(text, /missing: 1 stone/);
    assert.match(text, /wrong: 1 oak_planks, 1 oak_stairs/);
    assert.match(text, /extra: 1 torch/);
    assert.match(text, /wrong at \(101, 0, 0\): expected oak_planks, found dirt/);
    assert.match(text, /oak_stairs expected with facing=north, found with facing=south/);
    assert.equal(compareTemplate(template, read, corner(100, 0, 0), { ignore_properties: [] }).wrong, 3);
});

test('compare counts what it cannot read and lists only the first 40 differences', () => {
    const template = capture(() => 'stone', [0, 0, 0], [59, 0, 0]);
    const result = compareTemplate(template, reader((x) => x < 50 ? 'air' : null), corner(0, 0, 0));
    assert.deepEqual([result.missing, result.unloaded, result.differences.length], [50, 10, 40]);
    const text = describeComparison(result);
    assert.match(text, /missing: 50 stone/);
    assert.match(text, /and 10 more/);
    assert.match(text, /10 positions are not loaded/);
    assert.match(describeComparison(compareTemplate(template, reader(() => 'stone'), corner(0, 0, 0))), /matches the template at all 60/);
});
