import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { buildContext, buildPrompt, buildSystemPrompt, createSseParser, main, measureSample, median } from '../../tools/model-latency.js';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const data = object => `data: ${JSON.stringify(object)}\n\n`;
const delta = fields => data({ choices: [{ delta: fields }] });
const DONE = 'data: [DONE]\n\n';
const TIMINGS = { cache_n: 100, prompt_n: 20, prompt_ms: 40, predicted_n: 50, predicted_ms: 500 };

// a mock server on 127.0.0.1; handler gets the parsed request body
async function mock(t, handler) {
    const server = http.createServer((req, res) => {
        let text = '';
        req.on('data', chunk => text += chunk);
        req.on('end', () => handler(text ? JSON.parse(text) : null, res, req));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
        server.closeAllConnections();
        server.close();
    });
    return `http://127.0.0.1:${server.address().port}`;
}

async function closedUrl() {
    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    await new Promise(resolve => server.close(resolve));
    return `http://127.0.0.1:${port}`;
}

function answer(res, extra = {}) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(delta({ content: 'hi' }) + data({ choices: [{ delta: {}, finish_reason: 'stop' }], ...extra }) + DONE);
}

async function run(args, deps = {}) {
    const out = [];
    const err = [];
    const code = await main(args, { out: line => out.push(line), err: line => err.push(line), ...deps });
    return { code, out: out.join('\n'), err: err.join('\n') };
}

const measure = (url, timeoutMs = 2000) => measureSample({ url: `${url}/v1`, body: {}, label: 'x', timeoutMs });

test('SSE parser joins chunks split anywhere, including inside a character', () => {
    const stream = delta({ reasoning_content: 'hmm é' }) + ': comment\r\n' + delta({ content: 'ok' })
        + data({ choices: [], timings: TIMINGS }) + DONE;
    const bytes = new TextEncoder().encode(stream);
    for (const size of [1, 7, bytes.length]) {
        const seen = [];
        let done = 0;
        const parser = createSseParser(object => seen.push(object), () => done++);
        for (let i = 0; i < bytes.length; i += size) parser.push(bytes.subarray(i, i + size));
        parser.end();
        assert.equal(seen.length, 3);
        assert.equal(seen[0].choices[0].delta.reasoning_content, 'hmm é');
        assert.equal(seen[1].choices[0].delta.content, 'ok');
        assert.deepEqual(seen[2].timings, TIMINGS);
        assert.equal(done, 1);
    }
});

test('a streamed reply is timed and counted', async t => {
    const url = await mock(t, async (body, res, req) => {
        assert.equal(req.url, '/v1/chat/completions');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        await sleep(20);
        res.write(delta({ reasoning_content: 'think ' }));
        res.write(delta({ reasoning_content: 'more' }));
        await sleep(30);
        res.write(delta({ content: 'Hello' }));
        await sleep(20);
        res.end(delta({ content: ' there' }) + data({ choices: [], timings: TIMINGS, usage: { prompt_tokens: 120 } }) + DONE);
    });
    const sample = await measure(url);
    assert.equal(sample.ok, true);
    assert.equal(sample.http_status, 200);
    assert.ok(sample.ttfb_ms <= sample.first_reasoning_ms);
    assert.ok(sample.first_reasoning_ms < sample.first_content_ms);
    assert.ok(sample.first_content_ms <= sample.total_ms);
    assert.equal(sample.reasoning_chars, 10);
    assert.equal(sample.content_chars, 11);
    assert.equal(sample.cache_n, 100);
    assert.equal(sample.prompt_ms, 40);
    assert.equal(sample.prompt_tokens, 120);
    assert.equal(sample.tokens_per_second, 100);
});

test('timings and usage are optional', async t => {
    const url = await mock(t, (body, res) => answer(res));
    const sample = await measure(url);
    assert.equal(sample.ok, true);
    for (const field of ['first_reasoning_ms', 'cache_n', 'prompt_n', 'prompt_ms', 'predicted_n', 'predicted_ms', 'tokens_per_second', 'prompt_tokens'])
        assert.equal(sample[field], null, field);
});

test('HTTP errors, broken streams and refused connections are failed samples', async t => {
    const url = await mock(t, (body, res) => {
        res.writeHead(503);
        res.end('loading model');
    });
    const refused = await closedUrl();
    const busy = await measure(url);
    assert.equal(busy.ok, false);
    assert.equal(busy.http_status, 503);
    assert.match(busy.error, /503 loading model/);

    const cut = await mock(t, (body, res) => res.end(delta({ content: 'half' })));
    assert.equal((await measure(cut)).error, 'stream ended early');

    const none = await measure(refused);
    assert.equal(none.http_status, null);
    assert.equal(none.error, 'ECONNREFUSED');

    const result = await run(['turn', '--url', refused, '--runs', '2', '--prompt-tokens', '10']);
    assert.equal(result.code, 1);
    assert.match(result.out, /FAIL.*ECONNREFUSED/);
});

test('a request that is never answered times out', async t => {
    const url = await mock(t, () => {});
    const result = await run(['turn', '--url', url, '--runs', '1', '--timeout', '0.2', '--json']);
    assert.equal(result.code, 1);
    assert.equal(JSON.parse(result.out).samples[0].error, 'timeout after 0.2 s');
});

test('the prompt is deterministic, the requested size, and laid out per variant', () => {
    const fixed = buildPrompt(500);
    assert.equal(fixed, buildPrompt(500));
    assert.equal(fixed.length, 2000);
    const stable = buildSystemPrompt(500, 'stable-first', 7);
    const volatile = buildSystemPrompt(500, 'volatile-first', 7);
    assert.ok(stable.startsWith(fixed));
    assert.ok(volatile.endsWith(fixed));
    assert.match(volatile, /^Turn 7\./);
    assert.equal(stable.slice(fixed.length).trim(), volatile.slice(0, -fixed.length).trim());
});

test('cache primes each layout, interleaves them and reports the difference', async t => {
    const bodies = [];
    const url = await mock(t, (body, res) => {
        bodies.push(body);
        const front = body.messages[0].content.startsWith('Turn ');
        answer(res, { timings: { prompt_ms: front ? 900 : 50 } });
    });
    const result = await run(['cache', '--url', url, '--runs', '2', '--prompt-tokens', '50',
        '--body', '{"reasoning_effort":"low"}', '--json']);
    assert.equal(result.code, 0);
    const report = JSON.parse(result.out);
    assert.deepEqual(report.samples.map(s => s.label), ['stable-first', 'volatile-first', 'stable-first', 'volatile-first']);
    assert.equal(report.summary.difference.prompt_ms, 850);
    assert.equal(bodies.length, 8);
    assert.equal(new Set(bodies.map(b => b.messages[0].content)).size, 8);
    assert.ok(bodies.every(b => b.reasoning_effort === 'low' && b.stream && b.max_tokens === 200));

    const table = await run(['cache', '--url', url, '--runs', '1', '--prompt-tokens', '50']);
    assert.match(table.out, /volatile-first minus stable-first .*prompt_ms 850 ms/);
});

test('chat: the history grows and each layout puts the changing block in its place', async t => {
    const bodies = [];
    const url = await mock(t, (body, res) => {
        bodies.push(body);
        const layout = Math.floor((bodies.length - 1) / 3);
        // the first turn of a layout is slow, and must not count
        const prompt_ms = (bodies.length - 1) % 3 === 0 ? 9999 : [900, 300, 20][layout];
        // the second reply of each layout is empty, so the history takes the fallback
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(((bodies.length - 1) % 3 === 1 ? '' : delta({ content: 'x'.repeat(150) }) + delta({ content: 'y'.repeat(150) }))
            + data({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: { prompt_ms } }) + DONE);
    });
    const result = await run(['chat', '--url', url, '--runs', '3', '--prompt-tokens', '50', '--json'], { nonce: 5 });
    assert.equal(result.code, 0);
    const report = JSON.parse(result.out);
    const layouts = ['context-first', 'context-in-system', 'context-last'];
    assert.deepEqual(report.samples.map(s => s.label), layouts.flatMap(layout => [layout, layout, layout]));
    assert.deepEqual(report.samples.map(s => s.turn), [1, 2, 3, 1, 2, 3, 1, 2, 3]);

    const fixed = buildPrompt(50);
    const reply = 'x'.repeat(150) + 'y'.repeat(50);
    const seeds = [5, 10012, 20019];
    bodies.forEach((body, n) => {
        const layout = layouts[Math.floor(n / 3)];
        const turn = n % 3;
        const context = buildContext(seeds[Math.floor(n / 3)] + turn + 1);
        const [system, ...turns] = body.messages;
        assert.equal(turns.length, turn * 2 + 1);
        assert.deepEqual(turns.map(m => m.role), turns.map((m, i) => i % 2 ? 'assistant' : 'user'));
        if (turn > 0) assert.equal(turns[1].content, reply);
        if (turn > 1) assert.equal(turns[3].content, 'Right away, sir.');
        const last = turns.at(-1).content;
        // neither an earlier block nor the current one is left in the history
        assert.ok(turns.slice(0, -1).every(m => !m.content.includes('Stats:')));
        if (layout === 'context-first') assert.equal(system.content, context + fixed);
        if (layout === 'context-in-system') assert.equal(system.content, `${fixed}\n${context}`);
        if (layout === 'context-last') {
            assert.equal(system.content, fixed);
            assert.ok(last.endsWith(`\nSYSTEM: ${context.trim()}`), last);
        } else assert.ok(!last.includes('Stats:'), last);
    });

    assert.deepEqual(report.summary.comparison.prompt_ms, { 'context-first': 900, 'context-in-system': 300, 'context-last': 20 });
    assert.equal(report.summary.labels['context-last'].count, 2);
    assert.ok(report.summary.comparison.first_content_ms['context-last'] !== undefined);
});

test('chat: four turns by default, and one summary line compares the layouts', async t => {
    let requests = 0;
    const url = await mock(t, (body, res) => {
        requests++;
        answer(res, { timings: { prompt_ms: 40 } });
    });
    const result = await run(['chat', '--url', url, '--prompt-tokens', '50']);
    assert.equal(requests, 12);
    assert.match(result.out, /^context-in-system +3\/3/m);
    assert.match(result.out, /chat medians after the first turn: prompt_ms context-first 40 ms, context-in-system 40 ms, context-last 40 ms; first_content_ms context-first /);
});

test('contended: the measured request includes the wait for the background one', async t => {
    let slot = Promise.resolve();
    const limits = [];
    const url = await mock(t, (body, res) => {
        limits.push(body.max_tokens);
        const work = body.max_tokens === 800 ? 600 : 10;
        slot = slot.then(async () => {
            await sleep(work);
            answer(res);
        });
    });
    const result = await run(['contended', '--url', url, '--runs', '1', '--prompt-tokens', '50', '--json'], { delayMs: 50 });
    assert.equal(result.code, 0);
    const [background, measured] = JSON.parse(result.out).samples;
    assert.deepEqual([background.label, measured.label], ['background', 'contended']);
    assert.deepEqual(limits, [800, 200]);
    assert.equal(measured.overlapped, true);
    // about 550 ms left of the background request plus its own 10. The margins are wide: on a busy machine the
    // 50 ms timer that sends the measured request can fire late
    assert.ok(measured.total_ms >= 300, `${measured.total_ms}`);
    assert.ok(background.total_ms >= 590, `${background.total_ms}`);
});

test('the status URL is printed, and failing it does not fail the run', async t => {
    const url = await mock(t, (body, res, req) => {
        if (req.url === '/status') return res.end('{\n  "loaded": ["a"]\n}');
        answer(res);
    });
    const good = await run(['turn', '--url', url, '--runs', '2', '--prompt-tokens', '10', '--status-url', `${url}/status`]);
    assert.match(good.out, /status before: {"loaded":\["a"\]}/);
    assert.match(good.out, /status after: /);
    assert.match(good.out, /^first +ok +200/m);
    assert.match(good.out, /^warm +ok +200/m);

    const bad = await run(['turn', '--url', url, '--runs', '1', '--prompt-tokens', '10', '--status-url', await closedUrl()]);
    assert.equal(bad.code, 0);
    assert.match(bad.out, /status before: unavailable \(ECONNREFUSED\)/);
});

test('medians, help and bad usage', async () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([4, null, 1, 3, 2]), 2.5);
    assert.equal(median([null]), null);
    assert.equal((await run(['--help'])).code, 0);
    for (const args of [[], ['turn'], ['nope', '--url', 'http://127.0.0.1:1'], ['turn', '--url', 'http://127.0.0.1:1', '--runs', '0'],
        ['turn', '--url', 'http://127.0.0.1:1', '--body', '[1]'], ['turn', '--wat']])
        assert.equal((await run(args)).code, 2, args.join(' '));
});
