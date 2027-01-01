// The chest room as the game has it, in the shapes the storage registry takes: which containers stand in a box and
// what labels them, what is in one, and moving things in and out of it. Nothing here digs or places a block: the walk
// to a chest does neither, and opening one is neither.
// No function throws: they answer with what they found, or { ok: false, error } with a sentence.

import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { goToPosition, openChest, roomFor } from '../../agent/library/skills.js';

const CONTAINERS = new Set(['chest', 'trapped_chest', 'barrel']);
const SIDES = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0] };
const UP = [0, 1, 0];
// so that a slip in the coordinates can't freeze the bot reading half a world
const MAX_BOX = 100_000;
// how near a container without a sign must be, for an item frame on it to be sure to have been sent to the bot
const FRAME_SIGHT = 32;
const REACH = 4;
const STALL_MS = 15_000;

const dimensionOf = (bot) => String(bot.game.dimension).replace(/^minecraft:/, '');
const plus = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const same = (a, b) => a.every((n, i) => n === b[i]);
const isContainer = (block) => !!block && CONTAINERS.has(block.name);

// ---- what stands where: plain data in, so that it can be tested without a game ----

/** Where the other half of a double chest is from a block { name, properties }, as [x, y, z], or null if single. */
export function halfOffset({ name, properties = {} }) {
    if (name === 'barrel' || (properties.type !== 'left' && properties.type !== 'right')) return null;
    // the other half is to the right of a left half, as seen from the front, and the other way round
    const clockwise = { north: [1, 0, 0], east: [0, 0, 1], south: [-1, 0, 0], west: [0, 0, -1] }[properties.facing];
    if (!clockwise) return null;
    return properties.type === 'left' ? clockwise : clockwise.map(n => n === 0 ? 0 : -n);
}

const otherHalves = (a, b) => a.name === b.name && a.properties?.facing === b.properties?.facing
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

// frames: [{ cell, support, item, front }], the cell the frame is in and the block it hangs on
function frameFor(frames, cells, facing) {
    const held = frames.filter(frame => frame.item
        && cells.some(cell => same(frame.support, cell) || same(frame.cell, plus(cell, UP))));
    const front = (frame) => SIDES[facing] && cells.some(cell => same(frame.cell, plus(cell, SIDES[facing]))) ? 1 : 0;
    return held.sort((a, b) => front(b) - front(a))[0]?.item ?? null;
}

/**
 * Every container with a block in a box, a double chest once and whole.
 * @param read (x, y, z) => { name, properties, text: [front, back] of a sign } or null where it is not loaded
 * @param box [[x, y, z], [x, y, z]], inclusive, in any order
 * @param options dimension, for the entries; frames: the item frames about; framesSeen: whether a frame at a cell
 *   would be known of
 * @returns { containers: [{ positions, dimension, kind, label }], complete }, complete if all of the box was loaded.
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
        if (!label) {
            if (!cells.every(framesSeen)) {
                complete = false;
                continue;
            }
            label = frameFor(frames, cells, facing);
        }
        containers.push({ positions: cells, dimension, kind: block.name, label });
    }
    return { containers, complete };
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

// the item frames the bot has been told of, with what is in them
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
        if (!item || !facing) return [];
        const cell = entity.position.floored().toArray();
        return [{ cell, support: plus(cell, facing.map(n => n === 0 ? 0 : -n)), item }];
    });
}

/**
 * The chests, trapped chests and barrels in a box of the bot's dimension, as recordScan takes them.
 * @returns { containers, complete }, see collectContainers, with an `error` sentence if the box could not be read.
 *   Only a complete box may be given to recordScan as a zone
 */
export function findContainers(bot, box, dimension = dimensionOf(bot)) {
    const failed = (error) => ({ containers: [], complete: false, error });
    try {
        const wanted = String(dimension).replace(/^minecraft:/, '');
        if (wanted !== dimensionOf(bot)) return failed(`I am not in the ${wanted}, so I can't see the chests there.`);
        const volume = [0, 1, 2].reduce((size, i) => size * (Math.abs(box[0][i] - box[1][i]) + 1), 1);
        if (!(volume <= MAX_BOX)) return failed(`That box is too big to read: ${MAX_BOX} blocks is the most.`);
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

// Walks to where a side of one of the blocks can be seen and reached. Not goToPosition, which digs or builds a way
// when there is none: doors and ladders are the pathfinder's, everything else stays as it is.
async function walkTo(bot, cells) {
    if (bot.modes?.isOn('cheat')) return await goToPosition(bot, cells[0].x, cells[0].y, cells[0].z, 2);
    const movements = new pf.Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    movements.neverTrample = true;
    const goal = new pf.goals.GoalCompositeAny(
        cells.map(cell => new pf.goals.GoalLookAtBlock(cell, bot.world, { reach: REACH })));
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

// goes to a container and opens it: { window } or { error }
async function openAt(bot, positions) {
    const cells = positions.map(position => new Vec3(...position));
    const where = `at ${positions[0].join(' ')}`;
    // an unloaded chest is only known about once the bot is near it
    const changed = () => {
        const block = bot.blockAt(cells[0]);
        if (!block) return null;
        if (!isContainer(block)) return `There is no chest or barrel ${where} any more.`;
        const offset = halfOffset({ name: block.name, properties: block.getProperties() });
        const now = offset ? [positions[0], plus(positions[0], offset)] : [positions[0]];
        if (now.length !== positions.length || !now.every(cell => positions.some(p => same(p, cell))))
            return `The chest ${where} is not the shape it was, so the room needs scanning again.`;
        return null;
    };
    let error = changed();
    if (error) return { error };
    const arrived = await walkTo(bot, cells);
    if (bot.interrupt_code) return { error: `I was stopped before I could open the chest ${where}.` };
    const block = bot.blockAt(cells[0]);
    error = changed();
    if (error) return { error };
    if (!arrived || !block) return { error: `I could not get to the chest ${where} without digging or building.` };
    // openChest says what is wrong the way skills do, in bot.output: taken from there for the answer
    const mark = bot.output.length;
    const window = await openChest(bot, block, async () => {});
    const said = bot.output.slice(mark).trim();
    bot.output = bot.output.slice(0, mark);
    return window ? { window } : { error: said || `The chest ${where} did not open.` };
}

// a move that fails part way leaves a stack on the cursor: it goes back where it came from, into an empty slot
async function putBack(bot, window, from, to) {
    if (!window.selectedItem) return;
    for (let slot = from; slot < to; slot++) {
        if (window.slots[slot]) continue;
        await bot.clickWindow(slot, 0, 0);
        return;
    }
}

async function withContainer(bot, positions, use) {
    let window = null;
    try {
        const opened = await openAt(bot, positions);
        if (!opened.window) return { ok: false, error: opened.error };
        window = opened.window;
        return { ok: true, ...await use(window) };
    } catch (err) {
        console.warn('Could not use a chest:', err);
        return { ok: false, error: `Something went wrong with the chest at ${positions?.[0]?.join(' ')}: ${err.message}.` };
    } finally {
        if (window) {
            try {
                window.close();
                // the inventory takes on what the window held as it closes
                await bot.waitForTicks(2);
            } catch (err) {
                console.warn('Could not close a chest:', err);
            }
        }
    }
}

// what recordAudit takes: the container's own slots, those that hold something
const contents = (window) => ({
    size: window.inventoryStart,
    slots: window.containerItems().map(({ name, count, stackSize }) => ({ name, count, stackSize })),
});

const countOf = (stacks, name) => stacks.filter(stack => stack.name === name).reduce((sum, stack) => sum + stack.count, 0);

/** Opens a container and counts it: { ok: true, size, slots: [{ name, count, stackSize }] } or { ok: false, error }. */
export async function countContainer(bot, positions) {
    return await withContainer(bot, positions, contents);
}

async function move(bot, positions, items, deposit) {
    return await withContainer(bot, positions, async (window) => {
        const moved = {};
        const chest = () => [window.containerItems(), 0, window.inventoryStart];
        const held = () => [window.items(), window.inventoryStart, window.inventoryEnd];
        const [source, target] = deposit ? [held, chest] : [chest, held];
        for (const [name, asked] of Object.entries(items)) {
            if (bot.interrupt_code) break;
            const item = bot.registry.itemsByName[name];
            if (!item) continue;
            const before = countOf(source()[0], name);
            const [stacks, from, to] = target();
            // only what fits is moved
            const count = Math.min(asked, before, roomFor(stacks, to - from - stacks.length, name, item.stackSize));
            if (!(count > 0)) continue;
            try {
                await window[deposit ? 'deposit' : 'withdraw'](item.id, null, count);
            } catch (err) {
                console.warn(`Could not move all of the ${name}:`, err.message);
            }
            await putBack(bot, window, source()[1], source()[2]);
            // the server puts right a move it did not accept, which takes a moment
            await bot.waitForTicks(4);
            const gone = before - countOf(source()[0], name);
            if (gone > 0) moved[name] = gone;
        }
        return { moved, audit: contents(window) };
    });
}

/**
 * Puts items from the inventory into a container, as far as they are held and fit.
 * @param items { name: count }
 * @returns { ok: true, moved: { name: count }, audit: { size, slots } } or { ok: false, error }
 */
export async function depositInto(bot, positions, items) {
    return await move(bot, positions, items, true);
}

/** Takes items out of a container, as far as they are there and can be carried. As depositInto. */
export async function withdrawFrom(bot, positions, items) {
    return await move(bot, positions, items, false);
}
