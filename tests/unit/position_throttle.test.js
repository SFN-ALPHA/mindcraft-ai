import { test } from 'node:test';
import assert from 'node:assert/strict';
import { throttlePositionWrites } from '../../src/jarvis/position_throttle.js';
import { guardPositionWrites } from '../../src/jarvis/tick_end.js';

// a clock and its timers. advance() fires what falls due; stall() lets time pass with the timers running late
const fakeClock = () => {
    let time = 1000, ids = 0;
    const timers = new Map();
    return {
        timers,
        now: () => time,
        setTimer: (fn, ms) => { timers.set(++ids, { at: time + ms, fn }); return ids; },
        clearTimer: (id) => { timers.delete(id); },
        stall: (ms) => { time += ms; },
        advance: (ms) => {
            const end = time + ms;
            for (;;) {
                const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
                if (!due) break;
                timers.delete(due[0]);
                time = Math.max(time, due[1].at);
                due[1].fn();
            }
            time = end;
        },
    };
};

const throttled = () => {
    const clock = fakeClock();
    const sent = [];
    const write = throttlePositionWrites((name, data) => { sent.push([name, data]); }, clock);
    return { clock, sent, write, names: () => sent.map(([name]) => name) };
};

test('movement packets 50 ms apart go out at once', () => {
    const { clock, write, names } = throttled();
    for (const name of ['position', 'look', 'position_look', 'position']) {
        write(name, {});
        clock.advance(50);
    }
    assert.deepEqual(names(), ['position', 'look', 'position_look', 'position']);
    assert.equal(clock.timers.size, 0);
});

test('a burst is held, and the latest of it goes out 50 ms after the last one sent', () => {
    const { clock, sent, write } = throttled();
    write('position', { x: 1 });
    clock.advance(10);
    write('position', { x: 2 });
    clock.advance(10);
    write('position', { x: 3 });
    clock.advance(29);
    assert.deepEqual(sent, [['position', { x: 1 }]]);
    clock.advance(1);
    assert.deepEqual(sent, [['position', { x: 1 }], ['position', { x: 3 }]]);
    write('position', { x: 4 }); // the late one counts: the next waits its turn too
    assert.equal(sent.length, 2);
    clock.advance(50);
    assert.deepEqual(sent[2], ['position', { x: 4 }]);
});

test('a held position and a held look are sent together, so neither is lost', () => {
    const at = { x: 1, y: 2, z: 3 }, facing = { yaw: 90, pitch: 10 };
    for (const [first, second] of [['position', 'look'], ['look', 'position']]) {
        const { clock, sent, write } = throttled();
        write('position', {});
        write(first, first === 'position' ? at : facing);
        write(second, second === 'position' ? at : facing);
        clock.advance(50);
        assert.deepEqual(sent[1], ['position_look', { ...at, ...facing }], `${first} then ${second}`);
        assert.equal(sent.length, 2);
    }
});

test('a held position_look keeps what a later position or look does not say', () => {
    const { clock, sent, write } = throttled();
    write('position', {});
    write('position_look', { x: 1, yaw: 90 });
    write('position', { x: 2 });
    clock.advance(50);
    assert.deepEqual(sent[1], ['position_look', { x: 2, yaw: 90 }]);
    write('position_look', { x: 3, yaw: 45 });
    write('look', { yaw: 30 });
    clock.advance(50);
    assert.deepEqual(sent[2], ['position_look', { x: 3, yaw: 30 }]);
});

test('a held packet keeps its values when the caller changes the object afterwards', () => {
    const { clock, sent, write } = throttled();
    const shared = { x: 1 }; // mineflayer writes every movement from one object
    write('position', {});
    write('position', shared);
    shared.x = 99;
    clock.advance(50);
    assert.deepEqual(sent[1], ['position', { x: 1 }]);
});

test('a packet that arrives before a late timer takes the held one with it', () => {
    const { clock, sent, write } = throttled();
    write('position', {});
    write('look', { yaw: 90 });
    clock.stall(60);
    write('position', { x: 2 });
    assert.deepEqual(sent[1], ['position_look', { yaw: 90, x: 2 }]);
    clock.advance(200);
    assert.equal(sent.length, 2);
});

test('the answer to a teleport goes out at once, however soon after the last movement', () => {
    for (const gap of [0, 1, 25, 49, 50, 300]) {
        const { clock, write, names } = throttled();
        write('position', {});
        clock.advance(gap);
        write('teleport_confirm', { teleportId: 1 });
        write('position_look', {});
        assert.deepEqual(names(), ['position', 'teleport_confirm', 'position_look'], `after ${gap} ms`);
        assert.equal(clock.timers.size, 0);
    }
});

test('a teleport cancels the held packet, which says where the bot was before it', () => {
    const { clock, sent, write, names } = throttled();
    write('position', { x: 1 });
    write('position', { x: 2 });
    write('teleport_confirm', { teleportId: 1 });
    write('position_look', { x: 100 });
    clock.advance(200);
    assert.deepEqual(names(), ['position', 'teleport_confirm', 'position_look']);
    assert.deepEqual(sent[2][1], { x: 100 });
});

test('the answer is not held when mineflayer sends it late, as it does after a respawn', () => {
    const { clock, write, names } = throttled();
    write('teleport_confirm', { teleportId: 1 });
    clock.advance(1500);
    write('position', {});
    clock.advance(10);
    write('position_look', {});
    assert.deepEqual(names(), ['teleport_confirm', 'position', 'position_look']);
});

test('after the answer, movement is throttled again, measured from the answer', () => {
    const { clock, write, names } = throttled();
    write('teleport_confirm', { teleportId: 1 });
    write('position_look', {});
    clock.advance(10);
    write('position_look', {});
    assert.deepEqual(names(), ['teleport_confirm', 'position_look']);
    clock.advance(40);
    assert.deepEqual(names(), ['teleport_confirm', 'position_look', 'position_look']);
});

test('two teleports in a row are both answered at once', () => {
    const { clock, write, names } = throttled();
    write('position', {});
    write('teleport_confirm', { teleportId: 1 });
    write('position_look', {});
    clock.advance(5);
    write('teleport_confirm', { teleportId: 2 });
    write('position_look', {});
    write('teleport_confirm', { teleportId: 3 });
    write('teleport_confirm', { teleportId: 4 });
    write('position_look', {});
    assert.deepEqual(names(), ['position', 'teleport_confirm', 'position_look', 'teleport_confirm', 'position_look',
        'teleport_confirm', 'teleport_confirm', 'position_look']);
});

test('a teleport_confirm with no answer lets one position_look through and nothing else', () => {
    const { clock, write, names } = throttled();
    write('position', {});
    write('teleport_confirm', { teleportId: 1 });
    write('position', {});
    assert.deepEqual(names(), ['position', 'teleport_confirm'], 'a position waits its turn');
    clock.advance(50);
    write('look', {});
    assert.equal(names().length, 3, 'so does a look');
    clock.advance(50);
    clock.advance(10000);
    write('position', {});
    write('position_look', {}); // the next one, however late: the proxy takes it as the answer
    assert.deepEqual(names().slice(-2), ['position', 'position_look']);
    write('position_look', {});
    assert.equal(names().length, 6, 'the allowance is spent');
});

const ACTIONS = ['block_place', 'block_dig', 'use_item', 'use_entity', 'attack', 'window_click', 'chat_command',
    'chat_command_signed'];

test('an action never overtakes a held movement', () => {
    for (const action of ACTIONS) {
        for (const gap of [0, 1, 25, 49]) {
            const { clock, sent, write, names } = throttled();
            const click = {};
            write('position', { x: 1 });
            clock.advance(gap);
            write('position', { x: 2 });
            write(action, click);
            assert.deepEqual(names(), ['position', 'position', action], `${action} after ${gap} ms`);
            assert.deepEqual(sent[1][1], { x: 2 });
            assert.equal(sent[2][1], click);
            assert.equal(clock.timers.size, 0);
            clock.advance(200);
            assert.equal(sent.length, 3, 'the held packet is not sent twice');
        }
    }
});

test('an action takes the whole of what is held with it, a late timer or not', () => {
    const { clock, sent, write } = throttled();
    write('position', {});
    write('position', { x: 2 });
    write('look', { yaw: 90 });
    clock.stall(60);
    write('block_place', {});
    assert.deepEqual(sent.slice(1), [['position_look', { x: 2, yaw: 90 }], ['block_place', {}]]);
    assert.equal(clock.timers.size, 0);
});

test('an action with nothing held adds nothing, and the 50 ms count from a movement it let out', () => {
    const { clock, write, names } = throttled();
    write('block_dig', {});
    write('position', {});
    write('block_dig', {});
    assert.deepEqual(names(), ['block_dig', 'position', 'block_dig']);
    clock.advance(10);
    write('position', {});
    write('block_place', {}); // lets the movement out, 10 ms after the last
    write('position', {});
    clock.advance(49);
    assert.equal(names().length, 5);
    clock.advance(1);
    assert.equal(names().at(-1), 'position');
});

test('after a teleport an action does not bring back the movement from before it', () => {
    const { write, names } = throttled();
    write('position', {});
    write('position', {});
    write('teleport_confirm', { teleportId: 1 });
    write('block_place', {});
    assert.deepEqual(names(), ['position', 'teleport_confirm', 'block_place']);
});

test('what does not act from the bot\'s position leaves a movement held', () => {
    const { write, names } = throttled();
    const others = ['arm_animation', 'held_item_slot', 'set_creative_slot', 'player_input', 'entity_action',
        'steer_vehicle', 'close_window', 'tick_end', 'keep_alive', 'pong', 'chat_message', 'flying'];
    write('position', {});
    write('position', {});
    for (const name of others) write(name, {});
    assert.deepEqual(names(), ['position', ...others]);
});

test('other packets pass untouched and in order while movement is held', () => {
    const { clock, sent, write, names } = throttled();
    const chat = { message: 'hi' };
    write('position', {});
    write('position', {});
    write('chat_message', chat);
    write('flying', {});
    write('arm_animation', {});
    assert.deepEqual(names(), ['position', 'chat_message', 'flying', 'arm_animation']);
    assert.equal(sent[1][1], chat);
    clock.advance(50);
    assert.equal(names().at(-1), 'position');
});

// the order initBot composes them in: the throttle outside, the end-of-tick guard next to the client
const guarded = () => {
    const clock = fakeClock();
    const wire = [];
    const write = throttlePositionWrites(guardPositionWrites((name) => { wire.push(name); }, () => true), clock);
    return { clock, wire, write };
};

test('a held packet sent late gets a tick_end in front of it only when it needs one', () => {
    const needed = guarded();
    needed.write('position', {});
    needed.write('position', {});
    needed.clock.advance(50);
    assert.deepEqual(needed.wire, ['position', 'tick_end', 'position']);

    const done = guarded();
    done.write('position', {});
    done.write('position', {});
    done.write('tick_end', {}); // the physics tick's own, ahead of the held packet
    done.clock.advance(50);
    assert.deepEqual(done.wire, ['position', 'tick_end', 'position']);
});

test('a movement let out by an action gets its tick_end too', () => {
    const { wire, write } = guarded();
    write('position', {});
    write('position', {});
    write('block_place', {});
    assert.deepEqual(wire, ['position', 'tick_end', 'position', 'block_place']);
});

test('no two position packets reach the client without a tick_end between them', () => {
    const { clock, wire, write } = guarded();
    const names = ['position', 'position_look', 'look', 'tick_end', 'teleport_confirm', 'block_place'];
    let seed = 1;
    const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 2000; i++) {
        write(names[random(names.length)], {});
        clock.advance(random(40));
    }
    clock.advance(100);
    const moves = wire.filter((name) => ['position', 'position_look', 'tick_end'].includes(name));
    assert.ok(moves.length > 500);
    for (let i = 1; i < moves.length; i++) {
        assert.ok(moves[i] === 'tick_end' || moves[i - 1] === 'tick_end', `two in a row at ${i}`);
    }
});
