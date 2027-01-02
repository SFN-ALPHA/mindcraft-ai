// The chest room as the game has it, in the shapes the storage registry takes: which containers stand in a box and
// what labels them, what is in one, and moving things in and out of it. Nothing here digs or places a block: the walk
// to a chest does neither, and opening one is neither.
// No function throws: they answer with what they found, or { ok: false, error } with a sentence.

import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { goToPosition, openChest } from '../../agent/library/skills.js';
import { freeHands, takeHands } from '../hands.js';
import { isChestLike, joins, pairs } from './containers.js';
import { closeChest, closeStray, contents, moveStacks, takeOff } from './stacks.js';

const SIDES = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0] };
const UP = [0, 1, 0];
// so that a slip in the coordinates can't freeze the bot reading half a world
const MAX_BOX = 100_000;
// how near a container without a sign must be, for an item frame on it to be sure to have been sent to the bot
const FRAME_SIGHT = 32;
// the side of the pieces a large area is read in: small enough that a few steps bring one wholly within sight
const TILE = 16;
// frames and what is in them arrive a moment after the bot does
const SETTLE_TICKS = 15;
const REACH = 4;
const STALL_MS = 15_000;

const dimensionOf = (bot) => String(bot.game.dimension).replace(/^minecraft:/, '');
const plus = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const same = (a, b) => a.every((n, i) => n === b[i]);
const isContainer = (block) => !!block && isChestLike(block.name);

// ---- what stands where: plain data in, so that it can be tested without a game ----

/** Where the other half of a double chest is from a block { name, properties }, as [x, y, z], or null if single. */
export function halfOffset({ name, properties = {} }) {
    if (!pairs(name) || (properties.type !== 'left' && properties.type !== 'right')) return null;
    // the other half is to the right of a left half, as seen from the front, and the other way round
    const clockwise = { north: [1, 0, 0], east: [0, 0, 1], south: [-1, 0, 0], west: [0, 0, -1] }[properties.facing];
    if (!clockwise) return null;
    return properties.type === 'left' ? clockwise : clockwise.map(n => n === 0 ? 0 : -n);
}

const otherHalves = (a, b) => joins(a.name, b.name) && a.properties?.facing === b.properties?.facing
    && ['left', 'right'].includes(b.properties?.type) && a.properties?.type !== b.properties.type;

// a text component as a sign holds it: a string, or a compound with "text" and "extra"; a list that mixes the two
// comes with its strings wrapped as { "": string }
function plainText(component) {
    if (typeof component === 'string') return component;
    if (Array.isArray(component)) return component.map(plainText).join('');
    if (!component || typeof component !== 'object') return '';
    return plainText(component.text ?? component[''] ?? '') + plainText(component.extra ?? []);
}

/** The front and back of a sign, from its block entity as simplified NBT: ['line\nline', '...']. */
export function signSides(entity) {
    return ['front_text', 'back_text'].map(side => (entity?.[side]?.messages ?? []).map(plainText).join('\n'));
}

/** The first line of a sign that says something, front before back, or null. */
export function labelLine(sides = []) {
    for (const side of sides) {
        const line = String(side ?? '').split('\n').map(text => text.trim()).find(Boolean);
        if (line) return line;
    }
    return null;
}

// the signs that could label a container, in groups from the one that counts most
function signsFor(read, cells, facing) {
    const wallSigns = (cell) => Object.entries(SIDES).flatMap(([side, offset]) => {
        const block = read(...plus(cell, offset));
        const attached = block && /_wall_sign$/.test(block.name) && !block.name.endsWith('_wall_hanging_sign')
            && block.properties?.facing === side;
        return attached ? [{ block, front: side === facing }] : [];
    });
    const onIt = cells.flatMap(wallSigns).sort((a, b) => b.front - a.front).map(sign => sign.block);
    const above = cells.map(cell => read(...plus(cell, UP)))
        .filter(block => /_sign$/.test(block.name) && !/_wall_(hanging_)?sign$/.test(block.name));
    // a wall sign on the block above, unless that block is a container: then the sign is its own
    const onBlockAbove = cells.map(cell => plus(cell, UP))
        .filter(cell => !/(^|_)air$|_sign$/.test(read(...cell).name) && !isContainer(read(...cell)))
        .flatMap(wallSigns).map(sign => sign.block);
    return [...onIt, ...above, ...onBlockAbove];
}

// The frame that labels a container, or undefined. One with nothing in it is still said, since its item may only not
// have arrived. frames: [{ cell, support, item }], the cell the frame is in and the block it hangs on
function frameFor(read, frames, cells, facing) {
    // one directly above that hangs on another container is that one's, as in chests that step up like stairs
    const held = frames.filter(frame => cells.some(cell => same(frame.support, cell)
        || (same(frame.cell, plus(cell, UP)) && !isContainer(read(...frame.support)))));
    const front = (frame) => SIDES[facing] && cells.some(cell => same(frame.cell, plus(cell, SIDES[facing]))) ? 1 : 0;
    return held.sort((a, b) => !!b.item - !!a.item || front(b) - front(a))[0];
}

/**
 * Every container with a block in a box, a double chest once and whole.
 * @param read (x, y, z) => { name, properties, text: [front, back] of a sign } or null where it is not loaded
 * @param box [[x, y, z], [x, y, z]], inclusive, in any order
 * @param options dimension, for the entries; frames: the item frames about; framesSeen: whether a frame at a cell
 *   would be known of
 * @returns { containers: [{ positions, dimension, kind, label, source }], complete }, complete if all of the box was
 *   loaded. `source` is 'sign', or 'frame' when the label is the name of the item in a frame (null if the frame has
 *   none to be seen), or null with no sign or frame.
 *   A container whose other half or labels were not loaded is left out, so that its label is not taken for gone
 */
export function collectContainers(read, box, { dimension, frames = [], framesSeen = () => true } = {}) {
    const low = [0, 1, 2].map(i => Math.min(box[0][i], box[1][i]));
    const high = [0, 1, 2].map(i => Math.max(box[0][i], box[1][i]));
    const containers = [];
    const taken = new Set();
    let complete = true;
    for (let y = low[1]; y <= high[1]; y++) for (let x = low[0]; x <= high[0]; x++) for (let z = low[2]; z <= high[2]; z++) {
        const block = read(x, y, z);
        if (!block) {
            complete = false;
            continue;
        }
        if (!isContainer(block) || taken.has(`${x} ${y} ${z}`)) continue;
        const cells = [[x, y, z]];
        const offset = halfOffset(block);
        if (offset) {
            const cell = plus(cells[0], offset);
            const half = read(...cell);
            if (!half) {
                complete = false;
                continue;
            }
            if (otherHalves(block, half)) cells.push(cell);
        }
        for (const cell of cells) taken.add(cell.join(' '));
        // everything a label of it could be in has to be loaded
        const around = cells.flatMap(cell => {
            const over = plus(cell, UP);
            return [...Object.values(SIDES).flatMap(side => [plus(cell, side), plus(over, side)]), over];
        });
        if (around.some(cell => !read(...cell))) {
            complete = false;
            continue;
        }
        const facing = block.properties?.facing;
        let label = signsFor(read, cells, facing).map(sign => labelLine(sign.text)).find(Boolean) ?? null;
        let source = label && 'sign';
        if (!label) {
            if (!cells.every(framesSeen)) {
                complete = false;
                continue;
            }
            const frame = frameFor(read, frames, cells, facing);
            label = frame?.item ?? null;
            source = frame ? 'frame' : null;
        }
        // the registry reads a framed item against what is in the chest, so it has to be told which is which
        containers.push({ positions: cells, dimension, kind: block.name, label, source });
    }
    return { containers, complete };
}

// ---- an area too large to be read from one spot ----

const ends = (box, i) => [Math.min(box[0][i], box[1][i]), Math.max(box[0][i], box[1][i])];
const volumeOf = (box) => [0, 1, 2].reduce((size, i) => size * (Math.abs(box[0][i] - box[1][i]) + 1), 1);

// [low, high] cut into even spans of at most TILE
function spans([low, high]) {
    const length = high - low + 1;
    const count = Math.ceil(length / TILE);
    return Array.from({ length: count }, (_, i) =>
        [low + Math.round(i * length / count), low + Math.round((i + 1) * length / count) - 1]);
}

// from the end nearer to where the bot is
const fromNearer = (list, at) =>
    Math.abs(at - list[0][0]) <= Math.abs(at - list.at(-1)[1]) ? list : [...list].reverse();

/**
 * A box cut into pieces to be read one by one, in the order of one pass over it: along the longer side, to and fro
 * across the shorter one.
 * @returns [{ box, point: [x, z], near }]: standing within `near` of the point, all of the piece is within sight
 */
export function scanTiles(box, [x, z]) {
    const along_x = ends(box, 0)[1] - ends(box, 0)[0] >= ends(box, 2)[1] - ends(box, 2)[0];
    const major = fromNearer(spans(ends(box, along_x ? 0 : 2)), along_x ? x : z);
    const minor = fromNearer(spans(ends(box, along_x ? 2 : 0)), along_x ? z : x);
    const [bottom, top] = ends(box, 1);
    return major.flatMap((long, i) => (i % 2 === 0 ? minor : [...minor].reverse()).map(short => {
        const [xs, zs] = along_x ? [long, short] : [short, long];
        const half = Math.hypot(xs[1] - xs[0], zs[1] - zs[0]) / 2;
        return { box: [[xs[0], bottom, zs[0]], [xs[1], top, zs[1]]],
            point: [Math.round((xs[0] + xs[1]) / 2), Math.round((zs[0] + zs[1]) / 2)],
            near: Math.floor(FRAME_SIGHT - half - 3) };
    }));
}

/** Whether all of a box is near enough to [x, z] to be sure of the item frames in it. */
export function inSight(box, [x, z]) {
    // a block to spare, for the other half of a double chest that sticks out
    return ends(box, 0).every(a => ends(box, 2).every(b => Math.hypot(a - x, b - z) <= FRAME_SIGHT - 1));
}

/** One entry per container of several readings, a label that was read winning over none, in the order of a reading. */
export function mergeContainers(containers) {
    const taken = new Map();
    const found = new Set();
    for (const one of containers) {
        const cells = one.positions.map(cell => cell.join(' '));
        const before = cells.map(cell => taken.get(cell)).find(Boolean);
        if (before && (before.label || !one.label)) continue;
        if (before) found.delete(before);
        found.add(one);
        for (const cell of cells) taken.set(cell, one);
    }
    const order = ({ positions: [[x, y, z]] }) => [y, x, z];
    return [...found].sort((a, b) => order(a).reduce((sum, n, i) => sum || n - order(b)[i], 0));
}

/**
 * Reads the pieces of scanTiles, walking to those that are out of sight. Each is walked to once at most.
 * @param options position: () => [x, z]; read: (box) => { containers, complete }; walk: async (point, near) => whether
 *   it got there; stopped: () => boolean
 * @returns { containers, complete, unreached: [[x, z]], stopped }, complete only if every piece was read in full from
 *   within sight
 */
export async function sweep(tiles, { position, read, walk, stopped = () => false }) {
    const unread = new Set(tiles);
    const containers = [];
    const failed = [];
    const look = () => {
        for (const tile of unread) {
            if (!inSight(tile.box, position())) continue;
            const result = read(tile.box);
            containers.push(...result.containers);
            if (result.complete) unread.delete(tile);
        }
    };
    look();
    for (const tile of tiles) {
        if (stopped()) break;
        if (!unread.has(tile)) continue;
        if (!await walk(tile.point, tile.near)) failed.push(tile);
        look();
    }
    return { containers: mergeContainers(containers), complete: unread.size === 0, stopped: stopped(),
        unreached: failed.filter(tile => unread.has(tile)).map(tile => tile.point) };
}

// ---- the game ----

function blockReader(bot) {
    return (x, y, z) => {
        // without the block entity unless it is a sign, since a whole room is read
        const position = new Vec3(x, y, z);
        const block = bot.blockAt(position, false);
        if (!block) return null;
        const read = { name: block.name, properties: block.getProperties() };
        if (block.name.endsWith('_sign')) read.text = signSides(bot.blockAt(position).blockEntity);
        return read;
    };
}

// the item frames the bot has been told of, with what is in them, or null for none
function itemFrames(bot) {
    // the Direction of the game, by its number
    const directions = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
    return Object.values(bot.entities).flatMap(entity => {
        if (entity.name !== 'item_frame' && entity.name !== 'glow_item_frame') return [];
        const keys = bot.registry.entitiesByName[entity.name]?.metadataKeys ?? [];
        const held = entity.metadata?.[keys.indexOf('item')];
        const item = held?.itemCount > 0 ? bot.registry.items[held.itemId]?.name : null;
        // a frame facing south is not said to, that being the default
        const facing = directions[entity.metadata?.[keys.indexOf('direction')] ?? 3];
        if (!facing) return [];
        const cell = entity.position.floored().toArray();
        return [{ cell, support: plus(cell, facing.map(n => n === 0 ? 0 : -n)), item }];
    });
}

/**
 * The chests and barrels in a box of the bot's dimension, as recordScan takes them.
 * @returns { containers, complete }, see collectContainers, with an `error` sentence if the box could not be read.
 *   Only a complete box may be given to recordScan as a zone
 */
export function findContainers(bot, box, dimension = dimensionOf(bot)) {
    const failed = (error) => ({ containers: [], complete: false, error });
    try {
        const wanted = String(dimension).replace(/^minecraft:/, '');
        if (wanted !== dimensionOf(bot)) return failed(`I am not in the ${wanted}, so I can't see the chests there.`);
        if (!(volumeOf(box) <= MAX_BOX)) return failed(`That box is too big to read: ${MAX_BOX} blocks is the most.`);
        const me = bot.entity.position;
        return collectContainers(blockReader(bot), box, {
            dimension: wanted,
            frames: itemFrames(bot),
            framesSeen: ([x, , z]) => Math.hypot(x - me.x, z - me.z) <= FRAME_SIGHT,
        });
    } catch (err) {
        console.warn('Could not look for chests:', err);
        return failed(`I could not look for chests: ${err.message}.`);
    }
}

const flat = (bot) => [bot.entity.position.x, bot.entity.position.z];

/** Whether part of the box is too far from where the bot stands for one look to be sure of it. */
export function needsWalk(bot, box) {
    // one that is too big is answered by findContainers
    return volumeOf(box) <= MAX_BOX && !scanTiles(box, flat(bot)).every(tile => inSight(tile.box, flat(bot)));
}

/**
 * As findContainers, for a box that reaches beyond sight: walks the bot through it without digging or building.
 * @returns { containers, complete, unreached: [[x, z]], stopped }, and `error` if it could not be read
 */
export async function surveyContainers(bot, box, dimension = dimensionOf(bot)) {
    let error = null;
    const read = (part) => {
        const result = findContainers(bot, part, dimension);
        error ??= result.error ?? null;
        return result;
    };
    const walk = async ([x, z], near) => {
        const arrived = bot.modes?.isOn('cheat')
            ? await goToPosition(bot, x, bot.entity.position.y, z, near)
            : await walkCarefully(bot, new pf.goals.GoalNearXZ(x, z, near));
        await bot.waitForTicks(SETTLE_TICKS);
        return arrived;
    };
    try {
        const result = await sweep(scanTiles(box, flat(bot)),
            { position: () => flat(bot), read, walk, stopped: () => !!bot.interrupt_code });
        return { ...result, ...(error && { error }) };
    } catch (err) {
        console.warn('Could not look through the area:', err);
        return { containers: [], complete: false, unreached: [], stopped: !!bot.interrupt_code,
            error: `I could not look for chests: ${err.message}.` };
    }
}

// Walks to where a side of one of the blocks can be seen and reached.
async function walkTo(bot, cells) {
    if (bot.modes?.isOn('cheat')) return await goToPosition(bot, cells[0].x, cells[0].y, cells[0].z, 2);
    return await walkCarefully(bot, new pf.goals.GoalCompositeAny(
        cells.map(cell => new pf.goals.GoalLookAtBlock(cell, bot.world, { reach: REACH }))));
}

// Not goToPosition, which digs or builds a way when there is none: doors and ladders are the pathfinder's, everything
// else stays as it is.
async function walkCarefully(bot, goal) {
    const movements = new pf.Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    movements.neverTrample = true;
    const before = bot.pathfinder.movements;
    let last = bot.entity.position.clone();
    let since = Date.now();
    const watch = setInterval(() => {
        if (bot.entity.position.distanceTo(last) > 1) {
            last = bot.entity.position.clone();
            since = Date.now();
        }
        if (bot.interrupt_code || Date.now() - since > STALL_MS) bot.pathfinder.setGoal(null);
    }, 200);
    try {
        bot.pathfinder.setMovements(movements);
        let closest = Infinity;
        while (!bot.interrupt_code) {
            try {
                await bot.pathfinder.goto(goal);
                return true;
            } catch (err) {
                bot.pathfinder.setGoal(null);
                // a long way is searched a piece at a time: go on while each piece gets nearer
                const left = goal.heuristic(bot.entity.position.floored());
                if (err.name !== 'Timeout' || left >= closest - 2) return false;
                closest = left;
            }
        }
        return false;
    } finally {
        clearInterval(watch);
        bot.pathfinder.setMovements(before);
    }
}

// goes to a container and opens it: { window } or { error }, with code 'gone' or 'reshaped' if the chest on record
// is not what stands there
async function openAt(bot, positions) {
    const cells = positions.map(position => new Vec3(...position));
    const where = `at ${positions[0].join(' ')}`;
    // an unloaded chest is only known about once the bot is near it
    const changed = () => {
        const block = bot.blockAt(cells[0]);
        if (!block) return null;
        const reshaped = { code: 'reshaped',
            error: `The chest ${where} is not the shape it was, so the room needs scanning again.` };
        if (!isContainer(block)) {
            // the other half of a double chest may still stand, with its things
            const others = cells.slice(1).map(cell => bot.blockAt(cell));
            if (others.some(other => !other || isContainer(other))) return reshaped;
            return { code: 'gone', error: `There is no chest or barrel ${where} any more.` };
        }
        const offset = halfOffset({ name: block.name, properties: block.getProperties() });
        const now = offset ? [positions[0], plus(positions[0], offset)] : [positions[0]];
        if (now.length !== positions.length || !now.every(cell => positions.some(p => same(p, cell)))) return reshaped;
        return null;
    };
    let wrong = changed();
    if (wrong) return wrong;
    const arrived = await walkTo(bot, cells);
    if (bot.interrupt_code) return { error: `I was stopped before I could open the chest ${where}.` };
    const block = bot.blockAt(cells[0]);
    wrong = changed();
    if (wrong) return wrong;
    if (!arrived || !block) return { error: `I could not get to the chest ${where} without digging or building.` };
    // from here a window is on its way, and then it is this visit's
    await takeHands(bot);
    // openChest says what is wrong the way skills do, in bot.output: taken from there for the answer
    const mark = bot.output.length;
    const window = await openChest(bot, block, async () => {});
    const said = bot.output.slice(mark).trim();
    bot.output = bot.output.slice(0, mark);
    return window ? { window } : { error: said || `The chest ${where} did not open.` };
}

async function withContainer(bot, positions, use) {
    let window = null;
    let result;
    try {
        await closeStray(bot);
        const opened = await openAt(bot, positions);
        if (!opened.window) return { ok: false, error: opened.error, ...(opened.code && { code: opened.code }) };
        window = opened.window;
        result = { ok: true, ...await use(window) };
        return result;
    } catch (err) {
        console.warn('Could not use a chest:', err);
        return { ok: false, error: `Something went wrong with the chest at ${positions?.[0]?.join(' ')}: ${err.message}.` };
    } finally {
        if (window) {
            try {
                // after a run cut short the inventory is asked for, so that what has left it can be counted
                const fresh = await closeChest(bot, window, { check: !!result?.broken });
                if (result?.broken) result.fresh = fresh;
            } catch (err) {
                console.warn('Could not close a chest:', err);
            }
        }
        freeHands(bot);
    }
}

/** Opens a container and counts it: { ok: true, size, slots: [{ name, count, stackSize }] } or { ok: false, error }. */
export async function countContainer(bot, positions) {
    return await withContainer(bot, positions, (window) => contents(window, bot.registry));
}

async function move(bot, positions, items, options) {
    // until then the inventory does not show what is carried
    await closeStray(bot);
    if (options.exact) await takeOff(bot, options.exact);
    return await withContainer(bot, positions, async (window) => await moveStacks(bot, window, items, options));
}

/**
 * Puts items from the inventory into a container, as far as they are held and fit.
 * @param items { name: count }
 * @param options as moveStacks in stacks.js takes: wanted, and exact for the very stacks to put in
 * @returns { ok: true, ...what moveStacks tells } or { ok: false, error, code }
 */
export async function depositInto(bot, positions, items, options) {
    return await move(bot, positions, items, { ...options, deposit: true });
}

/** Takes items out of a container, as far as they are there and can be carried. As depositInto. */
export async function withdrawFrom(bot, positions, items, options) {
    return await move(bot, positions, items, { ...options, deposit: false });
}
