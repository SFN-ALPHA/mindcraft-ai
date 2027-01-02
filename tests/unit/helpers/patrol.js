// A flat world without a game: ground up to y 63, so the bot's feet are at 64, and a bot that walks at once.

import { Vec3 } from 'vec3';

export const FEET = 64;
const IDS = { gold_block: 1, diamond_ore: 2, water: 3 };

export function flatBot({ loaded = () => true } = {}) {
    const blocks = new Map();
    const key = (x, y, z) => `${x},${y},${z}`;
    const bot = {
        username: 'Jarvis',
        game: { dimension: 'overworld' },
        entity: { position: new Vec3(0.5, FEET, 0.5) },
        entities: {},
        registry: {
            blocksByName: Object.fromEntries(Object.entries(IDS).map(([name, id]) => [name, { id }])),
            entitiesByName: { zombie: {}, villager: {} },
        },
        output: '',
        interrupt_code: false,
        set: (x, y, z, name) => blocks.set(key(x, y, z), name),
        blockAt: ({ x, y, z }) => {
            if (!loaded(x, z)) return null;
            const name = blocks.get(key(x, y, z)) ?? (y < FEET ? 'stone' : 'air');
            return { name, boundingBox: name === 'air' || name === 'water' ? 'empty' : 'block' };
        },
        findBlocks: ({ matching, maxDistance }) => [...blocks]
            .filter(([, name]) => matching.includes(IDS[name]))
            .map(([at]) => new Vec3(...at.split(',').map(Number)))
            .filter(at => at.distanceTo(bot.entity.position) <= maxDistance),
    };
    return bot;
}

/** Travel that arrives at once. `blocked` columns ("x,z") cannot be reached, and every target is listed in `walked`. */
export function traveller(bot, { blocked = new Set(), after = () => {} } = {}) {
    const walked = [];
    const travel = (x, y, z) => {
        if (blocked.has(`${Math.floor(x)},${Math.floor(z)}`)) return false;
        bot.entity.position = new Vec3(x, y, z);
        walked.push(`${Math.floor(x)},${Math.floor(z)}`);
        after(walked.length);
        return true;
    };
    return { walked, travel };
}
