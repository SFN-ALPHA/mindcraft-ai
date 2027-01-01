// The list of guests: names, times, the cap, and what is on disk.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GuestStore, MAX_GUESTS, validName } from '../../src/jarvis/access/store.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-access-store-'));
after(() => rmSync(root, { recursive: true, force: true }));
const MINUTE = 60 * 1000;

function setup(file = path.join(mkdtempSync(path.join(root, 'bot-')), 'access.json')) {
    const clock = { now: 1_000_000 };
    const warnings = [];
    const options = { now: () => clock.now, log: { warn: (text) => warnings.push(String(text)) } };
    return { file, clock, warnings, options, store: new GuestStore(file, options) };
}
const names = (store) => store.list().map(guest => guest.name);

test('names are account names, or a bridged one with a dot', () => {
    for (const name of ['Alex', 'a', 'x_1', 'A'.repeat(16), '.Alex', '.' + 'a'.repeat(31)])
        assert.ok(validName(name), name);
    for (const name of ['', '.', 'A'.repeat(17), '.' + 'a'.repeat(32), 'Al ex', 'al-ex', 'a.b', '..a', '@a', '../x', 'Alex\n', 7, null])
        assert.ok(!validName(name), JSON.stringify(name));
});

test('a grant runs out by the clock, an hour by default', () => {
    const { store, clock } = setup();
    assert.equal(store.grant('Alex').minutes, 60);
    assert.equal(store.find('alex').name, 'Alex');
    clock.now += 60 * MINUTE - 1;
    assert.ok(store.find('ALEX'));
    clock.now += 1;
    assert.equal(store.find('Alex'), null);
    assert.deepEqual(names(store), []);
});

test('a second grant replaces the first, longer or shorter', () => {
    const { store, clock } = setup();
    store.grant('Alex', 100);
    store.grant('alex', 2);
    assert.deepEqual(names(store), ['alex']);
    clock.now += 2 * MINUTE;
    assert.deepEqual(names(store), []);
});

test('the time is from 1 minute to 24 hours, in whole minutes', () => {
    const { store, file } = setup();
    for (const minutes of [0, -1, 1441, 1.5, NaN, Infinity, '60'])
        assert.deepEqual(store.grant('Alex', minutes), { ok: false, error: 'minutes must be a whole number from 1 to 1440 (24 hours).' }, String(minutes));
    assert.ok(!existsSync(file));
    assert.ok(store.grant('Alex', 1).ok);
    assert.ok(store.grant('Alex', 1440).ok);
    assert.equal(store.grant('not a name').error, '"not a name" is not a player name.');
});

test('at most ten guests at a time, and an expired one makes room', () => {
    const { store, clock } = setup();
    store.grant('short', 1);
    for (let i = 1; i < MAX_GUESTS; i++) store.grant(`guest${i}`, 60);
    assert.match(store.grant('one_more').error, /there are 10 guests already/);
    assert.ok(store.grant('guest1', 5).ok, 'a guest can be given a new time when the list is full');
    clock.now += MINUTE;
    assert.ok(store.grant('one_more').ok);
});

test('revoking ends it at once', () => {
    const { store, options, file } = setup();
    store.grant('Alex');
    assert.deepEqual(store.revoke('ALEX'), { ok: true, revoked: true, saved: true });
    assert.equal(store.find('Alex'), null);
    assert.deepEqual(new GuestStore(file, options).list(), []);
    assert.deepEqual(store.revoke('Alex'), { ok: true, revoked: false });
});

test('grants survive a restart, and the file is replaced whole', () => {
    const { store, options, file, clock } = setup();
    store.grant('Alex', 10);
    store.grant('.Alex', 20);
    assert.deepEqual(readdirSync(path.dirname(file)), ['access.json']);
    assert.deepEqual(names(new GuestStore(file, options)), ['Alex', '.Alex']);
    clock.now += 10 * MINUTE;
    assert.deepEqual(names(new GuestStore(file, options)), ['.Alex']);
});

test('a broken file means no guests, and stays until a guest is let in', () => {
    const later = 1_000_000 + 60 * MINUTE;
    for (const text of ['', 'not json', 'null', '[]', '{"guests":{}}', '{"guests":[null]}',
        `{"guests":[{"name":"Alex","until":${later}},{"name":"bad name","until":${later}}]}`,
        '{"guests":[{"name":"Alex","until":"tomorrow"}]}',
        '{"guests":[],"held":"bad name"}',
        `{"guests":[{"name":"Alex","until":${1_000_000 + 2000 * MINUTE}}]}`,
        JSON.stringify({ guests: Array.from({ length: 11 }, (_, i) => ({ name: `g${i}`, until: later })) })]) {
        const file = path.join(mkdtempSync(path.join(root, 'bot-')), 'access.json');
        writeFileSync(file, text);
        const { store, warnings } = setup(file);
        assert.deepEqual(names(store), [], text);
        assert.equal(warnings.length, 1, text);
        assert.equal(store.revoke('Alex').revoked, false);
        assert.equal(readFileSync(file, 'utf8'), text, 'not overwritten');
        store.grant('Alex');
        assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).guests.map(g => g.name), ['Alex']);
    }
});

test('a file that cannot be read or written fails closed', () => {
    const { file } = setup();
    mkdirSync(file); // a folder where the file should be
    const { store, warnings } = setup(file);
    assert.deepEqual(names(store), []);
    assert.equal(warnings.length, 1);
    const granted = store.grant('Alex');
    assert.equal(granted.ok, false);
    assert.match(granted.error, /could not be saved/);
    assert.equal(store.find('Alex'), null);
    assert.deepEqual(readdirSync(path.dirname(file)), ['access.json'], 'no temporary file is left');
});

test('who has spoken since an owner did is kept with the guests', () => {
    const { store, options, file } = setup();
    store.grant('Alex');
    store.hold('Alex');
    assert.equal(new GuestStore(file, options).held, 'Alex');
    store.grant('Bo');
    assert.equal(new GuestStore(file, options).held, 'Alex', 'a grant keeps it');
    store.hold(null);
    assert.equal(new GuestStore(file, options).held, null);
});

test('a revoke that cannot be saved removes the file, and says so if that fails too', () => {
    const { store, file, options } = setup();
    store.grant('Alex');
    store.write = () => { throw new Error('the disk is full'); };
    assert.deepEqual(store.revoke('Alex'), { ok: true, revoked: true, saved: true });
    assert.ok(!existsSync(file), 'a restart lets nobody in');

    const again = setup().store;
    again.grant('Alex');
    again.write = () => { throw new Error('the disk is full'); };
    rmSync(again.file);
    mkdirSync(again.file); // which cannot be removed as a file is
    assert.deepEqual(again.revoke('Alex'), { ok: true, revoked: true, saved: false });
    assert.equal(again.find('Alex'), null, 'it holds all the same');
    assert.deepEqual(new GuestStore(file, options).list(), []);
});
