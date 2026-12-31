// How long a crashed agent process waits before it is started again (restart_policy.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restartDelay, MIN_UPTIME_MS, BASE_DELAY_MS, MAX_DELAY_MS } from '../../src/process/restart_policy.js';

test('the thresholds are 10 s of running, a 5 s first wait and a 300 s cap', () => {
    assert.equal(MIN_UPTIME_MS, 10000);
    assert.equal(BASE_DELAY_MS, 5000);
    assert.equal(MAX_DELAY_MS, 300000);
});

test('a crash after a long enough run restarts at once and resets the count', () => {
    for (const ran_ms of [MIN_UPTIME_MS, MIN_UPTIME_MS + 1, 86400000])
        for (const count of [0, 1, 50])
            assert.deepEqual(restartDelay(ran_ms, count), { delay_ms: 0, fast_exits: 0 });
});

test('anything shorter is a quick exit', () => {
    for (const ran_ms of [0, 1, MIN_UPTIME_MS - 1])
        assert.deepEqual(restartDelay(ran_ms, 0), { delay_ms: BASE_DELAY_MS, fast_exits: 1 });
});

test('the wait doubles with each quick exit in a row, up to the cap', () => {
    let count = 0;
    const delays = [];
    for (let i = 0; i < 9; i++) {
        const next = restartDelay(2000, count);
        delays.push(next.delay_ms / 1000);
        count = next.fast_exits;
    }
    assert.deepEqual(delays, [5, 10, 20, 40, 80, 160, 300, 300, 300]);
    assert.equal(count, 9);
});

test('it never gives up, however many quick exits there were', () => {
    for (const count of [100, 2000, 1e9])
        assert.deepEqual(restartDelay(0, count), { delay_ms: MAX_DELAY_MS, fast_exits: count + 1 });
});

test('after a working run the waits start from the shortest again', () => {
    const reset = restartDelay(MIN_UPTIME_MS, 6);
    assert.equal(restartDelay(0, reset.fast_exits).delay_ms, BASE_DELAY_MS);
});
