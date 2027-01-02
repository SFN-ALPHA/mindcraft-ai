import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import minecraftData from 'minecraft-data';
import { StorageRegistry } from '../../src/fork/storage/registry.js';
import { Catalog, DEFAULT_CATEGORIES, fits } from '../../src/fork/storage/labels.js';
import { DEFAULT_KEEP } from '../../src/fork/storage/plans.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-report-'));
after(() => rmSync(root, { recursive: true, force: true }));

const ITEMS = ['wheat', 'bread', 'cobblestone', 'stone', 'oak_log', 'torch', 'bone', 'coal'];
const start = 1_000_000;
let clock = start;
const open = () => StorageRegistry.open({ name: 'Helper' }, { settings: { world: 'family' },
    dir: mkdtempSync(path.join(root, 'bot-')), log: { warn() {} }, now: () => clock, items: ITEMS });

const single = (x, label = null) => ({ positions: [[x, 64, 0]], dimension: 'overworld', kind: 'chest', label });
const slot = (name, count) => ({ name, count, stackSize: 64 });

function storeroom() {
    clock = start;
    const registry = open();
    registry.recordScan([single(0, 'Wheat'), single(2, 'stone'), single(4, 'food'), single(6, 'Bob'), single(8, 'misc')]);
    registry.recordAudit('c1', { size: 27, slots: [slot('wheat', 64), slot('cobblestone', 12)] });
    clock += 12 * 60_000;
    registry.recordAudit('c2', { size: 2, slots: [slot('stone', 64), slot('cobblestone', 30)] });
    registry.recordAudit('c3', { size: 27, slots: [slot('bread', 3)] });
    registry.recordAudit('c4', { size: 27, slots: [slot('bone', 1)] });
    registry.setTarget('bread', 32);
    registry.setTarget('torch', 64);
    registry.setTarget('wheat', 1);
    return registry;
}

test('the report gives totals by item with what is short, misplaced and full', () => {
    const registry = storeroom();
    assert.equal(registry.report(), [
        'Storage: 5 chests, 4 counted, the oldest count used is 12 minutes old.',
        'Never counted: c5.',
        'Labels I can\'t read: c4 ("Bob").',
        'Below target: bread 3 of 32, torch 0 of 64.',
        'Wrong chest: cobblestone 12 in c1 (wheat), belongs in c2 (stone).',
        'Full: c2 (stone).',
        'Totals:',
        'bone 1',
        'bread 3',
        'cobblestone 42',
        'stone 64',
        'wheat 64',
    ].join('\n'));
});

test('the report can be by category, or of what a word covers', () => {
    const registry = storeroom();
    assert.match(registry.report({ byCategory: true }),
        /Totals by category:\ncrops 64\nfood 3\nmob drops 1\nstone 106$/);
    const stone = registry.report({ filter: 'stone' });
    assert.match(stone, /Totals:\ncobblestone 42\nstone 64$/);
    assert.match(stone, /Wrong chest: cobblestone/);
    assert.doesNotMatch(stone, /Below target|bread/);
    assert.match(registry.report({ filter: 'food' }), /Below target: bread 3 of 32\.(.|\n)*\nbread 3$/);
    assert.match(registry.report({ filter: 'torches' }), /Below target: torch 0 of 64\.(.|\n)*Nothing stored matches/);
});

test('a long report is cut to its limit, the largest totals first, and says how many lines went', () => {
    const registry = storeroom();
    const full = registry.report();
    const short = registry.report({ limit: full.length - 5 });
    assert.ok(short.length <= full.length - 5);
    assert.match(short, /bone 1\nbread 3\n/);
    assert.doesNotMatch(short, /wheat 64/);
    assert.match(short, /\n\d more lines? left out\.$/);
    assert.ok(registry.report({ limit: 80 }).length <= 80);
});

test('a report of nothing says so, and does not call everything short', () => {
    const registry = open();
    assert.match(registry.report(), /no chest is registered/);
    registry.recordScan([single(0)]);
    registry.setTarget('bread', 5);
    assert.equal(registry.report(), 'Storage: 1 chest, none counted yet. Audit the storage first.');
});

test('one chest can be listed by id, position or label', () => {
    const registry = storeroom();
    clock += 5 * 60_000;
    const text = 'c1: chest at 0 64 0, labelled wheat by sign.\nCounted 17 minutes ago, 25 free slots.\n'
        + 'cobblestone 12\nwheat 64';
    for (const ref of ['c1', [0, 64, 0], { x: 0, y: 64, z: 0 }, 'Wheat'])
        assert.equal(registry.chestReport(ref), text, JSON.stringify(ref));
    assert.match(registry.chestReport('c5'), /unlabelled|labelled misc(.|\n)*has not been counted/);
    registry.deposit('c1', { wheat: 1 });
    assert.match(registry.chestReport('c1'), /changed since, so the free slots are not known/);
    assert.match(registry.chestReport([9, 9, 9]), /no chest at 9 9 9/);
    assert.ok(registry.chestReport('c1', { limit: 90 }).length <= 90);
});

test('the default lists put no item in two categories and name only real items', () => {
    // the version the bot is told it is on behind the bridge
    const items = minecraftData('26.1').itemsArray.map(item => item.name);
    const entries = Object.entries(DEFAULT_CATEGORIES).flatMap(([category, list]) => list.map(name => [name, category]));

    const listed = entries.filter(([name]) => !name.includes('*'));
    assert.equal(new Set(listed.map(([name]) => name)).size, listed.length, 'listed twice');
    for (const [name] of listed) assert.ok(items.includes(name), `no item is called ${name}`);

    const patterns = entries.filter(([name]) => name.includes('*'));
    for (const item of items) {
        if (listed.some(([name]) => name === item)) continue;
        const found = new Set(patterns.filter(([pattern]) => fits(pattern, item)).map(([, category]) => category));
        assert.ok(found.size <= 1, `${item} is in ${[...found].join(' and ')}`);
    }
});

test('common items are where one would look', () => {
    const catalog = new Catalog();
    const expected = { wheat: 'crops', wheat_seeds: 'seeds', carrot: 'crops', bread: 'food', stripped_oak_wood: 'wood',
        oak_stairs: 'wood', stone_stairs: 'stone', deepslate_iron_ore: 'ores', polished_andesite: 'stone',
        redstone: 'ores', repeater: 'redstone', iron_door: 'redstone', oak_door: 'wood', spyglass: 'tools',
        iron_pickaxe: 'tools', iron_axe: 'tools', bow: 'weapons', diamond_boots: 'armor', bone: 'mob_drops',
        white_wool: 'building', glass: 'building', nether_bricks: 'building', stone_bricks: 'stone',
        mushroom_stem: 'building', oak_sapling: 'plants', poppy: 'plants', name_tag: 'tools', painting: 'misc' };
    for (const [item, category] of Object.entries(expected)) assert.equal(catalog.categoryOf(item), category, item);
});

test('the default keep list holds tools and armour, not blocks of the same ending', () => {
    const kept = (item) => DEFAULT_KEEP.find(rule => rule.items.some(entry => fits(entry, item)))?.name;
    assert.equal(kept('netherite_pickaxe'), 'tools');
    assert.equal(kept('turtle_helmet'), 'armor');
    assert.equal(kept('cooked_cod'), 'food');
    assert.equal(kept('oak_sapling'), 'seeds and saplings');
    for (const item of ['golden_apple', 'wheat', 'rotten_flesh', 'bowl', 'waxed_copper_block'])
        assert.equal(kept(item), undefined, item);
});

test('a theme can be a target and a filter', () => {
    const registry = storeroom();
    registry.setTarget('farming', 500);
    assert.match(registry.report(), /Below target: .*farming \d+ of 500/);
    const farming = registry.report({ filter: 'farming' });
    assert.match(farming, /Below target: .*farming \d+ of 500/);
    assert.match(farming, /^wheat 64$/m);
    assert.doesNotMatch(farming, /Nothing stored matches|^cobblestone/m);
    assert.doesNotMatch(registry.report({ filter: 'stone' }), /farming/);
});
