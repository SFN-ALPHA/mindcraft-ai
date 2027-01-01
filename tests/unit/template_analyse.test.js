import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyseBox, analyseSeed, growBox } from '../../src/fork/templates/analyse.js';
import { applyAnswers, MAX_QUESTIONS, questionsFor } from '../../src/fork/templates/doubts.js';
import { keptFacts, MAX_READ_BACK, readBack, selectedReader } from '../../src/fork/templates/readback.js';
import { natureOf } from '../../src/fork/templates/natural.js';
import { captureTemplate, validateTemplate } from '../../src/fork/templates/template.js';

const GROUND = 63;

// flat land: grass at GROUND, three of dirt under it, stone below, air above
function land(height = () => GROUND) {
    const placed = new Map();
    const unloaded = new Set();
    const scene = {
        set(x, y, z, name, properties = {}) {
            placed.set(`${x},${y},${z}`, { name, properties });
            return scene;
        },
        fill(x1, y1, z1, x2, y2, z2, name, properties) {
            for (let x = x1; x <= x2; x++)
                for (let y = y1; y <= y2; y++)
                    for (let z = z1; z <= z2; z++)
                        scene.set(x, y, z, name, properties);
            return scene;
        },
        unload(x, y, z) {
            unloaded.add(`${x},${y},${z}`);
            return scene;
        },
        read(x, y, z) {
            const at = `${x},${y},${z}`;
            if (unloaded.has(at)) return null;
            const block = placed.get(at);
            if (block) return block;
            const top = height(x, z);
            const name = y > top ? 'air' : y === top ? 'grass_block' : y >= top - 3 ? 'dirt' : 'stone';
            return { name, properties: {} };
        },
    };
    return scene;
}

// a door of two halves
const door = (scene, x, y, z, facing) => scene
    .set(x, y, z, 'oak_door', { facing, half: 'lower' })
    .set(x, y + 1, z, 'oak_door', { facing, half: 'upper' });

// 7 wide (x 0..6), 5 deep (z 0..4): a plank floor in the ground, walls three high, a flat roof, a door to the south
function house(scene = land()) {
    scene.fill(0, GROUND, 0, 6, GROUND, 4, 'oak_planks')
        .fill(0, 64, 0, 6, 66, 4, 'oak_planks')
        .fill(1, 64, 1, 5, 66, 3, 'air')
        .fill(0, 67, 0, 6, 67, 4, 'oak_planks')
        .set(1, 64, 1, 'chest', { type: 'single' })
        .set(2, 64, 1, 'furnace')
        .set(5, 64, 1, 'red_bed', { part: 'foot' })
        .set(5, 64, 2, 'red_bed', { part: 'head' })
        .set(1, 65, 2, 'wall_torch');
    return door(scene, 3, 64, 4, 'north');
}

// an oak with its trunk at x, z, and a canopy of radius 1
function tree(scene, x, z) {
    scene.fill(x - 1, 67, z - 1, x + 1, 68, z + 1, 'oak_leaves', { persistent: false })
        .set(x, 69, z, 'oak_leaves', { persistent: false })
        .fill(x, 64, z, x, 67, z, 'oak_log');
    return scene;
}

const look = (scene, x1, y1, z1, x2, y2, z2, options) =>
    analyseBox(scene.read, { x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 }, options);
const select = (analysis, answers, options) => {
    const result = applyAnswers(analysis, answers, options);
    assert.equal(result.ok, true, result.error);
    return result.selection;
};
const doubtsOf = (analysis, kind) => analysis.doubts.filter(d => d.kind === kind);
const kinds = (analysis) => questionsFor(analysis).questions.map(q => q.kind);
const heapOf = (analysis, x, y, z) => {
    const at = `${x},${y},${z}`;
    if (analysis.built.has(at)) return 'built';
    if (analysis.surroundings.has(at)) return 'surroundings';
    return analysis.doubts.some(d => d.cells.some(c => c.x === x && c.y === y && c.z === z)) ? 'doubt' : 'nothing';
};

const treeScene = () => tree(house(), 8, 2);
const treeLook = () => look(treeScene(), -2, 63, -2, 10, 69, 7);

test('names that do not occur by themselves are built', () => {
    for (const name of ['oak_planks', 'glass', 'cobblestone', 'stripped_oak_log', 'oak_wood', 'smooth_sandstone', 'torch', 'chest'])
        assert.equal(natureOf(name), 'built', name);
    for (const name of ['stone', 'oak_log', 'oak_leaves', 'grass_block', 'iron_ore', 'poppy', 'water', 'farmland', 'dirt_path'])
        assert.notEqual(natureOf(name), 'built', name);
});

test('a plank house: the house is built, grass is surroundings, the tree is one doubt', () => {
    const analysis = treeLook();
    assert.equal(analysis.ok, true, analysis.error);
    assert.equal(heapOf(analysis, 0, 64, 0), 'built');
    assert.equal(heapOf(analysis, 3, 67, 2), 'built');
    assert.equal(heapOf(analysis, -2, 63, -2), 'surroundings');
    assert.equal(analysis.ground.level, GROUND);
    assert.equal(analysis.ground.varies, 0);
    assert.equal(analysis.doubts.length, 1);
    const [found] = analysis.doubts;
    assert.equal(found.kind, 'tree');
    assert.equal(found.count, 22);
    assert.equal(found.where, 'two blocks from the east wall');
    assert.equal(found.default, 'exclude');
    assert.equal(analysis.storeys, 1);
    assert.deepEqual(analysis.footprint.x, 7);
    assert.deepEqual(analysis.footprint.z, 5);
    assert.equal(analysis.rooms.length, 1);
});

test('the front is the side with the door, and the doorstep is the anchor', () => {
    const analysis = treeLook();
    assert.equal(analysis.entrances.length, 1);
    assert.equal(analysis.entrances[0].side, 'south');
    assert.deepEqual([analysis.front.side, analysis.front.clear], ['south', true]);
    assert.deepEqual(analysis.anchor, { x: 3, y: 64, z: 5 });
    assert.equal(analysis.floor, GROUND);
});

test('the read back names size, storeys, materials, front, entrance and what is in it', () => {
    const text = readBack(select(treeLook()));
    assert.match(text, /7 wide, 5 deep and 5 high, with one storey\./);
    assert.match(text, /Mostly \d+ oak planks, /);
    assert.match(text, /The front faces south\./);
    assert.match(text, /Entrance: an oak door on the south side\./);
    assert.match(text, /In it: 1 chest, 1 bed, 1 furnace, 1 light\./);
    assert.match(text, /Left out: an oak tree two blocks from the east wall, the surroundings \(grass block\)\./);
    assert.ok(text.length <= MAX_READ_BACK);
});

// the house on a stone foundation three deep with a room dug in it, and gravel leading to the door
function dugHouse() {
    const scene = house();
    scene.fill(0, 60, 0, 6, 62, 4, 'stone')
        .fill(1, 61, 1, 5, 62, 3, 'air')
        .set(1, 61, 1, 'torch')
        .fill(3, GROUND, 5, 3, GROUND, 8, 'gravel');
    return tree(scene, 8, 2);
}
const dugLook = () => look(dugHouse(), -2, 59, -2, 10, 69, 9);

test('foundation, cellar and path are doubts of their own, with sensible defaults', () => {
    const analysis = dugLook();
    assert.equal(analysis.ok, true, analysis.error);
    const questions = questionsFor(analysis).questions;
    assert.deepEqual(questions.map(q => [q.kind, q.default]),
        [['cellar', 'include'], ['foundation', 'include'], ['tree', 'exclude'], ['path', 'exclude']]);
    assert.equal(doubtsOf(analysis, 'cellar')[0].space, 29);
    assert.equal(doubtsOf(analysis, 'cellar')[0].depth, 2);
    assert.equal(doubtsOf(analysis, 'foundation')[0].count, 75);
    assert.equal(doubtsOf(analysis, 'path')[0].count, 4);
    assert.equal(heapOf(analysis, -2, 60, -2), 'surroundings');
    assert.deepEqual(questions.map(q => q.text), [
        'There is a cellar under it: 29 blocks of space with 1 built block in and around it. Is it part of the build? I would keep it.',
        'The build stands on 75 stone blocks in the ground that are not like the ground around. Keep them as a foundation? I would keep it.',
        'There is an oak tree two blocks from the east wall (22 blocks). Part of the build? I would leave it out.',
        'There is a gravel path of 4 blocks against the south wall, leading to the door. Part of the build? I would leave it out.',
    ]);
    assert.equal(readBack(select(analysis)),
        'It is 7 wide, 5 deep and 8 high, with one storey and a cellar. Mostly 128 oak planks, 75 stone, 2 torch, 1 chest, 1 furnace, 1 oak door. '
        + 'The front faces south. Entrance: an oak door on the south side. In it: 1 chest, 1 bed, 1 furnace, 2 lights. '
        + 'Left out: an oak tree two blocks from the east wall, a gravel path, the surroundings (dirt, stone). Shall I save it like this?');
});

test('the answers change what is selected and what is read back', () => {
    const analysis = dugLook();
    const usual = select(analysis);
    assert.equal(usual.box.min.y, 60);
    assert.equal(usual.include.has('8,64,2'), false);
    const changed = select(analysis, { cellar: 'exclude', foundation: 'exclude', tree1: 'include', path: 'include' });
    assert.equal(changed.box.min.y, GROUND);
    assert.deepEqual([changed.box.max.x, changed.box.max.z], [9, 8]);
    assert.equal(changed.include.has('8,64,2'), true);
    assert.equal(changed.include.has('1,61,1'), false);
    const text = readBack(changed);
    assert.doesNotMatch(text, /and a cellar/);
    assert.match(text, /4 oak log/);
    assert.notEqual(text, readBack(usual));
});

test('a wrong answer, side or analysis gets a sentence', () => {
    const analysis = treeLook();
    assert.match(applyAnswers(analysis, { pond: 'include' }).error, /no question "pond".*tree/);
    assert.match(applyAnswers(analysis, { tree: 'maybe' }).error, /include or exclude/);
    assert.match(applyAnswers(analysis, {}, { front: 'up' }).error, /north, south, east or west/);
    assert.equal(applyAnswers(undefined).ok, false);
});

test('the owner can choose another front or another box', () => {
    const analysis = treeLook();
    const turned = select(analysis, {}, { front: 'west' });
    assert.deepEqual(turned.anchor, { x: -1, y: 64, z: 2 });
    assert.match(readBack(turned), /5 wide, 7 deep.*The front faces west\./);
    const smaller = select(analysis, {}, { box: { min: { x: -1, y: 63, z: -1 }, max: { x: 6, y: 69, z: 5 } } });
    assert.deepEqual(smaller.analysis.doubts, []);
});

test('the template of a selection holds only what was selected, and the learned facts', () => {
    const selection = select(dugLook(), { path: 'include' });
    const template = captureTemplate(selectedReader(selection), selection.box.min, selection.box.max, { name: 'house' });
    assert.deepEqual(template.size, { x: 7, y: 8, z: 9 });
    assert.equal(template.materials.oak_log, undefined);
    assert.equal(template.materials.gravel, 4);
    assert.equal(template.materials.grass_block, undefined);
    const learned = keptFacts(selection);
    assert.deepEqual(validateTemplate({ ...template, learned }), []);
    assert.deepEqual(validateTemplate({ ...template, learned: 'yes' }), ['the learned facts are damaged']);
    assert.deepEqual(JSON.parse(JSON.stringify(learned)), learned);
    assert.equal(learned.front, 'south');
    assert.deepEqual(learned.anchor, { x: 3, y: 4, z: 5 });
    assert.equal(learned.floor, 3);
    assert.equal(learned.ground, 0);
    assert.equal(learned.fixtures.chests.length, 1);
    assert.equal(learned.fixtures.beds.length, 1);
    assert.deepEqual(learned.included_by_answer.map(e => [e.kind, e.blocks.length]), [['path', 4]]);
    assert.equal(learned.under.stone, 35);
    assert.equal(learned.under.dirt, 4);
    assert.ok(learned.around.grass_block > 0);
    const asked = learned.questions.find(q => q.id === 'path');
    assert.deepEqual(asked.answers, { path1: 'include' });
});

test('a house on a slope reports the varying ground', () => {
    const slope = land((x) => x > 6 ? GROUND - Math.min(3, x - 6) : GROUND);
    const analysis = look(house(slope), -1, 63, -1, 7, 67, 5);
    assert.ok(analysis.ground.varies >= 2);
    assert.match(analysis.warnings.join(' '), /uneven, it differs by 3 blocks/);
    assert.match(readBack(select(analysis)), /ground around it differs by 3 blocks/);
});

test('two storeys', () => {
    const scene = house()
        .fill(0, 68, 0, 6, 70, 4, 'oak_planks')
        .fill(1, 68, 1, 5, 70, 3, 'air')
        .fill(0, 71, 0, 6, 71, 4, 'oak_planks');
    const analysis = look(scene, -1, 63, -1, 7, 71, 5);
    assert.equal(analysis.storeys, 2);
    assert.deepEqual(analysis.floors, [63, 67]);
    assert.match(readBack(select(analysis)), /with two storeys\./);
});

test('two doors on different sides leave the front unclear until the owner stands somewhere', () => {
    const scene = door(house(), 6, 64, 2, 'west');
    const unclear = look(scene, -1, 63, -1, 7, 67, 5);
    assert.equal(unclear.front.clear, false);
    assert.deepEqual(unclear.front.candidates, ['south', 'east']);
    assert.match(readBack(select(unclear)), /The front could face south or east, which is it\?/);
    const settled = look(scene, -1, 63, -1, 7, 67, 5, { owner: { x: 12, y: 64, z: 2 } });
    assert.deepEqual([settled.front.side, settled.front.clear, settled.front.by], ['east', true, 'owner']);
    assert.deepEqual(settled.anchor, { x: 7, y: 64, z: 2 });
});

test('an open doorway two wide is an entrance, and a window is not', () => {
    const scene = land()
        .fill(0, GROUND, 0, 6, GROUND, 4, 'oak_planks')
        .fill(0, 64, 0, 6, 66, 4, 'oak_planks')
        .fill(1, 64, 1, 5, 66, 3, 'air')
        .fill(0, 67, 0, 6, 67, 4, 'oak_planks')
        .fill(2, 64, 4, 3, 65, 4, 'air')
        .set(0, 65, 2, 'glass_pane');
    const analysis = look(scene, -1, 63, -1, 7, 67, 5);
    assert.deepEqual(analysis.entrances.map(e => [e.type, e.side, e.width]), [['doorway', 'south', 2]]);
    assert.match(readBack(select(analysis)), /Entrance: an open doorway two wide on the south side\./);
});

test('a stone tower is built: it stands above the ground and terrain does not go on from it', () => {
    const tower = land()
        .fill(0, 64, 0, 4, 72, 4, 'stone')
        .fill(1, 64, 1, 3, 72, 3, 'air')
        .fill(0, 73, 0, 4, 73, 4, 'stone')
        .fill(2, 64, 4, 2, 65, 4, 'air');
    const analysis = look(tower, -3, 63, -3, 7, 73, 7);
    assert.equal(heapOf(analysis, 0, 70, 0), 'built');
    assert.equal(heapOf(analysis, -3, 63, -3), 'surroundings');
    assert.deepEqual(analysis.doubts, []);
    assert.equal(analysis.front.side, 'south');
});

test('growing from one wall block gives the whole house, and asks about the shed', () => {
    const scene = house();
    scene.fill(10, 64, 0, 12, 65, 2, 'spruce_planks').fill(-3, 64, 4, -3, 64, 6, 'oak_fence');
    tree(scene, 3, -3);
    const grown = growBox(scene.read, { x: 0, y: 65, z: 2 });
    assert.equal(grown.ok, true, grown.error);
    assert.deepEqual(grown.box, { min: { x: 0, y: 63, z: 0 }, max: { x: 6, y: 67, z: 4 } });
    assert.deepEqual(grown.near.map(n => [n.what, n.count, n.where]), [
        ['a structure (18 blocks, mostly spruce planks)', 18, 'four blocks from the east wall'],
        ['a fence or low wall', 3, 'three blocks from the west wall'],
    ]);
    const analysis = analyseSeed(scene.read, { x: 0, y: 65, z: 2 });
    assert.equal(analysis.ok, true, analysis.error);
    assert.deepEqual(kinds(analysis), ['apart', 'tree']);
    const question = questionsFor(analysis).questions[0];
    assert.equal(question.text, 'Not joined to it: a structure (18 blocks, mostly spruce planks) four blocks from the east wall and a fence or low wall three blocks from the west wall. Take any of that too? I would leave it out.');
    const usual = select(analysis);
    assert.deepEqual(usual.box, grown.box);
    const withShed = select(analysis, { apart1: 'include' });
    assert.equal(withShed.box.max.x, 12);
    assert.equal(withShed.include.has('-3,64,4'), false);
});

test('growing takes in stone walls between a floor and a roof', () => {
    const scene = house();
    for (const [x1, z1, x2, z2] of [[0, 0, 6, 0], [0, 4, 6, 4], [0, 1, 0, 3], [6, 1, 6, 3]])
        scene.fill(x1, 64, z1, x2, 66, z2, 'stone');
    door(scene, 3, 64, 4, 'north');
    const grown = growBox(scene.read, { x: 3, y: 67, z: 2 });
    assert.deepEqual(grown.box, { min: { x: 0, y: 63, z: 0 }, max: { x: 6, y: 67, z: 4 } });
});

test('growing stops at its cap with a sentence, and needs a block to start from', () => {
    const scene = house();
    const capped = growBox(scene.read, { x: 0, y: 65, z: 2 }, { maxBlocks: 20 });
    assert.equal(capped.ok, false);
    assert.match(capped.error, /^I stopped at \d+ joined blocks/);
    assert.match(growBox(scene.read, { x: 3, y: 65, z: 2 }).error, /only air/);
    assert.match(growBox(scene.unload(0, 65, 2).read, { x: 0, y: 65, z: 2 }).error, /not loaded/);
    assert.equal(growBox(scene.read, {}).ok, false);
    assert.equal(analyseSeed(() => { throw new Error('gone'); }, { x: 0, y: 0, z: 0 }).ok, false);
});

// every kind of doubt at once
function busy() {
    const scene = dugHouse();
    scene.fill(-2, 64, 0, -2, 64, 2, 'oak_leaves', { persistent: true })
        .set(-1, 64, 4, 'poppy')
        .fill(1, GROUND, -2, 2, GROUND, -2, 'farmland').fill(1, 64, -2, 2, 64, -2, 'wheat')
        .fill(5, GROUND, -2, 6, GROUND, -2, 'water')
        .fill(-2, GROUND, 6, -1, GROUND, 6, 'red_sand')
        .set(7, 64, 4, 'dirt');
    return scene;
}

test('many doubts are capped, and the rest take their default', () => {
    const analysis = look(busy(), -3, 59, -3, 10, 69, 9);
    const { questions, rest } = questionsFor(analysis);
    assert.equal(questions.length, MAX_QUESTIONS);
    assert.deepEqual(questions.map(q => q.kind), ['cellar', 'foundation', 'farm', 'tree', 'hedge', 'ground']);
    assert.deepEqual(rest.kinds, ['path', 'pond', 'patch', 'plants']);
    assert.equal(rest.text, 'Also four smaller doubts, which I will settle myself unless you say: the path (leave out), water (leave out), ground patches (leave out), plants (keep).');
    const selection = select(analysis);
    assert.equal(selection.include.has('-1,64,4'), true);
    assert.equal(selection.include.has('5,63,-2'), false);
    assert.equal(select(analysis, { pond: 'include' }).include.has('5,63,-2'), true);
    assert.ok(readBack(selection).length <= MAX_READ_BACK);
    // what was never asked about is still named and recorded
    assert.match(readBack(selection), /Left out: .*1 dirt block against .*water two blocks from the north wall/);
    assert.equal(keptFacts(selection).questions.length, 10);
});

test('unloaded positions are reported and never taken for air', () => {
    const scene = house().unload(0, 65, 2).unload(7, 65, 2);
    const analysis = look(scene, -1, 63, -1, 7, 67, 5);
    assert.equal(analysis.unloaded, 2);
    assert.match(analysis.warnings[0], /^2 positions of the box are not loaded/);
    // the room is next to something unseen, so it is not claimed to be shut
    assert.deepEqual(analysis.rooms, []);
    const selection = select(analysis);
    assert.match(readBack(selection), /^Part of it is not loaded/);
    assert.equal(selectedReader(selection)(0, 65, 2), null);
});

test('a box with nothing in it, or too large a box, gets a sentence', () => {
    assert.match(look(land(), 0, 70, 0, 3, 72, 3).error, /nothing but air/);
    assert.match(look(land(), 0, 0, 0, 100, 100, 100).error, /too large/);
    assert.match(analyseBox(land().read, {}, {}).error, /corners/);
});

test('the same scene gives the same result', () => {
    const run = () => {
        const analysis = look(busy(), -3, 59, -3, 10, 69, 9);
        const selection = select(analysis);
        return [questionsFor(analysis), readBack(selection), keptFacts(selection)];
    };
    assert.deepEqual(run(), run());
});
