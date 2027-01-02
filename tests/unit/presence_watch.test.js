// The watcher (presence/watch.js): when it pings, what it makes of no answer, and what it writes to the log. The
// ping is a stand-in and the clock is mocked: no server is asked anything.

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers';
import { PresenceWatch } from '../../src/fork/presence/watch.js';
import { watchPresence } from '../../src/fork/presence/gate.js';
import { DEFAULTS } from '../../src/fork/presence/policy.js';

const flush = () => new Promise(setImmediate);
const status = (...names) => ({ players: { online: names.length, sample: names.map(name => ({ name, id: `id-${name}` })) } });

let pings, lines, ups, downs, watch;
const log = { log: line => lines.push(line), warn: line => lines.push(line), error: line => lines.push(line) };
// each ping waits until the test answers or fails it
const ping = options => new Promise((resolve, reject) => pings.push({ options, resolve, reject }));

beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    pings = [];
    lines = [];
    ups = 0;
    downs = 0;
    watch = new PresenceWatch({
        config: { ...DEFAULTS, enabled: true }, host: '127.0.0.1', port: 25565, owners: ['Steve'], bot_name: 'TestBot',
        up: () => ups++, down: () => downs++, ping, log,
    });
});
afterEach(() => { watch.close(); mock.timers.reset(); });

// answers the ping that is out, or fails it, and lets 15 s pass, which sends the next
async function answer(value) {
    if (value) pings.at(-1).resolve(value);
    else pings.at(-1).reject(new Error('connect ECONNREFUSED'));
    await flush();
    mock.timers.tick(15000);
    await flush();
}

test('it asks the address the bot connects to, at once and then every check_seconds, and closes well before the next', async () => {
    watch.start();
    assert.equal(pings.length, 1);
    const { host, port, closeTimeout, noPongTimeout } = pings[0].options;
    assert.deepEqual([host, port], ['127.0.0.1', 25565]);
    assert.ok(closeTimeout + noPongTimeout <= 7500);
    await answer(status());
    assert.equal(pings.length, 2);
});

test('there are never two pings out', async () => {
    watch.start();
    await watch.check();
    await watch.check();
    assert.equal(pings.length, 1);
    pings[0].resolve(status());
    await flush();
    watch.check();
    assert.equal(pings.length, 2);
});

test('a ping that never ends is given up on, and counts as no answer', async () => {
    watch.start();
    mock.timers.tick(7999);
    await flush();
    assert.equal(watch.busy, true);
    assert.deepEqual(lines, []);
    mock.timers.tick(1);
    await flush();
    assert.equal(watch.busy, false);
    assert.deepEqual(lines, ['Presence: the server does not answer.']);
    mock.timers.tick(7000);
    assert.equal(pings.length, 2);
});

test('the log has one line for each change, and an owner is only ever called that', async () => {
    watch.start();
    await answer(null);
    await answer(null); // said once
    await answer(status('Alex'));
    await answer(status('Alex'));
    await answer(status('Alex', 'Steve'));
    await answer(status('Alex', 'Steve', 'TestBot'));
    for (let i = 0; i < 13; i++) await answer(status('Alex', 'TestBot'));
    await answer(null);
    await answer(null);
    await answer({ players: { online: 30, sample: status('Alex').players.sample } });
    await answer({ players: { online: 30, sample: status('Alex').players.sample } });
    assert.deepEqual(lines, [
        'Presence: the server does not answer.',
        'Presence: waiting for an owner to join.',
        'Presence: an owner joined, starting the bot.',
        'Presence: no owner for 180 s, stopping the bot.',
        'Presence: the server does not answer.',
        'Presence: the server does not say who all the players are, so an owner may be there unseen.',
    ]);
    assert.deepEqual([ups, downs], [1, 1]);
    assert.doesNotMatch(lines.join('\n'), /Steve|Alex|TestBot/i);
});

test('it does not say it is waiting when an owner is there at the start, or before the server answers', async () => {
    watch.start();
    await answer(null);
    await answer(status('Steve'));
    assert.deepEqual(lines, ['Presence: the server does not answer.', 'Presence: an owner joined, starting the bot.']);
});

test('once closed it asks no more and does nothing with a late answer', async () => {
    watch.start();
    watch.close();
    await answer(status('Steve'));
    assert.equal(pings.length, 1);
    assert.equal(ups, 0);
});

test('with presence off no ping is ever made, and the caller starts the agent as before', () => {
    const agent = { name: 'TestBot' };
    const settings = profile => ({ host: '127.0.0.1', port: 25565, only_chat_with: ['Steve'], profile });
    for (const profile of [{}, { presence: DEFAULTS }, { presence: { leave_after_seconds: 5 } }])
        assert.equal(watchPresence(agent, settings(profile), [], { ping, log }), null);
    mock.timers.tick(3600000);
    assert.equal(pings.length, 0);
    assert.deepEqual(lines, []);
});

test('with no owner named there is nobody to wait for, and it says so', () => {
    const settings = { host: '127.0.0.1', port: 25565, only_chat_with: [], profile: { presence: { enabled: true } } };
    assert.equal(watchPresence({ name: 'TestBot' }, settings, [], { ping, log }), null);
    assert.equal(pings.length, 0);
    assert.match(lines[0], /only_chat_with names no owner/);
});
