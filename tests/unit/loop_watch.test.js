import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULTS, loopWatchConfig, startLoopWatch } from '../../src/fork/loop_watch.js';

const child = fileURLToPath(new URL('./helpers/loop_watch_child.js', import.meta.url));

// rejects unless the process ends by itself with code 0: a worker that kept it alive would run into the timeout
async function watched(mode) {
    const { stderr } = await promisify(execFile)(process.execPath, [child, mode], { timeout: 20000 });
    return stderr;
}

const count = (text, pattern) => text.match(new RegExp(pattern, 'g'))?.length ?? 0;

test('a held loop is reported with the function that holds it, while it is held', async () => {
    const stderr = await watched('spin');
    const stack = /Loop held: [\d.]+ s and going\. On the stack: spinForTheTest \(tests\/unit\/helpers\/loop_watch_child\.js:\d+\)/;
    assert.match(stderr, stack);
    assert.ok(stderr.search(stack) < stderr.indexOf('hold over'), stderr);
    assert.match(stderr, /hold over\nLoop held: it was held for [\d.]+ s\./);
    assert.match(stderr, /port: none/);
});

test('a healthy process says nothing and ends by itself', async () => {
    assert.equal(await watched('healthy'), 'port: none\n');
});

test('a thread held in native code is said to be, and goes on', async () => {
    const stderr = await watched('native');
    assert.match(stderr, /Loop held: [\d.]+ s and going\. No stack could be read/);
    assert.match(stderr, /hold over\nLoop held: it was held for/);
});

test('two holds within a minute give one capture', async () => {
    const stderr = await watched('twice');
    assert.equal(count(stderr, 'and going'), 1, stderr);
    assert.ok(count(stderr, 'it was held for') >= 2, stderr);
});

test('a worker that cannot start gives one warning, and the process goes on', async () => {
    const stderr = await watched('broken');
    assert.equal(count(stderr, 'Loop watch:'), 1, stderr);
    assert.equal(count(stderr, 'and going'), 0, stderr);
    assert.match(stderr, /hold over/);
});

test('the block is checked, and on by default', () => {
    assert.deepEqual(loopWatchConfig(undefined), { config: DEFAULTS, problems: [] });
    assert.equal(loopWatchConfig({ held_ms: 5000 }).config.held_ms, 5000);
    const bad = loopWatchConfig({ enabled: 'no', held_ms: 5 });
    assert.deepEqual(bad.config, DEFAULTS);
    assert.equal(bad.problems.length, 2);
    assert.equal(startLoopWatch({ enabled: false }), null);
});
