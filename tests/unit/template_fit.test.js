import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitTemplate, identify, matchCell } from '../../src/fork/templates/fit.js';
import { captureTemplate } from '../../src/fork/templates/template.js';
import { at, boxOfBuild, build, GROUND, house, land, SHAPES } from './helpers/houses.js';

const home = house();
const other = house({ name: 'stone_hut', wall: 'stone_bricks', corner: 'stone_bricks', roof: 'dark_oak_stairs', ridge: 'dark_oak_planks', floor: 'stone_bricks' });
const box = (scene) => boxOfBuild(scene);

test('a cell is told apart by what stands there', () => {
    const stairs = 'oak_stairs[facing=east,half=bottom,shape=outer_left,waterlogged=false]';
    const cases = [
        [stairs, ['oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight', waterlogged: true }], 'same'],
        [stairs, ['oak_stairs', { facing: 'west', half: 'bottom' }], 'turned'],
        ['cobblestone', ['mossy_cobblestone'], 'kin'],
        ['oak_fence', ['oak_fence', { north: true, south: true, east: false, west: false }], 'same'],
        ['oak_fence[east=true,north=false,south=false,west=true]', ['oak_fence', { north: true }], 'same'],
        ['oak_log', ['oak_log', { axis: 'x' }], 'same'],
        ['oak_log[axis=y]', ['oak_log', { axis: 'x' }], 'turned'],
        ['grass_block', ['dirt'], 'kin'],
        ['oak_planks', ['air'], 'missing'],
        ['oak_planks', ['water'], 'missing'],
        ['oak_planks', ['snow'], 'missing'],
        ['oak_planks', ['short_grass'], 'missing'],
        ['oak_planks', ['gravel'], 'missing'],
        ['oak_planks', ['cobblestone'], 'other'],
        ['oak_planks', ['stone'], 'other'],
        ['air', ['dirt'], 'free'],
        ['air', ['cobblestone'], 'extra'],
        ['air', ['air'], 'free'],
        ['structure_void', ['chest'], 'free'],
    ];
    for (const [want, [name, properties = {}], expected] of cases)
        assert.equal(matchCell(want, { name, properties }), expected, `${want} against ${name}`);
    assert.equal(matchCell('stone', null), 'unloaded');
});

for (const turns of [0, 1, 2, 3]) {
    test(`a whole house is found at turn ${turns} with everything there`, () => {
        const scene = build(land(), home, turns);
        const result = fitTemplate(home, scene.read, box(scene));
        assert.equal(result.ok, true, result.error);
        assert.equal(result.close, false);
        const [best] = result.candidates;
        assert.deepEqual([best.turns, best.origin], [turns, at]);
        assert.deepEqual([best.share, best.missing, best.contradictions], [1, 0, 0]);
    });

    test(`a house whose lower half and ground are gone is still known at turn ${turns}`, () => {
        const scene = build(land(), home, turns);
        scene.blow(home, turns);
        const result = identify([other, home], scene.read, box(scene));
        assert.equal(result.ok, true, result.error);
        assert.equal(result.close, false, result.text);
        const [best] = result.matches;
        assert.deepEqual([best.name, best.turns, best.origin], ['home', turns, at]);
        assert.equal(best.contradictions, 0);
        assert.ok(best.share < 0.7, `share ${best.share}`);
    });
}

test('two houses that differ only in the part that is gone are too close to call, and it says how', () => {
    const planks = house({ name: 'planks_below', floor: 'oak_planks', low: 'oak_planks' });
    const cobbled = house({ name: 'cobble_below', floor: 'cobblestone', low: 'cobblestone' });
    for (const turns of [0, 1, 2, 3]) {
        const scene = build(land(), planks, turns);
        scene.blow(planks, turns);
        const result = identify([planks, cobbled], scene.read, box(scene));
        assert.equal(result.ok, true, result.error);
        assert.equal(result.close, true);
        assert.deepEqual([...new Set([result.matches[0], ...result.rivals].map(m => m.name))].sort(), ['cobble_below', 'planks_below']);
        assert.match(result.text, /Too close to call/);
        assert.match(result.text, /oak planks/);
        assert.match(result.text, /cobblestone/);
    }
});

test('a different building is refused, with the reason', () => {
    const scene = land();
    scene.fill(0, GROUND + 1, 0, 6, GROUND + 3, 6, 'bricks').fill(1, GROUND + 1, 1, 5, GROUND + 3, 5, 'air');
    const result = fitTemplate(home, scene.read, box(scene));
    assert.equal(result.ok, false);
    assert.match(result.error, /not home.*% of it is there|not home: only/);
    const named = identify([home, other], scene.read, box(scene));
    assert.equal(named.ok, false);
    assert.match(named.error, /None of the 2 templates fits/);
});

test('unloaded positions are counted and do not count against the fit', () => {
    const scene = build(land(), home, 1);
    const where = box(scene);
    scene.unload(at.x, GROUND + 1, at.z).unload(at.x, GROUND + 2, at.z);
    const result = fitTemplate(home, scene.read, where);
    assert.equal(result.ok, true, result.error);
    assert.equal(result.candidates[0].unloaded, 2);
    assert.equal(result.candidates[0].contradictions, 0);
});

test('bad input gets a sentence, not a throw', () => {
    assert.equal(fitTemplate(home, () => null, {}).ok, false);
    assert.equal(fitTemplate({}, () => null, { min: at, max: at }).ok, false);
    assert.equal(identify([], () => null, { min: at, max: at }).ok, false);
    assert.match(identify([home], () => { throw new Error('gone'); }, { min: at, max: at }).error, /gone/);
    assert.match(identify([home], land().read, { min: at, max: at }).error, /Nothing built/);
});

test('one fit is quick, and so is a library of 300', () => {
    const scene = build(land(), home, 3);
    scene.blow(home, 3);
    const region = box(scene);
    const woods = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'cherry', 'mangrove', 'bamboo', 'dark_oak', 'pale_oak'];
    const walls = ['planks', 'stone_bricks', 'bricks', 'cobblestone', 'sandstone', 'deepslate_bricks'];
    const library = [];
    for (let i = 0; library.length < 299; i++) {
        const wood = woods[i % woods.length];
        const wall = walls[Math.floor(i / woods.length) % walls.length];
        library.push(house({ name: `house_${i}`, shape: SHAPES[Math.floor(i / 60) % SHAPES.length], roof: `${wood}_stairs`,
            ridge: `${wood}_planks`, wall: wall === 'planks' ? `${wood}_planks` : wall }));
    }
    library.push(home);

    let started = performance.now();
    fitTemplate(home, scene.read, region);
    const first = performance.now() - started;
    started = performance.now();
    fitTemplate(home, scene.read, region);
    const again = performance.now() - started;
    started = performance.now();
    const result = identify(library, scene.read, region);
    const all = performance.now() - started;
    console.log(`one fit ${first.toFixed(1)} ms the first time, ${again.toFixed(1)} ms after; 300 templates ${all.toFixed(0)} ms`);
    assert.equal(result.ok, true, result.error);
    assert.ok([result.matches[0], ...result.rivals].some(m => m.name === 'home'), result.text);
    assert.ok(again < 500, `one fit took ${again} ms`);
    assert.ok(all < 10000, `the library took ${all} ms`);
});

test('a captured hut of another size fits inside a larger box', () => {
    const scene = land();
    scene.fill(0, GROUND + 1, 0, 3, GROUND + 3, 3, 'bricks');
    const hut = captureTemplate(scene.read, { x: 0, y: GROUND + 1, z: 0 }, { x: 3, y: GROUND + 3, z: 3 }, { name: 'block' });
    scene.set(6, GROUND + 1, 1, 'chest');
    const result = fitTemplate(hut, scene.read, box(scene));
    assert.equal(result.ok, true, result.error);
    assert.deepEqual(result.candidates[0].origin, { x: 0, y: GROUND + 1, z: 0 });
});
