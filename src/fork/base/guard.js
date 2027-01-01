// The block guard: nothing is dug or placed inside a protected zone, whoever asks - a command, a skill, a plugin or
// generated code. It wraps the bot's own block-changing functions, which all of those go through, and teaches the
// pathfinder to plan round the zones so that a walk does not end at a refusal. See docs/design/guard.md.

import pathfinder from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { cropBlock, isCrop, isSapling, verdict } from './zones.js';

// kept here and not on the bot, so that generated code can not reach it
const guards = new WeakMap(); // bot -> getZones
const tunnels = new WeakMap(); // bot -> mayTunnel
const work_leave = new WeakMap(); // bot -> mayUseWorkAreas
const guarded_classes = new WeakSet();

const UP = new Vec3(0, 1, 0);
const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ABOVE_AND_BESIDE = [UP, ...SIDES.map(([dx, dz]) => new Vec3(dx, 0, dz))];
// blocks that are water or lava, or hold water
const WET = /^(water|lava|bubble_column|kelp|kelp_plant|seagrass|tall_seagrass)$/;
const BED_FACING = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
// how far along the line of sight a bucket is followed: a little further than any hand reaches
const REACH = 5.5;

// blocks a right click works whatever is held, unless the bot is sneaking: doors, chests, switches, workplaces
const OPENS = /(?<!iron)_(door|trapdoor)$|_(fence_gate|button|bed)$|(chest|shulker_box|anvil|furnace)$|^(lever|barrel|smoker|crafting_table|crafter|brewing_stand|enchanting_table|grindstone|loom|cartography_table|smithing_table|stonecutter|beacon|hopper|dispenser|dropper|repeater|comparator|daylight_detector)$/;
// items that change the block they are used on
const ALTERS = /_(hoe|shovel|axe|dye)$|^(shears|honeycomb|brush|ink_sac|glow_ink_sac|ender_eye|glass_bottle|potion|debug_stick)$/;
// items that put something beside the block they are used on, besides those that are blocks themselves
const PLACES = /^(?!milk_bucket$)(\w+_)?bucket$|^(flint_and_steel|fire_charge|bone_meal|redstone|string|sweet_berries|glow_berries|pitcher_pod|end_crystal|armor_stand|item_frame|glow_item_frame|painting|lily_pad|frogspawn|minecart)$|_(seeds|spawn_egg|boat|raft|minecart)$/;
// of those, the ones that can change the block clicked as well
const CHANGES_CLICKED = /bucket$|^(flint_and_steel|fire_charge|bone_meal)$/;
// items that do their work along the line of sight, with no block clicked
const POURS = /^(?!milk_bucket$)(\w+_)?bucket$|^(lily_pad|frogspawn)$/;
const TILLED = ['dirt', 'grass_block', 'dirt_path', 'farmland'];
// two blocks high, and what does not stay where it is put
const TALL = /_door$|^(sunflower|lilac|rose_bush|peony|tall_grass|large_fern|tall_seagrass|small_dripleaf|pitcher_pod)$/;
const FALLS = /^(sand|red_sand|suspicious_sand|suspicious_gravel|gravel|dragon_egg)$|_concrete_powder$|anvil$/;
// these come down too when what they rest on goes
const FALLS_UNSUPPORTED = /^(pointed_dripstone|scaffolding)$/;

/** Whether the bot may only walk now: no step of a path, and no skill, digs or builds it a way. */
export const walksOnly = (bot) => guards.has(bot) && tunnels.get(bot)?.() === false;

// the zones that count now. A work area is the owner's leave: a guest's errand has none, nor has an action that a
// guest's words may have asked for
function zonesNow(bot) {
    const zones = guards.get(bot)?.() ?? [];
    if (!walksOnly(bot) && work_leave.get(bot)?.() !== false) return zones;
    return zones.filter(zone => zone.kind === 'protected' || zone.kind === 'farm');
}
const isProtected = (zone) => zone.kind === 'protected';
const whole = (position) => [position.x, position.y, position.z].every(Number.isInteger);

/**
 * Why this may not be done, or null.
 * @param {() => {position: Vec3, block: string}[]} cells - every block it would change. Only called when something
 * is protected.
 * @param {object[]} zones - the zones to judge by.
 */
function refusal(bot, action, cells, zones = zonesNow(bot)) {
    if (!zones.some(isProtected)) return null;
    for (const { position, block, persistent, wet, spills } of cells()) {
        // the packet would cut a fraction off in its own way, and hit another block than the one judged
        if (!whole(position)) return `${position} is not a whole block position`;
        const answer = verdict(zones, bot.game?.dimension, position, { action, block, persistent, wet, spills });
        if (!answer.allowed) return answer.reason;
    }
    return null;
}

const isWet = (block) => !block || WET.test(block.name) || block.getProperties?.().waterlogged === true;
const isLava = (block) => !block || block.name === 'lava';
const comesDown = (name = '') => FALLS.test(name) || FALLS_UNSUPPORTED.test(name);

// whether such a liquid would get in when a block goes: from above or beside it, or from above or beside what comes
// down into the hole after it. A block that can't be seen may be one
function letsIn(bot, position, isLiquid) {
    for (let cell = position; ; cell = cell.plus(UP)) {
        if (ABOVE_AND_BESIDE.some(side => isLiquid(bot.blockAt(cell.plus(side))))) return true;
        if (!comesDown(bot.blockAt(cell.plus(UP))?.name)) return false;
    }
}

// a cell to be dug, with what a work area asks about it
function dugCell(bot, position, block = bot.blockAt(position)) {
    const { persistent, waterlogged } = block?.getProperties?.() ?? {};
    return {
        position, block: block?.name, persistent: persistent === true,
        wet: () => letsIn(bot, position, isWet),
        spills: () => waterlogged === true || letsIn(bot, position, isLava),
    };
}

/** The blocks that go when the block at a position is dug: itself, and the other half of a door, bed or plant. */
function digCells(bot, position) {
    const block = bot.blockAt(position);
    const { half, part, facing } = block?.getProperties?.() ?? {};
    const cells = [dugCell(bot, position, block)];
    let other = null;
    if (half === 'lower') other = position.offset(0, 1, 0);
    else if (half === 'upper') other = position.offset(0, -1, 0);
    else if ((part === 'foot' || part === 'head') && BED_FACING[facing]) {
        const [dx, dz] = BED_FACING[facing];
        const way = part === 'foot' ? 1 : -1;
        other = position.offset(dx * way, 0, dz * way);
    }
    if (other && bot.blockAt(other)?.name === block.name) cells.push(dugCell(bot, other));
    return cells;
}

const digRefusal = (bot, position, zones) =>
    refusal(bot, 'dig', () => digCells(bot, new Vec3(position.x, position.y, position.z)), zones);

/** Every cell that putting an item's block at dest would fill. */
function footprint(bot, dest, item) {
    const cells = [dest];
    if (TALL.test(item)) cells.push(dest.plus(UP));
    // which way the head of a bed goes depends on where the bot looks by then, so any side may be taken
    if (item.endsWith('_bed')) cells.push(...SIDES.map(([dx, dz]) => dest.offset(dx, 0, dz)));
    if (FALLS.test(item)) {
        for (let dy = 1; dy <= 384 && bot.blockAt(dest.offset(0, -dy, 0))?.boundingBox === 'empty'; dy++)
            cells.push(dest.offset(0, -dy, 0));
    }
    return cells;
}

// a block that is put into one of these takes its place, or joins it (slabs, snow, candles)
const takesPlace = (block, item) => !block || block.boundingBox === 'empty' || block.name === item;

/** The face as mineflayer sends it, which is one of six whatever vector was given (see its generic_place.js). */
function faceOf(v) {
    if (v.y < 0) return new Vec3(0, -1, 0);
    if (v.y > 0) return UP;
    if (v.z < 0) return new Vec3(0, 0, -1);
    if (v.z > 0) return new Vec3(0, 0, 1);
    if (v.x < 0) return new Vec3(-1, 0, 0);
    if (v.x > 0) return new Vec3(1, 0, 0);
    return new Vec3(0, 0, 0);
}

function placeRefusal(bot, reference, face, item = '') {
    if (!reference?.position || !face) return null;
    return refusal(bot, 'place', () => {
        const at = new Vec3(reference.position.x, reference.position.y, reference.position.z);
        const cells = footprint(bot, at.plus(faceOf(face)), item);
        if (takesPlace(bot.blockAt(at), item)) cells.push(...footprint(bot, at, item));
        return cells.map(position => ({ position, block: cropBlock(item) }));
    });
}

/** A right click on a block. It is a use of the block unless the item in hand would change or add one. */
function activateRefusal(bot, block, direction) {
    const item = bot.heldItem?.name;
    if (!item || !block?.position) return null;
    const alters = ALTERS.test(item);
    // wheat is the one item with a block's name that can not be put down
    const places = PLACES.test(item) || item !== 'wheat' && (isCrop(item) || !!bot.registry.blocksByName[item]);
    if (!alters && !places) return null;
    return refusal(bot, 'place', () => {
        const at = new Vec3(block.position.x, block.position.y, block.position.z);
        const clicked = bot.blockAt(at);
        if (clicked && OPENS.test(clicked.name) && !bot.getControlState?.('sneak')) return [];
        if (alters) {
            const tills = item.endsWith('_hoe') && TILLED.includes(clicked?.name);
            return [{ position: at, block: tills ? 'farmland' : item }];
        }
        // bone meal on a crop only makes it grow
        if (item === 'bone_meal' && clicked && isCrop(clicked.name)) return [{ position: at, block: clicked.name }];
        // a sapling grows up into a tree, so the cell above it is judged as well
        if (item === 'bone_meal' && clicked && isSapling(clicked.name))
            return [at, at.plus(UP)].map(position => ({ position, block: clicked.name }));
        const cells = footprint(bot, at.plus(faceOf(direction ?? UP)), item);
        if (takesPlace(clicked, item) || CHANGES_CLICKED.test(item)) cells.push(...footprint(bot, at, item));
        return cells.map(position => ({ position, block: cropBlock(item) }));
    });
}

const isSource = (block) => (block.name === 'water' || block.name === 'lava') && block.metadata === 0;
const isFullCube = (block) => block.shapes?.length === 1 && block.shapes[0].join() === '0,0,0,1,1,1';

/**
 * What a bucket or a lily pad used now could change. The server follows the line of sight to find out, so the same
 * is done here: every block the line passes through, up to the first whole one, and the cell before each.
 */
function sightCells(bot, item) {
    const eye = bot.entity.position.offset(0, bot.getControlState?.('sneak') ? 1.27 : 1.62, 0);
    const { yaw, pitch } = bot.entity;
    const look = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    const cells = [];
    let last = null;
    for (let distance = 0; distance <= REACH; distance += 0.05) {
        const cell = eye.plus(look.scaled(distance)).floored();
        if (last?.equals(cell)) continue;
        const before = last ?? cell;
        last = cell;
        const block = bot.blockAt(cell);
        if (block && block.name.endsWith('air')) continue;
        if (item !== 'bucket') cells.push({ position: before, block: item }, { position: cell, block: item });
        // an empty bucket only takes: a source, powder snow, or the water in a waterlogged block
        else if (!block || isSource(block) || block.name === 'powder_snow' || block.getProperties?.().waterlogged === true)
            cells.push(dugCell(bot, cell, block));
        if (!block || isFullCube(block)) break;
    }
    return cells;
}

function useRefusal(bot, item) {
    if (!item || !POURS.test(item)) return null;
    return refusal(bot, item === 'bucket' ? 'dig' : 'place', () => sightCells(bot, item));
}

const refused = (reason) => new Error(`Refused: ${reason}. Ask the owner to unmark it if this is wanted.`);

/** Puts the checks in front of the bot's functions. Each function is there once mineflayer has added its plugins. */
function wrapBot(bot) {
    const wrap = (name, check, is_async = true) => {
        const original = bot[name];
        if (typeof original !== 'function') return;
        bot[name] = function (...args) {
            const reason = check(...args);
            if (!reason) return original.apply(this, args);
            if (!is_async) throw refused(reason);
            const rejected = Promise.reject(refused(reason));
            // mineflayer and generated code call some of these without waiting: a refusal must not end the process
            rejected.catch(() => {});
            return rejected;
        };
    };
    wrap('dig', (block) => block?.position ? digRefusal(bot, block.position) : null);
    // _genericPlace is under the other four; they are wrapped too so that nothing starts on a refused placement
    for (const name of ['placeBlock', '_placeBlockWithOptions', 'placeEntity', '_placeEntityWithOptions', '_genericPlace']) {
        wrap(name, (reference, face, options) =>
            placeRefusal(bot, reference, face, (options?.offhand ? bot.inventory.slots[45] : bot.heldItem)?.name));
    }
    wrap('activateBlock', (block, direction) => activateRefusal(bot, block, direction));
    wrap('activateItem', (off_hand) => useRefusal(bot, (off_hand ? bot.inventory.slots[45] : bot.heldItem)?.name), false);
    // consume sends the use itself, not through activateItem, and a full bucket in the hand would be emptied
    wrap('consume', () => useRefusal(bot, bot.heldItem?.name));
}

// the pathfinder's own list of what it never digs has the plain chest and the furnace only
const HOLDS_THINGS = /(chest|shulker_box|furnace)$|^(barrel|smoker|hopper|dropper|dispenser|brewing_stand|crafter|chiseled_bookshelf|decorated_pot|jukebox|lectern)$/;

/**
 * Teaches a pathfinder Movements class the zones, for every instance of it: the default one, those the skills, the
 * plugins and generated code make, whether they reach the pathfinder through setMovements or getPathTo.
 */
export function guardMovements(Movements) {
    const proto = Movements.prototype;
    if (guarded_classes.has(proto)) return;
    guarded_classes.add(proto);
    const { exclusionBreak, getNeighbors } = proto;

    // what safeToBreak asks, and with it the skills and plugins choosing what to dig: what a working zone opens passes
    proto.exclusionBreak = function (block) {
        const cost = exclusionBreak.call(this, block);
        return guards.has(this.bot) && block.position && digRefusal(this.bot, block.position) ? cost + 100 : cost;
    };

    // the search: no step of a path digs or places in a protected zone, worked or not. Filtered here and not with
    // exclusionAreasPlace, which only adds to a step's cost and is not always asked about the cell being filled
    proto.getNeighbors = function (node) {
        const neighbors = getNeighbors.call(this, node);
        if (!guards.has(this.bot)) return neighbors;
        const bot = this.bot;
        // on an errand where the way may not be dug or built, like a guest's, no step breaks or places anywhere
        const walks_only = walksOnly(bot);
        let zones = null;
        return neighbors.filter(move => {
            // a useOne entry opens a door, it places nothing
            const places = move.toPlace?.filter(p => !p.useOne) ?? [];
            if (!move.toBreak?.length && !places.length && !move.trampling) return true;
            if (walks_only && (move.toBreak?.length || places.length)) return false;
            // nor through what holds things, zone or not: what is in it would lie on the floor
            if (move.toBreak?.some(p => HOLDS_THINGS.test(bot.blockAt(new Vec3(p.x, p.y, p.z))?.name ?? ''))) return false;
            zones ??= zonesNow(bot).filter(isProtected);
            if (move.toBreak?.some(position => digRefusal(bot, position, zones))) return false;
            const filled = places.map(p => ({ position: new Vec3(p.x + p.dx, p.y + p.dy, p.z + p.dz) }));
            // landing on farmland turns it to dirt and breaks the crop
            if (move.trampling) filled.push({ position: new Vec3(move.x, move.y - 1, move.z) });
            return !refusal(bot, 'place', () => filled, zones);
        });
    };
}

/** Whether digging the block at a position would be refused, for a skill that wants to say why it left it. */
export const keptByZone = (bot, position) => guards.has(bot) && digRefusal(bot, position) !== null;

/**
 * Guards the bot's blocks. Call once, when the bot has been made. A second call only changes where the zones come from.
 * @param {import('mineflayer').Bot} bot
 * @param {() => object[]} getZones - the marked zones, asked at every check.
 * @param {object} [options]
 * @param {() => boolean} [options.mayTunnel] - asked at every step of a path search: false while the bot may only
 * walk, and not dig or build its way, whatever the zones.
 * @param {() => boolean} [options.mayUseWorkAreas] - false while what the bot does may not use the lumber, mine and
 * build areas. Neither may it while it may only walk.
 */
export function installGuard(bot, getZones, { mayTunnel = null, mayUseWorkAreas = null } = {}) {
    const installed = guards.has(bot);
    guards.set(bot, getZones);
    if (mayTunnel) tunnels.set(bot, mayTunnel);
    else tunnels.delete(bot);
    if (mayUseWorkAreas) work_leave.set(bot, mayUseWorkAreas);
    else work_leave.delete(bot);
    if (installed) return;
    guardMovements(pathfinder.Movements);
    // mineflayer adds its functions a tick after the bot is made. Its own listener came first, so ours runs after
    if (typeof bot.dig === 'function') wrapBot(bot);
    else bot.once('inject_allowed', () => wrapBot(bot));
}
