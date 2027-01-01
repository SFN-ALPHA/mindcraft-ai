import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { guardPositionWrites, sendTickEnds } from '../../src/jarvis/tick_end.js';

const recorder = () => {
    const sent = [];
    return { sent, write: (name) => { sent.push(name); } };
};

test('a tick_end goes out between two position packets', () => {
    const { sent, write } = recorder();
    const guarded = guardPositionWrites(write, () => true);
    guarded('position', {});
    guarded('position_look', {});
    guarded('position', {});
    assert.deepEqual(sent, ['position', 'tick_end', 'position_look', 'tick_end', 'position']);
});

test('no extra tick_end when one was already sent, and other packets pass untouched', () => {
    const { sent, write } = recorder();
    const guarded = guardPositionWrites(write, () => true);
    guarded('position', {});
    guarded('keep_alive', {});
    guarded('tick_end', {});
    guarded('position', {});
    guarded('look', {});
    assert.deepEqual(sent, ['position', 'keep_alive', 'tick_end', 'position', 'look']);
});

test('nothing is added on a protocol without tick_end', () => {
    const { sent, write } = recorder();
    const guarded = guardPositionWrites(write, () => false);
    guarded('position', {});
    guarded('position', {});
    assert.deepEqual(sent, ['position', 'position']);
});

test('a bot sends a tick_end every physics tick once the version has the packet', () => {
    const { sent, write } = recorder();
    const bot = new EventEmitter();
    bot._client = { write };
    let data = null;
    sendTickEnds(bot, () => data);

    bot.emit('physicsTick'); // before the version is known
    assert.deepEqual(sent, []);

    data = { protocol: { play: { toServer: { types: { packet_tick_end: ['container', []] } } } } };
    bot.emit('physicsTick');
    bot._client.write('position', {});
    bot.emit('physicsTick');
    bot._client.write('position', {});
    assert.deepEqual(sent, ['tick_end', 'position', 'tick_end', 'position']);

    data = { protocol: { play: { toServer: { types: {} } } } }; // 1.21.1 and older
    bot.emit('physicsTick');
    assert.equal(sent.length, 4);
});
