import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identify, matchCell } from '../../src/fork/templates/fit.js';
import { MAX_TEXT, repairPlan } from '../../src/fork/templates/repair.js';
import { rotateTemplate } from '../../src/fork/templates/rotate.js';
import { nonAirBlocks, parseEntry } from '../../src/fork/templates/template.js';
import { at, boxOfBuild, build, GROUND, house, land } from './helpers/houses.js';

const home = house();
const key = ({ x, y, z }) => `${x},${y},${z}`;
const keys = (cells) => cells.map(key).sort();
const plan = (scene, turns, template = home) => {
    const result = repairPlan(template, { turns, origin: at }, scene.read);
    assert.equal(result.ok, true, result.error);
    return result;
};
// the world cells of the house as it was built
const builtAt = (turns) => [...nonAirBlocks(rotateTemplate(home, turns))]
    .map(b => ({ ...b, x: at.x + b.x, y: at.y + b.y, z: at.z + b.z }));

for (const turns of [0, 1, 2, 3]) {
    test(`an undamaged house needs no repair at turn ${turns}`, () => {
        const result = plan(build(land(), home, turns), turns);
        assert.deepEqual([result.place, result.replace, result.extra, result.debris, result.ground.cells], [[], [], [], [], []]);
        assert.equal(result.counts.stands, result.counts.blocks);
        assert.deepEqual(result.materials, { items: {}, not_items: {}, ground: {} });
        assert.match(result.text, /Nothing needs repair/);
    });

    test(`the lower half and the ground are planned back, ground first and doors last, at turn ${turns}`, () => {
        const scene = build(land(), home, turns);
        const before = new Map(scene.placed);
        const was = (cell) => before.get(key(cell)) ?? land().read(cell.x, cell.y, cell.z);
        scene.blow(home, turns);
        const found = identify([home], scene.read, boxOfBuild(scene));
        assert.equal(found.ok, true, found.error);
        const [match] = found.matches;
        const result = repairPlan(match.template, match, scene.read);
        assert.equal(result.ok, true, result.error);

        // exactly what is gone, and as it was, stairs and all
        const gone = builtAt(turns).filter(c => c.y <= at.y + 2);
        assert.deepEqual(keys(result.place), keys(gone));
        for (const cell of result.place)
            assert.equal(matchCell(cell.entry, was(cell)), 'same', `${cell.entry} at ${key(cell)}`);
        assert.deepEqual([result.replace, result.extra], [[], []]);

        // the ground: three of dirt under the floor, and the ring around it with its grass
        const { size } = rotateTemplate(home, turns);
        const under = size.x * size.z * 3;
        const ring = (size.x + 2) * (size.z + 2) - size.x * size.z;
        assert.equal(result.ground.cells.length, under + ring * 4);
        assert.equal(result.ground.columns, (size.x + 2) * (size.z + 2));
        assert.equal(result.ground.depth, 4);
        for (const cell of result.ground.cells)
            assert.equal(cell.entry, land().read(cell.x, cell.y, cell.z).name, key(cell));
        assert.deepEqual(result.materials.ground, { dirt: under + ring * 4 });

        // bottom up, and what hangs on something after all that stands
        const hanging = (cell) => /_door|_bed|torch/.test(cell.entry);
        const first = result.place.findIndex(hanging);
        assert.ok(first > 0 && result.place.slice(first).every(hanging), 'attached blocks come last');
        const heights = (cells) => cells.map(c => c.y);
        const rising = (list) => list.every((y, i) => i === 0 || y >= list[i - 1]);
        assert.ok(rising(heights(result.place.slice(0, first))));
        assert.ok(rising(heights(result.place.slice(first))));
        assert.ok(rising(heights(result.ground.cells)));
        const upper = result.place.findIndex(c => parseEntry(c.entry).properties.half === 'upper');
        const lower = result.place.findIndex(c => c.entry.startsWith('oak_door') && parseEntry(c.entry).properties.half === 'lower');
        assert.ok(lower < upper);

        // a door and a bed are one item each
        assert.equal(result.materials.items.oak_door, 1);
        assert.equal(result.materials.items.red_bed, 1);
        assert.equal(result.materials.items.torch, 1);
        assert.ok(result.text.length <= MAX_TEXT);
        assert.match(result.text, /^This is home, door on the \w+ side/);
        assert.match(result.text, /First the ground/);
        if (turns === 1) console.log(result.text);
    });
}

test('mossy cobblestone where cobblestone was planned is the house\'s own look', () => {
    const scene = build(land(), home, 0);
    scene.set(at.x + 1, at.y, at.z + 1, 'mossy_cobblestone').set(at.x + 2, at.y, at.z + 1, 'mossy_cobblestone');
    const result = plan(scene, 0);
    assert.equal(result.counts.kin, 2);
    assert.deepEqual([result.place, result.replace, result.extra], [[], [], []]);
});

test('a stair turned the wrong way and a changed block wait for the owner', () => {
    const scene = build(land(), home, 0);
    scene.set(at.x + 2, at.y + 3, at.z, 'oak_stairs', { facing: 'north', half: 'bottom', shape: 'straight' })
        .set(at.x + 2, at.y + 1, at.z, 'bookshelf');
    const result = plan(scene, 0);
    assert.deepEqual(result.replace.map(c => [c.kind, parseEntry(c.found).name]).sort(),
        [['other', 'bookshelf'], ['turned', 'oak_stairs']]);
    assert.deepEqual(result.place, []);
    assert.match(result.text, /until you say/);
    assert.match(result.text, /oak stairs turned wrong/);
});

test('what the owner added is listed as extra and never removed', () => {
    const scene = build(land(), home, 2);
    const turned = rotateTemplate(home, 2);
    scene.set(at.x + 3, at.y + 1, at.z + 2, 'chest').set(at.x, at.y + 4, at.z, 'lantern')
        .set(at.x + 3, at.y + 2, at.z + 2, 'dirt');
    const result = plan(scene, 2);
    assert.equal(turned.size.y, 5);
    assert.deepEqual(result.extra.map(c => parseEntry(c.found).name).sort(), ['chest', 'lantern']);
    assert.deepEqual(result.debris.map(c => c.found), ['dirt']);
    assert.deepEqual([result.place, result.replace], [[], []]);
    assert.match(result.text, /not removed/);
});

test('debris where a block belongs is to be dug out first, and water is just built over', () => {
    const scene = build(land(), home, 0);
    scene.set(at.x, at.y + 1, at.z + 2, 'gravel').set(at.x, at.y + 1, at.z + 3, 'water', { level: 1 });
    const result = plan(scene, 0);
    assert.deepEqual(result.place.map(c => c.clear), ['gravel', 'water']);
    assert.match(result.text, /Dig out first where blocks go: 1 gravel\./);
});

test('snow lies on the filled ground where it lies around', () => {
    const scene = build(land(), home, 0);
    scene.fill(at.x - 6, GROUND + 1, at.z - 6, at.x - 2, GROUND + 1, at.z + 12, 'snow')
        .fill(at.x + 8, GROUND + 1, at.z - 6, at.x + 12, GROUND + 1, at.z + 12, 'snow')
        .fill(at.x - 1, GROUND + 1, at.z - 6, at.x + 7, GROUND + 1, at.z - 2, 'snow')
        .fill(at.x - 1, GROUND + 1, at.z + 7, at.x + 7, GROUND + 1, at.z + 12, 'snow')
        .set(at.x - 1, GROUND, at.z + 2, 'air');
    const result = plan(scene, 0);
    assert.deepEqual(result.ground.cells.map(c => c.entry), ['grass_block', 'snow']);
    assert.deepEqual(result.materials.ground, { dirt: 1, snow: 1 });
});

test('positions that are not loaded are left out and said', () => {
    const scene = build(land(), home, 0);
    scene.set(at.x + 1, at.y + 2, at.z, 'air').unload(at.x + 2, at.y + 2, at.z).unload(at.x + 3, GROUND - 1, at.z + 3);
    scene.set(at.x + 3, GROUND, at.z + 3, 'air');
    const result = plan(scene, 0);
    assert.equal(result.counts.unloaded, 1);
    assert.equal(result.place.length, 2);
    assert.match(result.text, /2 positions are not loaded/);
});

test('the text stays within its limit however much differs', () => {
    const scene = land();
    const names = ['hay_block', 'bookshelf', 'iron_block', 'gold_block', 'lapis_block', 'white_wool', 'red_wool', 'blue_wool',
        'green_wool', 'black_wool', 'quartz_block', 'purpur_block'];
    [...nonAirBlocks(home)].forEach((b, i) => scene.set(at.x + b.x, at.y + b.y, at.z + b.z, names[i % names.length]));
    const result = repairPlan(home, { turns: 0, origin: at }, scene.read, { doubt: 'Perhaps. '.repeat(200) });
    assert.equal(result.ok, true);
    assert.ok(result.text.length <= MAX_TEXT, `${result.text.length}`);
    assert.equal(result.replace.length, [...nonAirBlocks(home)].length);
});

test('bad input gets a sentence, not a throw', () => {
    assert.equal(repairPlan(home, null, () => null).ok, false);
    assert.match(repairPlan(home, { turns: 0, origin: at }, () => { throw new Error('gone'); }).error, /gone/);
});
