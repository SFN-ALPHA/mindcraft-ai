// fork: upstream's 50 ms throttle on movement packets, without losing the ones that matter.
//
// Upstream holds a movement packet that follows another within 50 ms, against kicks on Paper. Its own version kept
// the first one held and dropped every later one, the bot's answer to a teleport included. mineflayer answers with
// teleport_confirm and then position_look. Behind ViaProxy that position_look is what completes the teleport on a
// server from 26.3 on, and until it arrives the server ignores the bot's movement and its clicks on blocks,
// without a word and for as long as the bot happens to send none. So the answer is never held, and of the packets
// that are held, the newest wins.

const THROTTLE_MS = 50;
const MOVEMENT_PACKETS = new Set(['position', 'position_look', 'look']);

/**
 * Wraps a client's write so that movement packets go out no closer than 50 ms apart, except the answer to a teleport.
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
        if (!MOVEMENT_PACKETS.has(name)) return write(name, data);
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
