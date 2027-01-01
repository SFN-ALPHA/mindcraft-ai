import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { rotateEntry, rotatePoint, rotateTemplate } from '../../src/fork/templates/rotate.js';
import { blockAt, captureTemplate, formatEntry, parseEntry, validateTemplate } from '../../src/fork/templates/template.js';

const COMPASS = ['north', 'east', 'south', 'west'];
const fourTimes = (turn, value) => [0, 1, 2, 3].reduce(turn, value);
const clockwise = (entry) => rotateEntry(entry, 1);

test('a stair, a door, a fence, a log, a rail and a sign are each turned once', () => {
    assert.equal(clockwise('oak_stairs[facing=north,half=bottom,shape=inner_left,waterlogged=false]'),
        'oak_stairs[facing=east,half=bottom,shape=inner_left,waterlogged=false]');
    assert.equal(clockwise('oak_door[facing=west,half=upper,hinge=left,open=false,powered=false]'),
        'oak_door[facing=north,half=upper,hinge=left,open=false,powered=false]');
    assert.equal(clockwise('oak_fence[east=true,north=true,south=false,waterlogged=false,west=false]'),
        'oak_fence[east=true,north=false,south=true,waterlogged=false,west=false]');
    assert.equal(clockwise('cobblestone_wall[east=low,north=none,south=tall,up=true,west=none]'),
        'cobblestone_wall[east=none,north=none,south=low,up=true,west=tall]');
    assert.equal(clockwise('oak_log[axis=x]'), 'oak_log[axis=z]');
    assert.equal(clockwise('oak_log[axis=y]'), 'oak_log[axis=y]');
    assert.equal(clockwise('rail[shape=south_east,waterlogged=false]'), 'rail[shape=south_west,waterlogged=false]');
    assert.equal(clockwise('rail[shape=south_west]'), 'rail[shape=north_west]');
    assert.equal(clockwise('rail[shape=north_west]'), 'rail[shape=north_east]');
    assert.equal(clockwise('rail[shape=north_east]'), 'rail[shape=south_east]');
    assert.equal(clockwise('rail[shape=north_south]'), 'rail[shape=east_west]');
    assert.equal(clockwise('powered_rail[shape=ascending_west]'), 'powered_rail[shape=ascending_north]');
    assert.equal(clockwise('oak_sign[rotation=14,waterlogged=false]'), 'oak_sign[rotation=2,waterlogged=false]');
    assert.equal(clockwise('jigsaw[orientation=up_north]'), 'jigsaw[orientation=up_east]');
    assert.equal(clockwise('crafter[orientation=west_up]'), 'crafter[orientation=north_up]');
    assert.equal(clockwise('piston[facing=up]'), 'piston[facing=up]');
    assert.equal(clockwise('chest[facing=south,type=left]'), 'chest[facing=west,type=left]');
    assert.equal(clockwise('stone'), 'stone');
    assert.equal(rotateEntry('rail[shape=south_east]', 2), 'rail[shape=north_west]');
    assert.equal(rotateEntry('oak_log[axis=x]', 2), 'oak_log[axis=x]');
    assert.equal(rotateEntry('oak_stairs[facing=north]', 3), 'oak_stairs[facing=west]');
});

test('every property of the game that names a direction is turned, into a value the block has', () => {
    const blocks = minecraftData('26.1').blocksArray;
    const directional = new Set();
    for (const block of blocks) {
        const states = block.states ?? [];
        for (const state of states) {
            const sideName = COMPASS.includes(state.name);
            const values = (state.values ?? []).map(String);
            if (state.name === 'rotation') values.push(...Array.from({ length: state.num_values }, (_, i) => String(i)));
            for (const value of sideName && values.length === 0 ? ['true'] : values) {
                const names_direction = sideName || state.name === 'rotation' ||
                    value.split('_').some(word => [...COMPASS, 'x', 'z'].includes(word));
                const entry = formatEntry(block.name, { [state.name]: value });
                const turned = rotateEntry(entry, 1);
                const where = `${entry} turned is ${turned}`;
                if (names_direction) {
                    directional.add(state.name);
                    assert.notEqual(turned, entry, `not turned: ${entry}`);
                }
                const [[key, after]] = Object.entries(parseEntry(turned).properties);
                const property = states.find(s => s.name === key);
                assert.ok(property, where);
                if (property.values) assert.ok(property.values.map(String).includes(String(after)), where);
                assert.equal(fourTimes(clockwise, entry), entry);
            }
        }
    }
    assert.deepEqual([...directional].sort(), ['axis', 'east', 'facing', 'north', 'orientation', 'rotation', 'shape', 'south', 'west']);
});

test('a point is turned with the box it lies in, or beside it', () => {
    const size = { x: 4, y: 2, z: 3 };
    // the north west corner goes to the north east
    assert.deepEqual(rotatePoint(size, [0, 1, 0], 1), [2, 1, 0]);
    assert.deepEqual(rotatePoint(size, [3, 0, 0], 1), [2, 0, 3]);
    assert.deepEqual(rotatePoint(size, [0, 0, 0], 2), [3, 0, 2]);
    assert.deepEqual(rotatePoint(size, [0, 0, 0], 3), [0, 0, 3]);
    assert.deepEqual(rotatePoint(size, [1, 0, 3], 1), [-1, 0, 1], 'a doorstep south of the box goes west of it');
});

// a 4 by 2 by 3 build with one of everything that turns
const BUILD = {
    '0,0,0': ['oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight' }],
    '3,0,0': ['oak_fence', { east: false, north: false, south: true, west: true }],
    '0,0,2': ['oak_log', { axis: 'x' }],
    '3,0,2': ['rail', { shape: 'north_west' }],
    '1,0,2': ['oak_door', { facing: 'south', half: 'lower', hinge: 'right' }],
    '1,1,2': ['oak_door', { facing: 'south', half: 'upper', hinge: 'right' }],
    '2,1,0': ['oak_sign', { rotation: 8 }],
};
function build() {
    const read = (x, y, z) => {
        const [name, properties] = BUILD[`${x},${y},${z}`] ?? ['air', {}];
        return { name, properties, ...(name === 'oak_sign' && { sign: { front: 'Home', back: '' } }) };
    };
    return captureTemplate(read, { x: 0, y: 0, z: 0 }, { x: 3, y: 1, z: 2 }, { name: 'turning' });
}

test('a template is turned block by block, with its sign', () => {
    const template = build();
    const turned = rotateTemplate(template, 1);
    assert.deepEqual(validateTemplate(turned), []);
    assert.deepEqual(turned.size, { x: 3, y: 2, z: 4 });
    assert.deepEqual(blockAt(turned, 2, 0, 0), { name: 'oak_stairs', properties: { facing: 'east', half: 'bottom', shape: 'straight' } });
    assert.deepEqual(blockAt(turned, 2, 0, 3), { name: 'oak_fence', properties: { east: false, north: true, south: false, west: true } });
    assert.deepEqual(blockAt(turned, 0, 0, 0), { name: 'oak_log', properties: { axis: 'z' } });
    assert.deepEqual(blockAt(turned, 0, 0, 3), { name: 'rail', properties: { shape: 'north_east' } });
    assert.equal(blockAt(turned, 0, 1, 1).properties.facing, 'west');
    assert.deepEqual(turned.signs, [{ x: 2, y: 1, z: 2, front: 'Home', back: '' }]);
    assert.equal(blockAt(turned, 2, 1, 2).properties.rotation, 12);
    assert.deepEqual(turned.materials, template.materials);
});

test('four quarter turns give back the same template', () => {
    const template = build();
    const before = structuredClone(template);
    assert.deepEqual(fourTimes((t) => rotateTemplate(t, 1), template), template);
    assert.deepEqual(rotateTemplate(rotateTemplate(template, 3), 1), template);
    assert.deepEqual(rotateTemplate(template, 4), template);
    assert.deepEqual(template, before, 'the template given is left as it was');
});

test('the learned facts turn with the blocks', () => {
    const template = {
        ...build(),
        learned: {
            front: 'south', anchor: { x: 1, y: 0, z: 3 }, floor: 0,
            entrances: [{ x: 1, y: 0, z: 2, side: 'south', type: 'door', width: 2 }],
            fixtures: { doors: [{ x: 1, y: 0, z: 2, name: 'oak_door' }] },
            included_by_answer: [{ kind: 'path', blocks: [[0, 0, 0]] }],
            left_out: [[3, 1, 0, 'oak_log[axis=x]']],
        },
    };
    const turned = rotateTemplate(template, 1).learned;
    assert.equal(turned.front, 'west');
    assert.deepEqual(turned.anchor, { x: -1, y: 0, z: 1 });
    assert.deepEqual(turned.entrances, [{ x: 0, y: 0, z: 1, side: 'west', type: 'door', width: 2 }]);
    assert.deepEqual(turned.fixtures.doors, [{ x: 0, y: 0, z: 1, name: 'oak_door' }]);
    assert.deepEqual(turned.included_by_answer[0].blocks, [[2, 0, 0]]);
    assert.deepEqual(turned.left_out, [[2, 1, 3, 'oak_log[axis=z]']]);
    assert.deepEqual(fourTimes((t) => rotateTemplate(t, 1), template), template);
});
