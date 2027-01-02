import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identify, matchCell } from '../../src/fork/templates/fit.js';
import { MAX_TEXT, repairPlan } from '../../src/fork/templates/repair.js';
import { rotateTemplate } from '../../src/fork/templates/rotate.js';
import { captureTemplate, nonAirBlocks, parseEntry } from '../../src/fork/templates/template.js';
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

// the house stands on x 10 to 16 and z 20 to 25, with its front to the south
const crater = (scene, x1, z1, x2, z2, depth) => scene.fill(x1, GROUND - depth + 1, z1, x2, GROUND, z2, 'air');
const levelled = (scene, around, template = home) => {
    const result = repairPlan(template, { turns: 0, origin: at }, scene.read, { around });
    assert.equal(result.ok, true, result.error);
    return result;
};
const rising = (cells) => cells.every((c, i) => i === 0 || c.y >= cells[i - 1].y);

test('a crater beside the house is found, with its side, depth and materials, and asked about', () => {
    const result = plan(crater(build(land(), home), 11, 27, 14, 30, 3), 0);
    const { hollow } = result;
    assert.deepEqual([hollow.columns, hollow.depth, hollow.cells.length, hollow.reach, hollow.sides], [16, 3, 48, 5, ['south']]);
    assert.deepEqual(hollow.materials, { dirt: 48 });
    assert.ok(rising(hollow.cells));
    // grass on top, as the land around has it
    for (const cell of hollow.cells) assert.equal(cell.entry, cell.y === GROUND ? 'grass_block' : 'dirt', key(cell));
    // it is not part of the repair
    assert.deepEqual([result.ground.cells, result.materials.ground], [[], {}]);
    assert.match(result.text, /Nothing needs repair\.\nBeside it the ground is hollowed on the south side: 16 columns, up to 3 deep, 48 blocks to level \(48 dirt\)\. Not in this plan: ask the owner .* repairBuild around 5\.$/);
});

test('flat land, one dip of a block and ground that falls away are no hollow', () => {
    assert.equal(plan(build(land(), home), 0).hollow, null);
    assert.equal(plan(crater(build(land(), home), 12, 28, 12, 28, 1), 0).hollow, null);
    const slope = build(land(), home);
    for (let z = 28; z <= 45; z++) crater(slope, -20, z, 40, z, Math.min(5, Math.floor((z - 26) / 2)));
    assert.equal(plan(slope, 0).hollow, null);
    assert.equal(levelled(slope, 8).ground.cells.length, 0);
});

test('a crater that takes most of the near ring does not lower the level of the land', () => {
    const scene = build(land(), home);
    crater(scene, 5, 27, 21, 30, 2);
    crater(scene, 18, 17, 21, 30, 2);
    crater(scene, 5, 17, 8, 30, 2);
    const result = plan(scene, 0);
    assert.equal(result.ground.surface, GROUND);
    assert.deepEqual(result.hollow.sides, ['east', 'south', 'west']);
    assert.equal(result.hollow.depth, 2);
    assert.ok(result.hollow.columns > 100, `${result.hollow.columns}`);
});

test('with around the hollow is ground like the rest, bottom up, and what is further out is still asked about', () => {
    const scene = crater(build(land(), home), 11, 27, 14, 30, 3);
    const all = levelled(scene, 5);
    assert.equal(all.hollow, null);
    assert.equal(all.ground.cells.length, 48);
    assert.deepEqual([all.ground.columns, all.ground.depth], [16, 3]);
    assert.deepEqual(all.materials.ground, { dirt: 48 });
    assert.ok(rising(all.ground.cells));
    assert.match(all.text, /First the ground, missing in 16 columns, up to 3 deep: 48 dirt\./);

    const part = levelled(scene, 3);
    assert.equal(part.ground.cells.length, 24);
    assert.deepEqual([part.hollow.columns, part.hollow.reach], [8, 5]);
});

test('the far side of a hollow is filled first, so that what is left is still beside the house', () => {
    const scene = crater(build(land(), home), 12, 27, 12, 31, 1);
    const cells = levelled(scene, 8).ground.cells;
    assert.deepEqual(cells.map(c => c.z), [31, 30, 29, 28, 27]);
    for (const cell of cells.slice(0, 4)) scene.set(cell.x, cell.y, cell.z, 'grass_block');
    // one column is left, which is not worth a question but is still part of the yes
    assert.equal(plan(scene, 0).hollow, null);
    assert.deepEqual(levelled(scene, 8).ground.cells.map(c => c.z), [27]);
});

test('a dip further off that was not asked about is left, however far the levelling goes', () => {
    const scene = crater(crater(build(land(), home), 11, 27, 14, 30, 3), 20, 30, 21, 31, 2);
    assert.equal(levelled(scene, 8).ground.cells.length, 48);
});

test('water in the hollow is said, and a channel between farmland is left', () => {
    const scene = crater(build(land(), home), 11, 27, 14, 30, 3);
    scene.fill(11, GROUND - 2, 27, 14, GROUND - 2, 28, 'water', { level: 0 });
    assert.match(plan(scene, 0).text, /8 of them would go into water\./);

    const farm = build(land(), home);
    farm.fill(11, GROUND, 28, 15, GROUND, 28, 'farmland').fill(11, GROUND, 29, 15, GROUND, 29, 'water', { level: 0 })
        .fill(11, GROUND, 30, 15, GROUND, 30, 'farmland');
    assert.equal(plan(farm, 0).hollow, null);
    // a channel right by a crater does not make the crater look open
    crater(farm, 16, 28, 18, 30, 2);
    assert.equal(plan(farm, 0).hollow.columns, 9);
});

test('a hollow in snowy land is covered with snow again', () => {
    const scene = build(land(), home);
    for (let x = -5; x <= 32; x++)
        for (let z = 5; z <= 42; z++)
            if (x < 10 || x > 16 || z < 20 || z > 25) scene.set(x, GROUND + 1, z, 'snow');
    crater(scene.fill(11, GROUND + 1, 27, 14, GROUND + 1, 30, 'air'), 11, 27, 14, 30, 2);
    const { hollow } = plan(scene, 0);
    assert.deepEqual(hollow.materials, { dirt: 32, snow: 16 });
    assert.equal(hollow.depth, 2);
    assert.ok(hollow.cells.slice(-16).every(c => c.entry === 'snow' && c.y === GROUND + 1));
});

// The ground heights around a real house with a crater in front of it (south, at the bottom of the map), on land that
// falls to the north and east into a ravine. Only heights: g is the floor layer of the house, a is six below it, ? is
// further down than that and # lies under the house. x runs to the east, z to the south
const LAND = [
    'gggggffddeeejeeeje?????????????',
    'gggghieedeeejegeje?????????????',
    'gggggifefeeejeeeje???b?????????',
    'fggghhffeeeeeeeeee???b?????????',
    'ffggggffffeejeeeje?????????????',
    'hffgkkffefeejeeeje???aaa???????',
    'hfffkkffefeejeeeje??dddd???????',
    'hefgkkfgffeeeijiee??ddddd??????',
    'eegfggfffffeeeeeedd????????????',
    'egfffgfhfffeeddddddd???????????',
    'ggffgfffggfeeeffeddd???????????',
    'gggffffffgfeeeeeefffe?????????a',
    'ggggggfffgff#######ff??bbb???aa',
    'ggggggfgggef#######ffe??????aae',
    'hhhhhhggggef#######ffe??????aae',
    'hhhhhhggggef#######fff?????aabe',
    'iiiiiigggggf#######fffe???aabbe',
    'iiiiiihhgggf#######ffffaaaabbbe',
    'iiiiiihhgggf#######ffffebbbbbbb',
    'iiiiiihhhggffdcccccffffecbbbbbb',
    'iiiiiihhhfggfddcccdffffedbbbbbb',
    'iiiiiihhhggggedcdddffffecbbbbbb',
    'iiiiihhhhggfggfdedfffffecbbbbbb',
    'iiiiihhhhggggggggggggffecbbbbbb',
    'gggghhhhhffffffffffggggfccbbbbb',
    'gggghhhhhggffgffhhhhhhhgdcbbbbb',
    'gggghhhhhggggiiiiiiiiiihdcbbbbb',
    'gggggggggggiijjjiiiiiiiidcbbbbb',
    'gggggggggggijjjjjjjjjiiiiicbbbb',
    'gggggggggggjjjjjjjjjjjjjjiccbbb',
    'gggggggggggjjjjjjjjjjjjjjjicccc',
];

test('on uneven land the crater is found as water would find it, and the slope and the ravine are no hollow', () => {
    // the house itself is a plain box
    const box = captureTemplate(() => ({ name: 'oak_planks', properties: {} }), { x: 0, y: 0, z: 0 }, { x: 7, y: 2, z: 6 },
        { name: 'box' });
    const corner = { x: 12, z: 12 }; // where the box stands on the map
    const heightAt = (x, z) => {
        const letter = LAND[z]?.[x];
        if (letter === undefined) return null;
        if (letter === '#') return GROUND - 1;
        return letter === '?' ? GROUND - 20 : GROUND - 6 + letter.charCodeAt(0) - 'a'.charCodeAt(0);
    };
    const inBox = (x, y, z) => x >= corner.x && x < corner.x + 8 && z >= corner.z && z < corner.z + 7 &&
        y >= GROUND && y <= GROUND + 2;
    const read = (x, y, z) => {
        const height = heightAt(x, z);
        if (height === null) return null;
        let name = y > height + 1 ? 'air' : y === height + 1 ? 'snow' : y >= height - 3 ? 'snow_block' : 'stone';
        if (inBox(x, y, z)) name = 'oak_planks';
        return { name, properties: {} };
    };
    const origin = { x: corner.x, y: GROUND, z: corner.z };
    const result = repairPlan(box, { turns: 0, origin }, read);
    assert.equal(result.ok, true, result.error);

    // the ring is filled to the land right around the house, one below its floor, not to the higher land west
    assert.equal(result.ground.surface, GROUND - 1);
    // the crater's near edge and no more: the slope is not brought up to one height
    assert.ok(result.ground.columns >= 10 && result.ground.columns <= 22, `${result.ground.columns} columns in the ring`);
    assert.ok(result.ground.cells.every(c => c.y <= GROUND));

    const { hollow } = result;
    const columns = [...new Map(hollow.cells.map(c => [`${c.x},${c.z}`, c])).values()];
    const south = columns.filter(c => c.z >= corner.z + 7);
    const west = columns.filter(c => c.x < corner.x);
    assert.ok(south.length >= 10 && south.length <= 16, `${south.length} columns in front`);
    // a trench of three along the west wall is a dip of its own, and nothing else is one
    assert.deepEqual([west.length, south.length + west.length], [3, hollow.columns]);
    assert.deepEqual(hollow.sides, ['south', 'west']);
    assert.ok(hollow.depth >= 2 && hollow.depth <= 4, `${hollow.depth} deep`);
    assert.deepEqual(Object.keys(hollow.materials).sort(), ['snow', 'snow_block']);
    assert.equal(hollow.materials.snow, hollow.columns);
    assert.deepEqual([hollow.deep, hollow.wet, hollow.beyond], [0, 0, 0]);
});
