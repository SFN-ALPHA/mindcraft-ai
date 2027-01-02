// Places one block so that it ends up in exactly the wanted state, reads it back, and says what came of it. How each
// state is reached is in placement.js. Never throws: the caller gets a result and a sentence.

import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { parseEntry } from '../templates/template.js';
import * as mc from '../../utils/mcdata.js';
import { keptByZone } from '../base/guard.js';
import { describe, isReplaceable, isWanted, placementFor } from './placement.js';

const MAX_TRIES = 3;
export const REACH = 4.5;
const WALK_TIMEOUT = 20000;
const HALF_WIDTH = 0.3;
const HEIGHT = 1.8;
export const EYE = 1.62;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const at = (position) => `(${position.x}, ${position.y}, ${position.z})`;
const vec = ([x, y, z]) => new Vec3(x, y, z);

async function until(check, timeout) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        if (check()) return true;
        await sleep(50);
    }
    return check();
}

const stateAt = (bot, position) => {
    const block = bot.blockAt(position);
    return block && { name: block.name, properties: block.getProperties() };
};

const reader = (bot, position) => (dx, dy, dz) => {
    const block = bot.blockAt(position.offset(dx, dy, dz));
    if (!block || block.name.endsWith('air')) return null;
    return {
        name: block.name, properties: block.getProperties(), solid: block.boundingBox === 'block',
        full: block.shapes?.length === 1 && block.shapes[0].join() === '0,0,0,1,1,1',
    };
};

const countOf = (bot, item) => bot.inventory.items().filter(i => i.name === item).reduce((sum, i) => sum + i.count, 0);

// whether the bot, standing at feet, would be inside the cell
export const overlaps = (feet, cell) =>
    feet.x + HALF_WIDTH > cell.x && feet.x - HALF_WIDTH < cell.x + 1
    && feet.z + HALF_WIDTH > cell.z && feet.z - HALF_WIDTH < cell.z + 1
    && feet.y + HEIGHT > cell.y && feet.y < cell.y + 1;

const canPlaceFrom = (feet, point, cells) =>
    feet.offset(0, EYE, 0).distanceTo(point) <= REACH && !cells.some(cell => overlaps(feet, cell));

/** Spots to stand on within reach of point and outside the cells, best first. */
export function standSpots(bot, point, cells) {
    const free = (p) => {
        const block = bot.blockAt(p);
        return block?.boundingBox === 'empty' && block.name !== 'lava' && block.name !== 'water';
    };
    const base = point.floored();
    const spots = [];
    for (let dx = -3; dx <= 3; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
            for (let dy = -4; dy <= 2; dy++) {
                const spot = base.offset(dx, dy, dz);
                if (bot.blockAt(spot.offset(0, -1, 0))?.boundingBox !== 'block') continue;
                if (!free(spot) || !free(spot.offset(0, 1, 0))) continue;
                if (!canPlaceFrom(spot.offset(0.5, 0, 0.5), point, cells)) continue;
                // a step away from the cell first: arriving next to it can leave a shoulder inside
                const close = Math.max(Math.abs(dx), Math.abs(dz)) < 2;
                spots.push({ spot, score: (close ? 100 : 0) + bot.entity.position.distanceTo(spot) });
            }
        }
    }
    return spots.sort((a, b) => a.score - b.score).map(({ spot }) => spot);
}

// a walk that digs and builds nothing: getting to the spot must not change what is being built
export async function walk(bot, goal) {
    const movements = new pf.Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    bot.pathfinder.setMovements(movements);
    let timer;
    try {
        await Promise.race([
            bot.pathfinder.goto(goal),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('the walk took too long')), WALK_TIMEOUT); }),
        ]);
        return true;
    } catch {
        bot.pathfinder.setGoal(null);
        return false;
    } finally {
        clearTimeout(timer);
    }
}

// stay: from where the bot stands or not at all, since a walk would take it off a scaffold
export async function getWithinReach(bot, point, cells, { stay = false } = {}) {
    if (canPlaceFrom(bot.entity.position, point, cells)) return true;
    if (stay) return false;
    for (const spot of standSpots(bot, point, cells).slice(0, 3)) {
        if (bot.interrupt_code) break;
        await walk(bot, new pf.goals.GoalBlock(spot.x, spot.y, spot.z));
        await until(() => bot.entity.onGround, 2000);
        if (canPlaceFrom(bot.entity.position, point, cells)) return true;
    }
    return false;
}

// one click, as the way says. Throws what the block guard throws
async function clickOnce(bot, cell, way, item) {
    const reference = bot.blockAt(cell.plus(vec(way.ref)));
    const cursor = vec(way.cursor);
    await bot.equip(bot.inventory.items().find(i => i.name === item), 'hand');
    if (way.sneak) bot.setControlState('sneak', true);
    try {
        const towards = reference.position.plus(cursor).minus(bot.entity.position.offset(0, EYE, 0));
        const yaw = way.yaw ?? Math.atan2(-towards.x, -towards.z);
        const pitch = way.pitch ?? Math.atan2(towards.y, Math.hypot(towards.x, towards.z));
        await bot.look(yaw, pitch, true);
        // the placement carries no look of its own: the server takes the one of the last movement packet
        await bot.waitForTicks(3);
        const before = bot.blockAt(cell).stateId;
        await bot._genericPlace(reference, vec(way.face), { delta: cursor, forceLook: 'ignore', swingArm: 'right' });
        await until(() => bot.blockAt(cell).stateId !== before, 2000);
        await sleep(200);
    } finally {
        if (way.sneak) bot.setControlState('sneak', false);
    }
}

/**
 * Digs a block, and in survival waits for what it drops.
 * @returns {Promise<string|null>} why it was left or lost, or null.
 */
async function takeBack(bot, cell, item, wanted_count, stay) {
    const block = bot.blockAt(cell);
    if (!await getWithinReach(bot, cell.offset(0.5, 0.5, 0.5), [], { stay })) return 'I could not get close enough to dig it';
    const survival = bot.game.gameMode !== 'creative';
    if (survival) {
        await bot.tool?.equipForBlock(block);
        if (!block.canHarvest(bot.heldItem?.type ?? null)) return `I have no tool that gets ${block.name} back`;
    }
    await bot.dig(block, true);
    if (!await until(() => isReplaceable(bot.blockAt(cell).name), 2000)) return `the ${block.name} would not break`;
    if (!survival || !item) return null;
    const back = () => countOf(bot, item) >= wanted_count;
    if (await until(back, 1500)) return null;
    const drop = Object.values(bot.entities).find(e => e.name === 'item' && e.position.distanceTo(cell) < 4);
    if (drop && !stay) await walk(bot, new pf.goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0));
    return await until(back, 2000) ? null : `I did not get the ${item} back`;
}

async function setByCommand(bot, cell, plan) {
    const { name, properties } = plan.wanted;
    const set = (position, extra) => {
        const state = Object.entries({ ...properties, ...extra }).map(([k, v]) => `${k}=${v}`).join(',');
        bot.chat(`/setblock ${position.x} ${position.y} ${position.z} ${name}${state ? `[${state}]` : ''}`);
    };
    if (name.endsWith('_bed')) {
        const facing = properties.facing ?? 'north';
        const [dx, dz] = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] }[facing];
        set(cell, { facing, part: 'foot' });
        set(cell.offset(dx, 0, dz), { facing, part: 'head' });
    } else if (plan.fills.length > 1) {
        set(cell, { half: 'lower' });
        set(cell.offset(0, 1, 0), { half: 'upper' });
    } else {
        set(cell, {});
    }
    await until(() => isWanted(plan.wanted, stateAt(bot, cell)), 2000);
}

async function place(bot, position, entry, { replace, stay }, report) {
    const parsed = parseEntry(entry);
    if (!bot.blockAt(position)) {
        await walk(bot, new pf.goals.GoalNear(position.x, position.y, position.z, 3));
        if (!bot.blockAt(position)) return report(false, 'that place is not loaded, and I could not walk to it');
    }

    let plan = placementFor(parsed ?? entry, reader(bot, position), { replacing: true });
    let joins = false; // a single slab stands there, and only its second is needed
    // a plan with the cells taken as dug out answers what the block is; its occupants are looked at next
    if (parsed && plan.ok) {
        const cell = position.plus(vec(plan.offset));
        const found = stateAt(bot, cell);
        if (isWanted(plan.wanted, found)) return report(true, 'already there', found);
        joins = plan.merge && found.name === plan.wanted.name && found.properties.type !== 'double';
        const taken = plan.fills.map(f => cell.plus(vec(f))).filter(p => !isReplaceable(bot.blockAt(p)?.name));
        if (taken.length > 0 && !joins) {
            const holds = bot.blockAt(taken[0]);
            if (!replace) {
                return report(false, `${describe(holds.name, holds.getProperties())} is there; say replace to dig it out first`);
            }
        } else {
            plan = placementFor(parsed, reader(bot, position));
        }
    }
    // with replace, the refusals that do not depend on the occupant have been made before anything is dug
    if (!plan.ok) return report(false, plan.reason);

    const cell = position.plus(vec(plan.offset));
    const cells = plan.fills.map(f => cell.plus(vec(f)));
    const { wanted, item } = plan;

    if (bot.modes?.isOn('cheat')) {
        // /setblock goes past the block guard, so the zones are asked here
        if (cells.some(p => keptByZone(bot, p))) return report(false, 'Refused: it is inside a protected zone');
        await setByCommand(bot, cell, plan);
        const found = stateAt(bot, cell);
        return isWanted(wanted, found) ? report(true, null, found) : report(false, `/setblock left ${describe(found.name, found.properties)}`);
    }

    const survival = bot.game.gameMode !== 'creative';
    const { count } = plan;
    if (countOf(bot, item) < count) {
        if (survival) return report(false, count > 1 ? `it takes ${count} ${item} and I have ${countOf(bot, item)}` : `I have no ${item}`);
        await bot.creative.setInventorySlot(36, mc.makeItem(item, count));
    }

    // dig out what is there, when asked to; a slab that only has to be doubled stays
    if (replace && !joins) {
        for (const taken of cells) {
            if (isReplaceable(bot.blockAt(taken).name)) continue;
            const left = await takeBack(bot, taken, null, 0, stay);
            // the other half of a door goes with its first
            if (left && !isReplaceable(bot.blockAt(taken).name)) return report(false, `it is in the way: ${left}`);
        }
    }

    let tries = 0;
    let lost = 0; // items that wrong tries cost
    let last = 'nothing appeared';
    while (tries < MAX_TRIES) {
        if (bot.interrupt_code) return report(false, 'I was stopped', null, tries);
        plan = placementFor(parsed, reader(bot, position));
        if (!plan.ok) return report(false, plan.reason, null, tries);
        const way = plan.ways[tries % plan.ways.length];
        const point = cell.plus(vec(way.ref)).plus(vec(way.cursor));
        if (!await getWithinReach(bot, point, cells, { stay })) return report(false, 'I can not get to a spot within reach of it', null, tries);

        const before = countOf(bot, item);
        const was = bot.blockAt(cell).stateId;
        await clickOnce(bot, cell, way, item);
        tries++;
        const found = stateAt(bot, cell);
        if (isWanted(wanted, found)) {
            const result = report(true, null, found, tries);
            if (lost > 0) result.sentence += ` A wrong try cost ${lost} ${item}, which did not come back.`;
            return result;
        }
        if (bot.blockAt(cell).stateId === was) {
            last = 'the server did not put anything there';
            continue;
        }
        if (isReplaceable(found.name)) continue;
        // the first slab of two is a step, not a wrong result
        if (plan.merge && way.side !== 'here' && found.name === wanted.name && found.properties.type !== 'double') {
            tries--;
            continue;
        }
        last = `it came out as ${describe(found.name, found.properties)}`;
        const left = await takeBack(bot, cell, item, before, stay).catch(err => err.message.replace(/\.$/, ''));
        if (!left) continue;
        const gone = isReplaceable(bot.blockAt(cell).name);
        // a campfire or an ender chest drops something else: with another one in hand there is still a next try
        if (gone && countOf(bot, item) >= 1) {
            lost++;
            continue;
        }
        return report(false, `${last}, and ${left}`, gone ? null : found, tries);
    }
    return report(false, `${last} after ${tries} tries`, null, tries);
}

/**
 * Places one block in exactly the wanted state.
 * @param {import('mineflayer').Bot} bot
 * @param {{x: number, y: number, z: number}} position - the cell. For a door or bed, either of its two.
 * @param {string} entry - the block with its state, like 'oak_stairs[facing=east,half=bottom]'.
 * @param {object} [options]
 * @param {boolean} [options.replace] - dig out another block that stands there.
 * @param {boolean} [options.stay] - place from where the bot stands, without walking.
 * @returns {Promise<{ok: boolean, placed: string|null, tries: number, reason: string|null, sentence: string}>}
 * placed is the block as it stands in the cell afterwards, when the call put it there or found it wanted.
 */
export async function placeExact(bot, position, entry, { replace = false, stay = false } = {}) {
    const cell = new Vec3(Math.floor(position.x), Math.floor(position.y), Math.floor(position.z));
    const report = (ok, reason, found = null, tries = 0) => {
        const placed = found ? describe(found.name, found.properties) : null;
        let sentence = `Could not place ${entry} at ${at(cell)}: ${reason}.`;
        if (ok) sentence = reason ? `${placed} is already there at ${at(cell)}.` : `Placed ${placed} at ${at(cell)}.`;
        return { ok, placed, tries, reason, sentence };
    };
    try {
        return await place(bot, cell, entry, { replace, stay }, report);
    } catch (err) {
        // the guard's refusal arrives here, as does anything mineflayer throws
        if (!err.message.startsWith('Refused:')) console.warn(`Could not place ${entry}:`, err);
        return report(false, err.message.replace(/\.$/, ''));
    }
}
