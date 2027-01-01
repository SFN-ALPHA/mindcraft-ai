// The long-term memory store (memory/store.js): memories, turns, jobs, and what happens to the file when things
// go wrong. Each test has a database of its own in a temporary folder and a clock it sets.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, statSync,
    truncateSync, writeFileSync, writeSync } from 'fs';
import { spawnSync } from 'child_process';
import os from 'os';
import path from 'path';
import { Buffer } from 'buffer';
import process from 'process';
import { MemoryStore, PLACE_SQL } from '../../src/jarvis/memory/store.js';
import * as adapter from '../../src/jarvis/memory/sqlite.js';
import { MIGRATIONS } from '../../src/jarvis/memory/schema.js';

const { openDatabase } = adapter;
const T0 = Date.UTC(2026, 0, 1);
const DAY = 86400000;
const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-memory-'));
after(() => rmSync(root, { recursive: true, force: true }));

function setup(t, options = {}) {
    const dir = mkdtempSync(path.join(root, 'db-'));
    const s = { dir, file: path.join(dir, 'memory.db'), backups: path.join(dir, 'backups'), at: T0 };
    s.open = (more = {}) => {
        const store = MemoryStore.open(s.file, { now: () => s.at, world: null, ...options, ...more });
        t.after(() => store.close());
        return store;
    };
    s.store = s.open();
    return s;
}

// reads the database itself, for what the store has no method to show
function query(file, sql, ...params) {
    const db = openDatabase(file);
    try {
        return db.all(sql, ...params).map(row => ({ ...row }));
    } finally {
        db.close();
    }
}

const ids = list => list.map(item => item.id);
const at = (x, y = 64, z = 0, dimension = 'overworld') => ({ dimension, x, y, z });
const vec = (...numbers) => new Float32Array(numbers);
const embed = (store, id, vector, model = 'm') => store.setEmbedding(id, vector, model, store.get(id).text);
const quarantined = dir => readdirSync(dir).filter(name => name.includes('.corrupt-'));

test('open creates the folders and the schema, in WAL mode', t => {
    const file = path.join(mkdtempSync(path.join(root, 'new-')), 'a', 'b', 'memory.db');
    const store = MemoryStore.open(file, { world: null });
    t.after(() => store.close());
    assert.equal(store.recovery, null);
    assert.ok(existsSync(path.join(path.dirname(file), 'backups')));
    const { file_bytes, ...counts } = store.stats();
    assert.deepEqual(counts, { memories: 0, forgotten: 0, turns: 0, jobs: 0, with_embeddings: 0, schema_version: 1 });
    assert.ok(file_bytes > 0);
    assert.equal(query(file, 'PRAGMA journal_mode')[0].journal_mode, 'wal');
});

test('a memory comes back as a plain object, and reopening keeps everything', t => {
    const s = setup(t);
    const id = s.store.remember({ text: '  Iron is in the north chest  ', kind: 'fact', tags: ['iron', 'chest'],
        source: 'owner', speaker: 'Steve', position: at(10), pinned: true, importance: 2 });
    const turn = s.store.addTurn({ role: 'user', speaker: 'Steve', content: 'hello', position: at(1), session: 7 });
    const job = s.store.startJob({ command: '!collect', params: { type: 'oak_log', count: 3 } });
    s.store.close();

    const store = s.open();
    assert.equal(store.recovery, null);
    assert.deepEqual(store.get(id), {
        id, kind: 'fact', text: 'Iron is in the north chest', tags: ['iron', 'chest'], source: 'owner', speaker: 'Steve',
        pinned: true, importance: 2, position: at(10), created_at: T0, updated_at: T0, last_recalled_at: null,
        recall_count: 0, forgotten_at: null, forgotten_by: null, world: null,
    });
    assert.deepEqual(store.searchTurns(), [{ id: turn, role: 'user', speaker: 'Steve', content: 'hello', at: T0,
        position: at(1), session: '7', world: null }]);
    assert.deepEqual(ids(store.unfinishedJobs()), [job]);
    assert.equal(store.get(999), null);
});

test('telling the same thing again merges it into the one memory', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'The farm is  here', source: 'auto', tags: ['farm'], position: at(1) });
    s.at += DAY;
    assert.equal(s.store.remember({ text: ' the FARM is here ', source: 'owner', tags: ['Farm', 'wheat'],
        speaker: 'Steve', pinned: true }), id);
    assert.equal(s.store.remember({ text: 'the farm is here', source: 'auto', position: at(500) }), id);

    const memory = s.store.get(id);
    assert.equal(memory.text, 'The farm is  here');
    assert.deepEqual(memory.tags, ['farm', 'wheat']);
    assert.equal(memory.source, 'owner');
    assert.equal(memory.speaker, 'Steve');
    assert.equal(memory.pinned, true);
    assert.deepEqual(memory.position, at(1), 'a weaker source does not move it');
    assert.equal(memory.created_at, T0);
    assert.equal(memory.updated_at, T0 + DAY);
    assert.equal(s.store.stats().memories, 1);

    // not even the owner moves it by saying it again, 500 blocks away: that is what update is for
    s.store.remember({ text: 'the farm is here', source: 'owner', position: at(500), speaker: 'Alex' });
    assert.deepEqual(s.store.get(id).position, at(1));
    const versions = query(s.file, 'SELECT snapshot FROM memory_versions WHERE memory_id = ?', id);
    assert.deepEqual(versions.map(v => JSON.parse(v.snapshot).speaker), ['Steve'], 'a replaced speaker is kept');
    const unplaced = s.store.remember({ text: 'the well is deep', source: 'owner' });
    assert.equal(s.store.remember({ text: 'the well is deep', source: 'auto', position: at(7) }), unplaced);
    assert.deepEqual(s.store.get(unplaced).position, at(7), 'a missing position is filled in');

    assert.notEqual(s.store.remember({ text: 'the farm is here', kind: 'place' }), id, 'another kind is another memory');
    s.store.forget(id);
    assert.notEqual(s.store.remember({ text: 'the farm is here' }), id, 'a forgotten one is not merged into');
});

test('what comes in is checked', t => {
    const { store } = setup(t);
    for (const bad of [{ text: '   ' }, { text: 5 }, { text: 'a', kind: 'rumour' }, { text: 'a', source: 'villager' },
        { text: 'a', tags: 'iron' }, { text: 'a', importance: NaN }, { text: 'a', position: at(NaN) },
        { text: 'a', position: { x: 1, y: 2, z: 3 } }])
        assert.throws(() => store.remember(bad), Error, JSON.stringify(bad));
    assert.throws(() => store.search({ kinds: ['rumour'] }), /Unknown memory kind "rumour"/);
    assert.throws(() => store.search({ sources: ['villager'] }), /Unknown memory source/);
    assert.throws(() => store.search({ kinds: 'fact' }), /must be an array/);
    assert.throws(() => store.search({ near: { ...at(0), radius: -Infinity } }), /near.radius/);
    assert.throws(() => store.addTurn({ role: 'user' }), /content/);
    assert.throws(() => store.startJob({}), /command/);
    assert.throws(() => store.finishJob(1, { status: 'running' }), /Unknown job status/);
    assert.equal(store.stats().memories, 0);
});

test('update keeps what the memory was, and drops the vectors of old words', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'The door is oak', tags: ['door'] });
    embed(s.store, id, vec(1, 0));

    s.at += DAY;
    assert.deepEqual(s.store.update(id, { pinned: true }).text, 'The door is oak');
    assert.deepEqual(s.store.missingEmbeddings('m'), []);
    const updated = s.store.update(id, { text: 'The door is spruce', kind: 'fact', tags: ['house'], importance: 3 });
    assert.equal(updated.text, 'The door is spruce');
    assert.deepEqual(updated, s.store.get(id));
    assert.equal(updated.updated_at, T0 + DAY);
    assert.deepEqual(s.store.missingEmbeddings('m'), [{ id, text: 'The door is spruce' }]);

    s.store.update(id, { text: 'The door is spruce' });
    s.store.update(id);
    assert.deepEqual(query(s.file, 'SELECT text FROM memory_versions ORDER BY id'),
        [{ text: 'The door is oak' }, { text: 'The door is oak' }], 'no version for a change of nothing');
    assert.deepEqual(ids(s.store.search({ query: 'spruce' })), [id]);
    assert.deepEqual(s.store.search({ query: 'oak' }), []);
    assert.throws(() => s.store.update(999, { text: 'x' }), /no memory 999/);
    assert.throws(() => s.store.update(id, { text: ' ' }), /needs some text/);
});

test('a forgotten memory is in no search until it is restored', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'secret stash', position: at(0), pinned: true });
    embed(s.store, id, vec(1, 1));
    const searches = [{}, { query: 'stash' }, { embedding: vec(1, 1), embedding_model: 'm' },
        { near: { ...at(0), radius: 5 } }];
    const found = () => searches.map(options => s.store.search(options).length);

    assert.equal(s.store.forget(id, { by: 'Steve' }), true);
    assert.equal(s.store.forget(id, { by: 'other' }), false);
    assert.deepEqual(found(), [0, 0, 0, 0]);
    assert.deepEqual(s.store.pinned(), []);
    assert.deepEqual(s.store.missingEmbeddings('new'), []);
    const memory = s.store.get(id);
    assert.equal(memory.forgotten_at, T0);
    assert.equal(memory.forgotten_by, 'Steve');
    assert.equal(s.store.stats().forgotten, 1);
    assert.equal(s.store.stats().with_embeddings, 0);

    assert.equal(s.store.restore(id), id);
    assert.equal(s.store.restore(id), id);
    assert.equal(s.store.restore(999), null);
    assert.deepEqual(found(), [1, 1, 1, 1]);
    assert.equal(s.store.get(id).forgotten_by, null);
});

test('the full text index follows every change, and purge leaves nothing behind', t => {
    const s = setup(t);
    const kept = s.store.remember({ text: 'alpha chest', tags: ['loot'] });
    const changed = s.store.remember({ text: 'bravo barrel' });
    const gone = s.store.remember({ text: 'charlie furnace' });
    s.store.update(changed, { text: 'delta smoker', tags: ['cooking'] });
    s.store.update(gone, { text: 'echo anvil' });
    embed(s.store, gone, vec(1));
    s.store.forget(kept);
    s.store.restore(kept);
    assert.equal(s.store.purge(gone), true);
    assert.equal(s.store.purge(gone), false);

    assert.equal(s.store.get(gone), null);
    assert.deepEqual(ids(s.store.search({ query: 'chest' })), [kept]);
    assert.deepEqual(ids(s.store.search({ query: 'loot' })), [kept]);
    assert.deepEqual(ids(s.store.search({ query: 'cooking' })), [changed]);
    for (const word of ['bravo', 'barrel', 'charlie', 'echo', 'anvil'])
        assert.deepEqual(s.store.search({ query: word }), [], word);
    for (const table of ['memory_versions', 'memory_vectors'])
        assert.deepEqual(query(s.file, `SELECT * FROM ${table} WHERE memory_id = ?`, gone), [], table);
    // throws if the index and its table disagree
    query(s.file, 'INSERT INTO memories_fts (memories_fts, rank) VALUES (\'integrity-check\', 1)');
    assert.notEqual(s.store.remember({ text: 'foxtrot' }), gone, 'ids are not used again');
});

test('pinned lists the most important first', t => {
    const s = setup(t);
    const low = s.store.remember({ text: 'low', pinned: true });
    s.store.remember({ text: 'not pinned', importance: 9 });
    const high = s.store.remember({ text: 'high', pinned: true, importance: 5 });
    assert.deepEqual(ids(s.store.pinned()), [high, low]);
    s.store.update(low, { pinned: false });
    assert.deepEqual(ids(s.store.pinned()), [high]);
});

test('keyword search stems words and takes any query text', t => {
    const { store } = setup(t);
    const chest = store.remember({ text: 'The chest holds diamonds' });
    store.remember({ text: 'Creepers and skeletons near the river' });
    store.addTurn({ role: 'user', content: 'open the chest' });
    assert.deepEqual(ids(store.search({ query: 'chests' })), [chest]);
    assert.deepEqual(ids(store.search({ query: 'where is the diamond?' })).at(0), chest);
    assert.deepEqual(ids(store.search({ query: 'chest" OR (' })), [chest]);

    const hostile = ['"', '""', '*', 'AND', 'OR NOT', 'NEAR(', 'NEAR("a" "b", 2)', '-', '-chest', 'text:chest', '^', '(', ')',
        ':', '{', "'; DROP TABLE memories; --", '\u0000', '   ', '', 'a'.repeat(10000), 'chest '.repeat(2000),
        Array.from({ length: 2000 }, (_, i) => `w${i}`).join(' ')];
    for (const text of hostile) {
        assert.ok(Array.isArray(store.search({ query: text })), text);
        assert.ok(Array.isArray(store.searchTurns({ query: text })), text);
    }
    assert.equal(store.search({ query: '"' }).length, 2, 'no word in it, so the most recent');
    assert.equal(store.search({ query: '' }).length, 2);
    assert.equal(store.stats().memories, 2);
});

test('vector search orders by similarity, within one model', t => {
    const { store, file } = setup(t);
    const [near, middle, far, zero, other] = ['near', 'middle', 'far', 'zero', 'other'].map(text =>
        store.remember({ text }));
    embed(store, far, vec(0, 1));
    embed(store, near, vec(1, 0.1));
    embed(store, middle, vec(1, 1));
    embed(store, zero, vec(0, 0));
    embed(store, other, vec(1, 0, 0), 'different');

    const found = store.search({ embedding: vec(1, 0), embedding_model: 'm' });
    assert.deepEqual(ids(found).slice(0, 2), [near, middle]);
    assert.deepEqual(ids(found).sort(), [near, middle, far, zero]);
    assert.ok(found.every(result => Number.isFinite(result.score)));
    assert.deepEqual(found.map(result => result.why.vector_rank), [1, 2, 3, 4]);
    assert.equal(store.search({ embedding: vec(0, 0), embedding_model: 'm' }).length, 4);
    assert.deepEqual(store.search({ embedding: vec(1, 0), embedding_model: 'unused' }), []);

    assert.throws(() => embed(store, other, vec(1, 2, 3)), /have 2 numbers/);
    assert.throws(() => store.search({ embedding: vec(1), embedding_model: 'm' }), /have 2 numbers/);
    assert.throws(() => store.search({ embedding: vec(1, 0) }), /model name/);
    assert.throws(() => embed(store, near, vec(NaN, 0)), /finite/);
    assert.throws(() => embed(store, near, vec(1e39, 0)), /finite/);
    assert.throws(() => embed(store, near, [1, 0]), /Float32Array/);

    embed(store, far, vec(1, 0));
    assert.equal(store.search({ embedding: vec(1, 0), embedding_model: 'm' })[0].id, far, 'replaced');
    assert.deepEqual(ids(store.missingEmbeddings('m')), [other]);
    assert.equal(store.missingEmbeddings('different', 2).length, 2);
    assert.equal(store.stats().with_embeddings, 5);
    const [{ vector, dim }] = query(file, 'SELECT vector, dim FROM memory_vectors WHERE memory_id = ?', near);
    const stored = Buffer.from(vector);
    assert.deepEqual([dim, stored.readFloatLE(0), stored.readFloatLE(4)], [2, 1, Math.fround(0.1)]);
});

test('near finds what is within the radius in that dimension, nearest first', t => {
    const { store, file } = setup(t);
    const far = store.remember({ text: 'far', position: at(30) });
    const near = store.remember({ text: 'near', position: at(3, 68) });
    store.remember({ text: 'outside', position: at(200) });
    store.remember({ text: 'in the box but not the sphere', position: at(45, 64, 45) });
    store.remember({ text: 'nether', position: at(0, 64, 0, 'the_nether') });
    store.remember({ text: 'nowhere' });

    const found = store.search({ near: { ...at(0), radius: 50 } });
    assert.deepEqual(ids(found), [near, far]);
    assert.deepEqual(found.map(result => result.why.distance), [5, 30]);
    assert.deepEqual(ids(store.search({ near: { ...at(0), radius: 5 } })), [near]);

    const plan = query(file, `EXPLAIN QUERY PLAN ${PLACE_SQL}`, { dimension: 'overworld', x: 0, y: 0, z: 0,
        radius: 5, kinds: null, sources: null, since: null, until: null });
    assert.match(plan.map(step => step.detail).join('; '), /SEARCH m USING INDEX memories_place/);
});

test('filters apply to every list', t => {
    const s = setup(t);
    const add = (text, more) => {
        const id = s.store.remember({ text: `${text} torch`, position: at(0), ...more });
        embed(s.store, id, vec(1));
        return id;
    };
    const old_note = add('one', { kind: 'note', source: 'auto' });
    s.at += 10 * DAY;
    const fact = add('two', { kind: 'fact', source: 'owner' });
    s.at += 10 * DAY;
    const place = add('three', { kind: 'place', source: 'self' });

    for (const list of [{}, { query: 'torch' }, { embedding: vec(1), embedding_model: 'm' },
        { near: { ...at(0), radius: 9 } }]) {
        const found = filter => ids(s.store.search({ ...list, ...filter })).sort();
        assert.deepEqual(found({ kinds: ['fact', 'place'] }), [fact, place]);
        assert.deepEqual(found({ sources: ['auto'] }), [old_note]);
        assert.deepEqual(found({ since: T0 + 10 * DAY }), [fact, place]);
        assert.deepEqual(found({ until: T0 + 10 * DAY }), [old_note, fact]);
        assert.deepEqual(found({ kinds: [] }), []);
    }
    assert.deepEqual(ids(s.store.search()), [place, fact, old_note]);
    assert.deepEqual(ids(s.store.search({ limit: 0 })), [place]);
    assert.equal(s.store.search({ limit: 1e9 }).length, 3);
});

test('a memory found by two searches beats one found by one', t => {
    const { store } = setup(t);
    const words = store.remember({ text: 'lantern lantern lantern' });
    const both = store.remember({ text: 'a lantern by the gate', position: at(2) });
    const found = store.search({ query: 'lantern', near: { ...at(0), radius: 10 } });
    assert.deepEqual(ids(found), [both, words]);
    assert.deepEqual(found[0].why, { keyword_rank: 2, all_words_rank: null, vector_rank: null, distance: 2,
        similarity: null, recency: 1, source_weight: 1 });
    assert.equal(found[1].why.distance, null);
});

test('the owner, a pin and freshness count for more', t => {
    const s = setup(t);
    // each is a little further from the query than the one before it in `off`, so any other order is the weighting's
    const add = (text, off, more) => {
        const id = s.store.remember({ text, ...more });
        embed(s.store, id, vec(1, off));
        return id;
    };
    const old = add('old', 0.3, { source: 'owner' });
    s.at += 90 * DAY;
    const self = add('self', 0, {});
    const pinned = add('pinned', 0.1, { pinned: true });
    const owner = add('owner', 0.2, { source: 'owner' });
    const auto = add('auto', 0.4, { source: 'auto' });

    const found = s.store.search({ embedding: vec(1, 0), embedding_model: 'm' });
    // pinned 1.25/12, owner 1.3/13, self 1/11, old 1.3 x 0.9/14, auto 0.8/15
    assert.deepEqual(ids(found), [pinned, owner, self, old, auto]);
    const why = Object.fromEntries(found.map(result => [result.id, result.why]));
    assert.ok(Math.abs(why[old].recency - 0.9) < 1e-9);
    assert.equal(why[owner].source_weight, 1.3);
    assert.equal(why[auto].source_weight, 0.8);
});

test('noteRecalled counts recalls without refreshing the memory', t => {
    const s = setup(t);
    const a = s.store.remember({ text: 'a' });
    const b = s.store.remember({ text: 'b' });
    s.at += DAY;
    s.store.noteRecalled([a]);
    s.store.noteRecalled([a, b]);
    s.store.noteRecalled([]);
    assert.equal(s.store.get(a).recall_count, 2);
    assert.equal(s.store.get(b).recall_count, 1);
    assert.equal(s.store.get(a).last_recalled_at, T0 + DAY);
    assert.equal(s.store.get(a).updated_at, T0);
});

test('turns are searched by words, speaker and time, with their context', t => {
    const s = setup(t);
    const said = [['Steve', 'build me a house'], ['jarvis', 'what of'], ['Steve', 'of spruce houses'],
        ['jarvis', 'on it'], ['Steve', 'thanks']];
    const turns = said.map(([speaker, content], i) => {
        s.at = T0 + i * 1000;
        return s.store.addTurn({ role: speaker === 'jarvis' ? 'assistant' : 'user', speaker, content });
    });
    const found = options => ids(s.store.searchTurns(options));

    assert.deepEqual(found(), [...turns].reverse());
    assert.deepEqual(found({ limit: 2 }), [turns[4], turns[3]]);
    assert.deepEqual(found({ query: 'house' }).sort(), [turns[0], turns[2]]);
    assert.deepEqual(found({ speaker: 'jarvis' }), [turns[3], turns[1]]);
    assert.deepEqual(found({ since: T0 + 1000, until: T0 + 2000 }), [turns[2], turns[1]]);
    assert.deepEqual(found({ query: 'house', speaker: 'Steve', since: T0 + 1 }), [turns[2]]);

    assert.deepEqual(ids(s.store.turnsAround(turns[2], 1, 1)), [turns[1], turns[2], turns[3]]);
    assert.deepEqual(ids(s.store.turnsAround(turns[0])), turns.slice(0, 4));
    assert.deepEqual(ids(s.store.turnsAround(turns[4], 1, 0)), [turns[3], turns[4]]);
    assert.deepEqual(s.store.turnsAround(999), []);
    query(s.file, 'INSERT INTO turns_fts (turns_fts, rank) VALUES (\'integrity-check\', 1)');
});

test('jobs are followed from start to finish, and unfinished ones outlast a restart', t => {
    const s = setup(t);
    const done = s.store.startJob({ command: '!craft', params: { item: 'torch' }, position: at(4) });
    s.at += 1000;
    const cut_off = s.store.startJob({ command: '!build' });
    assert.equal(s.store.updateJob(cut_off, { progress: { layer: 2, of: [5] } }), true);
    assert.equal(s.store.finishJob(done, { status: 'done', result: 'made 4' }), true);
    assert.equal(s.store.finishJob(done, { status: 'failed' }), false, 'the first ending stands');
    assert.equal(s.store.updateJob(done, { progress: 1 }), false);
    assert.throws(() => s.store.updateJob(cut_off, {}), /JSON value/);
    s.store.close();

    const store = s.open();
    assert.deepEqual(store.unfinishedJobs(), [{ id: cut_off, command: '!build', params: {}, position: null,
        progress: { layer: 2, of: [5] }, status: 'running', result: null, started_at: T0 + 1000,
        updated_at: T0 + 1000, finished_at: null, world: null }]);
    assert.deepEqual(ids(store.recentJobs()), [cut_off, done]);
    assert.deepEqual(ids(store.recentJobs(1)), [cut_off]);
    const finished = store.recentJobs()[1];
    assert.deepEqual([finished.status, finished.result, finished.params, finished.position, finished.finished_at],
        ['done', 'made 4', { item: 'torch' }, at(4), T0 + 1000]);
    store.finishJob(cut_off, { status: 'interrupted' });
    assert.deepEqual(store.unfinishedJobs(), []);
});

test('what was written outlasts a process killed without closing the store', t => {
    const file = path.join(mkdtempSync(path.join(root, 'killed-')), 'memory.db');
    const script = `
        import { MemoryStore } from ${JSON.stringify(new URL('../../src/jarvis/memory/store.js', import.meta.url).href)};
        const store = MemoryStore.open(${JSON.stringify(file)}, { world: null });
        store.remember({ text: 'said just before the crash' });
        store.startJob({ command: '!build' });
        process.kill(process.pid, 'SIGKILL');`;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script]);
    assert.equal(child.signal, 'SIGKILL', String(child.stderr));
    assert.ok(statSync(`${file}-wal`).size > 0, 'it is still in the WAL only');

    const store = MemoryStore.open(file, { world: null });
    t.after(() => store.close());
    assert.equal(store.recovery, null);
    assert.equal(store.search({ query: 'crash' }).length, 1);
    assert.equal(store.unfinishedJobs().length, 1);
});

test('a backup is one checked file, and only the newest are kept', async t => {
    const s = setup(t, { keep_backups: 3 });
    writeFileSync(path.join(s.backups, 'notes.txt'), 'mine');
    writeFileSync(path.join(s.backups, 'memory-old-20200101T000000000Z.db'), 'another store');
    const made = [];
    for (let i = 0; i < 5; i++) {
        s.store.remember({ text: `memory ${i}` });
        made.push(await s.store.backup());
        s.at += DAY;
    }
    assert.equal(path.basename(made[0]), 'memory-20260101T000000000Z-s1.db');
    const expected = [...made.slice(2).map(file => path.basename(file)), 'notes.txt',
        'memory-old-20200101T000000000Z.db'].sort();
    assert.deepEqual(readdirSync(s.backups).sort(), expected);
    assert.equal(query(made[4], 'PRAGMA quick_check')[0].quick_check, 'ok');
    assert.equal(query(made[4], 'PRAGMA journal_mode')[0].journal_mode, 'delete');
    assert.equal(query(made[4], 'SELECT count(*) AS n FROM memories')[0].n, 5);

    // two at once get two names, and a clock that went back does not lose the new one
    s.at = T0 - DAY;
    const [first, second] = await Promise.all([s.store.backup(), s.store.backup()]);
    assert.notEqual(first, second);
    assert.ok(existsSync(second));
    // to that clock the history is in the future, and stays; the two are one day of it, so the newer of them does
    assert.ok(made.slice(2).every(file => existsSync(file)));
    assert.equal(readdirSync(s.backups).length, 4 + 2);
});

function scribble(file, content = 'this is not a database '.repeat(400)) {
    writeFileSync(file, content);
}

test('a damaged file is moved aside and the newest good backup restored', async t => {
    const s = setup(t);
    s.store.remember({ text: 'first' });
    await s.store.backup();
    s.at += DAY;
    s.store.remember({ text: 'second' });
    const good = await s.store.backup();
    s.at += DAY;
    s.store.remember({ text: 'since the backup' });
    s.store.close();
    const bad_backup = path.join(s.backups, 'memory-20270101T000000000Z-s90.db');
    scribble(bad_backup);
    // a sound database with nothing of ours in it must not be taken for a backup either
    query(path.join(s.backups, 'memory-20280101T000000000Z-s91.db'), 'CREATE TABLE unrelated (a)');
    scribble(s.file);
    // left behind, this would be applied to the restored file
    scribble(`${s.file}-wal`, 'old wal');

    const store = s.open();
    assert.deepEqual(store.recovery, { reason: 'damaged', quarantined: `${s.file}.corrupt-20260103T000000000Z`,
        restored_from: good, backup_time: T0 + DAY, reindexed: false, skipped: [] });
    assert.deepEqual(store.search().map(memory => memory.text).sort(), ['first', 'second']);
    assert.match(readFileSync(store.recovery.quarantined, 'utf8'), /^this is not a database/);
    assert.equal(readFileSync(`${store.recovery.quarantined}-wal`, 'utf8'), 'old wal');
    assert.ok(existsSync(good) && existsSync(bad_backup), 'no backup is used up or removed');
    store.remember({ text: 'after' });
    store.close();
    assert.equal(s.open().recovery, null);
});

test('with no backup a damaged file is moved aside and the store starts empty', t => {
    const s = setup(t);
    s.store.close();
    scribble(s.file);
    const first = s.open();
    assert.equal(first.recovery.restored_from, null);
    assert.equal(first.recovery.reason, 'damaged');
    assert.equal(first.stats().memories, 0);
    first.close();

    // damaged again at the same moment: the first one set aside is not written over
    scribble(s.file, 'second time '.repeat(400));
    const second = s.open();
    assert.notEqual(second.recovery.quarantined, first.recovery.quarantined);
    assert.match(readFileSync(first.recovery.quarantined, 'utf8'), /^this is not/);
    assert.match(readFileSync(second.recovery.quarantined, 'utf8'), /^second time/);
});

test('damage inside a database with a good header is found too', async t => {
    const s = setup(t);
    s.store.db.transaction(() => {
        for (let i = 0; i < 300; i++) s.store.addTurn({ role: 'user', content: `turn ${i} `.repeat(30) });
    });
    const good = await s.store.backup();
    s.store.close();
    const size = statSync(s.file).size;
    const fd = openSync(s.file, 'r+');
    writeSync(fd, Buffer.alloc(size - 8192, 0xab), 0, size - 8192, 8192);
    closeSync(fd);

    const store = s.open();
    assert.equal(store.recovery.restored_from, good);
    assert.equal(store.stats().turns, 300);
    assert.equal(statSync(store.recovery.quarantined).size, size);
});

test('an emptied file, or a WAL with no database, is damage and not a new store', async t => {
    const s = setup(t);
    s.store.remember({ text: 'keep me' });
    const good = await s.store.backup();
    s.store.close();

    truncateSync(s.file, 0);
    const emptied = s.open();
    assert.equal(emptied.recovery.restored_from, good);
    assert.equal(emptied.recovery.reason, 'missing');
    assert.equal(emptied.stats().memories, 1);
    emptied.close();

    s.at += DAY;
    rmSync(s.file);
    writeFileSync(`${s.file}-wal`, 'orphan');
    const orphaned = s.open();
    assert.equal(orphaned.recovery.restored_from, good);
    assert.equal(readFileSync(`${orphaned.recovery.quarantined}-wal`, 'utf8'), 'orphan');
});

test('a database from newer code is refused and left as it was', async t => {
    const s = setup(t);
    s.store.remember({ text: 'from the future' });
    const backup = await s.store.backup();
    s.store.close();
    query(s.file, 'PRAGMA user_version = 99');
    const before = readFileSync(s.file);

    assert.throws(() => s.open(), /schema version 99, newer/);
    assert.ok(readFileSync(s.file).equals(before));
    assert.deepEqual(quarantined(s.dir), []);

    // the same when it is the backup to be restored that is newer: an older one would drop what it holds
    query(backup, 'PRAGMA user_version = 99');
    scribble(s.file);
    assert.throws(() => s.open(), /newer/);
    assert.match(readFileSync(s.file, 'utf8'), /^this is not/);
    assert.deepEqual(quarantined(s.dir), []);
});

test('trouble that is not damage moves nothing', t => {
    const dir = mkdtempSync(path.join(root, 'odd-'));
    const file = path.join(dir, 'memory.db');
    mkdirSync(path.join(file, 'inside'), { recursive: true });
    assert.throws(() => MemoryStore.open(file, { world: null }));
    assert.ok(existsSync(path.join(file, 'inside')));
    assert.deepEqual(quarantined(dir), []);
});

test('a migration that fails leaves the database as it was', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'survivor' });
    s.store.close();
    const failing = [...MIGRATIONS, { version: 2, up: db => {
        db.exec('CREATE TABLE half_done (a); DELETE FROM memories');
        throw new Error('boom');
    } }];

    assert.throws(() => s.open({ migrations: failing }), /boom/);
    assert.deepEqual(query(s.file, 'SELECT name FROM sqlite_master WHERE name = \'half_done\''), []);
    assert.deepEqual(quarantined(s.dir), []);
    const store = s.open();
    assert.equal(store.stats().schema_version, 1);
    assert.equal(store.get(id).text, 'survivor');
    store.close();

    const working = [...MIGRATIONS, { version: 2, up: db => db.exec('CREATE TABLE more (a)') }];
    assert.equal(s.open({ migrations: working }).stats().schema_version, 2);
});

test('exportJsonl writes every row, without the vectors', t => {
    const s = setup(t);
    s.store.db.transaction(() => {
        for (let i = 0; i < 1203; i++) s.store.addTurn({ role: 'user', content: `line\n${i}` });
    });
    const id = s.store.remember({ text: 'exported' });
    embed(s.store, id, vec(1));
    s.store.forget(s.store.remember({ text: 'forgotten' }));
    s.store.startJob({ command: '!stay' });
    s.store.update(id, { importance: 1 });

    const out = path.join(s.dir, 'export');
    assert.deepEqual(s.store.exportJsonl(out), { memories: 2, memory_versions: 1, turns: 1203, jobs: 1 });
    const read = name => readFileSync(path.join(out, `${name}.jsonl`), 'utf8').trimEnd().split('\n').map(JSON.parse);
    assert.deepEqual(read('memories')[0], s.store.get(id));
    assert.equal(read('memories')[1].forgotten_at, T0);
    assert.equal(read('turns').length, 1203);
    assert.equal(read('turns')[1202].content, 'line\n1202');
    assert.equal(read('jobs')[0].command, '!stay');
    assert.deepEqual(readdirSync(out).sort(),
        ['jobs.jsonl', 'memories.jsonl', 'memory_versions.jsonl', 'turns.jsonl']);
});

test('places and events told in the same words are one memory only within 16 blocks', t => {
    const { store } = setup(t);
    for (const kind of ['place', 'event']) {
        const say = position => store.remember({ text: 'iron ore vein', kind, position });
        const first = say(at(0));
        assert.equal(say(at(16)), first);
        const next = say(at(17));
        assert.notEqual(next, first);
        const distant = say(at(500));
        assert.notEqual(say(at(0, 64, 0, 'the_nether')), first);
        const nowhere = say(null);
        assert.notEqual(nowhere, first);
        assert.equal(say(null), nowhere);
        assert.deepEqual(store.get(first).position, at(0));
        for (const [id, x] of [[first, 0], [distant, 500]])
            assert.equal(store.search({ query: 'iron vein', kinds: [kind], near: { ...at(x), radius: 5 } })[0].id, id);
    }
});

test('update can move a memory and say who told it, and refuses what it cannot change', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'base', kind: 'place', source: 'auto', position: at(1) });
    const moved = s.store.update(id, { position: at(900, 70, 5, 'the_nether'), speaker: 'Steve', source: 'owner' });
    assert.deepEqual([moved.position, moved.speaker, moved.source], [at(900, 70, 5, 'the_nether'), 'Steve', 'owner']);
    const [version] = query(s.file, 'SELECT snapshot FROM memory_versions');
    assert.deepEqual(JSON.parse(version.snapshot).position, at(1));
    assert.equal(s.store.update(id, { position: null }).position, null);
    assert.throws(() => s.store.update(id, { postion: at(1) }), /cannot change postion/);
    assert.throws(() => s.store.update(id, { id: 5 }), /cannot change id/);
    assert.throws(() => s.store.update(id, { source: 'villager' }), /Unknown memory source/);
});

// The wording here is what SQLite 3.54.1 printed. If a newer one says it otherwise, this shows it.
test('what SQLite says about damaged files is recognised', t => {
    const s = setup(t);
    s.store.db.transaction(() => {
        for (let i = 0; i < 400; i++) {
            s.store.remember({ text: `memory ${i} about chest number ${i} ` + 'filler '.repeat(10), tags: [`t${i}`] });
            s.store.addTurn({ role: 'user', content: `turn ${i} about farm ${i} ` + 'filler '.repeat(10) });
        }
    });
    s.store.close();
    const pages = query(s.file, 'SELECT name, pageno, pagetype FROM dbstat');
    const leaf = name => pages.find(page => page.name === name && page.pagetype === 'leaf').pageno;
    const sound = readFileSync(s.file);
    let copies = 0;
    // the rows of quick_check on a damaged copy, or what it threw
    const check = damage => {
        const copy = path.join(s.dir, `copy-${copies++}.db`);
        writeFileSync(copy, sound);
        damage(copy);
        let db;
        try {
            db = openDatabase(copy, { read_only: true });
            return db.quickCheck();
        } catch (err) {
            return err;
        } finally {
            db?.close();
        }
    };
    const overwrite = (name, from = 0, length = 4096) => file => {
        const fd = openSync(file, 'r+');
        writeSync(fd, Buffer.alloc(length, 0xab), 0, length, (leaf(name) - 1) * 4096 + from);
        closeSync(fd);
    };
    const sql = text => file => query(file, text);

    for (const damage of [overwrite('memories'), overwrite('memories_fts_data'),
        file => truncateSync(file, Math.floor(sound.length / 8192) * 4096)]) {
        const thrown = check(damage);
        assert.equal(thrown.message, 'database disk image is malformed');
        assert.ok(adapter.isCorruption(thrown));
    }
    for (const [damage, message] of [
        [overwrite('turns', 2048, 2048), /^Tree \d+ page \d+ cell \d+: /],
        [overwrite('memories_same'), /^Tree \d+ page \d+: btreeInitPage\(\) returns error code 11$/],
    ]) {
        const rows = check(damage);
        assert.equal(adapter.judgeCheck(rows), 'damaged');
        assert.match(adapter.checkMessages(rows)[0], message);
        assert.ok(!adapter.checkMessages(rows).every(adapter.isIndexComplaint));
    }
    for (const [damage, message] of [
        ['DELETE FROM memories_fts_data WHERE id > 10',
            /^fts5: corruption found reading blob \d+ from table "memories_fts"$/],
        ['UPDATE memories_fts_data SET block = X\'ffffffffffff\' WHERE id = 10',
            /^fts5: corrupt structure record for table "memories_fts"$/],
    ]) {
        const rows = check(sql(damage));
        assert.equal(adapter.judgeCheck(rows), 'damaged');
        assert.equal(rows.length, 1);
        assert.match(rows[0], message);
        assert.ok(adapter.isIndexComplaint(rows[0]));
    }
    const config = check(sql('DELETE FROM turns_fts_config'));
    assert.match(config.message, /^invalid fts5 file format .* run 'rebuild'$/);
    assert.ok(adapter.isIndexComplaint(config.message));
});

test('a check that SQLite could not make is not damage', () => {
    const tree = line => `*** in database main ***\n${line}`;
    const unable = 'unable to validate the inverted index for FTS5 table main.memories_fts: out of memory';
    for (const rows of [[tree('Tree 4 page 5: unable to get the page. error code=10')],
        [tree('Tree 4 page 5: unable to get the page. error code=266')], [tree('failed to get page 7')], [unable],
        [tree('Tree 4 page 5: Extends off end of page'), unable], []])
        assert.equal(adapter.judgeCheck(rows), 'unchecked', String(rows));
    for (const rows of [[tree('Tree 4 page 5: unable to get the page. error code=11')],
        [tree('Tree 4 page 5: unable to get the page. error code=26')],
        ['malformed inverted index for FTS5 table main.turns_fts']])
        assert.equal(adapter.judgeCheck(rows), 'damaged', String(rows));
    assert.equal(adapter.judgeCheck(['ok']), 'ok');
});

// stands in for quick_check or integrity_check: answer(file) gives the rows, or undefined for the real one
function fakeCheck(t, method, answer) {
    const db = openDatabase(':memory:');
    const database = Object.getPrototypeOf(db);
    db.close();
    const real = database[method];
    t.mock.method(database, method, function () {
        return answer(this.file_path) ?? real.call(this);
    });
}

// a store with one memory in a backup and one more since, closed
async function backedUp(t, options) {
    const s = setup(t, options);
    s.store.remember({ text: 'before the backup' });
    s.backup = await s.store.backup();
    s.at += DAY;
    s.store.remember({ text: 'since the backup' });
    s.store.close();
    return s;
}

test('a database or backup that cannot be checked is neither moved nor passed over', async t => {
    const s = await backedUp(t);
    const before = readFileSync(s.file);
    let unreadable = file => file === s.file;
    const answer = file => unreadable(file)
        ? ['*** in database main ***\nTree 4 page 5: unable to get the page. error code=10'] : undefined;
    fakeCheck(t, 'quickCheck', answer);
    fakeCheck(t, 'integrityCheck', answer);
    assert.throws(() => s.open(), /could not be checked/);
    assert.ok(readFileSync(s.file).equals(before));
    assert.deepEqual(quarantined(s.dir), []);

    // with no other to restore, a backup that cannot be checked stops it: the store must not start empty instead
    scribble(s.file);
    unreadable = file => file !== s.file;
    assert.throws(() => s.open(), /could not be checked/);
    assert.match(readFileSync(s.file, 'utf8'), /^this is not/);
    assert.deepEqual(quarantined(s.dir), []);
});

test('damage is acted on only if a second look finds it too', async t => {
    const s = await backedUp(t);
    let looks = 0;
    fakeCheck(t, 'quickCheck', file => file === s.file && ++looks === 1 ? ['Tree 4 page 5: gone wrong'] : undefined);
    const store = s.open();
    assert.equal(store.recovery, null);
    assert.equal(looks, 2);
    assert.equal(store.stats().memories, 2);
});

test('damage to a full text index alone is repaired, and nothing is rolled back', async t => {
    for (const damage of ['DELETE FROM memories_fts_data WHERE id > 10',
        'UPDATE turns_fts_data SET block = X\'ffffffffffff\' WHERE id = 10', 'DELETE FROM memories_fts_config']) {
        const s = await backedUp(t);
        const writer = s.open();
        writer.db.transaction(() => {
            for (let i = 0; i < 50; i++) {
                writer.remember({ text: `chest number ${i}` });
                writer.addTurn({ role: 'user', content: `chat number ${i}` });
            }
        });
        writer.close();
        query(s.file, damage);

        const store = s.open();
        assert.deepEqual(store.recovery, { reason: 'damaged', quarantined: `${s.file}.corrupt-20260102T000000000Z`,
            restored_from: null, backup_time: null, reindexed: true, skipped: [] }, damage);
        assert.ok(existsSync(store.recovery.quarantined));
        assert.equal(store.stats().memories, 52);
        assert.equal(store.search({ query: 'chest', limit: 200 }).length, 50);
        assert.equal(store.search({ query: 'since' }).length, 1);
        assert.equal(store.searchTurns({ query: 'chat', limit: 200 }).length, 50);
        store.close();
        assert.equal(s.open().recovery, null);
    }
});

test('if the rebuilt copy does not pass, the backup is restored after all', async t => {
    const s = await backedUp(t);
    query(s.file, 'DELETE FROM memories_fts_data WHERE id > 1');
    fakeCheck(t, 'integrityCheck', file => file.endsWith('.reindexing')
        ? ['row 1 missing from index memories_same'] : undefined);
    const store = s.open();
    assert.equal(store.recovery.reindexed, false);
    assert.equal(store.recovery.restored_from, s.backup);
    assert.equal(store.stats().memories, 1);
    assert.deepEqual(readdirSync(s.dir).filter(name => name.includes('.reindexing')), []);
});

test('a missing database with backups is restored, and what was there is not pruned in that run', async t => {
    const s = await backedUp(t, { keep_backups: 2 });
    const writer = s.open();
    const newer = await writer.backup();
    writer.close();
    rmSync(s.file);
    writeFileSync(`${s.file}-wal`, 'stray');
    s.at += DAY;

    const store = s.open();
    assert.deepEqual(store.recovery, { reason: 'missing', quarantined: `${s.file}.corrupt-20260103T000000000Z`,
        restored_from: newer, backup_time: T0 + DAY, reindexed: false, skipped: [] });
    assert.equal(store.stats().memories, 2);
    assert.equal(readFileSync(`${store.recovery.quarantined}-wal`, 'utf8'), 'stray');
    for (let i = 0; i < 3; i++) {
        s.at += DAY;
        await store.backup();
    }
    assert.ok(existsSync(s.backup) && existsSync(newer));
    assert.equal(readdirSync(s.backups).length, 2 + 2, 'those made since are pruned among themselves');
    store.close();

    s.at += DAY;
    await s.open().backup();
    assert.equal(readdirSync(s.backups).length, 2, 'the next run prunes again');
});

test('a database never used, where there should be memories, is restored too', async t => {
    const s = await backedUp(t);
    rmSync(s.file);
    query(s.file, 'CREATE TABLE unrelated (a)');
    const store = s.open();
    assert.equal(store.recovery.reason, 'missing');
    assert.equal(store.recovery.restored_from, s.backup);
    assert.equal(store.stats().memories, 1);
    assert.equal(query(store.recovery.quarantined, 'SELECT name FROM sqlite_master')[0].name, 'unrelated');
});

test('when every backup is bad the store starts empty and says so; with none it is a first run', async t => {
    const s = setup(t, { keep_backups: 1 });
    const bad = path.join(s.backups, 'memory-20200101T000000000Z.db');
    scribble(bad);
    s.store.close();
    rmSync(s.file);
    const store = s.open();
    assert.deepEqual(store.recovery, { reason: 'missing', quarantined: null, restored_from: null, backup_time: null,
        reindexed: false, skipped: [] });
    await store.backup();
    assert.ok(existsSync(bad), 'a bad backup may still be worth a rescue by hand');
    store.close();

    rmSync(s.file);
    rmSync(s.backups, { recursive: true });
    assert.equal(s.open().recovery, null);
});

test('a vector made from words that have since changed is not stored', t => {
    const { store } = setup(t);
    const id = store.remember({ text: 'old words' });
    store.update(id, { text: 'new words' });
    assert.equal(store.setEmbedding(id, vec(1), 'm', 'old words'), false);
    assert.deepEqual(ids(store.missingEmbeddings('m')), [id]);
    assert.equal(store.setEmbedding(id, vec(1), 'm', 'new words'), true);
    assert.deepEqual(store.missingEmbeddings('m'), []);
    assert.equal(store.setEmbedding(999, vec(1), 'm', 'new words'), false);
    store.purge(id);
    assert.equal(store.setEmbedding(id, vec(1), 'm', 'new words'), false);
    assert.throws(() => store.setEmbedding(id, vec(1), 'm'), /needs the text/);
});

test('restore merges into the same memory saved again since', t => {
    const s = setup(t);
    const old = s.store.remember({ text: 'The mine is flooded', tags: ['mine'], source: 'owner', pinned: true,
        importance: 3, position: at(5) });
    s.store.forget(old, { by: 'Steve' });
    const twin = s.store.remember({ text: 'the mine is flooded', tags: ['water'], source: 'auto', position: at(900) });
    s.at += DAY;

    assert.equal(s.store.restore(old), twin);
    const merged = s.store.get(twin);
    assert.deepEqual([merged.tags.sort(), merged.source, merged.pinned, merged.importance, merged.position],
        [['mine', 'water'], 'owner', true, 3, at(900)]);
    assert.equal(s.store.get(old).forgotten_by, `merged into ${twin}`);
    assert.equal(s.store.stats().memories, 1);
    assert.equal(query(s.file, 'SELECT count(*) AS n FROM memory_versions WHERE memory_id = ?', twin)[0].n, 1);

    // a place told in the same words somewhere else is no twin
    const here = s.store.remember({ text: 'camp', kind: 'place', position: at(0) });
    s.store.forget(here);
    s.store.remember({ text: 'camp', kind: 'place', position: at(300) });
    assert.equal(s.store.restore(here), here);
    assert.equal(s.store.stats().memories, 3);
});

test('an update that makes two memories the same merges them into the one already there', t => {
    const s = setup(t);
    const there = s.store.remember({ text: 'portal', kind: 'place', position: at(0), tags: ['a'] });
    const moved = s.store.remember({ text: 'portal', kind: 'place', position: at(100), tags: ['b'], pinned: true });
    const renamed = s.store.remember({ text: 'gate', kind: 'place', position: at(3), source: 'owner' });

    const survivor = s.store.update(moved, { position: at(4) });
    assert.deepEqual([survivor.id, survivor.tags, survivor.pinned, survivor.position], [there, ['a', 'b'], true, at(0)]);
    assert.equal(s.store.get(moved).forgotten_by, `merged into ${there}`);
    const [before] = query(s.file, 'SELECT snapshot FROM memory_versions WHERE memory_id = ?', moved);
    assert.deepEqual(JSON.parse(before.snapshot).position, at(100));

    assert.equal(s.store.update(renamed, { text: 'Portal' }).id, there);
    assert.equal(s.store.get(there).source, 'owner');
    assert.equal(s.store.stats().memories, 1);
});

test('an old exact match stays above fresh weak ones', t => {
    const s = setup(t);
    const exact = s.store.remember({ text: 'the iron sword is in the cellar' });
    s.at += 90 * DAY;
    for (let i = 0; i < 8; i++)
        s.store.remember({ text: `iron ingots were seen near river bend ${i} among much else`, source: 'auto' });
    assert.equal(s.store.search({ query: 'iron sword' })[0].id, exact);
});

test('words that are in everything are not searched for, unless they are all there is', t => {
    const { store } = setup(t);
    const axe = store.remember({ text: 'my pickaxe is at the forge' });
    const dog = store.remember({ text: 'what is the name of my dog' });
    assert.deepEqual(ids(store.search({ query: 'where is my pickaxe' })), [axe]);
    assert.deepEqual(store.search({ query: 'where is the diamond' }), []);
    assert.deepEqual(ids(store.search({ query: 'what is it' })).sort(), [axe, dog]);
});

test('similarity is reported, and weak vector hits can be left out', t => {
    const { store } = setup(t);
    const [same, half, unlike] = ['one', 'two', 'three'].map(text => store.remember({ text }));
    embed(store, same, vec(1, 0));
    embed(store, half, vec(1, 1));
    embed(store, unlike, vec(0, 1));
    const options = { embedding: vec(1, 0), embedding_model: 'm' };
    assert.deepEqual(store.search(options).map(r => Math.round(r.why.similarity * 1000) / 1000), [1, 0.707, 0]);
    assert.deepEqual(ids(store.search({ ...options, min_similarity: 0.5 })), [same, half]);
    assert.deepEqual(store.search({ ...options, min_similarity: 1.01 }), []);
    const [kept] = store.search({ ...options, query: 'three', min_similarity: 1.01 });
    assert.deepEqual([kept.id, kept.why.similarity, kept.why.vector_rank], [unlike, null, null]);
    assert.throws(() => store.search({ ...options, min_similarity: NaN }), /min_similarity/);
});

test('every commit waits for the disk', t => {
    const { store } = setup(t);
    assert.equal(store.db.get('PRAGMA synchronous').synchronous, 2);
});

test('only an id is taken for an id', t => {
    const { store } = setup(t);
    const id = store.remember({ text: 'first' });
    assert.equal(id, 1);
    for (const bad of [true, [1], null, undefined, 0, -1, 1.5, 2 ** 53, '1.5', ' 1', 'nonsense', {}]) {
        assert.throws(() => store.purge(bad), /Not an id/, String(bad));
        assert.throws(() => store.get(bad), /Not an id/, String(bad));
    }
    assert.throws(() => store.noteRecalled([id, true]), /Not an id/);
    assert.equal(store.get(id).recall_count, 0);
    assert.equal(store.get(String(id)).text, 'first');
    assert.equal(store.purge(999), false);
});

test('minecraft:overworld and overworld are one dimension', t => {
    const { store } = setup(t);
    const camp = store.remember({ text: 'camp', kind: 'place', position: at(0, 64, 0, 'minecraft:overworld') });
    assert.deepEqual(store.get(camp).position, at(0));
    assert.equal(store.remember({ text: 'camp', kind: 'place', position: at(3) }), camp);
    for (const dimension of ['overworld', 'minecraft:overworld'])
        assert.deepEqual(ids(store.search({ near: { ...at(0, 64, 0, dimension), radius: 5 } })), [camp]);
    const turn = store.addTurn({ role: 'user', content: 'hi', position: at(1, 64, 0, 'minecraft:the_end') });
    assert.equal(store.turnsAround(turn)[0].position.dimension, 'the_end');
    store.startJob({ command: '!x', position: at(1, 64, 0, 'minecraft:the_nether') });
    assert.equal(store.recentJobs()[0].position.dimension, 'the_nether');
});

test('a search of 5,000 memories with vectors is quick', t => {
    const { store } = setup(t);
    // a fixed pseudorandom sequence, so every run stores the same
    let seed = 1;
    const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    const vector = () => Float32Array.from({ length: 384 }, () => random() - 0.5);
    const words = ['iron', 'chest', 'farm', 'wheat', 'creeper', 'house', 'torch', 'river', 'cave', 'sheep'];
    const word = () => words[Math.floor(random() * words.length)];

    let started = process.hrtime.bigint();
    const elapsed = () => Number(process.hrtime.bigint() - started) / 1e6;
    // in one transaction: it is the search that is timed, and 10,000 commits are at the mercy of the disk
    store.db.transaction(() => {
        for (let i = 0; i < 5000; i++) {
            const text = `the ${word()} by the ${word()} number ${i}`;
            const id = store.remember({ text, position: at(random() * 1000, 64, random() * 1000) });
            store.setEmbedding(id, vector(), 'm', text);
        }
    });
    const filled = elapsed();

    const options = { query: 'iron chest', embedding: vector(), embedding_model: 'm',
        near: { ...at(500, 64, 500), radius: 200 } };
    const searches = [1, 2, 3].map(() => {
        started = process.hrtime.bigint();
        assert.equal(store.search(options).length, 8);
        return elapsed();
    });
    t.diagnostic(`5,000 memories stored in ${filled.toFixed(0)} ms, hybrid searches in ` +
        `${searches.map(ms => ms.toFixed(0)).join(', ')} ms`);
    // the best of three: a stall elsewhere on the machine is not the search being slow
    assert.ok(Math.min(...searches) < 500, `the searches took ${searches.join(', ')} ms`);
});

test('a memory with every word of the query beats fresh ones with one of them', t => {
    const s = setup(t);
    const exact = s.store.remember({ text: 'the iron sword is in the cellar' });
    s.at += 90 * DAY;
    for (let i = 0; i < 8; i++) s.store.remember({ text: `iron was seen near river bend ${i}` });
    const [first, second] = s.store.search({ query: 'iron sword' });
    assert.equal(first.id, exact);
    assert.deepEqual([first.why.all_words_rank, second.why.all_words_rank], [1, null]);
    // one telling word leaves nothing to tell apart
    assert.equal(s.store.search({ query: 'the sword' })[0].why.all_words_rank, null);
});

// overwrites one leaf page of a table or index of a closed database
function damagePage(file, name) {
    const [{ pageno }] = query(file, 'SELECT pageno FROM dbstat WHERE name = ? AND pagetype = \'leaf\'', name);
    const fd = openSync(file, 'r+');
    writeSync(fd, Buffer.alloc(4096, 0xab), 0, 4096, (pageno - 1) * 4096);
    closeSync(fd);
}

// a closed store with a backup of 200 memories and turns, and one memory more since
async function manyBackedUp(t) {
    const s = setup(t);
    s.store.db.transaction(() => {
        for (let i = 0; i < 200; i++) {
            s.store.remember({ text: `memory ${i} about chest number ${i} ` + 'filler '.repeat(10), tags: [`t${i}`] });
            s.store.addTurn({ role: 'user', content: `turn ${i} about farm ${i} ` + 'filler '.repeat(10) });
        }
    });
    s.backup = await s.store.backup();
    s.at += DAY;
    s.store.remember({ text: 'since the backup' });
    s.store.close();
    return s;
}

test('unreadable pages of a full text index are replaced, and nothing is rolled back', async t => {
    for (const name of ['memories_fts_data', 'memories_fts_idx', 'memories_fts_docsize', 'memories_fts_config',
        'turns_fts_data']) {
        const s = await manyBackedUp(t);
        damagePage(s.file, name);

        const store = s.open();
        assert.deepEqual([store.recovery.reason, store.recovery.reindexed, store.recovery.restored_from],
            ['damaged', true, null], name);
        const { memories, turns, schema_version } = store.stats();
        assert.deepEqual([memories, turns, schema_version], [201, 200, 1], name);
        assert.equal(store.search({ query: 'chest', limit: 200 }).length, 200, name);
        assert.equal(store.searchTurns({ query: 'farm', limit: 200 }).length, 200, name);
        // the triggers feed the new index
        const added = store.remember({ text: 'a lectern' });
        assert.deepEqual(ids(store.search({ query: 'lectern' })), [added], name);
        assert.deepEqual(store.verifyIndexes(), { ok: true, rebuilt: false }, name);
        assert.deepEqual(readdirSync(s.dir).filter(file => file.includes('.reindexing')), []);
        store.close();
        assert.equal(s.open().recovery, null, name);
    }
});

test('a damaged table is restored from backup, never passed off as repaired', async t => {
    for (const damaged of [['memories'], ['turns'], ['memories', 'memories_fts_data'], ['memories_same'],
        ['turns_at', 'turns_fts_docsize']]) {
        const s = await manyBackedUp(t);
        // found before any is damaged, after which the file cannot be asked
        const pages = damaged.map(name =>
            query(s.file, 'SELECT pageno FROM dbstat WHERE name = ? AND pagetype = \'leaf\'', name)[0].pageno);
        const fd = openSync(s.file, 'r+');
        for (const page of pages) writeSync(fd, Buffer.alloc(4096, 0xab), 0, 4096, (page - 1) * 4096);
        closeSync(fd);

        const store = s.open();
        assert.deepEqual([store.recovery.reindexed, store.recovery.restored_from], [false, s.backup], String(damaged));
        assert.equal(store.stats().memories, 200);
    }
});

test('rows come loose from their table are not dropped in replacing an index', async t => {
    const s = await manyBackedUp(t);
    // a table struck from the schema leaves pages that nothing owns, as a page of a table gone stale would
    query(s.file, 'CREATE TABLE stray (a)');
    query(s.file, 'INSERT INTO stray SELECT content FROM turns');
    const db = openDatabase(s.file);
    db.exec('PRAGMA writable_schema = ON');
    db.exec('DELETE FROM sqlite_master WHERE name = \'stray\'');
    db.close();
    damagePage(s.file, 'memories_fts_data');

    const store = s.open();
    assert.deepEqual([store.recovery.reindexed, store.recovery.restored_from], [false, s.backup]);
});

test('verifyIndexes rebuilds an index that the check at open lets by', t => {
    for (const damage of ['DELETE FROM memories_fts_docsize', 'DELETE FROM turns_fts_docsize',
        'INSERT INTO memories_fts (rowid, text, tags) VALUES (999, \'ghost\', \'[]\')',
        'UPDATE memories_fts_data SET block = X\'00\' WHERE id = 1']) {
        const s = setup(t);
        const id = s.store.remember({ text: 'a chest' });
        s.store.addTurn({ role: 'user', content: 'open the chest' });
        assert.deepEqual(s.store.verifyIndexes(), { ok: true, rebuilt: false });
        query(s.file, damage);
        assert.deepEqual(s.store.verifyIndexes(), { ok: true, rebuilt: true }, damage);
        assert.deepEqual(s.store.verifyIndexes(), { ok: true, rebuilt: false }, damage);
        assert.deepEqual(ids(s.store.search({ query: 'chest' })), [id]);
        assert.deepEqual(s.store.search({ query: 'ghost' }), []);
        assert.equal(s.store.searchTurns({ query: 'chest' }).length, 1);
    }
});

test('verifyIndexes says when an index cannot be put right, and passes on other trouble', t => {
    const { store } = setup(t);
    const exec = store.db.exec.bind(store.db);
    let errcode = 267;
    t.mock.method(store.db, 'exec', sql => {
        if (sql.includes('\'integrity-check\''))
            throw Object.assign(new Error('database disk image is malformed'), { errcode });
        exec(sql);
    });
    assert.deepEqual(store.verifyIndexes(),
        { ok: false, rebuilt: true, error: 'database disk image is malformed' });
    errcode = 5;
    assert.throws(() => store.verifyIndexes(), { errcode: 5 });
});

const NEXT = [...MIGRATIONS, { version: 2, up: db => db.exec('DELETE FROM memories') }];

test('what was there is copied aside before a migration, and the copy is left alone', async t => {
    const s = setup(t, { keep_backups: 1 });
    s.store.remember({ text: 'before the change' });
    s.store.close();
    const store = s.open({ migrations: NEXT });
    const copy = path.join(s.backups, 'memory-before-v2-20260101T000000000Z.db');
    assert.deepEqual(readdirSync(s.backups), [path.basename(copy)]);
    assert.equal(query(copy, 'PRAGMA user_version')[0].user_version, 1);
    assert.deepEqual(query(copy, 'SELECT text FROM memories'), [{ text: 'before the change' }]);

    s.at += 30 * DAY;
    const backup = await store.backup();
    assert.deepEqual(readdirSync(s.backups).sort(), [path.basename(backup), path.basename(copy)].sort());
    store.close();
    rmSync(backup);
    rmSync(s.file);
    assert.equal(s.open({ migrations: NEXT }).recovery, null, 'it is not restored by itself');
    assert.deepEqual(readdirSync(s.backups), [path.basename(copy)], 'a new database has nothing to copy');
});

test('no migration without a good copy first', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'still here' });
    s.store.close();
    fakeCheck(t, 'quickCheck', file => file.includes('-before-') ? ['Tree 4 page 5: gone wrong'] : undefined);
    assert.throws(() => s.open({ migrations: NEXT }), /was not migrated.*failed its check/);
    assert.deepEqual(readdirSync(s.backups), []);
    assert.equal(query(s.file, 'PRAGMA user_version')[0].user_version, 1);
    assert.equal(s.open().get(id).text, 'still here');
});

test('a new backup is the newest, whatever the clock says', async t => {
    const s = setup(t);
    s.store.remember({ text: 'kept' });
    // the earlier form of name, without a number: older than any with one, whatever its date
    writeFileSync(path.join(s.backups, 'memory-20300101T000000000Z.db'), 'stamped in the future');
    const name = async () => path.basename(await s.store.backup());
    assert.equal(await name(), 'memory-20260101T000000000Z-s1.db');
    s.at -= DAY;
    assert.equal(await name(), 'memory-20251231T000000000Z-s2.db');
    assert.equal(await name(), 'memory-20251231T000000000Z-s3.db');
    s.store.close();
    scribble(s.file);
    const store = s.open();
    assert.equal(path.basename(store.recovery.restored_from), 'memory-20251231T000000000Z-s3.db');
    assert.equal(store.recovery.backup_time, T0 - DAY);
});

test('pruning keeps days of history, however often one day was backed up', async t => {
    const s = setup(t, { keep_backups: 3 });
    const made = [];
    for (let day = 0; day < 3; day++) {
        s.at = T0 + day * DAY;
        made.push(await s.store.backup());
    }
    s.at += DAY;
    let last;
    for (let i = 0; i < 10; i++) {
        s.at += 60000;
        last = await s.store.backup();
    }
    assert.deepEqual(readdirSync(s.backups).sort(), [made[1], made[2], last].map(file => path.basename(file)));
});

test('versions lists what a memory was, oldest first, and they are exported', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'one' });
    assert.deepEqual(s.store.versions(id), []);
    s.at += DAY;
    s.store.update(id, { text: 'two' });
    s.at += DAY;
    s.store.update(id, { text: 'three' });
    const versions = s.store.versions(id);
    assert.deepEqual(versions.map(v => [v.memory_id, v.text, v.snapshot.text, v.replaced_at]),
        [[id, 'one', 'one', T0 + DAY], [id, 'two', 'two', T0 + 2 * DAY]]);
    s.store.exportJsonl(s.dir);
    const lines = readFileSync(path.join(s.dir, 'memory_versions.jsonl'), 'utf8').trimEnd().split('\n');
    assert.deepEqual(lines.map(line => JSON.parse(line)), versions);
    s.store.purge(id);
    assert.deepEqual(s.store.versions(id), []);
});

test('a backup that cannot be examined is passed over and reported', async t => {
    const s = await backedUp(t);
    // a folder under a backup's name cannot be read as one
    const broken = path.join(s.backups, 'memory-20270101T000000000Z-s90.db');
    mkdirSync(broken);
    scribble(s.file);
    const store = s.open();
    assert.equal(store.recovery.restored_from, s.backup);
    assert.deepEqual(store.recovery.skipped.map(skipped => skipped.file), [broken]);
    assert.ok(store.recovery.skipped[0].reason);
    store.close();

    // with nothing else to restore, the store does not start empty in its place
    rmSync(s.backup);
    scribble(s.file);
    assert.throws(() => s.open(), /could not be examined/);
    assert.match(readFileSync(s.file, 'utf8'), /^this is not/);
});

test('control characters are taken out, as a NUL would cut a text short', t => {
    const { store } = setup(t);
    const id = store.remember({ text: '\u0001a\u0000b\r\nc\td\u001b ', tags: ['to\u0000ol', '\u0007'] });
    assert.equal(store.get(id).text, 'ab\nc\td');
    assert.deepEqual(store.get(id).tags, ['tool']);
    const turn = store.addTurn({ role: 'user', content: 'x\u0000y\nz\u0008' });
    assert.equal(store.turnsAround(turn)[0].content, 'xy\nz');
    assert.throws(() => store.remember({ text: '\u0000\u0001' }), /needs some text/);
});

test('a failure in a transaction within a transaction undoes its own changes only', t => {
    const { store } = setup(t);
    store.db.transaction(() => {
        store.remember({ text: 'before' });
        assert.throws(() => store.db.transaction(() => {
            store.remember({ text: 'half written' });
            throw new Error('boom');
        }), /boom/);
        store.remember({ text: 'after' });
    });
    assert.deepEqual(store.search().map(memory => memory.text).sort(), ['after', 'before']);
});

test('what a cut off backup left behind is cleared away, and nothing else', async t => {
    const s = setup(t);
    const mine = ['.db.partial', '.db.partial-journal', '-2.db.partial-wal', '-2.db.partial-shm']
        .map(end => `memory-20250101T000000000Z${end}`);
    const others = ['memory-old-20250101T000000000Z.db.partial', 'memory.db.partial', 'notes.partial',
        'memory-before-v2-20250101T000000000Z.db.partial'];
    for (const name of [...mine, ...others]) writeFileSync(path.join(s.backups, name), 'left');
    const made = await s.store.backup();
    assert.deepEqual(readdirSync(s.backups).sort(), [...others, path.basename(made)].sort());
});

test('what is stored has a size limit, and a long turn is cut rather than refused', t => {
    const { store } = setup(t);
    const text = 'x'.repeat(2000);
    const id = store.remember({ text, tags: Array.from({ length: 16 }, (_, i) => `t${i}`.padEnd(48, 'x')) });
    assert.throws(() => store.remember({ text: `${text}x` }), /2000 characters long at most, not 2001/);
    assert.throws(() => store.update(id, { text: `${text}x` }), /at most/);
    assert.throws(() => store.remember({ text: 'a', tags: Array.from({ length: 17 }, (_, i) => `t${i}`) }),
        /16 tags at most/);
    assert.throws(() => store.update(id, { tags: ['y'.repeat(49)] }), /48 characters/);
    // telling it again with another tag is no error: there is just no room for it
    assert.equal(store.remember({ text, tags: ['more'] }), id);
    assert.equal(store.get(id).tags.length, 16);

    const big = 'x'.repeat(16383);
    assert.throws(() => store.startJob({ command: '!x', params: big }), /params can be 16384/);
    const job = store.startJob({ command: '!x' });
    assert.throws(() => store.updateJob(job, { progress: big }), /progress can be 16384/);
    assert.equal(store.updateJob(job, { progress: 'x'.repeat(16382) }), true);

    const content = turn => store.turnsAround(turn, 0, 0)[0].content;
    const add = said => store.addTurn({ role: 'user', content: said });
    assert.equal(content(add('y'.repeat(32000))).length, 32000);
    assert.equal(content(add('y'.repeat(40000))), `${'y'.repeat(32000)}…[cut, 40000 characters in all]`);
    assert.equal(content(add(`${'y'.repeat(31999)}\u{1F600}`)),
        `${'y'.repeat(31999)}…[cut, 32001 characters in all]`);

    for (let i = 0; i < 25; i++) store.remember({ text: `pin ${i}`, pinned: true });
    assert.equal(store.pinned().length, 20);
    assert.equal(store.pinned({ limit: 3 }).length, 3);
});

test('within leaves what is further away out of every list', t => {
    const { store } = setup(t);
    const add = (text, position) => {
        const id = store.remember({ text, position });
        embed(store, id, vec(1));
        return id;
    };
    const near = add('iron near', at(3, 64, 4));
    const edge = add('iron edge', at(50));
    add('iron far', at(51));
    add('iron corner of the box', at(40, 64, 40));
    add('iron nether', at(0, 64, 0, 'the_nether'));
    add('iron nowhere', null);
    const within = { ...at(0, 64, 0, 'minecraft:overworld'), radius: 50 };
    for (const list of [{}, { query: 'iron' }, { query: 'iron far' }, { embedding: vec(1), embedding_model: 'm' },
        { near: { ...at(0), radius: 1000 } }])
        assert.deepEqual(ids(store.search({ ...list, within })).sort(), [near, edge], Object.keys(list).join());
    assert.deepEqual(store.search({ query: 'iron far', within }).map(r => r.why.all_words_rank), [null, null]);
    assert.throws(() => store.search({ within: { ...at(0), radius: -1 } }), /must not be negative/);
    assert.throws(() => store.search({ within: at(0) }), /within.radius/);
    assert.throws(() => store.search({ within: { x: 0, y: 0, z: 0, radius: 1 } }), /dimension/);
});

test('since and until can be asked of when a memory was made', t => {
    const s = setup(t);
    const id = s.store.remember({ text: 'told last week' });
    s.at += 10 * DAY;
    s.store.update(id, { pinned: true });
    for (const list of [{}, { query: 'week' }]) {
        assert.deepEqual(s.store.search({ ...list, until: T0 + DAY }), []);
        assert.deepEqual(ids(s.store.search({ ...list, until: T0 + DAY, date_field: 'created_at' })), [id]);
        assert.deepEqual(s.store.search({ ...list, since: T0 + DAY, date_field: 'created_at' }), []);
    }
    for (const date_field of ['id', 'forgotten_at', 'updated_at; --', '', null])
        assert.throws(() => s.store.search({ date_field }), /Unknown date field/);
});

test('dropEmbeddings makes room for a model whose vectors have a new length', t => {
    const { store } = setup(t);
    const [a, b] = ['a', 'b'].map(text => store.remember({ text }));
    embed(store, a, vec(1, 0));
    embed(store, b, vec(0, 1));
    embed(store, a, vec(1), 'other');
    assert.equal(store.search({ embedding: vec(1, 0), embedding_model: 'm' }).length, 2);
    assert.equal(store.dropEmbeddings('m'), 2);
    assert.equal(store.dropEmbeddings('m'), 0);
    assert.deepEqual(ids(store.missingEmbeddings('m')), [a, b]);
    assert.deepEqual(ids(store.missingEmbeddings('other')), [b]);
    assert.equal(embed(store, a, vec(1, 0, 0)), true);
    const [found] = store.search({ embedding: vec(1, 0, 0), embedding_model: 'm' });
    assert.deepEqual([found.id, found.why.similarity], [a, 1]);
    assert.throws(() => store.dropEmbeddings(''), /model name/);
});

test('vectors are read once and kept in step with every change', t => {
    const s = setup(t);
    const [a, b] = ['a', 'b'].map(text => s.store.remember({ text }));
    embed(s.store, a, vec(1, 0));
    embed(s.store, b, vec(0, 1));
    const similarity = () => Object.fromEntries(s.store.search({ embedding: vec(1, 0), embedding_model: 'm' })
        .map(result => [result.id, result.why.similarity]));
    assert.deepEqual(similarity(), { [a]: 1, [b]: 0 });
    // changed behind the store's back on its own connection: what was read is still what is used
    s.store.db.run(`UPDATE memory_vectors SET vector = (SELECT vector FROM memory_vectors WHERE memory_id = ?)
        WHERE memory_id = ?`, b, a);
    assert.deepEqual(similarity(), { [a]: 1, [b]: 0 });
    // a commit by another connection empties what is held
    query(s.file, 'UPDATE memories SET importance = 1 WHERE id = ?', a);
    assert.deepEqual(similarity(), { [a]: 0, [b]: 0 });
    embed(s.store, a, vec(1, 0));
    assert.deepEqual(similarity(), { [a]: 1, [b]: 0 });
    // rolled back: neither the new vector nor one read while it was there is held
    assert.throws(() => s.store.db.transaction(() => {
        embed(s.store, b, vec(1, 0));
        assert.deepEqual(similarity(), { [a]: 1, [b]: 1 });
        throw new Error('no');
    }), /^Error: no$/);
    assert.deepEqual(similarity(), { [a]: 1, [b]: 0 });
    s.store.update(b, { text: 'b again' });
    assert.deepEqual(similarity(), { [a]: 1 });
    s.store.purge(a);
    assert.deepEqual(similarity(), {});
});

test('what belongs to one world is not offered in another', t => {
    const s = setup(t, { world: 'a' });
    const near = { ...at(0), radius: 50 };
    const place = s.store.remember({ text: 'the iron mine', kind: 'place', position: at(0), pinned: true });
    const likes = s.store.remember({ text: 'Steve likes iron doors', kind: 'preference', pinned: true });
    embed(s.store, place, vec(1));
    embed(s.store, likes, vec(1));
    const turn = s.store.addTurn({ role: 'user', content: 'to the mine' });
    const job = s.store.startJob({ command: '!goTo' });
    s.store.close();

    const b = s.open({ world: 'b' });
    for (const options of [{}, { query: 'iron' }, { query: 'iron mine' }, { embedding: vec(1), embedding_model: 'm' }])
        assert.deepEqual(ids(b.search(options)), [likes], Object.values(options).join());
    for (const options of [{ near }, { within: near }, { near, worlds: 'all' }, { within: near, worlds: 'all' }])
        assert.deepEqual(b.search(options), [], Object.keys(options).join());
    assert.deepEqual(ids(b.pinned()), [likes]);
    assert.deepEqual([b.unfinishedJobs(), b.recentJobs(), b.searchTurns(), b.searchTurns({ query: 'mine' })],
        [[], [], [], []]);
    assert.deepEqual(ids(b.missingEmbeddings('other')), [place, likes]);

    const [found] = b.search({ query: 'mine', worlds: 'all' });
    assert.deepEqual([found.id, found.world], [place, 'a']);
    assert.deepEqual(b.searchTurns({ query: 'mine', worlds: 'all' }).map(t => [t.id, t.world]), [[turn, 'a']]);
    assert.deepEqual(b.recentJobs(5, { worlds: 'all' }).map(j => [j.id, j.world]), [[job, 'a']]);
    assert.equal(b.get(place).world, 'a');
    for (const read of [() => b.search({ worlds: 'b' }), () => b.searchTurns({ worlds: null }),
        () => b.recentJobs(5, { worlds: 'every' })])
        assert.throws(read, /Unknown worlds choice/);

    const there = b.remember({ text: 'the iron mine', kind: 'place', position: at(0) });
    assert.notEqual(there, place);
    assert.equal(b.remember({ text: 'steve likes iron doors', kind: 'preference' }), likes);
    assert.deepEqual(ids(b.search({ near, worlds: 'all' })), [there]);
    assert.deepEqual(ids(b.search({ within: near, worlds: 'all' })), [there]);
    const here = b.addTurn({ role: 'user', content: 'and here' });
    assert.deepEqual(ids(b.turnsAround(here)), [here]);
    assert.deepEqual(ids(b.turnsAround(turn)), [turn]);
    assert.deepEqual(b.worlds(), [{ world: 'a', memories: 1, turns: 1, jobs: 1 },
        { world: 'b', memories: 1, turns: 1, jobs: 0 }]);
    b.close();

    // without a world: only what holds everywhere is seen, and only that is written
    const none = s.open({ world: null });
    assert.deepEqual(ids(none.search()), [likes]);
    assert.deepEqual(ids(none.pinned()), [likes]);
    assert.deepEqual([none.unfinishedJobs(), none.searchTurns()], [[], []]);
    const camp = none.remember({ text: 'camp', kind: 'place', position: at(1) });
    none.addTurn({ role: 'user', content: 'hi' });
    none.startJob({ command: '!x' });
    assert.deepEqual([none.get(camp).world, none.searchTurns()[0].world, none.unfinishedJobs()[0].world],
        [null, null, null]);
});

test('a memory takes a world by its kind, its position or its scope', t => {
    const s = setup(t, { world: 'a' });
    const world = options => s.store.get(s.store.remember(options)).world;
    assert.equal(world({ text: 'one', kind: 'event' }), 'a');
    assert.equal(world({ text: 'two', position: at(1) }), 'a');
    assert.equal(world({ text: 'three', kind: 'fact' }), null);
    assert.equal(world({ text: 'four', kind: 'fact', scope: 'world' }), 'a');
    assert.equal(world({ text: 'five', scope: 'everywhere' }), null);
    for (const bad of [{ text: 'x', kind: 'place' }, { text: 'x', position: at(1) }])
        assert.throws(() => s.store.remember({ ...bad, scope: 'everywhere' }), /belongs to a world/);
    assert.throws(() => s.store.remember({ text: 'x', scope: 'galaxy' }), /Unknown memory scope/);
    assert.equal(s.store.remember({ text: 'three', kind: 'fact', scope: 'everywhere' }),
        s.store.search({ query: 'three' })[0].id);

    for (const bad of ['', 'A', '-a', '_a', 'a b', '../a', 'x'.repeat(49), 5])
        assert.throws(() => s.open({ world: bad }), /world name/, String(bad));
    s.open({ world: `0-_${'x'.repeat(45)}` }).close();
});

test('update never carries coordinates from one world into another', t => {
    const s = setup(t, { world: 'a' });
    const place = s.store.remember({ text: 'base', kind: 'place', position: at(0) });
    const fact = s.store.remember({ text: 'the base is big', kind: 'fact', scope: 'world' });
    const loose = s.store.remember({ text: 'likes oak', kind: 'preference' });
    const moving = s.store.remember({ text: 'likes spruce', kind: 'preference' });
    assert.throws(() => s.store.update(place, { world: null }), /belongs to a world/);
    s.store.close();

    const b = s.open({ world: 'b' });
    assert.throws(() => b.update(place, { position: at(5) }), /is in world a/);
    assert.throws(() => b.update(place, { world: 'b' }), /give a position too/);
    assert.throws(() => b.update(place, { world: 'a' }), /current world \(b\)/);
    assert.throws(() => b.update(place, { world: null }), /belongs to a world/);
    assert.equal(b.update(place, { pinned: true }).world, 'a');
    assert.equal(b.update(fact, { world: null }).world, null);
    assert.throws(() => b.update(loose, { position: at(5), world: null }), /belongs to a world/);
    assert.equal(b.update(loose, { position: at(5) }).world, 'b');
    assert.equal(b.update(moving, { kind: 'place' }).world, 'b');
    const moved = b.update(place, { world: 'b', position: at(9) });
    assert.deepEqual([moved.world, moved.position], ['b', at(9)]);

    // the same words make one memory only within one world
    const other = b.remember({ text: 'to be renamed', kind: 'place', position: at(9) });
    assert.equal(b.update(other, { text: 'base' }).id, place);
});

test('rows gone missing in replacing an index stop it', async t => {
    const s = await manyBackedUp(t);
    damagePage(s.file, 'memories_fts_data');
    const db = openDatabase(':memory:');
    const database = Object.getPrototypeOf(db);
    db.close();
    const real = database.get;
    let counted = 0;
    t.mock.method(database, 'get', function (sql, ...params) {
        const row = real.call(this, sql, ...params);
        return sql.includes('NOT INDEXED') && ++counted === 2 ? { ...row, turns: row.turns - 1 } : row;
    });
    const store = s.open();
    assert.equal(counted, 2);
    assert.deepEqual([store.recovery.reindexed, store.recovery.restored_from], [false, s.backup]);
});

test('a clock that was far ahead, or has lost the date, does not shorten the history', async t => {
    const s = setup(t);
    const days = () => new Set(readdirSync(s.backups).map(name => name.slice(7, 15)));
    // four a day for ten days, and among them one made while the clock said 2030
    for (let hour = 0; hour < 10 * 24; hour += 6) {
        if (hour === 72) {
            s.at = Date.UTC(2030, 0, 1);
            await s.store.backup();
        }
        s.at = T0 + hour * 3600000;
        await s.store.backup();
    }
    assert.equal(readdirSync(s.backups).length, 11);
    assert.equal(days().size, 11);

    // a clock that has lost the date, and a bot that restarts over and over
    s.at = 0;
    for (let i = 0; i < 20; i++) await s.store.backup();
    assert.equal(days().size, 12);
});

test('control characters are taken out of every string that is stored', t => {
    const { store } = setup(t);
    const id = store.remember({ text: 'a', speaker: 'St\u0000eve' });
    store.forget(id, { by: 'Al\u0000ex' });
    assert.deepEqual([store.get(id).speaker, store.get(id).forgotten_by], ['Steve', 'Alex']);
    const turn = store.addTurn({ role: 'us\u0000er', speaker: 'St\u0001eve', content: 'hi', session: 's\u00001' });
    const [{ role, speaker, session }] = store.searchTurns({ speaker: 'Ste\u0000ve' });
    assert.deepEqual([role, speaker, session], ['user', 'Steve', 's1']);
    const job = store.startJob({ command: '!go\u0000To' });
    store.finishJob(job, { status: 'done', result: 'ar\u0000rived' });
    const [{ command, result }] = store.recentJobs();
    assert.deepEqual([command, result], ['!goTo', 'arrived']);
    assert.ok(turn > 0);
    assert.throws(() => store.startJob({ command: '\u0000' }), /command/);
});

// the class behind openDatabase, to stand in for one of its methods
function databaseClass() {
    const db = openDatabase(':memory:');
    const database = Object.getPrototypeOf(db);
    db.close();
    return database;
}

test('a memories page gone back in time is damage, with or without a damaged index', async t => {
    for (const also of [[], ['memories_fts_data']]) {
        const s = setup(t);
        s.store.db.transaction(() => {
            for (let i = 0; i < 112; i++) s.store.remember({ text: `memory ${i}` + ' filler'.repeat(10) });
        });
        s.store.close();
        const old = readFileSync(s.file);
        const writer = s.open();
        for (let i = 0; i < 3; i++) writer.remember({ text: `later ${i}` });
        const backup = await writer.backup();
        writer.close();
        // a lost write: one leaf of the table is what it was before the last three were added
        const bytes = readFileSync(s.file);
        const page = query(s.file, 'SELECT pageno FROM dbstat WHERE name = \'memories\' AND pagetype = \'leaf\'')
            .map(({ pageno }) => [(pageno - 1) * 4096, pageno * 4096])
            .find(([from, to]) => to <= old.length && !bytes.subarray(from, to).equals(old.subarray(from, to)));
        assert.ok(page);
        old.copy(bytes, page[0], ...page);
        writeFileSync(s.file, bytes);
        for (const name of also) damagePage(s.file, name);

        const store = s.open();
        assert.deepEqual([store.recovery?.reason, store.recovery?.reindexed, store.recovery?.restored_from],
            ['damaged', false, backup], String(also));
        assert.equal(store.stats().memories, 115);
        assert.equal(store.search().length, 8);
    }
});

test('a backup is checked in full, both when it is made and before it is restored', async t => {
    const s = setup(t);
    s.store.remember({ text: 'one' });
    const good = await s.store.backup();
    s.at += DAY;
    const newer = await s.store.backup();
    s.at += DAY;
    // what quick_check lets by
    fakeCheck(t, 'integrityCheck', file => file.endsWith('.partial') || file === newer
        ? ['row 1 missing from index turns_at'] : undefined);
    await assert.rejects(() => s.store.backup(), /failed its check/);
    assert.deepEqual(readdirSync(s.backups).sort(), [good, newer].map(file => path.basename(file)));
    s.store.close();
    scribble(s.file);
    assert.equal(s.open().recovery.restored_from, good);
});

test('a world must be given, and a named one shows no place, turn or job that has none', t => {
    const s = setup(t);
    assert.throws(() => MemoryStore.open(s.file), /needs world/);
    const place = s.store.remember({ text: 'the iron mine', kind: 'place', position: at(1000) });
    const event = s.store.remember({ text: 'iron was found', kind: 'event' });
    const noted = s.store.remember({ text: 'iron in a chest', position: at(1000), pinned: true });
    const likes = s.store.remember({ text: 'Steve likes iron', kind: 'preference' });
    s.store.addTurn({ role: 'user', content: 'to the iron mine' });
    s.store.startJob({ command: '!build' });
    s.store.close();

    const store = s.open({ world: 'creative' });
    for (const options of [{}, { query: 'iron' }]) assert.deepEqual(ids(store.search(options)), [likes]);
    assert.deepEqual(store.pinned(), []);
    assert.deepEqual([store.unfinishedJobs(), store.recentJobs(), store.searchTurns(),
        store.searchTurns({ query: 'iron' })], [[], [], [], []]);
    assert.deepEqual(ids(store.search({ worlds: 'all' })).sort(), [place, event, noted, likes]);
    assert.equal(store.recentJobs(5, { worlds: 'all' }).length, 1);
    assert.equal(store.searchTurns({ worlds: 'all' }).length, 1);
});

// a closed store as a crash leaves it, turns and a job in the WAL only, and then a damaged index in the file
function crashedWithDamage(t) {
    const s = setup(t);
    s.store.remember({ text: 'checkpointed' });
    s.store.close();
    const [{ pageno }] = query(s.file,
        'SELECT pageno FROM dbstat WHERE name = \'memories_fts_data\' AND pagetype = \'leaf\'');
    const writer = s.open();
    writer.db.transaction(() => {
        for (let i = 0; i < 50; i++) writer.addTurn({ role: 'user', content: `turn ${i}` });
    });
    writer.startJob({ command: '!build' });
    const main = readFileSync(s.file);
    s.wal = readFileSync(`${s.file}-wal`);
    writer.close();
    main.fill(0xab, (pageno - 1) * 4096, pageno * 4096);
    writeFileSync(s.file, main);
    writeFileSync(`${s.file}-wal`, s.wal);
    return s;
}

const staged = dir => readdirSync(dir).filter(name => /\.(ready|reindexing|restoring)/.test(name));
const cutAt = crash => step => {
    if (step === crash) throw new Error('power cut');
};

test('a repair cut off at any step is finished by the next open, with every row', t => {
    for (const crash of [null, 'ready', 'moved', 'kept']) {
        const s = crashedWithDamage(t);
        const swap_step = step => {
            // no side file may be there to meet what takes the database's name
            if (step === 'kept') assert.ok(!existsSync(`${s.file}-wal`));
            cutAt(crash)(step);
        };
        if (crash) assert.throws(() => s.open({ swap_step }), /power cut/);
        const store = crash ? s.open() : s.open({ swap_step });
        assert.deepEqual([store.searchTurns({ limit: 100 }).length, store.unfinishedJobs().length,
            store.stats().memories], [50, 1, 1], String(crash));
        assert.deepEqual(store.recovery, { reason: 'damaged', quarantined: `${s.file}.corrupt-20260101T000000000Z`,
            restored_from: null, backup_time: null, reindexed: true, skipped: [] }, String(crash));
        assert.ok(readFileSync(`${store.recovery.quarantined}-wal`).equals(s.wal), String(crash));
        assert.deepEqual(staged(s.dir), []);
        store.close();
        assert.equal(s.open().recovery, null);
    }
});

test('a restore cut off at any step is finished by the next open', async t => {
    for (const crash of ['ready', 'moved', 'kept']) {
        const s = await backedUp(t);
        scribble(s.file);
        assert.throws(() => s.open({ swap_step: cutAt(crash) }), /power cut/);
        const store = s.open();
        const { reason, restored_from, backup_time, reindexed, quarantined: aside } = store.recovery;
        assert.deepEqual([reason, restored_from, backup_time, reindexed], ['damaged', s.backup, T0, false], crash);
        assert.equal(store.stats().memories, 1, crash);
        assert.match(readFileSync(aside, 'utf8'), /^this is not/);
        assert.deepEqual(staged(s.dir), []);
    }
});

test('what an earlier repair left half done has no part in the next', t => {
    const s = setup(t);
    s.store.remember({ text: 'checkpointed' });
    s.store.close();
    // the WAL of a later state, lying where a copy's WAL would
    const writer = s.open();
    writer.addTurn({ role: 'user', content: 'from another copy' });
    const main = readFileSync(s.file);
    const wal = readFileSync(`${s.file}-wal`);
    writer.close();
    writeFileSync(s.file, main);
    // As a database just restored from a backup is, before anything makes a WAL for it that would take the
    // leftover's place. The damage is what the first way of repairing deals with, so nothing else consumes it either.
    query(s.file, 'PRAGMA journal_mode = DELETE');
    query(s.file, 'DELETE FROM memories_fts_data WHERE id > 1');
    writeFileSync(`${s.file}.reindexing-wal`, wal);

    const store = s.open();
    assert.equal(store.recovery.reindexed, true);
    assert.deepEqual(store.searchTurns(), []);
});

test('a repaired copy whose index does not match its table is not accepted', async t => {
    const s = await backedUp(t);
    query(s.file, 'DELETE FROM memories_fts_data WHERE id > 1');
    const database = databaseClass();
    const exec = database.exec;
    t.mock.method(database, 'exec', function (sql) {
        if (sql.includes('\'integrity-check\'') && this.file_path.endsWith('.reindexing'))
            throw Object.assign(new Error('database disk image is malformed'), { errcode: 267 });
        exec.call(this, sql);
    });
    const store = s.open();
    assert.deepEqual([store.recovery.reindexed, store.recovery.restored_from], [false, s.backup]);
});

test('trouble in a repair that is not damage rolls nothing back', async t => {
    for (const trouble of [{ errcode: 13 }, { code: 'ENOSPC' }]) {
        const s = await backedUp(t);
        query(s.file, 'DELETE FROM memories_fts_data WHERE id > 1');
        const before = readFileSync(s.file);
        fakeCheck(t, 'integrityCheck', file => {
            if (file.endsWith('.reindexing')) throw Object.assign(new Error('disk is full'), trouble);
        });
        assert.throws(() => s.open(), /disk is full/);
        assert.ok(readFileSync(s.file).equals(before));
        assert.deepEqual([staged(s.dir), quarantined(s.dir)], [[], []]);
        t.mock.restoreAll();
        const store = s.open();
        assert.equal(store.recovery.reindexed, true);
        assert.equal(store.stats().memories, 2);
    }
});

test('a migration that keeps failing does not leave a copy at every start', t => {
    const s = setup(t);
    s.store.remember({ text: 'x' });
    s.store.close();
    const boom = version => ({ version, up: () => {
        throw new Error('boom');
    } });
    for (let i = 0; i < 3; i++, s.at += DAY)
        assert.throws(() => s.open({ migrations: [...MIGRATIONS, boom(2)] }), /boom/);
    assert.deepEqual(readdirSync(s.backups), []);
    // one that got partway keeps the copy of what it started from
    const partway = [...MIGRATIONS, { version: 2, up: db => db.exec('CREATE TABLE more (a)') }, boom(3)];
    assert.throws(() => s.open({ migrations: partway }), /boom/);
    assert.equal(readdirSync(s.backups).length, 1);
});

test('the same words with and without a position are one memory', t => {
    const s = setup(t, { world: 'family' });
    const { store } = s;
    const farm = store.remember({ text: 'The farm is here', position: at(10) });
    assert.equal(store.remember({ text: 'the farm is here' }), farm);
    assert.deepEqual([store.get(farm).world, store.get(farm).position], ['family', at(10)]);
    const well = store.remember({ text: 'the well is deep' });
    assert.equal(store.get(well).world, null);
    assert.equal(store.remember({ text: 'The well is deep', position: at(3) }), well);
    assert.deepEqual([store.get(well).world, store.get(well).position], ['family', at(3)]);
    assert.equal(store.stats().memories, 2);

    // an explicit scope finds only its own
    const rule = store.remember({ text: 'no lava', scope: 'everywhere' });
    const local = store.remember({ text: 'no lava', scope: 'world' });
    assert.notEqual(local, rule);
    assert.equal(store.remember({ text: 'no lava', scope: 'everywhere' }), rule);
    assert.equal(store.remember({ text: 'no lava', scope: 'world' }), local);
    assert.equal(store.remember({ text: 'no lava' }), local, 'the one of this world comes first');
    store.close();

    const other = s.open({ world: 'creative' });
    assert.notEqual(other.remember({ text: 'the farm is here' }), farm);
    assert.notEqual(other.remember({ text: 'the well is deep', position: at(3) }), well);
    assert.equal(other.get(farm).world, 'family');
});

test('a backup that could not be examined is never pruned', async t => {
    const s = setup(t);
    s.store.remember({ text: 'x' });
    const older = await s.store.backup();
    s.at += DAY;
    const newer = await s.store.backup();
    s.store.close();
    scribble(s.file);
    let unreadable = newer;
    const cannot = file => file === unreadable
        ? ['*** in database main ***\nTree 4 page 5: unable to get the page. error code=10'] : undefined;
    fakeCheck(t, 'quickCheck', cannot);
    fakeCheck(t, 'integrityCheck', cannot);
    const restored = s.open({ keep_backups: 1 });
    assert.equal(restored.recovery.restored_from, older);
    unreadable = null;
    s.at += DAY;
    await restored.backup();
    assert.ok(existsSync(newer), 'passed over at the restore, so not pruned by this store');
    restored.close();

    // the next run finds it unreadable when it comes to prune it
    unreadable = newer;
    s.at += DAY;
    const latest = await s.open({ keep_backups: 1 }).backup();
    assert.deepEqual(readdirSync(s.backups).sort(), [newer, latest].map(file => path.basename(file)).sort());
});

test('keep_backups is a whole number of days, at least one', async t => {
    const s = setup(t);
    s.store.close();
    for (const keep_backups of [0, -1, 1.5, NaN, null, '3', Infinity])
        assert.throws(() => s.open({ keep_backups }), /keep_backups/, String(keep_backups));
    const store = s.open({ keep_backups: 1 });
    await store.backup();
    s.at += DAY;
    const last = await store.backup();
    assert.deepEqual(readdirSync(s.backups), [path.basename(last)]);
});

test('when SQLite rolls a transaction back itself, nothing after it is committed alone', t => {
    const { store } = setup(t);
    const id = store.remember({ text: 'there' });
    assert.throws(() => store.db.transaction(() => {
        store.remember({ text: 'before' });
        try {
            store.db.transaction(() => store.db.run(`INSERT OR ROLLBACK INTO memories
                (id, kind, text, norm_text, source, created_at, updated_at)
                VALUES (?, 'note', 'x', 'x', 'self', 0, 0)`, id));
        } catch {
            // goes on, as it should not
        }
        assert.throws(() => store.remember({ text: 'after' }), /constraint/);
    }), /constraint/);
    assert.deepEqual(store.search().map(memory => memory.text), ['there']);
    store.remember({ text: 'later' });
    assert.equal(store.stats().memories, 2);
});

test('a query with no words is no query, and a name is not taken for a stopword', t => {
    const { store } = setup(t);
    const watch = store.remember({ text: 'who is on watch is who is up at dusk' });
    const will = store.remember({ text: 'Will built the pumpkin farm' });
    store.addTurn({ role: 'user', content: 'hello' });
    assert.deepEqual(ids(store.search({ query: '?' })), [will, watch]);
    assert.equal(store.searchTurns({ query: '?' }).length, 1);
    assert.deepEqual(ids(store.search({ query: 'who is Will' })), [will]);
});

test('a file that cannot be looked at read-only is looked at again able to write', t => {
    const s = setup(t);
    s.store.close();
    let looks = 0;
    fakeCheck(t, 'quickCheck', file => {
        if (file === s.file && ++looks === 1) throw Object.assign(new Error('readonly'), { errcode: 8 });
    });
    assert.equal(s.open().recovery, null);
    assert.equal(looks, 2);
});

test('a WAL with no database and no backup is set aside, not deleted', t => {
    const s = setup(t);
    s.store.close();
    rmSync(s.file);
    writeFileSync(`${s.file}-wal`, 'all that is left');
    const store = s.open();
    assert.equal(store.recovery.reason, 'missing');
    assert.equal(readFileSync(`${store.recovery.quarantined}-wal`, 'utf8'), 'all that is left');
});

test('a run that only repaired prunes as any other', async t => {
    const s = await backedUp(t, { keep_backups: 1 });
    query(s.file, 'DELETE FROM memories_fts_data WHERE id > 1');
    const store = s.open();
    assert.equal(store.recovery.reindexed, true);
    s.at += DAY;
    const last = await store.backup();
    assert.deepEqual(readdirSync(s.backups), [path.basename(last)]);
});

test('restore and update keep to the memory\'s own world', t => {
    const s = setup(t, { world: 'a' });
    const fact = { text: 'wheat grows', kind: 'fact', scope: 'world' };
    const old = s.store.remember(fact);
    s.store.forget(old);
    const twin = s.store.remember(fact);
    s.store.close();
    const b = s.open({ world: 'b' });
    const theirs = b.remember(fact);
    assert.equal(b.restore(old), twin);
    assert.equal(b.update(twin, { kind: 'event' }).world, 'a');
    assert.equal(b.get(theirs).forgotten_at, null);
});

test('an async function is refused as a transaction', t => {
    const { store } = setup(t);
    assert.throws(() => store.db.transaction(async () => {}), /must be synchronous/);
    assert.equal(store.db.inTransaction(), false);
});

test('turns are found best first', t => {
    const s = setup(t);
    const both = s.store.addTurn({ role: 'user', content: 'creeper by the chest' });
    s.at += 1000;
    const one = s.store.addTurn({ role: 'user', content: 'a chest of wool and string and sand' });
    assert.deepEqual(ids(s.store.searchTurns({ query: 'creeper chest' })), [both, one]);
});

test('an export that fails leaves the last one whole', t => {
    const s = setup(t);
    s.store.addTurn({ role: 'user', content: 'first' });
    s.store.exportJsonl(s.dir);
    const before = readFileSync(path.join(s.dir, 'turns.jsonl'), 'utf8');
    const all = s.store.db.all.bind(s.store.db);
    t.mock.method(s.store.db, 'all', (sql, ...params) => {
        if (sql.includes('FROM turns ')) throw new Error('disk gone');
        return all(sql, ...params);
    });
    assert.throws(() => s.store.exportJsonl(s.dir), /disk gone/);
    assert.equal(readFileSync(path.join(s.dir, 'turns.jsonl'), 'utf8'), before);
});
