import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageRegistry } from '../../src/fork/storage/registry.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
after(() => rmSync(root, { recursive: true, force: true }));
const log = { warn() {} };
const folder = () => mkdtempSync(path.join(root, 'bot-'));

const ITEMS = ['wheat', 'wheat_seeds', 'carrot', 'potato', 'bread', 'cooked_beef', 'oak_log', 'oak_planks', 'stone',
    'cobblestone', 'redstone', 'repeater', 'iron_ingot', 'iron_pickaxe', 'diamond_sword', 'torch', 'bone', 'string',
    'dirt', 'ender_pearl'];
const stacks = { iron_pickaxe: 1, diamond_sword: 1, ender_pearl: 16 };
let clock = 1_000_000;
const open = (dir, world = 'family') => StorageRegistry.open({ name: 'Helper' }, { settings: { world }, dir, log,
    now: () => clock, items: () => ITEMS, stackSize: name => stacks[name] ?? 64 });

const single = (x, label = null, z = 0) => ({ positions: [[x, 64, z]], dimension: 'overworld', kind: 'chest', label });
const double = (x, label = null, z = 0) =>
    ({ positions: [[x, 64, z], [x + 1, 64, z]], dimension: 'overworld', kind: 'chest', label });
const zone = { dimension: 'overworld', box: [[-50, 60, -50], [50, 70, 50]] };
const slot = (name, count) => ({ name, count, stackSize: stacks[name] ?? 64 });
// an audit of a single chest with these stacks in it
const count = (registry, ref, ...slots) => {
    const done = registry.recordAudit(ref, { size: 27, slots: slots.map(([name, n]) => slot(name, n)) });
    assert.ok(done.ok, done.error);
};
const filled = (name, n) => Array.from({ length: n }, () => [name, stacks[name] ?? 64]);

// a registry with chests of these labels in a row, as c1, c2...
function room(...labels) {
    const registry = open(folder());
    const done = registry.recordScan(labels.map((label, i) => single(i * 2, label)));
    assert.ok(done.ok, done.error);
    return registry;
}

const entry = (registry, id) => registry.chests(id).chests[0];
const into = (plan) => Object.fromEntries(plan.visits.map(v =>
    [v.chest, Object.fromEntries(v.items.map(i => [i.name, i.count]))]));

test('a scan is saved, reread and handed out as copies', () => {
    const dir = folder();
    const registry = open(dir);
    const done = registry.recordScan([single(0, 'Wheat'), double(2), { ...single(8, 'Bob\'s\u0007 stuff'), kind: 'barrel' }]);
    assert.deepEqual([done.added, done.unlabelled, done.unreadable], [['c1', 'c2', 'c3'], ['c2'], ['c3']]);
    const file = JSON.parse(readFileSync(path.join(dir, 'family.json'), 'utf8'));
    assert.deepEqual([file.version, file.next_id, file.chests.length], [1, 4, 3]);
    assert.deepEqual(entry(registry, 'c1'), { id: 'c1', positions: [[0, 64, 0]], dimension: 'overworld', kind: 'chest',
        label: 'Wheat', source: 'sign', seen: clock, stock: null });
    assert.equal(entry(registry, 'c3').label, 'Bob\'s stuff');
    const [copy] = registry.chests([3, 64, 0]).chests;
    assert.equal(copy.id, 'c2', 'either half of a double chest finds it');
    copy.positions[0][0] = 99;
    assert.equal(entry(registry, 'c2').positions[0][0], 2);
    assert.deepEqual(open(dir).chests(), registry.chests());
});

test('a scan refuses positions that make no chest, and changes nothing', () => {
    const dir = folder();
    const registry = open(dir);
    assert.match(registry.recordScan([single(0), double(0)]).error, /one position to two chests/);
    assert.match(registry.recordScan([{ ...double(0), kind: 'barrel' }]).error, /side by side/);
    assert.match(registry.recordScan([{ ...single(0), positions: [[0, 64, 0], [2, 64, 0]] }]).error, /side by side/);
    assert.match(registry.recordScan(null).error, /./);
    assert.equal(existsSync(path.join(dir, 'family.json')), false);
});

test('a chest that becomes double keeps its label and stock, and two entries never share a block', () => {
    const registry = room('wheat');
    count(registry, 'c1', ['wheat', 10]);
    const grown = registry.recordScan([double(0)]);
    assert.deepEqual(grown.updated, ['c1']);
    let chest = entry(registry, 'c1');
    assert.deepEqual([chest.label, chest.positions.length, chest.stock.items.wheat, chest.stock.stale],
        ['wheat', 2, 10, true]);

    const pair = room(null, null);
    pair.recordScan([single(0), single(1, 'stone')]);
    pair.labelChest('c1', 'wheat');
    count(pair, [0, 64, 0], ['wheat', 10]);
    count(pair, [1, 64, 0], ['wheat', 5], ['stone', 3]);
    const joined = pair.recordScan([double(0)]);
    assert.equal(joined.merged.length, 1);
    chest = entry(pair, joined.updated[0]);
    assert.equal(chest.label, 'wheat', 'a label given by hand goes before a sign that was not seen');
    assert.deepEqual([chest.stock.items, chest.stock.free, chest.stock.stale], [{ wheat: 15, stone: 3 }, 51, false]);
    const blocks = pair.chests().chests.flatMap(c => c.positions.map(String));
    assert.equal(new Set(blocks).size, blocks.length);

    // and apart again: the one half keeps the entry, the other is new
    const split = pair.recordScan([single(0), single(1)]);
    assert.deepEqual([split.updated.length, split.added.length], [1, 1]);
    assert.equal(entry(pair, split.updated[0]).stock.stale, true);
    assert.equal(entry(pair, split.added[0]).stock, null);
});

test('a sign wins over a hand label only when it names something, and takes its label with it', () => {
    const registry = room('wheat', null);
    registry.labelChest('c2', 'stone');
    registry.recordScan([single(0), single(2, 'Bob')]);
    assert.deepEqual([entry(registry, 'c1').label, entry(registry, 'c2').label], [null, 'stone']);
    registry.recordScan([single(2, 'bread')]);
    assert.deepEqual([entry(registry, 'c2').label, entry(registry, 'c2').source], ['bread', 'sign']);
    assert.match(registry.labelChest('c1', 'logs').error, /don't know an item or category called logs/);
    assert.match(registry.labelChest('c9', 'wheat').error, /no chest called c9/);
    assert.equal(registry.labelChest([0, 64, 0], 'Mob_Drops').label, 'mob drops');
});

test('a chest not seen in its zone is reported, left out of plans, and dropped only when told', () => {
    const registry = room('wheat', 'wheat');
    count(registry, 'c1', ['wheat', 10]);
    registry.recordScan([single(200, 'wheat')]);
    const scan = registry.recordScan([single(2, 'wheat')], { zone });
    assert.deepEqual(scan.vanished, ['c1']);
    assert.equal(entry(registry, 'c1').missing, true);
    assert.equal(entry(registry, 'c3').missing, undefined, 'outside the zone');
    assert.deepEqual(registry.fetchPlan([{ name: 'wheat', count: 1 }]).visits, []);
    assert.deepEqual(Object.keys(into(registry.storePlan({ wheat: 1 }))), ['c2']);
    registry.recordScan([single(0, 'wheat')], { zone: { ...zone, box: [[0, 64, 0], [0, 64, 0]] } });
    assert.equal(entry(registry, 'c1').missing, undefined);
    assert.equal(entry(registry, 'c1').stock.items.wheat, 10);
    assert.deepEqual(registry.removeChests(['c1']).removed, ['c1']);
    assert.deepEqual(registry.chests().chests.map(c => c.id), ['c2', 'c3']);
    assert.deepEqual(registry.recordScan([single(0)]).added, ['c4'], 'an id is not used again');
});

test('labels are read without guessing', () => {
    const registry = open(folder());
    const read = (text) => registry.parseLabel(text);
    for (const text of ['Mob Drops', 'mob_drops', ' mob  drops ', 'MOB_DROPS', 'mob drop'])
        assert.deepEqual(read(text), { item: null, category: 'mob_drops' }, text);
    assert.deepEqual(read('Oak Logs'), { item: 'oak_log', category: null });
    assert.deepEqual(read('carrots'), { item: 'carrot', category: null });
    assert.deepEqual(read('potatoes'), { item: 'potato', category: null });
    assert.deepEqual(read('torches'), { item: 'torch', category: null });
    assert.deepEqual(read('tool'), { item: null, category: 'tools' });
    assert.deepEqual(read('Misc'), { item: null, category: 'misc' });
    assert.deepEqual(read('Stones'), { item: 'stone', category: 'stone' });
    assert.deepEqual(read('redstone dust'), { item: 'redstone', category: 'redstone' });
    assert.deepEqual(read('minecraft:stone'), { item: 'stone', category: null });
    for (const text of ['logs', 'Bot', '', 'wheaty', null])
        assert.deepEqual(read(text), { item: null, category: null }, String(text));
});

test('an item goes to its own chest, then its category, then misc, and on when a chest is full', () => {
    const registry = room('misc', 'crops', 'wheat', 'wheat');
    registry.setKeep([]);
    assert.deepEqual(into(registry.storePlan({ wheat: 1, carrot: 1, dirt: 1 })),
        { c1: { dirt: 1 }, c2: { carrot: 1 }, c3: { wheat: 1 } });

    count(registry, 'c3', ...filled('wheat', 27));
    count(registry, 'c4', ...filled('wheat', 26), ['wheat', 60]);
    // c3 is full; c4 has room for 4 more in one stack, and the category takes the rest
    assert.deepEqual(into(registry.storePlan({ wheat: 10 })), { c2: { wheat: 6 }, c4: { wheat: 4 } });

    // with the crops chest full as well, misc is next, and then the item stays with the bot
    count(registry, 'c2', ...filled('dirt', 27));
    count(registry, 'c1', ...filled('dirt', 27));
    const plan = registry.storePlan({ wheat: 10 });
    assert.deepEqual(into(plan), { c4: { wheat: 4 } });
    assert.deepEqual(plan.homeless, [{ name: 'wheat', count: 6, reason: 'the chests for it are full' }]);
});

test('among chests of one label: the one holding the item, then the emptiest, then the nearest', () => {
    const registry = room('crops', 'crops', 'crops', 'crops');
    registry.setKeep([]);
    count(registry, 'c1', ...filled('carrot', 5));
    count(registry, 'c2', ['wheat', 1], ...filled('carrot', 20));
    count(registry, 'c3', ...filled('carrot', 2));
    count(registry, 'c4', ...filled('carrot', 2));
    assert.deepEqual(Object.keys(into(registry.storePlan({ wheat: 5 }))), ['c2']);
    assert.deepEqual(Object.keys(into(registry.storePlan({ potato: 5 }, { from: { x: 0, y: 64, z: 0 } }))), ['c3']);
    assert.deepEqual(Object.keys(into(registry.storePlan({ potato: 5 }, { from: { x: 20, y: 64, z: 0 } }))), ['c4']);
    assert.match(registry.storePlan({ potato: 5 }, { from: { x: 0, y: 64, z: 0, dimension: 'the_nether' } })
        .homeless[0].reason, /no chest is labelled/);
});

test('the plan counts the room it has used, and splits what does not fit', () => {
    const registry = room('misc', 'misc');
    count(registry, 'c1', ...filled('dirt', 25));
    const plan = registry.storePlan({ bone: 100, string: 100, ender_pearl: 20 });
    assert.deepEqual(into(plan), { c1: { bone: 100 }, c2: { ender_pearl: 20, string: 100 } });
    assert.deepEqual(plan.visits[1].items.map(i => i.name), ['ender_pearl', 'string'], 'by item');
    assert.equal(entry(registry, 'c1').stock.free, 2, 'planning changes nothing');
});

test('storing everything keeps tools, weapons, some food and some seed, and says why', () => {
    const registry = room('misc');
    const inventory = { iron_pickaxe: 2, diamond_sword: 1, bread: 20, cooked_beef: 4, wheat_seeds: 30, potato: 40,
        wheat: 5 };
    const plan = registry.storePlan(inventory);
    assert.deepEqual(plan.keep.map(k => [k.name, k.count, k.reason]), [['bread', 16, 'food'], ['cooked_beef', 4, 'food'],
        ['diamond_sword', 1, 'weapons'], ['iron_pickaxe', 2, 'tools'], ['potato', 16, 'seeds and saplings'],
        ['wheat_seeds', 16, 'seeds and saplings']]);
    assert.deepEqual(into(plan), { c1: { bread: 4, potato: 24, wheat: 5, wheat_seeds: 14 } });
    assert.deepEqual(plan.homeless, []);

    // asked for by name, the keep list does not apply
    const asked = registry.storePlan(inventory, { only: ['bread', 'seeds', 'logs'] });
    assert.deepEqual(into(asked), { c1: { bread: 20, wheat_seeds: 30 } });
    assert.deepEqual([asked.keep, asked.unknown], [[], ['logs']]);
});

test('the keep list can be changed, and is checked', () => {
    const registry = room('misc');
    assert.ok(registry.setKeep([{ name: 'lights', count: 'all', items: ['torch', 'category:food'] }]).ok);
    const plan = registry.storePlan({ torch: 5, bread: 40, iron_pickaxe: 1 });
    assert.deepEqual(plan.keep.map(k => k.name), ['bread', 'torch']);
    assert.deepEqual(into(plan), { c1: { iron_pickaxe: 1 } });
    assert.match(registry.setKeep([{ name: 'x' }]).error, /keep list must be/);
    assert.equal(registry.keepRules().length, 1);
    registry.setKeep(null);
    assert.equal(registry.keepRules()[0].name, 'tools');
});

test('fetching takes from as few chests as it can, and says what is short', () => {
    const registry = room('misc', 'misc', 'misc');
    count(registry, 'c1', ['bread', 5]);
    count(registry, 'c2', ['bread', 30], ['iron_ingot', 3]);
    count(registry, 'c3', ['iron_ingot', 10], ['cooked_beef', 2]);
    let plan = registry.fetchPlan([{ name: 'bread', count: 16 }]);
    assert.deepEqual(into(plan), { c2: { bread: 16 } });
    assert.deepEqual(plan.short, []);

    plan = registry.fetchPlan([{ name: 'bread', count: 40 }, { name: 'iron ingots', count: 13 }, { name: 'logs' }]);
    assert.deepEqual(plan.visits.map(v => v.chest), ['c2', 'c3', 'c1']);
    assert.deepEqual(into(plan), { c1: { bread: 5 }, c2: { bread: 30, iron_ingot: 3 }, c3: { iron_ingot: 10 } });
    assert.deepEqual(plan.short, [{ name: 'bread', wanted: 40, found: 35 }]);
    assert.deepEqual(plan.unknown, ['logs']);

    // a category, and all there is
    assert.deepEqual(into(registry.fetchPlan([{ name: 'food' }])),
        { c1: { bread: 5 }, c2: { bread: 30 }, c3: { cooked_beef: 2 } });
    assert.deepEqual(registry.fetchPlan([{ name: 'wheat' }]).short, [{ name: 'wheat', wanted: 'all', found: 0 }]);
});

test('an audit replaces the stock; deposits and withdrawals are counted and mark it stale', () => {
    const registry = room('wheat');
    assert.deepEqual(registry.deposit('c1', { wheat: 5 }), { ok: true, id: 'c1', counted: false });
    count(registry, 'c1', ['wheat', 40], ['wheat', 64]);
    assert.deepEqual(entry(registry, 'c1').stock,
        { items: { wheat: 104 }, room: { wheat: 24 }, free: 25, size: 27, at: clock, stale: false });
    registry.deposit('c1', { wheat: 6, bread: 2 });
    registry.withdraw('c1', { wheat: 10, bread: 50 });
    const { stock } = entry(registry, 'c1');
    assert.deepEqual([stock.items, stock.free, stock.stale], [{ wheat: 100 }, 25, true]);
    assert.match(registry.withdraw('c1', { wheat: -1 }).error, /whole numbers/);
    assert.match(registry.recordAudit('c1', { size: 0, slots: [slot('wheat', 1)] }).error, /size of the chest/);
    count(registry, 'c1');
    assert.deepEqual([entry(registry, 'c1').stock.items, entry(registry, 'c1').stock.stale], [{}, false]);
});

test('a chest that changed since it was counted is tried again, full or not', () => {
    const registry = room('wheat');
    count(registry, 'c1', ...filled('wheat', 27));
    assert.equal(registry.storePlan({ wheat: 1 }).homeless.length, 1);
    registry.withdraw('c1', { wheat: 64 });
    assert.deepEqual(into(registry.storePlan({ wheat: 100 })), { c1: { wheat: 100 } });
});

test('targets are kept by item or category', () => {
    const dir = folder();
    const registry = open(dir);
    assert.deepEqual(registry.targets(), {});
    registry.setTarget('Bread', 32);
    registry.setTarget('stone', 5);
    registry.setTarget('category:stone', 100);
    registry.setTarget('mob drops', 10);
    assert.deepEqual(open(dir).targets(), { bread: 32, stone: 5, 'category:stone': 100, mob_drops: 10 });
    registry.setTarget('bread', 0);
    assert.equal(registry.targets().bread, undefined);
    assert.match(registry.setTarget('logs', 1).error, /don't know/);
    assert.match(registry.setTarget('wheat', -1).error, /whole number/);
});

test('suggestions follow what most of an unlabelled chest holds', () => {
    const registry = room(null, null, null, null, null, 'wheat');
    count(registry, 'c1', ['wheat', 60], ['bone', 20]);
    count(registry, 'c2', ['cobblestone', 30], ['stone', 30], ['bone', 20]);
    count(registry, 'c3', ['bone', 10], ['wheat', 10]);
    count(registry, 'c4');
    assert.deepEqual(registry.suggestLabels().suggestions.map(s => [s.chest, s.label, s.kind, s.share, s.total]), [
        ['c1', 'wheat', 'item', 0.75, 80],
        ['c2', 'stone', 'category', 0.75, 80],
        ['c3', 'misc', 'misc', 1, 20],
        ['c4', null, 'none', 0, 0],
    ]);
});

test('the world can override a category and keys it does not know are kept', () => {
    const dir = folder();
    writeFileSync(path.join(dir, 'family.json'), JSON.stringify({ version: 1, note: 'mine',
        categories: { Crops: ['bone'], treats: ['bread'] },
        chests: [{ id: 'c1', colour: 'red', ...single(0, 'crops') }] }));
    const registry = open(dir);
    assert.ok(registry.enabled, registry.reason);
    assert.deepEqual(into(registry.storePlan({ bone: 1 })), { c1: { bone: 1 } });
    assert.equal(registry.storePlan({ wheat: 1 }).homeless.length, 1, 'the default list is replaced');
    assert.deepEqual(registry.parseLabel('treats'), { item: null, category: 'treats' });
    registry.setTarget('bread', 1);
    const file = JSON.parse(readFileSync(path.join(dir, 'family.json'), 'utf8'));
    assert.deepEqual([file.note, file.chests[0].colour, file.categories.Crops], ['mine', 'red', ['bone']]);
});

test('a file that cannot be understood is never written over, and every answer says so', () => {
    for (const text of ['{', '[]', '{"version": 2}', '{"version": 1, "chests": [{}]}',
        JSON.stringify({ version: 1, chests: [{ id: 'c1', ...single(0) }, { id: 'c2', ...single(0) }] })]) {
        const dir = folder();
        const file = path.join(dir, 'family.json');
        writeFileSync(file, text);
        const registry = open(dir);
        assert.equal(registry.enabled, false, text);
        for (const answer of [registry.chests(), registry.recordScan([single(0)]), registry.setTarget('wheat', 1),
            registry.storePlan({ wheat: 1 }), registry.fetchPlan([{ name: 'wheat' }]), registry.suggestLabels()])
            assert.match(answer.error, /Storage is unknown: .*family\.json/, text);
        assert.match(registry.report(), /^Storage is unknown/);
        assert.match(registry.chestReport('c1'), /^Storage is unknown/);
        assert.equal(readFileSync(file, 'utf8'), text);
    }
});

test('a file that turns unreadable later, or a save that fails, changes nothing', t => {
    const dir = folder();
    const file = path.join(dir, 'family.json');
    const registry = open(dir);
    registry.recordScan([single(0, 'wheat')]);
    mkdirSync(`${file}.tmp`);
    t.mock.method(console, 'warn', () => {});
    assert.match(registry.setTarget('wheat', 5).error, /could not be saved/);
    assert.deepEqual(registry.targets(), {});
    rmSync(`${file}.tmp`, { recursive: true });

    writeFileSync(file, '{ broken');
    assert.match(registry.setTarget('wheat', 5).error, /Storage is unknown/);
    assert.equal(readFileSync(file, 'utf8'), '{ broken');
});

test('without a world name storage is off', () => {
    const registry = open(folder(), '../x');
    assert.equal(registry.enabled, false);
    assert.match(registry.report(), /world setting/);
});
