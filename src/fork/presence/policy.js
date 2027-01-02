// Whether the bot should be in the game: it is there while an owner is on the server. No timers or I/O here:
// watch.js asks the server who is online, and gate.js starts and stops the agent.

import { nameKey } from '../access/store.js';

export const DEFAULTS = Object.freeze({ enabled: false, leave_after_seconds: 180, check_seconds: 15 });

const NOBODY = '00000000-0000-0000-0000-000000000000';

/** The profile's presence block, with its defaults, and a sentence for each value that could not be used. */
export function presenceConfig(block) {
    const config = { ...DEFAULTS };
    const problems = [];
    if (block === undefined || block === null) return { config, problems };
    if (typeof block !== 'object' || Array.isArray(block))
        return { config, problems: ['presence must be an object, so it is off.'] };
    if (typeof block.enabled === 'boolean') config.enabled = block.enabled;
    else if (block.enabled !== undefined) problems.push('presence.enabled must be true or false, so it is off.');
    for (const [key, least] of [['leave_after_seconds', 0], ['check_seconds', 1]]) {
        const value = block[key];
        if (value === undefined) continue;
        if (Number.isFinite(value) && value >= least) config[key] = value;
        else problems.push(`presence.${key} must be a number of at least ${least}, so it is ${DEFAULTS[key]}.`);
    }
    return { config, problems };
}

// a player who has server listings switched off is counted but not named, and could be an owner
const unnamed = player => typeof player?.name !== 'string' || !player.name || player.id === NOBODY
    || player.name === 'Anonymous Player';

/**
 * What an answer to a status ping says of the owners: 'present', 'absent' or 'unknown'. Absent is only said when the
 * answer names everyone online, since servers cap the list at about a dozen names.
 * @param {object|null} status - the ping's answer, or null if there was none.
 */
export function observe(status, { owners, bot_name }) {
    const players = status?.players;
    if (!players) return 'unknown';
    if (players.online === 0) return 'absent';
    const sample = Array.isArray(players.sample) ? players.sample : [];
    const wanted = new Set(owners.map(nameKey));
    wanted.delete(nameKey(bot_name));
    if (sample.some(player => !unnamed(player) && wanted.has(nameKey(player.name)))) return 'present';
    const everyone = Number.isInteger(players.online) && sample.length >= players.online && !sample.some(unnamed);
    return everyone ? 'absent' : 'unknown';
}

/**
 * @typedef {object} State
 * @property {boolean} up - the agent should be running.
 * @property {'presence'|'hand'|null} stopped_by - who sent it away, while it is not up.
 * @property {boolean|null} owner - whether an owner was there, by the latest observation that could tell.
 * @property {number} absent_ms - how long the owners have been seen to be away.
 * @property {number|null} absent_at - when the latest observation was made, if it was 'absent'.
 */
export const initialState = (stopped_by = 'presence') =>
    ({ up: false, stopped_by, owner: null, absent_ms: 0, absent_at: null });

/**
 * One observation made at now: the action to take, 'start', 'stop' or null, and the new state.
 * Only time between two 'absent' observations with nothing unknown between them counts as time away.
 */
export function decide(state, observation, now, leave_after_ms) {
    if (observation === 'unknown') return { action: null, state: { ...state, absent_at: null } };
    if (observation === 'present') {
        // what was stopped by hand waits for an owner to arrive: one who was there all along changes nothing
        const start = !state.up && (state.stopped_by !== 'hand' || state.owner === false);
        return {
            action: start ? 'start' : null,
            state: { up: state.up || start, stopped_by: start ? null : state.stopped_by, owner: true, absent_ms: 0, absent_at: null },
        };
    }
    const absent_ms = state.absent_ms + (state.absent_at === null ? 0 : now - state.absent_at);
    const stop = state.up && absent_ms >= leave_after_ms;
    return {
        action: stop ? 'stop' : null,
        state: { up: state.up && !stop, stopped_by: stop ? 'presence' : state.stopped_by, owner: false, absent_ms, absent_at: now },
    };
}

/** The time away counts from now: the agent was restarted by hand. */
export const graced = state => ({ ...state, absent_ms: 0, absent_at: null });

/** Started by hand: it stays for the grace time even with no owner there. */
export const startedByHand = state => ({ ...graced(state), up: true, stopped_by: null });

export const stoppedByHand = state => ({ ...state, up: false, stopped_by: 'hand' });
