import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BaseBook } from '../../src/fork/base/book.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-base-'));
after(() => rmSync(root, { recursive: true, force: true }));
const log = { warn() {} };
const folder = () => mkdtempSync(path.join(root, 'bot-'));
const open = (dir, world = 'family') => BaseBook.open({ name: 'Helper' }, { settings: { world }, dir, log });
const spot = (x, y, z, dimension = 'overworld') => ({ dimension, x, y, z });
const zone = (name, box = [[0, 0, 0], [1, 1, 1]], kind = 'protected', rest = {}) =>
    ({ name, kind, dimension: 'overworld', box, ...rest });

test('a box is stored with the smaller corner first, and reading gives a copy', () => {
    const dir = folder();
    const book = open(dir);
    const done = book.addZone(zone('home', [[140, 60, -20], [100, 90, -50]]));
    assert.deepEqual(done.zone.box, [[100, 60, -50], [140, 90, -20]]);
    book.addZone(zone('wheat field', [[104, 63, -48], [112, 64, -40]], 'farm', { crop: 'wheat' }));
    const zones = book.zones();
    assert.deepEqual(zones, [
        { name: 'home', kind: 'protected', dimension: 'overworld', box: [[100, 60, -50], [140, 90, -20]] },
        { name: 'wheat field', kind: 'farm', crop: 'wheat', dimension: 'overworld', box: [[104, 63, -48], [112, 64, -40]] },
    ]);
    zones[0].box[0][0] = 0;
    zones.pop();
    assert.equal(book.zones().length, 2);
    assert.equal(book.zones()[0].box[0][0], 100);
    assert.deepEqual(open(dir).zones(), book.zones());
    assert.deepEqual(JSON.parse(readFileSync(path.join(dir, 'family.json'), 'utf8')).version, 1);
});

test('names are trimmed, compared without case, and one line of at most 32 characters', () => {
    const book = open(folder());
    assert.equal(book.setPlace('  Home ', spot(1, 2, 3)).name, 'Home');
    assert.equal(book.setPlace('HOME', spot(4, 5, 6)).replaced, true);
    assert.deepEqual(book.places(), { HOME: spot(4, 5, 6) });
    assert.equal(book.findPlace(' home ').x, 4);
    assert.ok(book.addZone(zone('home')).ok, 'a place and a zone may share a name');
    assert.match(book.addZone(zone('Home')).error, /already a zone called Home/);
    for (const name of ['', '   ', 'a\nb', 'a\u0007b', 'a\u2028b', 'x'.repeat(33)]) {
        assert.equal(book.setPlace(name, spot(0, 0, 0)).ok, false, JSON.stringify(name));
        assert.equal(book.addZone(zone(name)).ok, false, JSON.stringify(name));
    }
    assert.ok(book.setPlace('x'.repeat(32), spot(0, 0, 0)).ok);
    assert.ok(book.setPlace('__proto__', spot(7, 8, 9)).ok);
    assert.equal(book.findPlace('__proto__').x, 7);
    assert.equal(book.removePlace('Home').name, 'HOME');
    assert.match(book.removePlace('Home').error, /no place called Home/);
    assert.equal(book.removeZone('HOME').zone.name, 'home');
    assert.match(book.removeZone('home').error, /no zone called home/);
});

test('zones, places and rules have limits, each refused in a sentence', () => {
    const dir = folder();
    const places = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`p${i}`, spot(i, 0, 0)]));
    const zones = Array.from({ length: 100 }, (_, i) => zone(`z${i}`));
    const rules = Array.from({ length: 20 }, (_, i) => `rule ${i}`);
    writeFileSync(path.join(dir, 'family.json'), JSON.stringify({ version: 1, places, zones, rules }));
    const book = open(dir);
    assert.ok(book.enabled, book.reason);
    assert.match(book.setPlace('one more', spot(0, 0, 0)).error, /200 places already/);
    assert.ok(book.setPlace('p0', spot(9, 9, 9)).ok, 'replacing is still possible');
    assert.match(book.addZone(zone('one more')).error, /100 zones already/);
    assert.match(book.addRule('one more').error, /20 rules already/);

    const other = open(folder());
    assert.ok(other.addZone(zone('widest', [[0, 0, 0], [511, 383, 511]])).ok);
    assert.match(other.addZone(zone('wide', [[0, 0, 0], [512, 0, 0]])).error, /512 blocks along x and z.*513 by 1\./);
    assert.match(other.addZone(zone('deep', [[0, 0, 0], [0, 0, -512]])).error, /512 blocks/);
    assert.match(other.addZone(zone('tall', [[0, -64, 0], [0, 320, 0]])).error, /384 blocks high/);
    assert.match(other.addZone(zone('half', [[0.5, 0, 0], [1, 1, 1]])).error, /whole numbers/);
    assert.match(other.addZone(zone('pen', undefined, 'pen')).error, /protected, farm, lumber, mine, build or storage/);
    assert.match(other.addZone(zone('chests', undefined, 'storage', { crop: 'wheat' })).error, /Only a farm/);
    assert.match(other.addRule('x'.repeat(201)).error, /at most 200 characters/);
    assert.match(other.addRule('one\ntwo').error, /line breaks/);
    assert.equal(other.addRule(` ${'x'.repeat(200)} `).number, 1);
    assert.match(other.removeRule(0).error, /no rule 0/);
    assert.match(other.removeRule(2).error, /no rule 2/);
});

test('a missing file is an empty book, and each world has its own', () => {
    const dir = folder();
    const book = open(dir);
    assert.ok(book.enabled);
    assert.deepEqual([book.zones(), book.places(), book.rules(), book.digest()], [[], {}, [], '']);
    assert.equal(existsSync(path.join(dir, 'family.json')), false);
    book.addRule('stay');
    assert.deepEqual(open(dir, 'creative').rules(), []);
    assert.deepEqual(open(dir).rules(), ['stay']);
});

test('without a valid world the book is off', () => {
    for (const world of [undefined, '', 'My World', '../x', 5]) {
        const book = BaseBook.open({ name: 'Helper' }, { settings: { world }, dir: folder(), log });
        assert.equal(book.enabled, false, String(world));
        assert.deepEqual(book.addRule('stay'), { ok: false, error: 'the world setting is missing or invalid' });
        assert.deepEqual([book.zones(), book.places(), book.rules(), book.digest()], [[], {}, [], '']);
    }
});

test('a file that can\'t be understood is left as it is, and the book is off', () => {
    const broken = {
        'not JSON': '{ "version": 1, ',
        'another version': '{ "version": 2, "rules": [] }',
        'no version': '{ "rules": [] }',
        'a list': '[]',
        'a bad zone': JSON.stringify({ version: 1, zones: [zone('a', [[0, 0, 0]])] }),
        'two places of one name': JSON.stringify({ version: 1, places: { a: spot(0, 0, 0), A: spot(0, 0, 0) } }),
        'a rule that is no text': '{ "version": 1, "rules": [3] }',
    };
    for (const [what, text] of Object.entries(broken)) {
        const dir = folder();
        const file = path.join(dir, 'family.json');
        writeFileSync(file, text);
        const book = open(dir);
        assert.equal(book.enabled, false, what);
        assert.ok(book.reason.includes(file), book.reason);
        assert.equal(book.setPlace('home', spot(0, 0, 0)).ok, false, what);
        assert.equal(book.addRule('stay').ok, false, what);
        assert.equal(readFileSync(file, 'utf8'), text, what);
    }
});

test('unknown keys are kept, and an edit by hand is not written over', () => {
    const dir = folder();
    const file = path.join(dir, 'family.json');
    writeFileSync(file, JSON.stringify({
        version: 1,
        targets: { iron_ingot: 64 },
        zones: [{ ...zone('a'), dimension: 'minecraft:overworld', note: 'mine' }],
    }));
    const book = open(dir);
    assert.deepEqual(book.zones(), [zone('a')]);
    book.addRule('stay');
    let saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.deepEqual(saved.targets, { iron_ingot: 64 });
    assert.equal(saved.zones[0].note, 'mine');

    // edited while the bot runs
    saved.rules.push('by hand');
    writeFileSync(file, JSON.stringify(saved));
    assert.equal(book.addRule('after').number, 3);
    assert.deepEqual(book.rules(), ['stay', 'by hand', 'after']);

    // broken while the bot runs: nothing is written, and what was read stays
    writeFileSync(file, '{');
    assert.match(book.addRule('lost').error, /family\.json can't be used/);
    assert.equal(readFileSync(file, 'utf8'), '{');
    assert.equal(book.rules().length, 3);
    assert.equal(book.zones().length, 1);
});

test('a save that fails changes nothing', t => {
    t.mock.method(console, 'warn', () => {});
    const dir = folder();
    const book = open(dir);
    book.addRule('stay');
    book.setPlace('home', spot(1, 2, 3));
    const before = readFileSync(path.join(dir, 'family.json'), 'utf8');
    // a folder where the temporary file goes makes the write fail, for root too
    mkdirSync(path.join(dir, 'family.json.tmp'));
    for (const done of [book.addRule('more'), book.removeRule(1), book.setPlace('home', spot(9, 9, 9)), book.addZone(zone('a'))]) {
        assert.equal(done.ok, false);
        assert.match(done.error, /^The base book could not be saved/);
    }
    assert.deepEqual([book.rules(), book.places(), book.zones()], [['stay'], { home: spot(1, 2, 3) }, []]);
    assert.equal(readFileSync(path.join(dir, 'family.json'), 'utf8'), before);
});

test('the digest names places and zones and gives the rules word for word', () => {
    const book = open(folder());
    book.setPlace('home', spot(120, 64, -35));
    book.setPlace('portal', spot(1, 2, 3, 'the_nether'));
    book.addZone(zone('wheat field', undefined, 'farm', { crop: 'wheat' }));
    book.addRule('Ask before any job that breaks more than 20 blocks. $&');
    assert.equal(book.digest(600), [
        'YOUR BASE BOOK (exact)',
        'Places: home (120, 64, -35); portal (1, 2, 3 in the_nether)',
        'Zones: wheat field (farm: wheat)',
        'Standing rules:',
        '1. Ask before any job that breaks more than 20 blocks. $&',
    ].join('\n'));
});

test('the digest keeps to its limit by leaving out places and zones, never rules', () => {
    const book = open(folder());
    for (let i = 0; i < 40; i++) book.setPlace(`place number ${i}`, spot(i, 64, i));
    book.addZone(zone('orchard'));
    book.addRule('Do not fell the oak.');
    const digest = book.digest(300);
    assert.ok(digest.length <= 300, `${digest.length}`);
    assert.match(digest, /place number 0 /);
    assert.match(digest, /orchard \(protected\)/);
    assert.doesNotMatch(digest, /place number 39/);
    assert.match(digest, /1\. Do not fell the oak\.\nThere is more in the base book: use baseInfo\.$/);

    const long = 'y'.repeat(200);
    for (let i = 0; i < 4; i++) book.addRule(long);
    const over = book.digest(300);
    assert.ok(over.length > 300);
    assert.equal(over.split(long).length, 5);
    assert.doesNotMatch(over, /Places:|Zones:/);
    assert.match(over, /use baseInfo\.$/);

    const rules_only = open(folder());
    for (let i = 0; i < 4; i++) rules_only.addRule(long);
    assert.doesNotMatch(rules_only.digest(300), /baseInfo/);
});

test('the guard gets one frozen list, made again when the book changes', () => {
    const book = open(folder());
    assert.deepEqual(book.guardZones(), []);
    book.addZone(zone('home'));
    const zones = book.guardZones();
    assert.deepEqual(zones, book.zones());
    assert.equal(book.guardZones(), zones, 'the same list until a change');
    assert.throws(() => { zones[0].box[0][0] = 9; }, TypeError);
    assert.throws(() => zones.push(zone('b')), TypeError);
    book.addZone(zone('shed', [[5, 0, 5], [6, 1, 6]]));
    assert.equal(book.guardZones().length, 2);
    book.removeZone('home');
    assert.deepEqual(book.guardZones().map(z => z.name), ['shed']);
    // a change that is refused leaves the list as it was
    const before = book.guardZones();
    assert.equal(book.addZone(zone('shed')).ok, false);
    assert.equal(book.guardZones(), before);
});

test('a book that can\'t be read protects everything and says so in the prompt', async () => {
    const { verdict } = await import('../../src/fork/base/zones.js');
    const dir = folder();
    writeFileSync(path.join(dir, 'family.json'), '{ "version": 1, ');
    const book = open(dir);
    const zones = book.guardZones();
    assert.equal(zones.length, 1);
    for (const dimension of ['overworld', 'the_nether', undefined]) {
        for (const position of [{ x: 0, y: 64, z: 0 }, { x: -29_999_999, y: -64, z: 29_999_999 }, { x: 5, y: 319, z: 5 }]) {
            const answer = verdict(zones, dimension, position, { action: 'dig', block: 'stone' });
            assert.equal(answer.allowed, false);
            assert.match(answer.reason, /until the base book is repaired/);
        }
    }
    assert.deepEqual(book.zones(), [], 'nothing is listed, since nothing is known');
    assert.match(book.digest(), /^YOUR BASE BOOK CAN'T BE READ: .*family\.json.*you may not dig or place any block\. Tell your employer\.$/);
    // with no world named there can be no book, and nothing to protect
    const off = BaseBook.open({ name: 'Helper' }, { settings: {}, dir: folder(), log });
    assert.deepEqual([off.guardZones(), off.digest()], [[], '']);
});

test('the new kinds of zone are saved and read again, with the tree of a lumber zone', () => {
    const dir = folder();
    const book = open(dir);
    assert.ok(book.addZone(zone('wood lot', undefined, 'lumber', { tree: 'Oak trees' })).ok);
    assert.ok(book.addZone(zone('pit', undefined, 'mine')).ok);
    assert.ok(book.addZone(zone('site', undefined, 'build')).ok);
    assert.deepEqual(open(dir).zones().map(z => [z.name, z.kind, z.tree]),
        [['wood lot', 'lumber', 'oak'], ['pit', 'mine', undefined], ['site', 'build', undefined]]);
    assert.match(book.addZone(zone('a', undefined, 'lumber', { tree: 'pine' })).error, /pine is no kind of tree I know\. Use one of: oak, /);
    assert.match(book.addZone(zone('b', undefined, 'mine', { tree: 'oak' })).error, /Only a lumber zone/);
    assert.match(book.addZone(zone('c', undefined, 'lumber', { crop: 'wheat' })).error, /Only a farm/);
    assert.equal(book.zones().length, 3);
});

test('sources are kept in the order given, and name a place or zone of the book', () => {
    const dir = folder();
    const book = open(dir);
    assert.match(book.addSource('wood', 'the east forest').error, /no place or zone called the east forest\. The base book has none yet/);
    book.setPlace('the east forest', spot(500, 70, 0));
    book.addZone(zone('the mine', undefined, 'mine'));
    assert.match(book.addSource('wood', 'the west forest').error, /no place or zone called the west forest\. Known: the east forest, the mine\./);
    assert.deepEqual(book.addSource(' Wood ', 'The East Forest'), { ok: true, resource: 'wood', place: 'the east forest', kind: 'place' });
    assert.ok(book.addSource('stone', 'the mine').ok);
    assert.ok(book.addSource('Iron Ore', 'the mine').ok);
    assert.ok(book.addSource('wood', 'the mine').ok);
    assert.match(book.addSource('WOOD', 'THE MINE').error, /already recorded that wood comes from the mine\./);
    for (const bad of ['', 'x'.repeat(41), 'oak, spruce', 'a\nb', 5])
        assert.match(book.addSource(bad, 'the mine').error, /plain word or item name/, String(bad));
    const expected = [
        { resource: 'wood', place: 'the east forest', kind: 'place' },
        { resource: 'stone', place: 'the mine', kind: 'mine' },
        { resource: 'iron_ore', place: 'the mine', kind: 'mine' },
        { resource: 'wood', place: 'the mine', kind: 'mine' },
    ];
    assert.deepEqual(open(dir).sources(), expected);
    assert.deepEqual(book.plannerSources(), expected.map(({ resource, place, kind }) => ({ resource, where: place, kind })));
    book.sources()[0].resource = 'changed';
    assert.deepEqual(book.sources(), expected);
    assert.deepEqual(book.removeSource('Wood', 'The Mine'), { ok: true, resource: 'wood', place: 'the mine' });
    assert.match(book.removeSource('wood', 'the mine').error, /No source of wood at the mine is recorded\./);
    assert.equal(book.sources().length, 3);
});

test('removing a place or a zone removes its sources, unless the name is still there', () => {
    const book = open(folder());
    book.setPlace('grove', spot(0, 64, 0));
    book.addZone(zone('Grove', undefined, 'lumber'));
    book.setPlace('field', spot(1, 64, 1));
    book.addSource('wood', 'grove');
    book.addSource('oak', 'grove');
    book.addSource('crops', 'field');
    assert.deepEqual(book.removeZone('grove').sources, []);
    assert.deepEqual(book.sources().map(s => s.kind), ['place', 'place', 'place']);
    assert.deepEqual(book.removePlace('grove').sources, ['wood', 'oak']);
    assert.deepEqual(book.removePlace('field').sources, ['crops']);
    assert.deepEqual(book.sources(), []);
    book.addZone(zone('pit', undefined, 'mine'));
    book.addSource('stone', 'pit');
    assert.deepEqual(book.removeZone('pit').sources, ['stone']);
});

test('sources have a limit, a book without them loads as it was, and bad ones make it unreadable', () => {
    const dir = folder();
    const file = path.join(dir, 'family.json');
    const places = { mine: { x: 0, y: 0, z: 0, dimension: 'overworld' } };
    writeFileSync(file, JSON.stringify({ version: 1, places, zones: [], rules: [] }));
    const old = open(dir);
    assert.deepEqual(old.sources(), []);
    old.addRule('a');
    assert.ok(!readFileSync(file, 'utf8').includes('sources'));

    const sources = Array.from({ length: 50 }, (_, i) => ({ resource: `thing_${i}`, place: 'mine' }));
    writeFileSync(file, JSON.stringify({ version: 1, places, sources }));
    assert.match(open(dir).addSource('wood', 'mine').error, /50 sources already/);
    // one whose place was taken out by hand is kept in the file and not offered
    writeFileSync(file, JSON.stringify({ version: 1, places: {}, sources: sources.slice(0, 2) }));
    const edited = open(dir);
    assert.ok(edited.enabled, edited.reason);
    assert.deepEqual(edited.sources(), []);
    assert.deepEqual(edited.recordedSources()[0], { resource: 'thing_0', place: 'mine', kind: null });
    assert.equal(edited.digest(), '');
    assert.ok(edited.removeSource('thing_0', 'mine').ok, 'one that leads nowhere can be taken off');
    assert.equal(edited.recordedSources().length, 1);

    writeFileSync(file, JSON.stringify({ version: 1, places, sources: [sources[0], { resource: 'oak, spruce', place: 'mine' }] }));
    assert.match(open(dir).reason, /Source 2 of "sources" is wrong: A resource is a plain word or item name/);

    for (const bad of [{}, ['wood'], [{ resource: 'wood' }], [...sources, sources[0]]]) {
        writeFileSync(file, JSON.stringify({ version: 1, places, sources: bad }));
        assert.equal(open(dir).enabled, false, JSON.stringify(bad).slice(0, 60));
    }
});

test('the digest says where things come from in one line, and drops the least preferred first', () => {
    const book = open(folder());
    book.setPlace('the east forest', spot(500, 70, 0));
    book.addZone(zone('wood lot', undefined, 'lumber', { tree: 'oak' }));
    book.addZone(zone('the mine', undefined, 'mine'));
    book.addSource('wood', 'wood lot');
    book.addSource('stone', 'the mine');
    book.addSource('ore', 'the mine');
    book.addSource('wood', 'the east forest');
    assert.equal(book.digest(), [
        'YOUR BASE BOOK (exact)',
        'Places: the east forest (500, 70, 0)',
        'Zones: wood lot (lumber: oak); the mine (mine)',
        'Sources: wood from wood lot (lumber); stone, ore from the mine (mine); wood from the east forest.',
    ].join('\n'));
    const short = book.digest(200);
    assert.ok(short.length <= 200, `${short.length}`);
    assert.match(short, /Sources: wood from wood lot \(lumber\)/);
    assert.doesNotMatch(short, /wood from the east forest/);
    assert.match(short, /use baseInfo\.$/);
});
