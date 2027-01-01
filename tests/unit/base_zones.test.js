// The zones the owner marked, as pure functions: where a box ends, and what a farm inside a protected zone allows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CROPS, contains, cropBlock, isCrop, verdict, zonesAt } from '../../src/jarvis/base/zones.js';

const at = (x, y, z) => ({ x, y, z });
const home = { name: 'home', kind: 'protected', dimension: 'overworld', box: [[100, 60, -50], [140, 90, -20]] };
const field = { name: 'wheat field', kind: 'farm', crop: 'wheat', dimension: 'overworld', box: [[104, 63, -48], [112, 64, -40]] };
const dig = (zones, position, block = 'stone', dimension = 'overworld') => verdict(zones, dimension, position, { action: 'dig', block }).allowed;
const place = (zones, position, block = 'stone', dimension = 'overworld') => verdict(zones, dimension, position, { action: 'place', block }).allowed;

test('a box includes every face, edge and corner, and nothing one step outside', () => {
    const [lo, hi] = home.box;
    const picks = (i) => [lo[i] - 1, lo[i], Math.floor((lo[i] + hi[i]) / 2), hi[i], hi[i] + 1];
    for (const x of picks(0)) for (const y of picks(1)) for (const z of picks(2)) {
        const inside = x >= lo[0] && x <= hi[0] && y >= lo[1] && y <= hi[1] && z >= lo[2] && z <= hi[2];
        assert.equal(contains(home.box, at(x, y, z)), inside, `${x}, ${y}, ${z}`);
        assert.equal(dig([home], at(x, y, z)), !inside, `${x}, ${y}, ${z}`);
        assert.equal(place([home], at(x, y, z)), !inside, `${x}, ${y}, ${z}`);
    }
});

test('a one-block box, in negative coordinates', () => {
    const one = [[-7, -3, -9], [-7, -3, -9]];
    assert.ok(contains(one, at(-7, -3, -9)));
    for (const [dx, dy, dz] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]])
        assert.ok(!contains(one, at(-7 + dx, -3 + dy, -9 + dz)), `${dx}, ${dy}, ${dz}`);
    // a point is in the block it stands in
    assert.ok(contains(one, at(-6.1, -2.5, -8.9)));
    assert.ok(!contains(one, at(-7.1, -3, -9)));
});

test('a box given larger corner first still holds its blocks', () => {
    assert.ok(contains([[5, 5, 5], [1, 1, 1]], at(3, 3, 3)));
});

test('no zones, and farm or storage zones alone, protect nothing', () => {
    assert.ok(dig([], at(105, 64, -45)));
    assert.ok(dig([field, { ...home, kind: 'storage' }], at(105, 64, -45)));
    assert.ok(place([field], at(105, 64, -45), 'cobblestone'));
});

test('overlapping zones: any protected one refuses, and the verdict names it', () => {
    const shed = { ...home, name: 'shed', box: [[130, 60, -30], [150, 70, -20]] };
    assert.equal(dig([home, shed], at(145, 65, -25)), false);
    assert.equal(dig([home, shed], at(101, 65, -45)), false);
    assert.equal(zonesAt([home, shed], 'overworld', at(135, 65, -25)).length, 2);
    const answer = verdict([shed], 'overworld', at(145, 65, -25), { action: 'dig', block: 'stone' });
    assert.equal(answer.zone, shed);
    assert.equal(answer.reason, '(145, 65, -25) is inside the protected zone "shed"');
});

test('only zones of the bot\'s dimension count, and an unknown dimension counts them all', () => {
    const inside = at(120, 70, -30);
    assert.ok(dig([home], inside, 'stone', 'the_nether'));
    assert.ok(!dig([home], inside, 'stone', 'minecraft:overworld'));
    assert.ok(!dig([{ ...home, dimension: 'minecraft:the_end' }], inside, 'stone', 'the_end'));
    for (const unknown of [undefined, null, '']) {
        assert.equal(verdict([home], unknown, inside, { action: 'dig', block: 'stone' }).allowed, false);
        assert.equal(verdict([{ ...home, dimension: 'the_nether' }], unknown, inside, { action: 'dig', block: 'stone' }).allowed, false);
    }
});

test('in a farm inside a protected zone its own crop may be dug and sown, and nothing else', () => {
    const zones = [home, field];
    const crop = at(105, 64, -45), soil = at(105, 63, -45);
    assert.ok(dig(zones, crop, 'wheat'));
    assert.ok(place(zones, crop, 'wheat'));
    assert.ok(place(zones, crop, 'wheat_seeds'));
    assert.ok(place(zones, soil, 'farmland'));
    for (const block of ['carrots', 'stone', 'dirt', 'farmland', 'water', 'oak_fence', undefined])
        assert.ok(!dig(zones, soil, block), `dig ${block}`);
    for (const block of ['carrots', 'stone', 'dirt', 'water', 'soul_sand', undefined])
        assert.ok(!place(zones, crop, block), `place ${block}`);
    // beside the farm, its crop is the protected zone's business
    assert.ok(!dig(zones, at(113, 64, -45), 'wheat'));
    assert.ok(!dig(zones, at(105, 65, -45), 'wheat'));
});

test('a farm without a crop allows every crop, and one given by another name of its crop allows it', () => {
    const any = [home, { ...field, crop: undefined }];
    const inside = at(105, 64, -45);
    for (const crop of Object.keys(CROPS)) assert.ok(dig(any, inside, crop), crop);
    assert.ok(!dig(any, inside, 'oak_log'));
    assert.ok(dig([home, { ...field, crop: 'carrot' }], inside, 'carrots'));
    // a crop that is none of them opens nothing, whatever it is called
    assert.ok(!dig([home, { ...field, crop: 'stone' }], inside, 'stone'));
});

test('a farm zone counts only in its own dimension', () => {
    assert.ok(!dig([home, { ...field, dimension: 'the_nether' }], at(105, 64, -45), 'wheat'));
});

test('the crop table agrees with upstream\'s in skills.js', () => {
    const source = readFileSync(new URL('../../src/agent/library/skills.js', import.meta.url), 'utf8');
    const table = (name) => {
        const body = source.match(new RegExp(`const ${name} = \\{(.*)\\};`))[1];
        return [...body.matchAll(/(\w+): \[([^\]]*)\]/g)].map(([, key, values]) => [key, values.split(',').map(v => v.trim().replace(/'/g, ''))]);
    };
    const crops = table('CROPS'), seeds = table('CROP_SEED');
    assert.deepEqual(crops.map(([block]) => block).sort(), Object.keys(CROPS).sort());
    for (const [block, [, item]] of crops) assert.equal(cropBlock(item), block, item);
    for (const [block, [seed]] of seeds) assert.equal(cropBlock(seed), block, seed);
    assert.ok(!isCrop('oak_log'));
});
