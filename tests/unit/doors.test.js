import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { barsWay, findControl } from '../../src/fork/doors.js';

const DOOR = new Vec3(0, 64, 0);
const EAST = { x: 1, z: 0 };

const block = (name, position, properties = {}) => ({ name, position, getProperties: () => properties });
// a world of the given controls, read as findControl reads it: by offset from the door
const around = (...blocks) => (dx, dy, dz) => blocks.find(b => b.position.equals(DOOR.offset(dx, dy, dz))) ?? block('air', DOOR.offset(dx, dy, dz));
const button = (x, y, z, facing = 'west') => block('stone_button', DOOR.offset(x, y, z), { face: 'wall', facing });
const lever = (x, y, z) => block('lever', DOOR.offset(x, y, z), { face: 'wall', facing: 'west' });

test('a control is looked for on the side the bot comes from', () => {
    const near = button(-1, 1, 1);
    assert.deepEqual(findControl(around(near), DOOR, EAST), near.position);
    assert.equal(findControl(around(near), DOOR, { x: -1, z: 0 }), null);
    assert.equal(findControl(around(button(-3, 1, 1)), DOOR, EAST), null);
});

test('a control wired to the door comes before a nearer one that is not, and a button before a lever', () => {
    const loose = button(-1, 1, 2);
    const wired = button(-1, 2, 0);
    assert.deepEqual(findControl(around(loose, wired), DOOR, EAST), wired.position);
    assert.deepEqual(findControl(around(lever(-1, 1, -1), button(-1, 1, 1)), DOOR, EAST), DOOR.offset(-1, 1, 1));
});

test('a control that is skipped is not offered', () => {
    const only = button(-1, 1, 1);
    assert.equal(findControl(around(only), DOOR, EAST, position => position.equals(only.position)), null);
});

test('an iron door bars the way its panel lies across', () => {
    const door = (name, shape) => ({ name, shapes: [shape] });
    const panel = [0, 0, 0, 0.1875, 1, 1];
    assert.equal(barsWay(door('iron_door', panel), EAST), true);
    assert.equal(barsWay(door('iron_door', panel), { x: 0, z: 1 }), false);
    assert.equal(barsWay(door('oak_door', panel), EAST), false);
});
