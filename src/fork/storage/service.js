// The registry as a running agent has it: opened with the game's item names, and told what is in every chest the bot
// closes, so that it learns from upstream's chest commands and from generated code as well as from its own.

import { StorageRegistry } from './registry.js';
import { guardHands } from '../hands.js';
import { contents } from './stacks.js';

/** The registry of the world the agent is in. The item names are read once the bot has joined. */
export function openStorage(agent, options) {
    return StorageRegistry.open(agent, {
        items: () => Object.keys(agent.bot?.registry?.itemsByName ?? {}),
        stackSize: (name) => agent.bot?.registry?.itemsByName[name]?.stackSize ?? 64,
        ...options,
    });
}

const registries = new WeakMap();

/** The registry of a bot whose chests are watched: for the skills, which have the bot and no agent. */
export const registryOf = (bot) => registries.get(bot) ?? null;

/** Records the contents of every registered chest as it is closed, and guards the hands: see guardHands. */
export function watchChests(bot, registry, running) {
    registries.set(bot, registry);
    // which block a window belongs to is only known by whoever opened it
    const opened = new WeakMap();
    const noting = (open) => async function (target, ...rest) {
        const window = await open.call(this, target, ...rest);
        if (target?.position) opened.set(window, target.position);
        return window;
    };
    const wrap = () => {
        const container = bot.openContainer;
        const noted = noting(container);
        // mineflayer gives the one function under three names, and generated code may use any of them
        for (const name of ['openChest', 'openDispenser']) if (bot[name] === container) bot[name] = noted;
        bot.openContainer = noted;
        // the skills open a chest as a block, since openContainer refuses the names of copper chests
        if (bot.openBlock) bot.openBlock = noting(bot.openBlock);
    };
    guardHands(bot, running);
    // mineflayer's own plugins are not in place until the version is known
    if (bot.openContainer) wrap();
    else bot.once('inject_allowed', wrap);

    bot.on('windowClose', (window) => {
        const position = window && opened.get(window);
        if (!position || !registry.enabled) return;
        try {
            const { x, y, z } = position;
            const dimension = String(bot.game.dimension).replace(/^minecraft:/, '');
            const at = { x, y, z, dimension };
            // a chest nobody has scanned is left alone
            if (registry.chests(at).chests?.length === 1) registry.recordAudit(at, contents(window, bot.registry));
        } catch (err) {
            console.warn('Could not record what was in a chest:', err);
        }
    });
}
