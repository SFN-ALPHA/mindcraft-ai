// The walls of the emergency shelter (digIn in skills.js) go on the record of temporary blocks that scaffolding keeps,
// as kind 'shelter', and come down when the danger is over: by the fight that put them up, or later by a mode, when
// the bot has nothing to do. The record is on disk, so this also holds after a restart. Scaffold blocks are part of a
// job the model is told about, and are left to it. Nothing here throws.

import * as mc from '../../utils/mcdata.js';
import { readRecord, takeDown, writeRecord } from './scaffold.js';

const CLEAR = 24; // no enemy this near before a shelter is taken down
const NEAR = 12; // one that comes this near stops the taking down
const RANGE = 48; // how far off a leftover shelter is gone to
const CHECK_MS = 2000;
const RETRY_MS = 10 * 60 * 1000; // for a block that could not be taken down

// whose record a bot writes: the agent's name, as the build commands do
const names = new WeakMap();
const watched = new WeakSet();

const nameOf = (bot) => names.get(bot) ?? bot.username;
const keyOf = (p) => `${p.x},${p.y},${p.z}`;
const idOf = (record) => `${record.dimension}:${keyOf(record)}`;

const enemyWithin = (bot, distance) => Object.values(bot.entities ?? {})
    .some(e => e !== bot.entity && mc.isHostile(e) && e.position.distanceTo(bot.entity.position) < distance);

// a wall the bot digs out itself, to open a window or to get out, is gone
function watchDigs(bot) {
    if (watched.has(bot) || !bot.on) return;
    watched.add(bot);
    bot.on('diggingCompleted', (block) => {
        try {
            const name = nameOf(bot);
            const id = idOf({ ...block.position, dimension: bot.game.dimension });
            const record = readRecord(name);
            const left = record.filter(one => one.kind !== 'shelter' || idOf(one) !== id);
            if (left.length < record.length) writeRecord(name, left);
        } catch (err) {
            console.warn('Could not strike a dug wall off the record:', err);
        }
    });
}

/**
 * Keeps the record of the walls one call puts up: one write for the planned cells before the first is placed, and one
 * afterwards only if not all of them were, as this runs in a fight. A wall still goes up when the record can't be written.
 * @returns {{plan: (cells, items) => void, using: (cell, block: string) => void, settle: () => void}}
 * plan takes the cells about to be filled and the items they are filled from, in order of use; using says what goes
 * into a cell now; settle strikes off what did not get placed.
 */
export function shelterRecord(bot) {
    const planned = new Map(); // by idOf: { record, cell, used }
    const safely = (write) => {
        try {
            write(nameOf(bot));
        } catch (err) {
            console.warn('Could not record the shelter:', err);
        }
    };
    return {
        plan(cells, items) {
            safely((name) => {
                watchDigs(bot);
                const stock = items.flatMap(item => Array(Math.min(item.count, cells.length)).fill(item.name));
                const added = [];
                for (const cell of cells) {
                    const record = { x: cell.x, y: cell.y, z: cell.z, block: null, dimension: bot.game.dimension, kind: 'shelter' };
                    if (planned.has(idOf(record))) continue;
                    record.block = stock[added.length] ?? stock.at(-1);
                    if (!record.block) break;
                    planned.set(idOf(record), { record, cell, used: null });
                    added.push(record);
                }
                if (added.length === 0) return;
                const ids = new Set(added.map(idOf));
                writeRecord(name, [...readRecord(name).filter(one => !ids.has(idOf(one))), ...added]);
            });
        },
        using(cell, block) {
            const id = idOf({ x: cell.x, y: cell.y, z: cell.z, dimension: bot.game.dimension });
            // not planned when there was nothing to plan it with yet, like the dirt of a hole still being picked up
            if (!planned.has(id)) this.plan([cell], [{ name: block, count: 1 }]);
            const entry = planned.get(id);
            if (entry) entry.used = block;
        },
        settle() {
            safely((name) => {
                const dropped = new Set(), renamed = new Map();
                for (const [id, { record, cell, used }] of planned) {
                    const found = bot.blockAt(cell);
                    if (used && (!found || found.name === used)) {
                        if (used !== record.block) renamed.set(id, used);
                    }
                    else dropped.add(id);
                }
                if (dropped.size === 0 && renamed.size === 0) return;
                writeRecord(name, readRecord(name)
                    .filter(one => one.kind !== 'shelter' || !dropped.has(idOf(one)))
                    .map(one => renamed.has(idOf(one)) ? { ...one, block: renamed.get(idOf(one)) } : one));
            });
        },
    };
}

// the shelter walls on record that the bot is near enough to see to
function leftovers(bot) {
    try {
        const me = bot.entity.position;
        return readRecord(nameOf(bot)).filter(one => one.kind === 'shelter' && one.dimension === bot.game.dimension
            && Math.hypot(one.x + 0.5 - me.x, one.y - me.y, one.z + 0.5 - me.z) <= RANGE);
    } catch (err) {
        console.warn('Could not read the shelter record:', err);
        return [];
    }
}

// asked before each block: why to leave the rest for later, once there is a reason
function dangerWatch(bot) {
    let health = bot.health;
    let why = null;
    return () => {
        if (!why && bot.health < health) why = 'I was hurt';
        if (!why && enemyWithin(bot, NEAR)) why = 'an enemy is near';
        health = bot.health;
        return why;
    };
}

// one short line for what came down, or null
function told({ removed, standing }) {
    if (removed.length === 0) return null;
    const middle = (axis) => Math.round(removed.reduce((sum, one) => sum + one[axis], 0) / removed.length);
    const where = `(${middle('x')}, ${Math.min(...removed.map(one => one.y))}, ${middle('z')})`;
    if (standing.length === 0) return `Took down the shelter I had put up at ${where}.`;
    return `Took down part of the shelter I had put up at ${where}, ${standing.length} of its blocks still stand.`;
}

function clearAway(bot, walls, stop = dangerWatch(bot)) {
    bot.modes?.pause('unstuck');
    return takeDown(bot, { name: nameOf(bot), only: walls, stop });
}

/** At the end of a fight: takes the shelter down if no enemy is about, and says so in the bot's output. */
export async function takeShelterDown(bot) {
    if (bot.interrupt_code) return;
    const walls = leftovers(bot);
    if (walls.length === 0 || enemyWithin(bot, CLEAR)) return;
    const line = told(await clearAway(bot, walls));
    if (line) bot.output += `${line}\n`;
}

/**
 * The mode that sees to the shelters that were left standing. With nothing in interrupts it is only asked while no
 * action runs.
 * @param {object} modes - execute and say, from modes.js.
 */
export function shelterTidying({ execute, say }) {
    let looked = 0;
    const put_off = new Map(); // by idOf: until when a wall that would not come down is left alone
    return {
        name: 'shelter_tidying',
        description: 'When idle and no enemy is near, take down the shelter you walled yourself in with.',
        interrupts: [],
        on: true,
        active: false,
        update: function (agent) {
            const bot = agent.bot;
            const now = Date.now();
            if (now - looked < CHECK_MS) return;
            looked = now;
            if (agent.access?.work?.guestErrand()) return;
            const walls = leftovers(bot).filter(one => !(put_off.get(idOf(one)) > now));
            if (walls.length === 0 || enemyWithin(bot, CLEAR)) return;
            execute(this, agent, async () => {
                const danger = dangerWatch(bot);
                const result = await clearAway(bot, walls, danger);
                // what was left for an interrupt or an enemy is tried again as soon as that has passed
                if (!bot.interrupt_code && !danger())
                {
                    // with nothing listed as standing, the taking down failed as a whole
                    const stuck = result.ok ? [] : result.standing.length ? result.standing : walls;
                    for (const one of stuck) put_off.set(idOf(one), Date.now() + RETRY_MS);
                }
                const line = told(result);
                if (line) say(agent, line);
            });
        }
    };
}

/** Binds an agent's bot to its record, and tells the model once of scaffold blocks that still stand from before. */
export function tendShelters(agent) {
    names.set(agent.bot, agent.name);
    watchDigs(agent.bot);
    try {
        const standing = readRecord(agent.name).filter(one => one.kind === 'scaffold');
        if (standing.length === 0) return;
        const [{ x, y, z }] = standing;
        const note = `${standing.length} scaffold block${standing.length === 1 ? '' : 's'} you put up before still stand by the record, ` +
            `the first at (${x}, ${y}, ${z}). removeScaffold takes them down.`;
        // not waited for: a full history is summed up by the model first, and the login does not wait for that
        Promise.resolve(agent.history?.add('system', note)).catch(err => console.warn('Could not note the scaffold:', err));
    } catch (err) {
        console.warn('Could not read the scaffold record:', err);
    }
}
