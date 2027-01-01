// The embedding client (memory/embedder.js), with a fake fetch and a clock the tests set.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEmbedder, EmbeddingError } from '../../src/jarvis/memory/embedder.js';

const URL_ = 'http://embed.test:8080';
const KEY = 'test-key';

const reply = (body, status = 200) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
// each text becomes [its length, 1]
const answer = input => reply({ embeddings: input.map(text => [text.length, 1]) });

function setup(options = {}, respond = answer) {
    const s = { calls: [], at: 1000, respond };
    s.embedder = createEmbedder({
        url: URL_, model: 'm', now: () => s.at,
        fetch: (url, init) => {
            // a throw from respond is a rejected request, as from fetch
            s.calls.push({ url, init });
            return new Promise(resolve => resolve(s.respond(JSON.parse(init.body).input, init)));
        },
        ...options,
    });
    return s;
}

// an EmbeddingError that does not show the key
const failsWith = pattern => err => {
    assert.ok(err instanceof EmbeddingError, `${err}`);
    assert.match(err.message, pattern);
    assert.ok(!err.message.includes(KEY), err.message);
    assert.ok(!String(err.cause?.message).includes(KEY));
    return true;
};

test('url and model are required', () => {
    assert.throws(() => createEmbedder({ model: 'm' }), /url/);
    assert.throws(() => createEmbedder({ url: URL_, model: '' }), /model/);
});

test('posts the model and texts, with the key if there is one', async () => {
    for (const url of [URL_, `${URL_}/`]) {
        const s = setup({ url, key: KEY });
        await s.embedder.embed(['one', 'two']);
        const [{ url: asked, init }] = s.calls;
        assert.equal(asked, `${URL_}/api/embed`);
        assert.equal(init.method, 'POST');
        assert.deepEqual(JSON.parse(init.body), { model: 'm', input: ['one', 'two'] });
        assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
        assert.equal(init.headers['Content-Type'], 'application/json');
        assert.ok(init.signal instanceof AbortSignal);
    }
    for (const key of [null, '']) {
        const s = setup({ key });
        await s.embedder.embed(['one']);
        assert.ok(!('Authorization' in s.calls[0].init.headers));
    }
});

test('keeps the order across batches and returns float arrays', async () => {
    const s = setup({ batch_size: 2 });
    const vectors = await s.embedder.embed(['a', 'bb', 'ccc', 'dddd', 'eeeee']);
    assert.equal(s.calls.length, 3);
    assert.ok(vectors.every(vector => vector instanceof Float32Array));
    assert.deepEqual(vectors.map(vector => vector[0]), [1, 2, 3, 4, 5]);
    assert.deepEqual(await s.embedder.embedOne('abc'), new Float32Array([3, 1]));
    assert.equal(s.embedder.model, 'm');
});

test('no texts, no request', async () => {
    const s = setup();
    assert.deepEqual(await s.embedder.embed([]), []);
    assert.equal(s.calls.length, 0);
});

test('every bad answer is an EmbeddingError', async () => {
    const cases = [
        [() => reply(`no such model, ${KEY} ${'x'.repeat(500)}`, 404), /404: no such model/],
        [() => reply({ error: 'busy' }, 503), /503/],
        [() => reply(`not json ${KEY}`), /not JSON/],
        [() => reply({}), /no vectors for 2 texts/],
        [() => reply({ embeddings: [[1]] }), /1 vectors for 2 texts/],
        [() => reply({ embeddings: [[1], []] }), /empty vector/],
        [() => reply({ embeddings: [[1, 2], [1]] }), /different lengths/],
        [() => reply({ embeddings: [[1], ['2']] }), /not a finite number/],
        [() => reply({ embeddings: [[1], [null]] }), /not a finite number/],
        [() => reply('{"embeddings": [[1], [1e999]]}'), /not a finite number/],
        [() => reply({ embeddings: [[1], [1e39]] }), /not a finite number/],
    ];
    for (const [respond, pattern] of cases) {
        const s = setup({ key: KEY }, respond);
        await assert.rejects(s.embedder.embed(['a', 'b']), failsWith(pattern));
        assert.equal(s.embedder.available(), false);
    }
    const long = setup({}, () => reply('x'.repeat(500), 500));
    await assert.rejects(long.embedder.embed(['a']), err => err.message.length < 260);
});

test('vectors of different lengths in different batches are an error', async () => {
    const s = setup({ batch_size: 1 }, ([text]) => reply({ embeddings: [Array(text.length).fill(1)] }));
    await assert.rejects(s.embedder.embed(['a', 'bb']), failsWith(/different lengths/));
});

test('a failed request carries its cause, unless that shows the key', async () => {
    const down = new TypeError('fetch failed');
    const s = setup({ key: KEY }, () => { throw down; });
    await assert.rejects(s.embedder.embedOne('a'), err => failsWith(/fetch failed/)(err) && err.cause === down);
    const echo = setup({ key: KEY }, () => { throw new Error(`bad header Bearer ${KEY}`); });
    await assert.rejects(echo.embedder.embedOne('a'), failsWith(/bad header/));
});

test('a timeout is an EmbeddingError', async () => {
    const aborted = setup({}, () => { throw new DOMException('This operation was aborted', 'AbortError'); });
    await assert.rejects(aborted.embedder.embed(['a']), failsWith(/timed out/));
    // AbortSignal.timeout does not keep the process alive by itself
    const alive = setTimeout(() => {}, 5000);
    const slow = setup({ timeout_ms: 5 }, (input, { signal }) => new Promise((resolve, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason))));
    await assert.rejects(slow.embedder.embed(['a']), failsWith(/timed out after 5 ms/));
    clearTimeout(alive);
});

test('after a failure it does not ask again until the cooldown is over', async () => {
    const s = setup({ cooldown_ms: 100 }, () => reply('down', 500));
    assert.equal(s.embedder.available(), true);
    await assert.rejects(s.embedder.embed(['a']), EmbeddingError);
    s.respond = answer;
    s.at += 99;
    assert.equal(s.embedder.available(), false);
    await assert.rejects(s.embedder.embedOne('a'), failsWith(/not asking again/));
    assert.equal(s.calls.length, 1);
    s.at += 1;
    assert.equal(s.embedder.available(), true);
    await s.embedder.embed(['a']);
    assert.equal(s.calls.length, 2);
    assert.equal(s.embedder.available(), true);
});
