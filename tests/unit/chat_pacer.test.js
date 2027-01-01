// Chat goes out no faster than a server takes it, in order, and nothing is dropped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pacer, splitChat } from '../../src/fork/chat.js';

// timers that run only when the clock is moved
function setup() {
    let now = 0;
    const waiting = [];
    const sent = [];
    const pacer = new Pacer({ timers: { setTimeout: (run, ms) => waiting.push({ at: now + ms, run }) }, now: () => now,
        log: { warn() {} } });
    const advance = (ms) => {
        const end = now + ms;
        while (waiting.length && waiting[0].at <= end) {
            const next = waiting.shift();
            now = next.at;
            next.run();
        }
        now = end;
    };
    const push = (...names) => names.forEach(name => pacer.push(() => sent.push([name, now])));
    return { pacer, push, advance, sent };
}

const names = (sent) => sent.map(([name]) => name).join('');

test('four go at once, and each further one 1.1 s after the one before, in order', () => {
    const { push, advance, sent } = setup();
    push(...'abcdefg');
    assert.equal(names(sent), 'abcd');
    advance(1099);
    assert.equal(names(sent), 'abcd');
    advance(10_000);
    assert.deepEqual(sent.slice(4), [['e', 1100], ['f', 2200], ['g', 3300]]);
});

test('the allowance comes back as time passes, up to four', () => {
    const { push, advance, sent } = setup();
    push(...'abcd');
    advance(2200);
    push(...'efg');
    assert.equal(names(sent), 'abcdef');
    advance(60_000);
    push(...'hijkl');
    assert.equal(names(sent), 'abcdefghijk');
});

test('a send that fails does not stop the queue', () => {
    const { pacer, push, advance, sent } = setup();
    push(...'abcd');
    pacer.push(() => { throw new Error('gone'); });
    push('e');
    advance(5000);
    assert.equal(names(sent), 'abcde');
});

test('open chat is cut at spaces, and a command is not', () => {
    assert.deepEqual(splitChat('one two three', 8), ['one two', 'three']);
    assert.deepEqual(splitChat('/tp Steve Alex', 8), ['/tp Steve Alex']);
});
