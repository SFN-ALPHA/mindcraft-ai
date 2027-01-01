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

test('six go at once, and each further one 1.1 s after the one before, in order', () => {
    const { push, advance, sent } = setup();
    push(...'abcdefghi');
    assert.equal(names(sent), 'abcdef');
    advance(1099);
    assert.equal(names(sent), 'abcdef');
    advance(10_000);
    assert.deepEqual(sent.slice(6), [['g', 1100], ['h', 2200], ['i', 3300]]);
});

test('the allowance comes back as time passes, up to six', () => {
    const { push, advance, sent } = setup();
    push(...'abcdef');
    advance(2200);
    push(...'ghi');
    assert.equal(names(sent), 'abcdefgh');
    advance(60_000);
    push(...'jklmnopq');
    assert.equal(names(sent), 'abcdefghijklmno');
});

test('whispers waiting for one player share a packet where they fit, each player in order', () => {
    const { pacer, push, advance, sent } = setup();
    const whisper = (to, text, room = 20) => pacer.push((joined) => sent.push([`${to}:${joined}`]), { to, text, room });
    push(...'abcdef');
    whisper('Steve', 'one');
    whisper('Alex', 'hello');
    whisper('Steve', 'two');
    push('g');
    whisper('Steve', 'a long one here');
    whisper('Steve', 'three');
    whisper('Alex', 'again');
    advance(20_000);
    // "three" waits behind the long one, which does not fit with "one two"
    assert.deepEqual(sent.slice(6).map(([name]) => name),
        ['Steve:one two', 'Alex:hello again', 'g', 'Steve:a long one here', 'Steve:three']);
});

test('a whisper that can go at once goes alone', () => {
    const { pacer, sent } = setup();
    for (const text of ['one', 'two']) pacer.push((joined) => sent.push([joined]), { to: 'Steve', text, room: 50 });
    assert.deepEqual(sent, [['one'], ['two']]);
});

test('a send that fails does not stop the queue', () => {
    const { pacer, push, advance, sent } = setup();
    push(...'abcdef');
    pacer.push(() => { throw new Error('gone'); });
    push('g');
    advance(5000);
    assert.equal(names(sent), 'abcdefg');
});

test('open chat is cut at spaces, and a command is not', () => {
    assert.deepEqual(splitChat('one two three', 8), ['one two', 'three']);
    assert.deepEqual(splitChat('/tp Steve Alex', 8), ['/tp Steve Alex']);
});
