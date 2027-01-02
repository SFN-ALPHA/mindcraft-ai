import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { gzipSync } from 'zlib';
import minecraftData from 'minecraft-data';
import nbt from 'prismarine-nbt';
import {
    checkText, copyTemplate, emptyTemplate, isImported, problemsText, readEntry, replaceBlocks, resizeTemplate, setBox,
    templateProblems, turnTemplate, unplaceable, writeLayer,
} from '../../src/fork/templates/edit.js';
import { templateFromStructure } from '../../src/fork/templates/structure_nbt.js';
import { blockAt, describeTemplate, nonAirBlocks, sourceOf, validateTemplate } from '../../src/fork/templates/template.js';

const registry = minecraftData('26.1');

const empty = (x = 3, y = 3, z = 3) => emptyTemplate({ name: 'hut', x, y, z }).template;
const count = (template) => [...nonAirBlocks(template)].length;
const names = (template) => template.palette;

// one template made by a chain of edits, each of which must succeed
function make(template, ...edits) {
    return edits.reduce((now, [edit, args]) => {
        const result = edit(now, args, registry);
        assert.equal(result.error, undefined, result.error);
        assert.deepEqual(validateTemplate(result.template), []);
        return result.template;
    }, template);
}
const set = (from, to, block, hollow) => [setBox, { from, to, block, hollow }];
const layer = (y, rows, legend, up_to) => [writeLayer, { y, rows, legend, up_to }];
const problems = (template) => templateProblems(template, registry).map(p => `${p.x},${p.y},${p.z} ${p.text}`);

test('an empty template is air of the size asked for, and a bad size is refused', () => {
    const template = empty(4, 2, 3);
    assert.deepEqual(validateTemplate(template), []);
    assert.deepEqual(template.size, { x: 4, y: 2, z: 3 });
    assert.equal(count(template), 0);
    assert.match(emptyTemplate({ name: 'a', x: 0, y: 1, z: 1 }).error, /1 or more/);
    assert.match(emptyTemplate({ name: 'a', x: 100, y: 100, z: 100 }).error, /100000 at most/);
});

test('a written block is filled with its defaults, and a wrong one is told why', () => {
    assert.equal(readEntry('minecraft:oak_stairs[facing=east]', registry).entry,
        'oak_stairs[facing=east,half=bottom,shape=straight,waterlogged=false]');
    assert.equal(readEntry('oak_door[half=upper, hinge=right]', registry).entry,
        'oak_door[facing=north,half=upper,hinge=right,open=false,powered=false]');
    assert.equal(readEntry('snow', registry).entry, 'snow[layers=1]');
    assert.equal(readEntry('oak_planks', registry).entry, 'oak_planks');
    assert.equal(readEntry('air', registry).entry, 'air');
    assert.match(readEntry('oak_plank', registry).error, /no block called oak_plank. Did you mean oak_planks\?/);
    assert.match(readEntry('oak_planks[facing=north]', registry).error, /no property facing. It has none/);
    assert.match(readEntry('oak_stairs[facing=up]', registry).error, /facing of oak_stairs can not be up. It can be north, south, west, east/);
    assert.match(readEntry('oak stairs!', registry).error, /is not a block/);
});

test('a box is set, whole or as its faces, and what was there is counted', () => {
    const template = empty();
    const full = setBox(template, { from: [2, 0, 2], to: [0, 0, 0], block: 'cobblestone' }, registry);
    assert.equal(full.changed, 9);
    assert.deepEqual(full.was, { air: 9 });
    assert.equal(count(template), 0, 'the argument is left alone');
    const shell = setBox(full.template, { from: [0, 0, 0], to: [2, 2, 2], block: 'oak_planks', hollow: true }, registry);
    assert.equal(shell.changed, 26);
    assert.deepEqual(shell.was, { air: 17, cobblestone: 9 });
    assert.equal(blockAt(shell.template, 1, 1, 1).name, 'air');
    assert.deepEqual(shell.template.materials, { oak_planks: 26 });
    const again = setBox(shell.template, { from: [0, 0, 0], to: [0, 0, 0], block: 'oak_planks' }, registry);
    assert.deepEqual([again.changed, again.same], [0, 1]);
    assert.match(setBox(template, { from: [0, 0, 0], to: [3, 0, 0], block: 'stone' }, registry).error, /reaches outside.*x runs 0 to 2/);
});

test('a layer is written from rows and a legend, up to another layer too, and mistakes are told', () => {
    const result = writeLayer(empty(3, 3, 2), { y: 1, rows: 'AAA/A.A', legend: 'A=oak_planks', up_to: 2 }, registry);
    assert.equal(result.changed, 10);
    assert.deepEqual(result.used, ['A=oak_planks']);
    assert.equal(count(result.template), 10);
    assert.equal(blockAt(result.template, 1, 2, 1).name, 'air');
    assert.equal(blockAt(result.template, 0, 0, 0).name, 'air');
    const kept = writeLayer(result.template, { y: 1, rows: '~_~\n~~B', legend: 'B=glass, C=stone' }, registry);
    assert.deepEqual([kept.changed, kept.same], [2, 0]);
    assert.equal(blockAt(kept.template, 1, 1, 0).name, 'structure_void');
    assert.equal(blockAt(kept.template, 2, 1, 1).name, 'glass');
    assert.equal(blockAt(kept.template, 0, 1, 0).name, 'oak_planks');

    const bad = (args) => writeLayer(empty(3, 3, 2), { y: 0, rows: 'AAA/AAA', legend: 'A=stone', ...args }, registry).error;
    assert.match(bad({ rows: 'AAA' }), /There are 1 rows, but a layer is 2 rows .* of 3 symbols/);
    assert.match(bad({ rows: 'AAA/AA' }), /Row z=1 is "AA", 2 symbols/);
    assert.match(bad({ rows: 'AAA/ABC' }), /The legend has no B C/);
    assert.match(bad({ legend: 'A stone' }), /can not read "A" in the legend/);
    assert.match(bad({ legend: 'A=stone ~=dirt' }), /leave the cell as it is/);
    assert.match(bad({ legend: 'A=stone .=dirt' }), /\. always means air/);
    assert.match(bad({ legend: 'A=stone A=dirt' }), /two blocks/);
    assert.match(bad({ legend: 'A=ston' }), /no block called ston/);
    assert.match(bad({ y: 3 }), /There is no layer 3/);
    assert.match(bad({ y: 1, up_to: 0 }), /below layer 1/);
});

test('a layer read from describeTemplate, changed and written back keeps what the legend does not say', () => {
    const template = make(empty(3, 2, 2),
        set([0, 0, 0], [2, 0, 1], 'oak_stairs[facing=east,shape=inner_left]'),
        set([0, 1, 0], [0, 1, 0], 'oak_door[facing=west,half=lower,hinge=right]'),
        set([1, 1, 0], [1, 1, 0], 'oak_fence[east=true]'),
        set([2, 1, 1], [2, 1, 1], 'structure_void'));
    for (const y of [0, 1]) {
        const text = describeTemplate(template, { layer: y });
        const legend = text.match(/Map legend: (.*)/)[0];
        const rows = text.split(`layer ${y}:\n`)[1];
        const same = writeLayer(template, { y, rows, legend }, registry);
        assert.equal(same.error, undefined, same.error);
        assert.equal(same.changed, 0, text);
    }
    const text = describeTemplate(template, { layer: 1 });
    const rows = text.split('layer 1:\n')[1].split('\n');
    rows[1] = 'N' + rows[1].slice(1);
    const edited = writeLayer(template, { y: 1, rows: rows.join('/'), legend: `${text.match(/Map legend: (.*)/)[0]} N=glass` }, registry);
    assert.equal(edited.changed, 1);
    assert.equal(blockAt(edited.template, 0, 1, 1).name, 'glass');
    assert.equal(blockAt(edited.template, 0, 1, 0).properties.hinge, 'right');
    assert.equal(blockAt(edited.template, 1, 1, 0).properties.east, true);
});

test('one block is replaced by another, with the properties both have', () => {
    const template = make(empty(),
        set([0, 0, 0], [0, 0, 0], 'oak_stairs[facing=west,half=top,shape=outer_right]'),
        set([1, 0, 0], [1, 0, 0], 'oak_stairs[facing=south]'),
        set([2, 0, 0], [2, 0, 0], 'oak_planks'));
    const result = replaceBlocks(template, { from: 'oak_stairs', to: 'spruce_stairs' }, registry);
    assert.deepEqual([result.found, result.changed], [2, 2]);
    assert.deepEqual(blockAt(result.template, 0, 0, 0),
        { name: 'spruce_stairs', properties: { facing: 'west', half: 'top', shape: 'outer_right', waterlogged: false } });
    assert.ok(!names(result.template).some(entry => entry.startsWith('oak_stairs')));
    const one = replaceBlocks(template, { from: 'oak_stairs[facing=south]', to: 'oak_slab' }, registry);
    assert.equal(one.changed, 1);
    assert.equal(blockAt(one.template, 1, 0, 0).properties.type, 'bottom');
    assert.equal(replaceBlocks(template, { from: 'oak_planks', to: 'air' }, registry).changed, 1);
    assert.match(replaceBlocks(template, { from: 'stone', to: 'dirt' }, registry).error, /no stone. It holds oak_stairs, oak_planks/);
    assert.match(replaceBlocks(template, { from: 'oak_planks', to: 'nothing' }, registry).error, /no block called nothing/);
});

test('signs go with their blocks, and of the learned facts only the front stays', () => {
    const template = make(empty(2, 1, 1), set([1, 0, 0], [1, 0, 0], 'oak_sign'));
    template.signs = [{ x: 1, y: 0, z: 0, front: 'Home', back: '' }];
    template.learned = { front: 'north', anchor: { x: 1, y: 0, z: 0 } };
    const swapped = replaceBlocks(template, { from: 'oak_sign', to: 'spruce_sign' }, registry).template;
    assert.deepEqual(swapped.signs, template.signs);
    assert.deepEqual(swapped.learned, { front: 'north' });
    assert.equal(replaceBlocks(template, { from: 'oak_sign', to: 'stone' }, registry).template.signs, undefined);
    assert.deepEqual(resizeTemplate(template, { west: 2 }, registry).template.signs, [{ x: 3, y: 0, z: 0, front: 'Home', back: '' }]);
    assert.equal(resizeTemplate(template, { east: -1 }, registry).template.signs, undefined);
});

test('a template is grown and cropped on any side, and its place moves with its corner', () => {
    const template = make(empty(2, 2, 2), set([0, 0, 0], [1, 0, 1], 'stone'));
    const grown = resizeTemplate(template, { west: 1, up: 2, north: 1 }, registry);
    assert.deepEqual(grown.template.size, { x: 3, y: 4, z: 3 });
    assert.deepEqual([grown.added, grown.removed, grown.lost], [28, 0, {}]);
    assert.equal(blockAt(grown.template, 1, 0, 1).name, 'stone');
    assert.equal(blockAt(grown.template, 0, 0, 0).name, 'air');
    assert.deepEqual(grown.template.captured.origin, { x: -1, y: 0, z: -1 });
    const cropped = resizeTemplate(template, { east: -1, down: -1, up: 1 }, registry);
    assert.deepEqual(cropped.template.size, { x: 1, y: 2, z: 2 });
    assert.deepEqual(cropped.lost, { stone: 4 });
    assert.match(resizeTemplate(template, { west: -2 }, registry).error, /every side needs at least 1/);
    assert.match(resizeTemplate(template, { up: 100000 }, registry).error, /100000 at most/);
});

test('a template is turned by quarter turns', () => {
    const template = make(empty(2, 1, 1), set([0, 0, 0], [0, 0, 0], 'oak_stairs[facing=north]'));
    const turned = turnTemplate(template, 5);
    assert.equal(turned.turns, 1);
    assert.deepEqual(turned.template.size, { x: 1, y: 1, z: 2 });
    assert.equal(blockAt(turned.template, 0, 0, 0).properties.facing, 'east');
    assert.equal(turnTemplate(template, -4).turns, 0);
});

test('a structure of the game is told apart, and a copy of it is not', () => {
    const structure = gzipSync(Buffer.from(nbt.writeUncompressed(nbt.comp({
        DataVersion: nbt.int(4790),
        size: nbt.list(nbt.int([1, 1, 1])),
        palette: nbt.list(nbt.comp([{ Name: nbt.string('minecraft:stone') }])),
        blocks: nbt.list(nbt.comp([{ pos: nbt.list(nbt.int([0, 0, 0])), state: nbt.int(0) }])),
    }, ''), 'big')));
    const imported = templateFromStructure(structure, { name: 'vanilla_stone' });
    assert.equal(isImported(imported), true);
    const copy = copyTemplate(imported, 'mine').template;
    assert.equal(isImported(copy), false);
    assert.equal(copy.name, 'mine');
    assert.match(copy.notes, /Copied from vanilla_stone/);
    assert.equal(isImported(empty()), false);
    assert.deepEqual([imported.source, copy.source, empty().source], ['imported', 'designed', 'designed']);
});

test('a template says where it came from if that was not the world, also one saved before the mark', () => {
    const designed = empty(1, 1, 1);
    assert.match(describeTemplate(designed), /\nDesigned [^\n]+, so it has no place in the world\.\nMaterials/);
    assert.doesNotMatch(describeTemplate(designed), /Captured|\(0, 0, 0\)/);

    const captured = { ...designed, source: undefined };
    assert.equal(sourceOf(captured), null);
    assert.match(describeTemplate(captured), /\nCaptured [^\n]+ at \(0, 0, 0\) in overworld\./);

    const old = (notes) => ({ ...captured, notes });
    const imported = old('Imported from the game\'s own structure files, so it has no place in the world.');
    assert.equal(sourceOf(imported), 'imported');
    assert.equal(isImported(imported), true);
    assert.match(describeTemplate(imported), /\nImported [^\n]+ from the game's own structure files, so it has no place in the world\.\nMaterials/);
    assert.equal(sourceOf(old('Designed, so it has no place in the world.')), 'designed');
    assert.equal(sourceOf(old('Copied from x, a structure of the game, so it has no place in the world.')), 'designed');
    assert.deepEqual(validateTemplate(imported), []);
    assert.match(validateTemplate({ ...designed, source: 'guessed' }).join(), /neither designed nor imported/);
});

test('what the builder cannot place is counted by kind and said apart from the problems', () => {
    const template = make(empty(4, 3, 1),
        set([0, 0, 0], [1, 0, 0], 'oak_sign'),
        set([2, 0, 0], [2, 0, 0], 'rail'),
        set([3, 0, 0], [3, 0, 0], 'oak_door'),
        set([3, 1, 0], [3, 1, 0], 'oak_door[half=upper]'));
    assert.deepEqual(unplaceable(template, registry), { oak_sign: 2, rail: 1 });
    assert.equal(checkText(template, registry, 5),
        'No problems found.\nThe builder cannot place yet: 2 oak_sign, 1 rail. They are left out when this is built.');

    // a state it cannot reach counts, what the world sets by itself does not
    const states = make(empty(4, 2, 1),
        set([0, 0, 0], [0, 0, 0], 'oak_stairs[facing=east,shape=inner_left]'),
        set([1, 0, 0], [1, 0, 0], 'candle[candles=3]'),
        set([2, 0, 0], [2, 0, 0], 'oak_trapdoor[half=top,open=true]'),
        set([3, 1, 0], [3, 1, 0], 'sand'));
    assert.deepEqual(unplaceable(states, registry), { candle: 1 });
    assert.match(checkText(states, registry, 5),
        /^1 problem:[\s\S]*sand would fall[\s\S]*\nThe builder cannot place yet: 1 candle\. It is left out when this is built\.$/);
    assert.equal(checkText(empty(), registry, 5), 'No problems found.');
});

test('the check finds halves that are missing or disagree', () => {
    const template = make(empty(4, 3, 3),
        set([0, 0, 0], [0, 0, 0], 'oak_door[facing=north]'),
        set([1, 0, 0], [1, 0, 0], 'oak_door[facing=north]'),
        set([1, 1, 0], [1, 1, 0], 'oak_door[facing=east,half=upper]'),
        set([2, 1, 0], [2, 1, 0], 'sunflower[half=upper]'),
        set([0, 0, 2], [0, 0, 2], 'red_bed[facing=east,part=foot]'),
        set([3, 0, 2], [3, 0, 2], 'red_bed[facing=east,part=head]'));
    assert.deepEqual(problems(template), [
        '0,0,0 the upper half of this oak_door is missing above it.',
        '1,0,0 the two halves of this oak_door differ in facing.',
        '0,0,2 the head of this red_bed is missing to its east.',
        '3,0,2 the foot of this red_bed is missing to its west.',
        '2,1,0 the lower half of this sunflower is missing below it.',
    ]);
    const whole = make(empty(2, 2, 1),
        set([0, 0, 0], [0, 0, 0], 'oak_door'), set([0, 1, 0], [0, 1, 0], 'oak_door[half=upper]'));
    assert.deepEqual(problems(whole), []);
});

test('the check finds what would fall or drop, and what is not a block', () => {
    const template = make(empty(3, 3, 3),
        set([0, 1, 0], [0, 1, 0], 'sand'),
        set([1, 0, 0], [1, 0, 0], 'gravel'),
        set([2, 1, 0], [2, 1, 0], 'torch'),
        set([0, 1, 1], [0, 1, 1], 'wall_torch[facing=east]'),
        set([2, 1, 1], [2, 1, 1], 'lantern[hanging=true]'),
        set([1, 2, 2], [1, 2, 2], 'ladder[facing=north]'));
    assert.deepEqual(problems(template), [
        '0,1,0 sand would fall: there is no block under it.',
        '2,1,0 torch would not stay: there is no block under it.',
        '0,1,1 wall_torch would not stay: there is no block behind it, to its west (that is outside the template).',
        '2,1,1 lantern would not stay: there is no block above it.',
        '1,2,2 ladder would not stay: there is no block behind it, to its south (that is outside the template).',
    ]);
    const held = make(empty(3, 3, 1),
        set([0, 0, 0], [2, 0, 0], 'stone'),
        set([0, 1, 0], [0, 1, 0], 'sand'),
        set([1, 1, 0], [1, 1, 0], 'oak_button[face=floor]'),
        set([2, 1, 0], [2, 2, 0], 'stone'),
        set([1, 2, 0], [1, 2, 0], 'wall_torch[facing=west]'));
    assert.deepEqual(problems(held), []);

    const odd = { ...empty(2, 1, 1), palette: ['no_such_block', 'stone[facing=up]'], blocks: [[1, 0], [1, 1]] };
    assert.deepEqual(problems(odd), [
        '0,0,0 There is no block called no_such_block.',
        '1,0,0 stone has no property facing. It has none.',
    ]);
});

test('a long list of problems is cut, and says how many more there are', () => {
    const template = make(empty(9, 2, 1), set([0, 1, 0], [8, 1, 0], 'sand'));
    const text = problemsText(templateProblems(template, registry), 3);
    assert.match(text, /^9 problems:\n- \(0, 1, 0\): sand would fall/);
    assert.match(text, /\.\.\. and 6 more\.$/);
    assert.equal(problemsText([], 3), 'No problems found.');
});
