import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import minecraftData from 'minecraft-data';
import { StorageRegistry } from '../../src/fork/storage/registry.js';
import { sectionsOf, findSections, walkOrder } from '../../src/fork/storage/room.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-room-'));
after(() => rmSync(root, { recursive: true, force: true }));

const ITEMS = minecraftData('26.1').itemsArray.map(item => item.name);
const stacks = { diamond_sword: 1, iron_helmet: 1 };
const start = 1_000_000_000;
let clock = start;
const folder = () => mkdtempSync(path.join(root, 'bot-'));
const open = (dir = folder()) => StorageRegistry.open({ name: 'Helper' }, { settings: { world: 'family' }, dir,
    log: { warn() {} }, now: () => clock, items: ITEMS, stackSize: name => stacks[name] ?? 64 });

const at = (x, y, z, label = null, extra = {}) =>
    ({ positions: [[x, y, z]], dimension: 'overworld', kind: 'chest', label, ...extra });
const double = (x, y, z, label = null, axis = 'x') => ({ ...at(x, y, z, label),
    positions: [[x, y, z], axis === 'x' ? [x + 1, y, z] : [x, y, z + 1]] });
const frame = (x, y, z, item) => at(x, y, z, item, { source: 'frame' });
const row = (n, make) => Array.from({ length: n }, (_, i) => make(i));
const slot = (name, count) => ({ name, count, stackSize: stacks[name] ?? 64 });
const audit = (registry, ref, held = {}, size = 27) => {
    const slots = Object.entries(held).flatMap(([name, count]) => {
        const stack = stacks[name] ?? 64;
        return row(Math.ceil(count / stack), i => slot(name, Math.min(stack, count - i * stack)));
    });
    const done = registry.recordAudit(ref, { size, slots });
    assert.ok(done.ok, done.error);
};

const grouped = (found, options) => {
    const chests = found.map((chest, i) => ({ ...chest, id: `c${i + 1}` }));
    return Object.fromEntries(sectionsOf(chests, options).map(s => [s.name, s.chests]));
};
const ids = (from, to) => row(to - from + 1, i => `c${from + i}`);

test('two facing walls, with chests listed along each', () => {
    // given out of order, and the south wall with a block of air between chests
    const found = [...row(4, i => at(3 - i, 64, 0)), ...row(4, i => at(i * 2, 64, 8))];
    assert.deepEqual(grouped(found), { 'north wall': ['c4', 'c3', 'c2', 'c1'], 'south wall': ids(5, 8) });
});

test('stacked rows are sections of their own, and a doorway splits a wall', () => {
    const walls = [0, 10].flatMap(z => [64, 65, 66].flatMap(y => row(3, i => double(i * 2, y, z))));
    assert.deepEqual(Object.keys(grouped(walls)), ['north wall, lower row', 'north wall, middle row',
        'north wall, upper row', 'south wall, lower row', 'south wall, middle row', 'south wall, upper row']);
    const door = [...row(3, i => at(i, 64, 0)), ...row(3, i => at(i + 6, 64, 0)), ...row(9, i => at(i, 64, 9))];
    assert.deepEqual(Object.keys(grouped(door)), ['north wall, west part', 'north wall, east part', 'south wall']);
});

test('an island of back-to-back chests, an L-shaped room and a lone chest', () => {
    const walls = [...row(11, i => at(i, 64, 0)), ...row(11, i => at(i, 64, 12))];
    const island = [...row(4, i => at(i + 3, 64, 6)), ...row(4, i => at(i + 3, 64, 7))];
    assert.deepEqual(Object.keys(grouped([...walls, ...island])),
        ['north wall', 'south wall', 'centre island, north side', 'centre island, south side']);

    const ell = [...row(8, i => at(i, 64, 0)), ...row(6, i => at(0, 64, i + 1))];
    assert.deepEqual(grouped(ell), { 'north wall': ids(1, 8), 'west wall': ids(9, 14) });

    assert.deepEqual(grouped([at(5, 64, 5)]), { 'lone chest': ['c1'] });
    assert.deepEqual(Object.keys(grouped([...row(5, i => at(i, 64, 0)), at(2, 64, 6)])),
        ['north wall', 'lone chest, south side']);
    // one chest on top of a row belongs to that wall
    assert.deepEqual(Object.keys(grouped([...row(5, i => at(i, 64, 0)), ...row(5, i => at(i, 64, 6)),
        at(2, 65, 0)])), ['north wall, lower row', 'north wall, upper row', 'south wall']);
});

test('chests far apart are different rooms, named by the storage zone if there is one', () => {
    const found = [...row(3, i => at(i, 64, 0)), ...row(2, i => at(100 + i, 64, 0))];
    assert.deepEqual(Object.keys(grouped(found)), ['room 1, east-west row', 'room 2, east-west row']);
    const zones = [{ name: 'shed', dimension: 'minecraft:overworld', box: [[90, 60, -5], [110, 70, 5]] }];
    assert.deepEqual(Object.keys(grouped(found, { zones })), ['shed, east-west row', 'room 1, east-west row']
        .sort().reverse());
});

test('a section is found by its name or words of it, and the walk goes along the rows once', () => {
    const chests = [64, 65].flatMap(y => row(4, i => at(i, y, 0))).map((c, i) => ({ ...c, id: `c${i + 1}` }));
    const sections = sectionsOf(chests);
    assert.deepEqual(findSections(sections, 'North Wall').map(s => s.level), []);
    assert.deepEqual(findSections(sections, 'lower').map(s => s.name), ['east-west row, lower row']);
    const all = chests.map(c => c.id);
    assert.deepEqual(walkOrder(chests, sections, all).flatMap(s => s.chests),
        ['c1', 'c2', 'c3', 'c4', 'c8', 'c7', 'c6', 'c5']);
    assert.deepEqual(walkOrder(chests, sections, ['c1', 'c4'], { x: 9, y: 64, z: 0 })[0].chests, ['c4', 'c1']);
});

test('a framed item means the item, its category, or is unclear until the owner says', () => {
    const dir = folder();
    const registry = open(dir);
    registry.recordScan([frame(0, 64, 0, 'oak_log'), frame(2, 64, 0, 'minecraft:oak_log'),
        frame(4, 64, 0, 'oak_log'), frame(6, 64, 0, 'oak_log')]);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'family.json'), 'utf8')).version, 2);
    assert.equal(registry.meaning('c1').unclear, 'not counted yet');
    audit(registry, 'c1', { oak_log: 100, birch_log: 10 });
    audit(registry, 'c2', { oak_log: 40, birch_log: 40, oak_planks: 40 });
    audit(registry, 'c3', { cobblestone: 64, oak_log: 10 });
    const meant = (id) => {
        const { item, category, basis } = registry.meaning(id);
        return [item, category, basis];
    };
    assert.deepEqual(meant('c1'), ['oak_log', null, 'frame']);
    assert.deepEqual(meant('c2'), [null, 'wood', 'frame']);
    assert.deepEqual(meant('c3'), [null, null, 'frame']);
    assert.match(registry.meaning('c3').unclear, /cobblestone 64, oak_log 10 of 74/);
    assert.match(registry.overview(), /Frames to ask about: c3 \(oak_log, it holds cobblestone 64, oak_log 10 of 74\)\./);
    assert.match(registry.report(), /Frames I can't make out: c3 \(oak_log\)\./);

    // routing goes by the meaning, and an emptied chest keeps it
    audit(registry, 'c2', {});
    assert.deepEqual(registry.storePlan({ birch_planks: 5 }).visits.map(v => v.chest), ['c2']);
    assert.deepEqual(registry.chests('wood').chests.map(c => c.id), ['c2']);

    assert.equal(registry.labelChest('c3', 'stone').label, 'stone');
    assert.deepEqual(meant('c3'), ['stone', 'stone', 'owner']);
    assert.match(registry.chestReport('c3'), /labelled stone by frame \(oak_log, meaning told by the owner\)/);
    // the same frame seen again keeps the owner's word, another item drops it
    registry.recordScan([frame(4, 64, 0, 'oak_log')]);
    assert.equal(open(dir).meaning('c3').basis, 'owner');
    registry.recordScan([frame(4, 64, 0, 'stick')]);
    assert.equal(registry.meaning('c3').basis, 'frame');
    // the frame gone, a told meaning stays as a label and a worked-out one goes
    registry.labelChest('c3', 'stone');
    registry.recordScan([at(4, 64, 0), at(0, 64, 0)]);
    assert.deepEqual(registry.chests('c3').chests.map(c => [c.label, c.source]), [['stone', 'hand']]);
    assert.equal(registry.chests('c1').chests[0].label, null);
});

test('a frame on a chest labelled by hand takes the hand label as its meaning; old files load', () => {
    const dir = folder();
    writeFileSync(path.join(dir, 'family.json'), JSON.stringify({ version: 1, next_id: 2,
        chests: [{ id: 'c1', ...at(0, 64, 0, 'wheat'), source: 'hand' }], themes: { Baking: ['crops', 'food'] } }));
    const registry = open(dir);
    assert.ok(registry.enabled, registry.reason);
    registry.recordScan([frame(0, 64, 0, 'bread')]);
    assert.deepEqual([registry.meaning('c1').item, registry.meaning('c1').basis], ['wheat', 'owner']);
    assert.ok(open(dir).enabled);
    assert.equal(registry.parseLabel('baking').theme, 'baking');
    assert.deepEqual(registry.parseLabel('mining'), { item: null, category: null, theme: 'mining' });
});

test('unlabelled chests: a pair, a theme, mixed, and one that fits its section', () => {
    const registry = open();
    registry.recordScan([at(0, 64, 0, 'wood'), at(1, 64, 0, 'oak_log'), at(2, 64, 0), at(3, 64, 0), at(4, 64, 0),
        at(5, 64, 0), at(6, 64, 0)]);
    audit(registry, 'c3', { oak_log: 30, dirt: 10, bread: 10, bone: 8 });
    audit(registry, 'c4', { wheat: 40, wheat_seeds: 40, dirt: 5 });
    audit(registry, 'c5', { diamond_sword: 2, bow: 2, iron_helmet: 3, bone: 3, dirt: 2 });
    audit(registry, 'c6', { dirt: 64, bread: 32, bone: 30, torch: 20, poppy: 3, painting: 2 });
    const { suggestions, text } = registry.suggestLabels();
    assert.deepEqual(suggestions.map(s => [s.chest, s.label, s.kind, s.fits_section]), [
        ['c3', 'misc', 'misc', 'wood'], ['c4', 'farming', 'pair', null], ['c5', 'combat', 'theme', null],
        ['c6', 'misc', 'misc', null]]);
    assert.equal(text.split('\n')[0], 'c3 (east-west row): mixed, 4 kinds: oak_log 30, bread 10, dirt 10, bone 8; '
        + 'categories wood, building, food, mob drops. It sits among wood chests and holds mostly that.');
    assert.match(text, /c4 \(east-west row\): farming \(pair, crops, seeds, 94% of 85\)\./);
    assert.match(text, /\n1 unlabelled chest not counted yet\.$/);
    assert.ok(registry.labelChest('c4', 'farming').ok);
    assert.deepEqual(registry.storePlan({ wheat: 1 }).visits.map(v => v.chest), ['c4']);
});

test('tidying moves what is in the wrong chest and merges part stacks', () => {
    const registry = open();
    registry.recordScan([at(0, 64, 0, 'wheat'), at(1, 64, 0, 'stone'), at(2, 64, 0, 'stone'), at(3, 64, 0),
        at(4, 64, 0, 'food')]);
    audit(registry, 'c1', { wheat: 100, cobblestone: 20, bone: 5 });
    audit(registry, 'c2', { cobblestone: 70 });
    audit(registry, 'c3', { cobblestone: 30 });
    audit(registry, 'c4', { bread: 5 });
    const plan = registry.tidyPlan();
    assert.deepEqual(plan.moves.map(m => [m.item, m.count, m.from, m.to]),
        [['cobblestone', 20, 'c1', 'c3'], ['cobblestone', 6, 'c2', 'c3']]);
    assert.deepEqual(plan.unplaced, [{ item: 'bone', count: 5, from: 'c1', why: 'no chest is labelled for it' }]);
    assert.deepEqual(plan.skipped, ['c5']);
    assert.equal(plan.text, ['Tidy plan: 2 moves.',
        '1. cobblestone 20 from c1 to c3: does not belong in c1 (wheat)',
        '2. cobblestone 6 from c2 to c3: fills a part stack in c3',
        '1 chest not looked in, never counted or changed since: audit first.',
        'Not placed: bone 5 in c1 (no chest is labelled for it).'].join('\n'));
    assert.equal(registry.tidyPlan({ limit: 1 }).more, 1);
    assert.match(registry.tidyPlan({ section: 'attic' }).error, /no section called "attic". Sections: east-west row/);
    assert.equal(registry.chests('c1').chests[0].stock.items.cobblestone, 20, 'planning changes nothing');
});

test('moves asked for are planned as far as they can be', () => {
    const registry = open();
    registry.recordScan([at(0, 64, 0, 'wheat'), at(1, 64, 0), at(0, 64, 8, 'food'), at(1, 64, 8)]);
    audit(registry, 'c1', { wheat: 100, bread: 10 });
    audit(registry, 'c2', { bread: 20 });
    audit(registry, 'c3', {});
    const plan = registry.movePlan([
        { item: 'bread', count: 40, from: 'anywhere', to: 'food' },
        { category: 'crops', from: 'c1', to: 'south wall' },
        { item: 'wheat', from: 'c4', to: 'c2' },
        { item: 'gold', from: 'c1', to: 'c2' },
    ]);
    assert.deepEqual(plan.moves.map(m => [m.item, m.count, m.from, m.to]),
        [['bread', 10, 'c1', 'c3'], ['bread', 20, 'c2', 'c3'], ['wheat', 100, 'c1', 'c4']]);
    assert.deepEqual(plan.unplaced.map(u => [u.item, u.why]), [
        ['bread', 'only 30 found there'], ['wheat', 'never counted, count it first'],
        ['wheat', 'none of it is in the chests looked at'], ['gold', 'I don\'t know an item or category of that name']]);
    assert.match(registry.movePlan(null).error, /list of 1 to/);
});

test('an audit plan says what wants counting, and why', () => {
    clock = start;
    const registry = open();
    registry.recordScan(row(5, i => at(i, 64, 0, 'wheat')));
    audit(registry, 'c1', {});
    audit(registry, 'c2', { wheat: 1 });
    clock += 3 * 3600_000;
    audit(registry, 'c3', {});
    registry.deposit('c3', { wheat: 1 });
    audit(registry, 'c4', {});
    const plan = registry.auditPlan({ maxAge: 3600_000, from: { x: 5, y: 64, z: 0 } });
    assert.deepEqual(plan.visits.map(v => [v.chest, v.why]),
        [['c5', 'never'], ['c3', 'changed'], ['c2', 'old'], ['c1', 'old']]);
    assert.equal(plan.summary, '4 of 5 chests need counting, in 1 section.');
    assert.deepEqual(registry.auditPlan({ onlyStale: true }).visits.map(v => v.chest), ['c3']);
    assert.match(registry.whereIs('wheat'), /1 more was in 1 chest that changed since counted\./);
    clock = start;
});

test('the overview says what is odd: a label out of place, one label far apart, no room left', () => {
    const registry = open();
    registry.recordScan([...row(4, i => at(i, 64, 0, i === 3 ? 'food' : 'stone')),
        ...row(3, i => at(i, 64, 12, i === 0 ? 'stone' : null)), at(8, 64, 12, 'Bob')]);
    for (const id of ids(5, 7)) audit(registry, id, { dirt: 64 }, 1);
    const text = registry.overview();
    assert.match(text, /\nsouth wall: 3 chests, stone; 100% full, 2 unlabelled\n/);
    assert.match(text, /Signs I can't read: c8 \("Bob"\)\./);
    assert.match(text, /Label does not fit its section: c4 \(food\) in north wall\./);
    assert.match(text, /Same label far apart: stone in north wall and south wall\./);
    assert.match(text, /No free room: south wall\./);
    const zones = [{ name: 'vault', dimension: 'overworld', box: [[-5, 60, -5], [20, 70, 20]] }];
    assert.match(registry.overview({ zones }), /\nvault, north wall: 4 chests/);
    assert.match(registry.whereIs('dirt', { zones }), /Most: c5 64 \(vault, south wall\)/);
    assert.match(registry.whereIs('logs'), /don't know an item or category called logs/);
    assert.equal(registry.sectionReport('north wall', { after: 'c4' }), 'There are no more chests there.');
});

// a hall of 150 chests: long walls of double chests three high, a side wall, and an island, each chest well filled
function hall() {
    const groups = [
        { kind: ['stone', 'cobblestone', 'andesite', 'granite'], label: 'stone', chests: [64, 65, 66]
            .flatMap(y => row(15, i => double(i * 2, y, 0))) },
        { kind: ['oak_log', 'oak_planks', 'birch_log', 'spruce_planks'], label: 'oak_log', framed: true,
            chests: [64, 65, 66].flatMap(y => row(15, i => double(i * 2, y, 20))) },
        { kind: ['wheat', 'carrot', 'potato', 'pumpkin'], label: 'crops', chests: [64, 65, 66]
            .flatMap(y => row(10, i => at(-2, y, 4 + i))) },
        { kind: ['iron_ingot', 'coal', 'gold_ingot', 'diamond'], label: null, chests: [8, 9]
            .flatMap(z => row(15, i => at(8 + i, 64, z))) },
    ];
    const chests = [];
    const stock = {};
    for (const group of groups)
        group.chests.forEach((chest, i) => {
            const id = `c${chests.length + 1}`;
            const size = chest.positions.length * 27;
            const slots = 27 + (chests.length * 7) % (size - 26);
            const items = {};
            for (let s = 0; s < slots; s++) {
                // now and then something that does not belong there
                const name = s === 0 && i % 9 === 0 ? 'torch' : group.kind[(s + i) % group.kind.length];
                items[name] = (items[name] ?? 0) + (s % 11 === 0 ? 32 : 64);
            }
            const room = Object.fromEntries(Object.entries(items).map(([name, n]) => [name, (64 - n % 64) % 64]));
            const label = group.label && (i % 13 === 5 ? null : group.label);
            chests.push({ ...chest, id, label, source: label ? (group.framed ? 'frame' : 'sign') : null });
            if (chests.length % 10 !== 0)
                stock[id] = { items, room, free: size - slots, size, at: start - (i % 5) * 3600_000, stale: i === 7 };
        });
    const dir = folder();
    writeFileSync(path.join(dir, 'family.json'), JSON.stringify({ version: 2, next_id: 151, chests, stock }));
    return open(dir);
}

test('a hall of 150 chests is described, searched and planned in short answers, quickly', t => {
    clock = start;
    const registry = hall();
    assert.ok(registry.enabled, registry.reason);
    const timed = (name, run, most = 1000) => {
        const begun = performance.now();
        const result = run();
        const took = performance.now() - begun;
        assert.ok(took < most, `${name} took ${Math.round(took)} ms`);
        return result;
    };
    const { sections } = timed('sections', () => registry.sections());
    assert.deepEqual(sections.map(s => [s.name, s.chests.length]), [
        ['north wall, lower row', 15], ['north wall, middle row', 15], ['north wall, upper row', 15],
        ['south wall, lower row', 15], ['south wall, middle row', 15], ['south wall, upper row', 15],
        ['west wall, lower row', 10], ['west wall, middle row', 10], ['west wall, upper row', 10],
        ['centre island, north side', 15], ['centre island, south side', 15]]);

    const overview = timed('overview', () => registry.overview());
    const where = timed('whereIs', () => registry.whereIs('torch'));
    const wood = timed('whereIs', () => registry.whereIs('wood'));
    const section = timed('section', () => registry.sectionReport('north wall, upper row'));
    const audit_plan = timed('audit', () => registry.auditPlan({ from: { x: 0, y: 64, z: 5 } }));
    const tidy = timed('tidy', () => registry.tidyPlan());
    const suggested = timed('suggest', () => registry.suggestLabels());
    const moved = timed('move', () => registry.movePlan([{ item: 'torch', from: 'anywhere', to: 'west wall' }]));
    const texts = { overview, where, wood, section, audit: audit_plan.summary, tidy: tidy.text,
        suggest: suggested.text, move: moved.text };
    for (const [name, text] of Object.entries(texts)) {
        assert.ok(text.length <= 1500, `${name} is ${text.length} long`);
        t.diagnostic(`--- ${name} (${text.length})\n${text}`);
    }
    assert.ok(where.length <= 900 && wood.length <= 900);
    assert.match(overview, /^Chest room: 150 chests in 11 sections, 135 counted; the oldest count is 4 hours old\./);
    for (const name of ['north wall', 'south wall', 'west wall', 'centre island']) assert.match(overview, new RegExp(name));
    assert.equal(audit_plan.visits.length, audit_plan.visits.filter(v => v.section && v.positions).length);
    assert.ok(tidy.moves.length <= 40);
    assert.ok(registry.overview({ limit: 500 }).length <= 500);
    assert.match(registry.overview({ limit: 500 }), /more sections? \(\d+ chests\): ask for a section by name\./);
    const short = registry.sectionReport('north wall, upper row', { limit: 400 });
    const [, last] = /more chests: ask again after (c\d+)\./.exec(short);
    assert.ok(registry.sectionReport('north wall, upper row', { limit: 400, after: last }).includes('north wall'));
});
