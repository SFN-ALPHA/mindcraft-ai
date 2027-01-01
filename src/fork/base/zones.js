// The zones the owner has marked, as pure functions: which hold a position, and whether a block may be dug or
// placed there. guard.js asks these. A zone is { name, kind, dimension, box, crop?, tree? }, its box two corners in
// whole block coordinates, both inside. Only 'protected' refuses anything: a farm, lumber, mine or build zone is an
// exception to it for its own work, and storage is for later.

import { natureOf } from '../templates/natural.js';

// Each crop by the name of the block, with the other names it goes by: the item it is harvested as and the seed
// it is sown with. From CROPS and CROP_SEED in src/agent/library/skills.js, which are not exported
// (tests/unit/base_zones.test.js checks that the two agree)
export const CROPS = {
    wheat: ['wheat_seeds'],
    carrots: ['carrot'],
    potatoes: ['potato'],
    beetroots: ['beetroot', 'beetroot_seeds'],
    nether_wart: [],
    cocoa: ['cocoa_beans'],
};

/** The crop's block name for any of its names. Any other name is returned as it is. */
export function cropBlock(name) {
    return Object.keys(CROPS).find(crop => crop === name || CROPS[crop].includes(name)) ?? name;
}

export const isCrop = (name) => Object.hasOwn(CROPS, cropBlock(name));

/** The kinds of tree a lumber zone can be limited to. */
export const TREES = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak',
    'crimson', 'warped'];

const plain = (dimension) => String(dimension).replace(/^minecraft:/, '');

// a tree's trunk and leaves, with its species. Not stripped logs, nor wood and hyphae, which are made by hand, and of
// the stems only the nether trees': a mushroom or a melon has a stem too
const TREE_PART = /^(?!stripped_)(\w+?)_(?:log|leaves)$|^(crimson|warped)_stem$/;
// what the nether's trees are capped with is also what lamps and walls are built of, so it is a tree's only in the
// nether, or where such a tree is asked for
const NETHER_CAPS = {
    nether_wart_block: ['crimson'],
    warped_wart_block: ['warped'],
    shroomlight: ['crimson', 'warped'],
};
// a potted sapling is a decoration
const SAPLING = /^(?!potted_|bamboo_)(\w+)_sapling$|^(mangrove)_propagule$|^(crimson|warped)_fungus$/;

// the species a block may be a part of, in a zone
function treesOf(zone, block) {
    const part = block.match(TREE_PART);
    if (part) return [part[1] ?? part[2]];
    if (block === 'mangrove_roots') return ['mangrove'];
    if (!Object.hasOwn(NETHER_CAPS, block)) return [];
    const grows = plain(zone.dimension) === 'the_nether' || ['crimson', 'warped'].includes(treeSpecies(zone.tree));
    return grows ? NETHER_CAPS[block] : [];
}

const saplingOf = (block) => block.match(SAPLING)?.slice(1).find(Boolean) ?? null;
export const isSapling = (block) => saplingOf(block) !== null;

/** The species for what a tree is called ('Oak', 'dark oak', 'spruce logs'), or null. */
export function treeSpecies(text) {
    const name = String(text).trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_')
        .replace(/_(tree|log|wood|leaves|sapling|stem|fungus|propagule)s?$/, '');
    return TREES.includes(name) ? name : null;
}

// a shovelled path is loose ground by its name, but someone made it
const isGround = (block) => block !== 'dirt_path' && ['rock', 'soil', 'loose'].includes(natureOf(block));
// cobblestone is what a miner carries: it plugs a leak and makes a step as well as the stone it came from
const MINE_FITTINGS = ['torch', 'wall_torch', 'ladder', 'cobblestone', 'cobbled_deepslate'];
// rock by its name that a mine leaves: a portal's frame, somebody's lighting, what can't be had again, ice that
// turns to water, and stone with silverfish in it
const NOT_MINED = /^(obsidian|crying_obsidian|glowstone|shroomlight|nether_wart_block|warped_wart_block|budding_amethyst|ice|packed_ice|blue_ice)$|^infested_|_coral(_block|_fan|_wall_fan)?$/;
const isMined = (block) => isGround(block) && !NOT_MINED.test(block);
// what a build area does not dig up: what holds something, which a full one spills, what can't be had again, and a
// home of bees
const KEPT_BY_BUILD = /(^|_)(chest|shulker_box|furnace|shelf|campfire)$|^(barrel|hopper|dropper|dispenser|smoker|brewing_stand|crafter|chiseled_bookshelf|decorated_pot|jukebox|lectern|spawner|trial_spawner|vault|beehive|bee_nest)$/;
// what a build area does not put down: it blows up or burns, and takes the base with it
const NOT_PUT = /^(tnt|tnt_minecart|lava|lava_bucket|flint_and_steel|fire_charge|end_crystal|respawn_anchor)$/;

const ofCrop = (zone, block) => isCrop(block) && (!zone.crop || cropBlock(zone.crop) === cropBlock(block));
// a tree named in a way that is not known opens nothing
const ofTree = (zone, species) => !zone.tree || treeSpecies(zone.tree) === species;

// what each kind of working zone opens inside protected ground, and how that is said
const WORK = {
    // its crop, and the farmland under it. Not digging the farmland up
    farm: {
        dig: ofCrop,
        place: (zone, block) => block === 'farmland' || ofCrop(zone, block),
        says: ({ crop }) => ({ dig: `digging ${crop ?? 'crops'}`, place: `sowing ${crop ?? 'crops'} and tilling farmland` }),
    },
    // where a question about the block goes unanswered, it is taken the worse way: leaves as put down by a player, and a
    // liquid as there. heldBack says why a block of the area's own kind is left all the same
    lumber: {
        // leaves somebody put down stay where they are put: they are a hedge or a roof, not a tree. Water beside a trunk
        // stays where it is, but not what is in a waterlogged root, and lava runs
        dig: (zone, block, { persistent, spills }) => persistent === false && spills?.() === false
            && treesOf(zone, block).some(species => ofTree(zone, species)),
        heldBack: (zone, block, { spills }) => treesOf(zone, block).length > 0 && spills?.()
            ? `${block} that would let water or lava out` : null,
        place: (zone, block) => isSapling(block) && ofTree(zone, saplingOf(block)),
        says: ({ tree }) => ({ dig: `digging the logs and leaves of ${tree ? `${tree} ` : ''}trees`,
            place: `planting ${tree ? `${tree} ` : ''}saplings` }),
    },
    mine: {
        // not where digging would let water or lava in: under the base it would run where it can't be stopped
        dig: (zone, block, { wet }) => isMined(block) && wet?.() === false,
        heldBack: (zone, block, { wet }) => isMined(block) && wet?.() ? `${block} with water or lava against it` : null,
        // natural ground is put down to plug water or lava and to step up, but nothing that it would not take up again
        place: (zone, block) => isMined(block) || MINE_FITTINGS.includes(block),
        says: () => ({ dig: 'digging natural stone, dirt and ore', place: 'placing torches, ladders, cobblestone and natural stone or dirt' }),
    },
    build: {
        dig: (zone, block) => !KEPT_BY_BUILD.test(block),
        place: (zone, block) => !NOT_PUT.test(block),
        says: () => ({ dig: 'digging anything but containers, spawners and bee homes', place: 'placing anything but TNT, lava and fire' }),
    },
};

export const isWorkZone = (zone) => Object.hasOwn(WORK, zone.kind);

/** What a working zone opens, as { dig, place } in words. */
export const workOf = (zone) => WORK[zone.kind].says(zone);

const low = (box, i) => Math.min(box[0][i], box[1][i]);
const high = (box, i) => Math.max(box[0][i], box[1][i]);

/** Whether the block at a position, or the block a point is in, is inside a box. */
export function contains(box, position) {
    return [position.x, position.y, position.z].every((value, i) => {
        const at = Math.floor(value);
        return at >= low(box, i) && at <= high(box, i);
    });
}

// the ground a box covers, in blocks
const ground = (box) => (high(box, 0) - low(box, 0) + 1) * (high(box, 2) - low(box, 2) + 1);

/**
 * Why a work area leaves a protected zone alone, as words to put after the zone's name, or null if it opens it. The
 * later word wins: what was protected after the area was marked is kept. Of what was there before, the area opens only
 * ground wider than itself, like the base it is marked in: something protected that is no wider ("not this tree") is
 * meant to be left, however the heights of the two lie. A farm opens whatever it lies on: its work is only the crop.
 * @param {object[]} zones - the marked zones in the order they were marked, which holds both.
 */
export function leftBecause(zones, work, kept) {
    if (work.kind === 'farm') return null;
    if (zones.indexOf(kept) > zones.indexOf(work)) return 'was protected after it was marked';
    return ground(kept.box) <= ground(work.box) ? 'is no wider than it' : null;
}

/** Whether two boxes have a block in common. */
export const overlaps = (a, b) => [0, 1, 2].every(i => low(a, i) <= high(b, i) && low(b, i) <= high(a, i));

/**
 * The zones holding a position. Where a dimension is not known, of either, a zone that takes something away may be
 * this one's and counts, and a work area, which gives something, does not.
 */
export function zonesAt(zones, dimension, position) {
    return zones.filter(zone => (dimension && zone.dimension ? plain(zone.dimension) === plain(dimension) : !isWorkZone(zone))
        && contains(zone.box, position));
}

/**
 * Whether a block may be dug or placed at a position.
 * @param {object[]} zones - the marked zones, in the order they were marked.
 * @param {string} dimension - the bot's dimension, with or without 'minecraft:'.
 * @param {{x: number, y: number, z: number}} position - where the block is, or where the new one would be.
 * @param {{action: 'dig' | 'place', block: string, persistent?: boolean, wet?: () => boolean, spills?: () => boolean}}
 *     what - block: the block dug, or the one there would then be. The rest is about a block dug, and is asked only
 *     where it matters. persistent: it is leaves a player put down. wet: water or lava would get in from above or beside.
 *     spills: water it holds, or lava, would get out.
 * @returns {{allowed: true} | {allowed: false, zone: object, reason: string}}
 */
export function verdict(zones, dimension, position, { action, block, persistent = true, wet, spills }) {
    const here = zonesAt(zones, dimension, position);
    const kept = here.filter(zone => zone.kind === 'protected');
    if (kept.length === 0) return { allowed: true };
    const working = here.filter(isWorkZone);
    const left = (work) => kept.find(zone => leftBecause(zones, work, zone));
    const about = { persistent, wet, spills };
    // a block with no known name is opened by nothing
    if (block && working.some(work => !left(work) && WORK[work.kind][action](work, block, about)))
        return { allowed: true };

    const zone = working.map(left).find(Boolean) ?? kept[0];
    const at = [position.x, position.y, position.z].map(Math.floor).join(', ');
    const named = !block ? 'that' : action === 'dig' && persistent && block.endsWith('_leaves')
        ? `${block} that a player placed` : block;
    const notes = working.map(work => {
        const other = left(work);
        if (other) return `the ${work.kind} zone "${work.name}" does not open "${other.name}", which ${leftBecause(zones, work, other)}`;
        const why = action === 'dig' && block ? WORK[work.kind].heldBack?.(work, block, about) : null;
        return `the ${work.kind} zone "${work.name}" allows ${workOf(work)[action]}, not ${why ?? named}`;
    });
    return { allowed: false, zone, reason: [`(${at}) is inside the protected zone "${zone.name}"`, ...notes].join('; ') };
}
