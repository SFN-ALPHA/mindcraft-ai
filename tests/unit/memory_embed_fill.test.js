// Filling in missing vectors (memory/embed_fill.js), with a real store and a fake embedder.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';
import { MemoryStore } from '../../src/jarvis/memory/store.js';
import { EmbeddingError } from '../../src/jarvis/memory/embedder.js';
import { fillMissingEmbeddings } from '../../src/jarvis/memory/embed_fill.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-embed-'));
after(() => rmSync(root, { recursive: true, force: true }));

function openStore(t) {
    const store = MemoryStore.open(path.join(mkdtempSync(path.join(root, 'db-')), 'memory.db'), { world: null });
    t.after(() => store.close());
    return store;
}

const vectorFor = text => new Float32Array(text.includes('cow') ? [1, 0] : [0, 1]);

function fakeEmbedder({ during = () => {}, up = true } = {}) {
    const fake = {
        model: 'm',
        calls: [],
        available: () => up,
        embed: texts => {
            fake.calls.push(texts);
            during();
            return Promise.resolve(texts.map(vectorFor));
        },
    };
    return fake;
}

const zeros = { asked: 0, stored: 0, skipped: 0 };

test('fills what is missing, after which the nearest memory is found', async t => {
    const store = openStore(t);
    const cow = store.remember({ text: 'the cow pen is by the river' });
    store.remember({ text: 'iron is in the north cave' });
    const embedder = fakeEmbedder();
    assert.deepEqual(await fillMissingEmbeddings(store, embedder), { asked: 2, stored: 2, skipped: 0 });
    assert.deepEqual(await fillMissingEmbeddings(store, embedder), zeros);
    assert.equal(embedder.calls.length, 1);
    const [first] = store.search({ embedding: vectorFor('cow'), embedding_model: 'm' });
    assert.equal(first.id, cow);
});

test('asks for no more than the limit', async t => {
    const store = openStore(t);
    store.remember({ text: 'one' });
    store.remember({ text: 'two' });
    const embedder = fakeEmbedder();
    assert.deepEqual(await fillMissingEmbeddings(store, embedder, { limit: 1 }), { asked: 1, stored: 1, skipped: 0 });
    assert.deepEqual(embedder.calls, [['one']]);
});

test('a memory changed while it was embedded is skipped', async t => {
    const store = openStore(t);
    const id = store.remember({ text: 'the cow is brown' });
    store.remember({ text: 'iron is in the north cave' });
    const embedder = fakeEmbedder({ during: () => store.update(id, { text: 'the cow is white' }) });
    assert.deepEqual(await fillMissingEmbeddings(store, embedder), { asked: 2, stored: 1, skipped: 1 });
    assert.deepEqual(store.missingEmbeddings('m').map(memory => memory.id), [id]);
});

test('an unavailable embedder is not asked', async t => {
    const store = openStore(t);
    store.remember({ text: 'one' });
    const embedder = fakeEmbedder({ up: false });
    assert.deepEqual(await fillMissingEmbeddings(store, embedder), zeros);
    assert.equal(embedder.calls.length, 0);
});

test('an EmbeddingError is passed on and nothing is stored', async t => {
    const store = openStore(t);
    store.remember({ text: 'one' });
    const embedder = fakeEmbedder({ during: () => { throw new EmbeddingError('down'); } });
    await assert.rejects(fillMissingEmbeddings(store, embedder), EmbeddingError);
    assert.equal(store.stats().with_embeddings, 0);
});

test('a changed vector length is the store\'s error, for the caller to handle', async t => {
    const store = openStore(t);
    const id = store.remember({ text: 'one' });
    store.setEmbedding(id, new Float32Array([1, 2, 3]), 'm', 'one');
    store.remember({ text: 'two' });
    await assert.rejects(fillMissingEmbeddings(store, fakeEmbedder()), /have 3 numbers/);
});
