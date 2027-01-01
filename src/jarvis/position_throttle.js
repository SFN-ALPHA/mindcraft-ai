// fork: upstream's 50 ms throttle on movement packets, without losing the ones that matter.
//
// Upstream holds a movement packet that follows another within 50 ms, against kicks on Paper. Its own version kept
// the first one held and dropped every later one, the bot's answer to a teleport included. mineflayer answers with
// teleport_confirm and then position_look. Behind ViaProxy that position_look is what completes the teleport on a
// server from 26.3 on, and until it arrives the server ignores the bot's movement and its clicks on blocks,
// without a word and for as long as the bot happens to send none. So the answer is never held, and of the packets
// that are held, the newest wins.
//
// A click is not throttled, so it also used to reach the server ahead of a held movement, and was judged from where
// the bot had been: a block placed into the cell it had just left was refused ("the block is still air"). A real
// client never reorders the two, so what is held goes out first.

const THROTTLE_MS = 50;
const MOVEMENT_PACKETS = new Set(['position', 'position_look', 'look']);

// What the server judges by where it has the bot, or where it has it looking: placing, digging, using an item or an
// entity, hitting, clicking in a window (a container has to be in reach, and a tossed item leaves from the bot) and
// commands, which may say "~". Left out, so that the throttle still holds: arm_animation (only shows a swing, and
// goes out every few ticks while digging), held_item_slot, set_creative_slot, player_input and entity_action (the
// bot's own hand and stance), steer_vehicle (no movement is sent while mounted), the packets for a screen that is
// already open (the click that opened it let the movement out), and the protocol's housekeeping, tick_end included.
const ACTION_PACKETS = new Set(['block_place', 'block_dig', 'use_item', 'use_entity', 'attack', 'window_click',
    'chat_command', 'chat_command_signed']);

/**
 * Wraps a client's write so that movement packets go out no closer than 50 ms apart, except the answer to a teleport
 * and a movement that an action would otherwise overtake.
 * @param {function} write - the client's write(name, params).
 * @param {object} [clock] - now, setTimer and clearTimer, replaced in tests.
 * @returns {function} the write to use in its place.
 */
export function throttlePositionWrites(write, { now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    let last_sent = -Infinity;
    let held = null; // { name, data, timer }: the movement waiting for its turn
    // a teleport_confirm has gone out and no position_look since. No time limit: the proxy takes the next
    // position_look as the answer however late it comes, and mineflayer itself waits 1.5 s after a respawn
    let unanswered = false;

    const drop = () => {
        if (held) clearTimer(held.timer);
        held = null;
    };
    const send = (name, data) => {
        drop();
        last_sent = now();
        if (name === 'position_look') unanswered = false;
        return write(name, data);
    };

    return (name, data) => {
        if (name === 'teleport_confirm') {
            drop(); // it says where the bot was before the teleport
            unanswered = true;
        }
        if (!MOVEMENT_PACKETS.has(name)) {
            if (held && ACTION_PACKETS.has(name)) send(held.name, held.data);
            return write(name, data);
        }
        if (held) {
            // newer fields win. A position and a look make a position_look, so that neither is lost
            if (held.name !== name) name = 'position_look';
            data = { ...held.data, ...data };
        }
        const wait = last_sent + THROTTLE_MS - now();
        if (wait <= 0 || (unanswered && name === 'position_look')) return send(name, data);
        if (!held) held = { timer: setTimer(() => send(held.name, held.data), wait) };
        held.name = name;
        held.data = { ...data }; // a copy: mineflayer passes one object every time and changes it afterwards
    };
}
