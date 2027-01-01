// The zones the owner has marked, as pure functions: which hold a position, and whether a block may be dug or
// placed there. guard.js asks these. A zone is { name, kind: 'protected' | 'farm' | 'storage', dimension, box, crop? },
// its box two corners in whole block coordinates, both inside. Only 'protected' refuses anything: a farm is an
// exception to it for the farm's own work, and storage is for later.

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

/** Whether the block at a position, or the block a point is in, is inside a box. */
export function contains(box, position) {
    return [position.x, position.y, position.z].every((value, i) => {
        const at = Math.floor(value);
        return at >= Math.min(box[0][i], box[1][i]) && at <= Math.max(box[0][i], box[1][i]);
    });
}

const plain = (dimension) => String(dimension).replace(/^minecraft:/, '');

/** The zones holding a position. A dimension that is not known, of either, may be this one, so the zone counts. */
export function zonesAt(zones, dimension, position) {
    return zones.filter(zone => (!dimension || !zone.dimension || plain(zone.dimension) === plain(dimension))
        && contains(zone.box, position));
}

// a farm's own work: taking and sowing its crop, and making the farmland under it. Not digging the farmland up
function farmAllows(zone, action, block) {
    if (block === 'farmland') return action === 'place';
    if (!block || !isCrop(block)) return false;
    return !zone.crop || cropBlock(zone.crop) === cropBlock(block);
}

/**
 * Whether a block may be dug or placed at a position.
 * @param {object[]} zones - the marked zones.
 * @param {string} dimension - the bot's dimension, with or without 'minecraft:'.
 * @param {{x: number, y: number, z: number}} position - where the block is, or where the new one would be.
 * @param {{action: 'dig' | 'place', block: string}} what - block: the block dug, or the one there would then be.
 * @returns {{allowed: true} | {allowed: false, zone: object, reason: string}}
 */
export function verdict(zones, dimension, position, { action, block }) {
    const here = zonesAt(zones, dimension, position);
    const zone = here.find(z => z.kind === 'protected');
    if (!zone || here.some(z => z.kind === 'farm' && farmAllows(z, action, block))) return { allowed: true };
    const at = [position.x, position.y, position.z].map(Math.floor).join(', ');
    return { allowed: false, zone, reason: `(${at}) is inside the protected zone "${zone.name}"` };
}
