import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { gzipSync } from 'zlib';
import nbt from 'prismarine-nbt';
import { sameKind, templateFromStructure } from '../../src/fork/templates/structure_nbt.js';
import {
    blockAt, compareTemplate, describeTemplate, materialsFor, MAX_VOLUME, nonAirBlocks, validateTemplate,
} from '../../src/fork/templates/template.js';

const strings = (object) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, nbt.string(value)]));
const ints = (values) => nbt.list(nbt.int(values));

// how a palette entry is keyed up to 26.1.2, and from 26.4
const OLD = { name: 'Name', properties: 'Properties' };
const NEW = { name: 'id', properties: 'properties' };

// a structure file built here: palette as [name, properties], blocks as [pos, state, block entity]
function structure({ size, palette, blocks, palettes = false, version = 4790, keys = OLD }) {
    const states = nbt.list(nbt.comp(palette.map(([name, properties]) => ({
        [keys.name]: nbt.string(`minecraft:${name}`),
        ...(properties && { [keys.properties]: nbt.comp(strings(properties)) }),
    }))));
    return gzipSync(nbt.writeUncompressed(nbt.comp({
        DataVersion: nbt.int(version),
        size: ints(size),
        ...(palettes ? { palettes: nbt.list({ type: 'list', value: [states.value] }) } : { palette: states }),
        blocks: nbt.list(nbt.comp(blocks.map(([pos, state, entity]) => ({
            pos: ints(pos), state: nbt.int(state), ...(entity && { nbt: nbt.comp(entity) }),
        })))),
    }, ''), 'big'));
}

const HOUSE = {
    size: [3, 2, 2],
    palette: [['cobblestone'], ['oak_stairs', { half: 'bottom', facing: 'east' }], ['air'], ['jigsaw', { orientation: 'up_north' }],
        ['structure_void'], ['oak_wall_sign', { facing: 'south' }]],
    blocks: [
        [[0, 0, 0], 0], [[1, 0, 0], 1], [[2, 0, 0], 2], [[0, 0, 1], 3, { final_state: nbt.string('minecraft:oak_stairs[half=top,facing=west]') }],
        [[1, 0, 1], 4],
        [[0, 1, 0], 5, { front_text: nbt.comp({ messages: nbt.list(nbt.string(['Smith', '', '', ''])) }) }],
        [[1, 1, 0], 3, { final_state: nbt.string('minecraft:cobblestone') }],
    ],
};

test('a structure file becomes a template: listed blocks, jigsaws as what they turn into, the rest left alone', () => {
    const template = templateFromStructure(structure(HOUSE), { name: 'house' });
    assert.equal(template.error, undefined);
    assert.deepEqual(validateTemplate(template), []);
    assert.deepEqual(template.size, { x: 3, y: 2, z: 2 });
    assert.deepEqual(blockAt(template, 1, 0, 0), { name: 'oak_stairs', properties: { facing: 'east', half: 'bottom' } });
    assert.deepEqual(blockAt(template, 0, 0, 1), { name: 'oak_stairs', properties: { facing: 'west', half: 'top' } });
    assert.equal(blockAt(template, 0, 1, 0).name, 'oak_wall_sign');
    assert.equal(blockAt(template, 1, 1, 0).name, 'cobblestone');
    assert.equal(blockAt(template, 2, 0, 0).name, 'air', 'listed air is air');
    for (const [x, y, z] of [[1, 0, 1], [2, 0, 1], [2, 1, 0], [0, 1, 1]])
        assert.equal(blockAt(template, x, y, z).name, 'structure_void');
    assert.deepEqual(template.signs, [{ x: 0, y: 1, z: 0, front: 'Smith', back: '' }]);
    assert.deepEqual(template.materials, { cobblestone: 2, oak_stairs: 2, oak_sign: 1 });
});

test('structure_void is no block to build, no material and nothing to compare', () => {
    const template = templateFromStructure(structure(HOUSE), { name: 'house' });
    assert.equal([...nonAirBlocks(template)].length, 5);
    assert.equal(materialsFor(template).items.structure_void, undefined);
    assert.equal(materialsFor(template).not_items.structure_void, undefined);
    const text = describeTemplate(template);
    assert.match(text, /3 x 2 x 2 \(x by y by z\), 5 blocks/);
    assert.match(text, /_=whatever is there/);
    assert.doesNotMatch(text, /structure_void/);
    assert.match(text, /layer 0:\nAB\.\nC__/);

    // a world that has stone wherever the template does not care
    const world = (x, y, z) => {
        const want = blockAt(template, x, y, z);
        return want.name === 'structure_void' ? { name: 'stone', properties: {} } : want;
    };
    const result = compareTemplate(template, world, { x: 0, y: 0, z: 0 });
    assert.deepEqual([result.matching, result.missing, result.extra, result.wrong], [6, 0, 0, 0]);
});

test('the first of several palettes is taken, and older sign text is read', () => {
    const old = templateFromStructure(structure({
        size: [1, 1, 1], palette: [['oak_sign', { rotation: '0' }]], palettes: true, version: 3000,
        blocks: [[[0, 0, 0], 0, { Text1: nbt.string('{"text":"Inn"}') }]],
    }), { name: 'sign' });
    assert.deepEqual(old.palette, ['oak_sign[rotation=0]']);
    assert.deepEqual(old.signs, [{ x: 0, y: 0, z: 0, front: 'Inn', back: '' }]);
});

test('the palette of 26.4, keyed id and properties, reads as the older one does', () => {
    const now = new Date(0);
    const older = templateFromStructure(structure(HOUSE), { name: 'house', now });
    const newer = templateFromStructure(structure({ ...HOUSE, keys: NEW, version: 5136 }), { name: 'house', now });
    assert.equal(newer.error, undefined);
    assert.deepEqual(newer, older);

    const several = templateFromStructure(structure({
        size: [1, 1, 1], palette: [['oak_log', { axis: 'x' }]], blocks: [[[0, 0, 0], 0]], palettes: true, keys: NEW,
    }), { name: 'log' });
    assert.deepEqual(several.palette, ['oak_log[axis=x]']);
});

test('a palette that is not understood is refused, not imported as blocks without a name', () => {
    const one = { size: [1, 1, 1], palette: [['stone']], blocks: [[[0, 0, 0], 0]] };
    const read = (extra) => templateFromStructure(structure({ ...one, ...extra }), { name: 'x' });
    const noName = read({ keys: { name: 'block', properties: 'properties' } });
    assert.match(noName.error, /palette entry 0 has no block name/);
    assert.equal(noName.unread, true);
    assert.match(read({ palette: [['stone'], ['Not A Block']] }).error, /palette entry 1 has no block name/);
    const states = read({ palette: [['oak_log', { axis: 'x' }]], keys: { name: 'id', properties: 'state' } });
    assert.match(states.error, /palette entry 0 \(oak_log\) has the unknown key state/);
    assert.equal(states.unread, true);
});

test('what is not a sound structure is refused with a reason, never thrown', () => {
    const good = structure(HOUSE);
    const refused = (buffer, reason) => assert.match(templateFromStructure(buffer, { name: 'x' }).error ?? '', reason);
    refused(Buffer.from('not a structure'), /damaged or not a structure/);
    refused(good.subarray(0, good.length / 2), /damaged/);
    refused(gzipSync(Buffer.from([10, 0, 0, 3, 0, 9])), /damaged|not a structure/);
    refused(gzipSync(nbt.writeUncompressed(nbt.comp({ DataVersion: nbt.int(1) }, ''), 'big')), /not a structure file/);
    refused(undefined, /damaged/);
    refused(structure({ size: [MAX_VOLUME, 2, 1], palette: [['stone']], blocks: [[[0, 0, 0], 0]] }), /too large/);
    refused(structure({ size: [1, 1, 1], palette: [['stone']], blocks: [[[5, 0, 0], 0]] }), /outside its size/);
    refused(structure({ size: [1, 1, 1], palette: [['stone']], blocks: [[[0, 0, 0], 4]] }), /outside its palette/);
    refused(structure({ size: [1, 1, 1], palette: [['stone']], blocks: [[[0, 0, 0], 0], [[0, 0, 0], 0]] }),
        /lists 2 blocks, and its size holds 1/);
    refused(structure({ size: [1, 1, 1], palette: [['air']], blocks: [[[0, 0, 0], 0]] }), /no blocks/);
});

test('aged blocks stand for the ones in the file', () => {
    assert.ok(sameKind('cobblestone', 'mossy_cobblestone'));
    assert.ok(sameKind('cracked_stone_bricks', 'mossy_stone_bricks'));
    assert.ok(sameKind('dirt_path', 'grass_block'));
    assert.ok(sameKind('oak_planks', 'oak_planks'));
    assert.ok(!sameKind('cobblestone', 'stone_bricks'));
    assert.ok(!sameKind('cobblestone_stairs', 'cobblestone'));
});
