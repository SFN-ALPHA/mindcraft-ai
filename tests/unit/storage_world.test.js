import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectContainers, halfOffset, labelLine, signSides } from '../../src/fork/storage/world.js';

// a world that is all air but for the blocks given as 'x y z': block; null stands for a position not loaded
const reader = (blocks) => (x, y, z) => {
    const block = blocks[`${x} ${y} ${z}`];
    return block === undefined ? { name: 'air', properties: {} } : block;
};
const chest = (facing = 'south', type = 'single', name = 'chest') => ({ name, properties: { facing, type } });
const barrel = { name: 'barrel', properties: { facing: 'up' } };
const wallSign = (facing, front, back = '') => ({ name: 'oak_wall_sign', properties: { facing }, text: [front, back] });
const standing = (front, name = 'oak_sign') => ({ name, properties: {}, text: [front, ''] });
const BOX = [[0, 64, 0], [8, 66, 2]];
const collect = (blocks, options, box = BOX) =>
    collectContainers(reader(blocks), box, { dimension: 'overworld', ...options });
const labels = (blocks, options) => collect(blocks, options).containers.map(c => c.label);
const frame = (cell, support, item) => ({ cell, support, item });

test('the other half of a double chest is where its facing and type put it', () => {
    // seen from the front of a chest facing south, the left half has the other one to the west
    assert.deepEqual(halfOffset(chest('south', 'left')), [-1, 0, 0]);
    assert.deepEqual(halfOffset(chest('south', 'right')), [1, 0, 0]);
    assert.deepEqual(halfOffset(chest('east', 'left')), [0, 0, 1]);
    assert.equal(halfOffset(chest('south', 'single')), null);
    assert.equal(halfOffset(barrel), null);
});

test('a double chest is one entry, and singles that touch are two', () => {
    const found = collect({
        '1 64 1': chest('south', 'right'), '2 64 1': chest('south', 'left'),
        '4 64 1': chest(), '5 64 1': chest(),
        '7 64 1': chest('south', 'single', 'trapped_chest'), '8 64 1': barrel,
    });
    assert.equal(found.complete, true);
    assert.deepEqual(found.containers.map(c => [c.kind, c.positions.length, c.positions[0][0]]),
        [['chest', 2, 1], ['chest', 1, 4], ['chest', 1, 5], ['trapped_chest', 1, 7], ['barrel', 1, 8]]);
    assert.deepEqual(found.containers[0],
        { positions: [[1, 64, 1], [2, 64, 1]], dimension: 'overworld', kind: 'chest', label: null });
});

test('copper chests are found, and a double of two oxidations is one chest', () => {
    const found = collect({
        '1 64 1': chest('south', 'right', 'copper_chest'), '2 64 1': chest('south', 'left', 'exposed_copper_chest'),
        '4 64 1': chest('south', 'single', 'waxed_oxidized_copper_chest'),
        // a copper chest does not join a wooden one
        '6 64 1': chest('south', 'right'), '7 64 1': chest('south', 'left', 'copper_chest'),
    });
    assert.equal(found.complete, true);
    assert.deepEqual(found.containers.map(c => [c.kind, c.positions.length, c.positions[0][0]]),
        [['copper_chest', 2, 1], ['waxed_oxidized_copper_chest', 1, 4], ['chest', 1, 6], ['copper_chest', 1, 7]]);
});

test('a double chest half out of the box is still returned once, whole', () => {
    const blocks = { '1 64 1': chest('south', 'right'), '2 64 1': chest('south', 'left') };
    for (const box of [[[0, 64, 0], [1, 64, 2]], [[2, 64, 0], [3, 64, 2]]]) {
        const { containers } = collect(blocks, {}, box);
        assert.equal(containers.length, 1);
        assert.deepEqual(containers[0].positions.map(p => p[0]).sort(), [1, 2]);
    }
});

test('signs label the container they are on or above', () => {
    assert.deepEqual(labels({ '1 64 1': chest(), '1 64 2': wallSign('south', 'Wheat') }), ['Wheat']);
    // a sign on either half of a double chest
    assert.deepEqual(labels({ '1 64 1': chest('south', 'right'), '2 64 1': chest('south', 'left'),
        '2 64 2': wallSign('south', 'Mob Drops') }), ['Mob Drops']);
    assert.deepEqual(labels({ '1 64 1': barrel, '1 65 1': standing('seeds') }), ['seeds']);
    assert.deepEqual(labels({ '1 64 1': barrel, '1 65 1': standing('seeds', 'oak_hanging_sign') }), ['seeds']);
    assert.deepEqual(labels({ '1 64 1': chest(), '1 65 1': { name: 'stone', properties: {} },
        '1 65 2': wallSign('south', 'ores') }), ['ores']);
});

test('signs that are not a container\'s leave it unlabelled', () => {
    // on the block beside it: attached to something else, facing another way
    assert.deepEqual(labels({ '1 64 1': chest(), '1 64 2': wallSign('east', 'Wheat') }), [null]);
    assert.deepEqual(labels({ '1 64 1': chest(), '2 64 1': standing('Wheat') }), [null]);
    // the sign of the chest stacked on top is the upper chest's
    assert.deepEqual(labels({ '1 64 1': chest(), '1 65 1': chest(), '1 65 2': wallSign('south', 'upper') }),
        [null, 'upper']);
});

test('the sign on the container wins, then the front of the chest, then the next sign that says anything', () => {
    assert.deepEqual(labels({ '1 64 1': chest(), '1 64 2': wallSign('south', 'on it'), '1 65 1': standing('above') }),
        ['on it']);
    assert.deepEqual(labels({ '1 64 1': chest(), '2 64 1': wallSign('east', 'side'),
        '1 64 2': wallSign('south', 'front') }), ['front']);
    assert.deepEqual(labels({ '1 64 1': chest(), '1 64 2': wallSign('south', ''), '1 65 1': standing('above') }),
        ['above']);
});

test('the label is the first line that says something, the front before the back', () => {
    assert.equal(labelLine(['\n  Wheat \nfarm', 'back']), 'Wheat');
    assert.equal(labelLine(['\n\n', '\nback']), 'back');
    assert.equal(labelLine(['', '']), null);
    assert.equal(labelLine(), null);
});

test('sign text is read from strings and from text components', () => {
    assert.deepEqual(signSides({ front_text: { messages: ['', { text: 'Red', extra: ['dish'] }, { '': 'plain' }] } }),
        ['\nReddish\nplain', '']);
    assert.deepEqual(signSides(undefined), ['', '']);
});

test('an item frame labels a container that has no sign', () => {
    const blocks = { '1 64 1': chest() };
    const front = frame([1, 64, 2], [1, 64, 1], 'cobblestone');
    assert.deepEqual(labels(blocks, { frames: [front] }), ['cobblestone']);
    assert.deepEqual(labels(blocks, { frames: [frame([1, 65, 1], [1, 65, 0], 'wheat')] }), ['wheat']);
    assert.deepEqual(labels(blocks, { frames: [frame([1, 65, 1], [1, 64, 1], 'wheat'), front] }), ['cobblestone']);
    assert.deepEqual(labels(blocks, { frames: [frame([3, 64, 2], [3, 64, 1], 'wheat')] }), [null]);
    assert.deepEqual(labels({ ...blocks, '1 64 2': wallSign('south', 'Wheat') }, { frames: [front] }), ['Wheat']);
});

test('the box is complete only if all of it and all around its containers was loaded', () => {
    assert.equal(collect({ '1 64 1': chest() }).complete, true);
    assert.equal(collect({ '6 66 2': null }).complete, false);
    // a sign outside the box that could not be read: the chest is left out, not called unlabelled
    const unread = collect({ '1 64 1': chest(), '1 64 3': null }, {}, [[0, 64, 0], [2, 64, 1]]);
    assert.equal(unread.complete, true);
    const beside = collect({ '1 64 1': chest(), '1 64 2': null }, {}, [[0, 64, 0], [2, 64, 1]]);
    assert.deepEqual(beside, { containers: [], complete: false });
    const half = collect({ '1 64 1': chest('south', 'right'), '2 64 1': null }, {}, [[0, 64, 0], [1, 64, 2]]);
    assert.deepEqual(half, { containers: [], complete: false });
});

test('a container too far to have seen a frame on it is left out unless a sign labels it', () => {
    const blocks = { '1 64 1': chest(), '4 64 1': chest(), '4 64 2': wallSign('south', 'Wheat') };
    const found = collect(blocks, { framesSeen: () => false });
    assert.equal(found.complete, false);
    assert.deepEqual(found.containers.map(c => c.label), ['Wheat']);
});
