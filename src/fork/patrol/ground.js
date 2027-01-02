// The standAt that buildArea asks, read from the world the bot has loaded: the height of the feet in a column,
// nearest to the one asked for. A column in a chunk that is not loaded is counted, so that a plan can say so
// instead of taking it for a wall.

import { Vec3 } from 'vec3';

// how far above and below the height asked for a column is searched
const SEARCH = 16;
const WATER = new Set(['water', 'bubble_column', 'seagrass', 'tall_seagrass', 'kelp', 'kelp_plant']);
const HARMFUL = new Set(['lava', 'fire', 'soul_fire', 'cactus', 'magma_block', 'campfire', 'soul_campfire',
    'powder_snow', 'sweet_berry_bush', 'wither_rose', 'pointed_dripstone', 'cobweb']);
// too high to step onto, or something that opens from under the feet
const NO_FLOOR = /_(fence|fence_gate|wall|door)$/;
// the bot opens these on its way. An iron door stays shut
const OPENS = /^(?!iron_)\w+_(door|fence_gate)$/;

const readerOf = (bot) => (x, y, z) => bot.blockAt(new Vec3(x, y, z), false);

const holds = (block) => block?.boundingBox === 'block' && !HARMFUL.has(block.name) && !NO_FLOOR.test(block.name);
const passable = (block) => !!block && !HARMFUL.has(block.name) && !WATER.has(block.name)
    && (OPENS.test(block.name) || (block.boundingBox === 'empty' && !block.getProperties?.().waterlogged));

/**
 * @param {Object} bot
 * @param {Object} [options]
 * @param {Function} [options.readBlock] - (x, y, z) to { name, boundingBox }, or null where nothing is loaded.
 * @returns {Function} (x, z, nearY) to the height the bot can stand at or null, with `unloaded`, the columns missed.
 */
export function standAt(bot, { readBlock = readerOf(bot) } = {}) {
    const unloaded = new Set();
    const stand = (x, z, nearY) => {
        const near = Math.floor(nearY);
        if (!readBlock(x, near, z)) {
            unloaded.add(`${x},${z}`);
            return null;
        }
        for (let away = 0; away <= SEARCH; away++)
            for (const y of away ? [near + away, near - away] : [near])
                if (passable(readBlock(x, y, z)) && passable(readBlock(x, y + 1, z)) && holds(readBlock(x, y - 1, z)))
                    return y;
        return null;
    };
    stand.unloaded = unloaded;
    return stand;
}
