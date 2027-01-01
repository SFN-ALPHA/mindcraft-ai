// The zones the owner marked, as pure functions: where a box ends, and what a farm inside a protected zone allows.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import minecraftData from 'minecraft-data';
import { CROPS, TREES, contains, cropBlock, isCrop, leftBecause, overlaps, treeSpecies, verdict, zonesAt } from '../../src/fork/base/zones.js';

const at = (x, y, z) => ({ x, y, z });
const home = { name: 'home', kind: 'protected', dimension: 'overworld', box: [[100, 60, -50], [140, 90, -20]] };
const field = { name: 'wheat field', kind: 'farm', crop: 'wheat', dimension: 'overworld', box: [[104, 63, -48], [112, 64, -40]] };
// a block that nobody put there, with no liquid near it
const CLEAR = { persistent: false, wet: () => false, spills: () => false };
const dig = (zones, position, block = 'stone', dimension = 'overworld') => verdict(zones, dimension, position, { action: 'dig', block, ...CLEAR }).allowed;
const place = (zones, position, block = 'stone', dimension = 'overworld') => verdict(zones, dimension, position, { action: 'place', block, ...CLEAR }).allowed;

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

// a work area inside the home zone, and a spot in it
const work = (kind, extra = {}) => ({ name: `the ${kind}`, kind, dimension: 'overworld', box: [[104, 61, -48], [112, 80, -40]], ...extra });
const spot = at(105, 64, -45);
const allowed = (zones, action, blocks) => blocks.filter(block => verdict(zones, 'overworld', spot, { action, block, ...CLEAR }).allowed);
const LOGS = ['oak_log', 'spruce_log', 'dark_oak_log', 'oak_leaves', 'flowering_azalea_leaves', 'mangrove_roots', 'crimson_stem',
    'warped_stem'];
const CAPS = ['nether_wart_block', 'warped_wart_block', 'shroomlight'];
const SAPLINGS = ['oak_sapling', 'dark_oak_sapling', 'mangrove_propagule', 'crimson_fungus', 'warped_fungus'];
const NOT_TREES = ['stripped_oak_log', 'stripped_oak_wood', 'stripped_crimson_stem', 'stripped_warped_hyphae', 'oak_planks',
    'spruce_wood', 'crimson_hyphae', 'warped_hyphae', ...CAPS,
    'oak_fence', 'mushroom_stem', 'melon_stem', 'pumpkin_stem', 'stone', 'dirt', 'chest', 'potted_oak_sapling', 'bamboo_sapling',
    'wheat', 'water', undefined];

test('a lumber zone gives up trees and takes saplings, and nothing else', () => {
    const zones = [home, work('lumber')];
    assert.deepEqual(allowed(zones, 'dig', [...LOGS, ...SAPLINGS, ...NOT_TREES]), LOGS);
    assert.deepEqual(allowed(zones, 'place', [...LOGS, ...SAPLINGS, ...NOT_TREES]), SAPLINGS);
    assert.deepEqual(allowed(zones, 'place', ['torch', 'farmland', 'bone_meal', 'water_bucket', 'diamond_axe']), []);
    // leaves a player put down are a hedge, not a tree
    assert.equal(verdict(zones, 'overworld', spot, { action: 'dig', block: 'oak_leaves', ...CLEAR, persistent: true }).allowed, false);
});

test('a lumber zone for one kind of tree leaves the others', () => {
    const of = (tree) => [home, work('lumber', { tree })];
    const all = [...LOGS, ...CAPS, ...SAPLINGS];
    assert.deepEqual(allowed(of('oak'), 'dig', all), ['oak_log', 'oak_leaves']);
    assert.deepEqual(allowed(of('oak'), 'place', all), ['oak_sapling']);
    assert.deepEqual(allowed(of('Dark Oak'), 'dig', all), ['dark_oak_log']);
    assert.deepEqual(allowed(of('mangrove'), 'dig', all), ['mangrove_roots']);
    assert.deepEqual(allowed(of('mangrove'), 'place', all), ['mangrove_propagule']);
    assert.deepEqual(allowed(of('crimson'), 'dig', all), ['crimson_stem', 'nether_wart_block', 'shroomlight']);
    assert.deepEqual(allowed(of('warped'), 'dig', all), ['warped_stem', 'warped_wart_block', 'shroomlight']);
    assert.deepEqual(allowed(of('warped'), 'place', all), ['warped_fungus']);
    // a tree that is none of them opens nothing
    assert.deepEqual(allowed(of('pine'), 'dig', all), []);
    assert.deepEqual(allowed(of('pine'), 'place', all), []);
    for (const tree of TREES) assert.equal(treeSpecies(`${tree}_log`), tree);
    assert.equal(treeSpecies('Oak trees'), 'oak');
    assert.equal(treeSpecies('pine'), null);
});

test('what nether trees are capped with is a tree\'s only in the nether, or where such a tree is asked for', () => {
    assert.deepEqual(allowed([home, work('lumber')], 'dig', CAPS), []);
    const nether = (tree) => {
        const zones = [{ ...home, dimension: 'the_nether' }, work('lumber', { dimension: 'the_nether', tree })];
        return CAPS.filter(block => verdict(zones, 'the_nether', spot, { action: 'dig', block, ...CLEAR }).allowed);
    };
    assert.deepEqual(nether(), CAPS);
    assert.deepEqual(nether('crimson'), ['nether_wart_block', 'shroomlight']);
    assert.deepEqual(nether('oak'), []);
});

test('a lumber zone leaves what would let water or lava out, and takes an unanswered question the worse way', () => {
    const zones = [home, work('lumber')];
    const ask = (what) => verdict(zones, 'overworld', spot, { action: 'dig', block: 'mangrove_roots', ...what });
    assert.equal(ask({ ...CLEAR, spills: () => true }).reason,
        '(105, 64, -45) is inside the protected zone "home"; the lumber zone "the lumber" allows digging the logs and leaves of trees, not mangrove_roots that would let water or lava out');
    assert.ok(ask(CLEAR).allowed);
    assert.ok(!ask({ persistent: false }).allowed);
    assert.ok(!ask({ spills: () => false }).allowed);
    assert.ok(!verdict([home, work('mine')], 'overworld', spot, { action: 'dig', block: 'stone' }).allowed);
});

test('a work area counts only where both dimensions are known and the same, a protected zone also where they may be', () => {
    const ask = (zones, dimension, block) => verdict(zones, dimension, spot, { action: 'dig', block, ...CLEAR }).allowed;
    for (const unknown of [undefined, null, '']) {
        assert.ok(!ask([home, work('mine', { dimension: 'the_nether' })], unknown, 'stone'));
        assert.ok(!ask([home, work('mine')], unknown, 'stone'));
        assert.ok(!ask([home, work('farm')], unknown, 'wheat'));
    }
    assert.ok(!dig([home, work('mine', { dimension: undefined })], spot, 'stone'));
    assert.ok(!dig([{ ...home, dimension: undefined }], spot, 'stone'));
    assert.ok(dig([home, work('mine', { dimension: 'minecraft:overworld' })], spot, 'stone'));
});

test('a mine zone gives up natural ground and ore, and takes torches, ladders and ground', () => {
    const zones = [home, work('mine')];
    const ground = ['stone', 'deepslate', 'andesite', 'netherrack', 'iron_ore', 'deepslate_diamond_ore', 'dirt', 'grass_block',
        'gravel', 'sand', 'clay'];
    const fittings = ['torch', 'wall_torch', 'ladder', 'cobblestone', 'cobbled_deepslate'];
    const built = ['oak_planks', 'chest', 'stone_bricks', 'smooth_stone', 'furnace', 'rail', 'dirt_path', 'farmland',
        'oak_log', 'oak_leaves', 'short_grass', 'water', 'lava', 'water_bucket', 'lava_bucket', 'tnt', 'iron_pickaxe', undefined];
    assert.deepEqual(allowed(zones, 'dig', [...ground, ...fittings, ...built]), ground);
    assert.deepEqual(allowed(zones, 'place', [...ground, ...fittings, ...built]), [...ground, ...fittings]);
});

test('a mine zone leaves rock that is a portal, a light, ice, or holds silverfish', () => {
    const zones = [home, work('mine')];
    const left = ['obsidian', 'crying_obsidian', 'glowstone', 'budding_amethyst', 'ice', 'packed_ice', 'infested_stone',
        'brain_coral_block'];
    assert.deepEqual(allowed(zones, 'dig', left), []);
    // nor does it put down what it would not take up again
    assert.deepEqual(allowed(zones, 'place', left), []);
});

test('a mine zone leaves ground that holds back water or lava', () => {
    const zones = [home, work('mine')];
    const beside = verdict(zones, 'overworld', spot, { action: 'dig', block: 'stone', wet: () => true });
    assert.equal(beside.reason,
        '(105, 64, -45) is inside the protected zone "home"; the mine zone "the mine" allows digging natural stone, dirt and ore, not stone with water or lava against it');
    assert.ok(verdict(zones, 'overworld', spot, { action: 'dig', block: 'stone', wet: () => false }).allowed);
    assert.ok(verdict(zones, 'overworld', spot, { action: 'place', block: 'stone', wet: () => true }).allowed);
    assert.ok(verdict([work('mine')], 'overworld', spot, { action: 'dig', block: 'stone', wet: () => true }).allowed);
});

test('a build zone allows anything, but does not dig up what holds things', () => {
    const zones = [home, work('build')];
    const containers = ['chest', 'trapped_chest', 'ender_chest', 'copper_chest', 'barrel', 'shulker_box', 'red_shulker_box', 'hopper',
        'dropper', 'dispenser', 'furnace', 'blast_furnace', 'smoker', 'brewing_stand', 'crafter', 'chiseled_bookshelf', 'oak_shelf',
        'decorated_pot', 'jukebox', 'lectern', 'campfire', 'soul_campfire'];
    const other = ['oak_planks', 'stone', 'glass', 'bookshelf', 'water', 'oak_log', 'crafting_table', 'oak_door'];
    const kept = ['spawner', 'trial_spawner', 'vault', 'beehive', 'bee_nest'];
    assert.deepEqual(allowed(zones, 'dig', [...containers, ...kept, ...other, undefined]), other);
    assert.deepEqual(allowed(zones, 'place', [...containers, ...other, undefined]), [...containers, ...other]);
    assert.deepEqual(allowed(zones, 'place', ['tnt', 'tnt_minecart', 'lava', 'lava_bucket', 'flint_and_steel', 'fire_charge',
        'end_crystal', 'respawn_anchor']), []);
});

test('a working zone opens only its own box, and changes nothing outside protected ground', () => {
    const zones = [home, work('mine')];
    assert.ok(!dig(zones, at(113, 64, -45), 'stone'));
    assert.ok(!dig(zones, at(105, 81, -45), 'stone'));
    assert.ok(!dig(zones, at(105, 60, -45), 'stone'));
    assert.ok(dig([work('mine')], spot, 'oak_planks'));
    assert.ok(place([work('lumber')], spot, 'cobblestone'));
    // half outside the home zone: protected there as far as the work goes, free beyond
    const edge = [home, work('mine', { box: [[135, 61, -45], [145, 80, -45]] })];
    assert.ok(dig(edge, at(140, 64, -45), 'stone'));
    assert.ok(!dig(edge, at(140, 64, -45), 'oak_planks'));
    assert.ok(dig(edge, at(141, 64, -45), 'oak_planks'));
    // and one of another dimension does not count
    assert.ok(!dig([home, work('mine', { dimension: 'the_nether' })], spot, 'stone'));
    assert.ok(!dig([home, { ...work('build'), kind: 'storage' }], spot, 'stone'));
});

test('in two overlapping working zones either may allow a block', () => {
    const zones = [home, work('mine'), work('lumber')];
    assert.ok(dig(zones, spot, 'stone'));
    assert.ok(dig(zones, spot, 'oak_log'));
    assert.ok(place(zones, spot, 'oak_sapling'));
    assert.ok(place(zones, spot, 'torch'));
    assert.ok(!dig(zones, spot, 'oak_planks'));
    assert.equal(verdict(zones, 'overworld', spot, { action: 'dig', block: 'oak_planks' }).reason,
        '(105, 64, -45) is inside the protected zone "home"; the mine zone "the mine" allows digging natural stone, dirt and ore, not oak_planks'
        + '; the lumber zone "the lumber" allows digging the logs and leaves of trees, not oak_planks');
});

test('something protected that is no wider than a work area stays protected in it', () => {
    const oak = { name: 'the oak', kind: 'protected', dimension: 'overworld', box: [[104, 63, -46], [106, 70, -44]] };
    for (const kind of ['lumber', 'build']) {
        assert.ok(!dig([home, oak, work(kind)], spot, 'oak_log'), kind);
        assert.ok(!dig([oak, work(kind)], spot, 'oak_log'), kind);
        assert.ok(dig([home, oak, work(kind)], at(110, 64, -45), 'oak_log'), kind);
    }
    const answer = verdict([home, oak, work('lumber')], 'overworld', spot, { action: 'dig', block: 'oak_log' });
    assert.equal(answer.zone, oak);
    assert.equal(answer.reason,
        '(105, 64, -45) is inside the protected zone "the oak"; the lumber zone "the lumber" does not open "the oak", which is no wider than it');
    // a work area narrower than what is protected does open it
    assert.ok(dig([oak, work('lumber', { box: [[105, 64, -45], [105, 65, -45]] })], spot, 'oak_log'));
    // the heights do not matter: a protected cube reaches lower than a lumber area over it does
    const low_oak = { ...oak, box: [[104, 55, -46], [106, 70, -44]] };
    assert.ok(!dig([low_oak, work('lumber')], spot, 'oak_log'));
    // as wide is no wider, and a farm opens what it lies on
    const same_width = { ...oak, box: work('mine').box };
    const mine = work('mine');
    assert.equal(leftBecause([same_width, mine], mine, same_width), 'is no wider than it');
    const farm = work('farm');
    assert.equal(leftBecause([farm, oak], farm, oak), null);
    assert.ok(dig([oak, work('farm')], spot, 'wheat'));
});

test('the later word wins: what is protected after a work area was marked is kept by it, whatever their sizes', () => {
    const site = work('build', { box: [[102, 62, -46], [108, 67, -40]] });
    const shed = { name: 'shed', kind: 'protected', dimension: 'overworld', box: [[99, 59, -49], [111, 71, -37]] };
    assert.ok(dig([home, site], spot, 'oak_planks'));
    assert.ok(dig([shed, site], spot, 'oak_planks'), 'marked before and wider: opened');
    assert.ok(!dig([home, site, shed], spot, 'oak_planks'));
    assert.equal(verdict([home, site, shed], 'overworld', spot, { action: 'dig', block: 'oak_planks', ...CLEAR }).reason,
        '(105, 64, -45) is inside the protected zone "shed"; the build zone "the build" does not open "shed", which was protected after it was marked');
    // marked again, the area opens it, and a farm marked before still works its crop
    assert.ok(dig([home, shed, site], spot, 'oak_planks'));
    assert.ok(dig([work('farm'), home], spot, 'wheat'));
});

test('a box overlaps one it shares a block with', () => {
    const box = [[0, 0, 0], [4, 4, 4]];
    assert.ok(overlaps(box, [[4, 4, 4], [9, 9, 9]]));
    assert.ok(!overlaps(box, [[5, 0, 0], [9, 4, 4]]));
});

// every block of the game against what each area opens and leaves, written out, so that no new match of a pattern
// slips in unseen
const BLOCKS = minecraftData('26.1').blocksArray.map(block => block.name);
const words = (text) => text.trim().split(/\s+/).sort();
const every = (kind, action, dimension = 'overworld') => {
    const zones = [{ ...home, dimension }, work(kind, { dimension })];
    return BLOCKS.filter(block => verdict(zones, dimension, spot, { action, block, ...CLEAR }).allowed).sort();
};
const LUMBER_DIG = words(`
    oak_log spruce_log birch_log jungle_log acacia_log cherry_log dark_oak_log pale_oak_log mangrove_log mangrove_roots
    oak_leaves spruce_leaves birch_leaves jungle_leaves acacia_leaves cherry_leaves dark_oak_leaves pale_oak_leaves
    mangrove_leaves azalea_leaves flowering_azalea_leaves warped_stem crimson_stem`);
const LUMBER_PLACE = words(`
    oak_sapling spruce_sapling birch_sapling jungle_sapling acacia_sapling cherry_sapling dark_oak_sapling
    pale_oak_sapling mangrove_propagule warped_fungus crimson_fungus`);
const MINE_DIG = words(`
    stone granite diorite andesite deepslate tuff calcite basalt smooth_basalt blackstone netherrack end_stone bedrock
    sandstone red_sandstone terracotta white_terracotta orange_terracotta yellow_terracotta light_gray_terracotta
    brown_terracotta red_terracotta dripstone_block amethyst_block magma_block
    grass_block dirt coarse_dirt podzol rooted_dirt mycelium mud moss_block pale_moss_block crimson_nylium warped_nylium
    soul_sand soul_soil sand red_sand gravel clay snow_block powder_snow
    coal_ore iron_ore copper_ore gold_ore redstone_ore emerald_ore lapis_ore diamond_ore deepslate_coal_ore
    deepslate_iron_ore deepslate_copper_ore deepslate_gold_ore deepslate_redstone_ore deepslate_emerald_ore
    deepslate_lapis_ore deepslate_diamond_ore nether_gold_ore nether_quartz_ore`);
const MINE_PLACE = [...MINE_DIG, 'torch', 'wall_torch', 'ladder', 'cobblestone', 'cobbled_deepslate'].sort();
const BUILD_LEAVES = words(`
    chest trapped_chest ender_chest copper_chest exposed_copper_chest weathered_copper_chest oxidized_copper_chest
    waxed_copper_chest waxed_exposed_copper_chest waxed_weathered_copper_chest waxed_oxidized_copper_chest barrel
    shulker_box white_shulker_box orange_shulker_box magenta_shulker_box light_blue_shulker_box yellow_shulker_box
    lime_shulker_box pink_shulker_box gray_shulker_box light_gray_shulker_box cyan_shulker_box purple_shulker_box
    blue_shulker_box brown_shulker_box green_shulker_box red_shulker_box black_shulker_box
    furnace blast_furnace smoker hopper dropper dispenser brewing_stand crafter
    acacia_shelf bamboo_shelf birch_shelf cherry_shelf crimson_shelf dark_oak_shelf jungle_shelf mangrove_shelf oak_shelf
    pale_oak_shelf spruce_shelf warped_shelf chiseled_bookshelf decorated_pot jukebox lectern campfire soul_campfire
    spawner trial_spawner vault beehive bee_nest`);

test('of all the blocks of the game, a lumber and a mine zone open exactly these', () => {
    assert.deepEqual(every('lumber', 'dig'), LUMBER_DIG);
    assert.deepEqual(every('lumber', 'place'), LUMBER_PLACE);
    assert.deepEqual(every('lumber', 'dig', 'the_nether'), [...LUMBER_DIG, ...CAPS].sort());
    assert.deepEqual(every('mine', 'dig'), MINE_DIG);
    assert.deepEqual(every('mine', 'place'), MINE_PLACE);
});

test('of all the blocks of the game, a build zone leaves exactly these', () => {
    const left = (action) => {
        const opened = new Set(every('build', action));
        return BLOCKS.filter(block => !opened.has(block)).sort();
    };
    assert.deepEqual(left('dig'), BUILD_LEAVES);
    assert.deepEqual(left('place'), ['lava', 'respawn_anchor', 'tnt']);
});
