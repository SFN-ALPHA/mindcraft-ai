// Who may use the bot's hands. mineflayer sends the clicks of equipping, dropping and eating to whatever window is
// open, by the inventory's own slot numbers, so with a chest open they move whatever the chest has there. A window
// that is in use is left alone and the call fails; one that was left open is closed first.

import { closeStray } from './storage/stacks.js';

const HANDS = ['equip', 'unequip', 'toss', 'tossStack', 'consume'];
// a refusal that came at once would let a caller that tries again leave no time for anything else
const REFUSAL_MS = 50;
// a window and its contents follow the click for them within this: mineflayer stops waiting after 4 s
const OPEN_MS = 5000;
// what guardHands keeps of a bot
const guarded = new WeakMap();
// since when each window has been seen without its contents
const empty = new WeakMap();

const overdue = (window) => {
    if (!empty.has(window)) empty.set(window, Date.now());
    return Date.now() - empty.get(window) >= OPEN_MS;
};

/** Whether a window that is open, or on its way, is somebody's: then the hands are refused. */
export function handsBusy(bot) {
    // the storage engine's, from before it is open
    if (bot.chest_held) return true;
    const window = bot.currentWindow;
    if (!window) return false;
    // One whose contents are still to come has only just been asked for. One they never come for, as when mineflayer
    // can't read an item among them, would stay like that for good, and counts as left open
    if (!window.close) return !overdue(window);
    // one that an action clicked for is that action's until it ends
    const state = guarded.get(bot);
    const owner = state?.owners.get(window);
    return !!owner && owner === state.running();
}

/**
 * Has the bot's hand calls fail while a window is in use, and close one that was left open before they go on.
 * @param running returns what stands for the action that is running, a new value for each, or null with none
 */
export function guardHands(bot, running = () => null) {
    const state = { owners: new WeakMap(), running, calls: new Set(), click: null };
    guarded.set(bot, state);
    // A window can land after another action has taken over from the one that asked for it, so it goes to whoever
    // clicked. One nobody clicked for goes to whoever runs as it arrives
    bot.on?.('windowOpen', (window) => {
        const { click } = state;
        state.click = null;
        state.owners.set(window, click && Date.now() - click.at < OPEN_MS ? click.by : running());
    });
    const guard = () => {
        // every window mineflayer asks for, it asks for with one of these
        for (const name of ['activateBlock', 'activateEntity']) {
            const real = bot[name];
            if (!real) continue;
            bot[name] = function (...args) {
                state.click = { by: running(), at: Date.now() };
                return real.apply(this, args);
            };
        }
        for (const name of HANDS) {
            const real = bot[name];
            if (!real) continue;
            bot[name] = async function (...args) {
                // closing takes a moment, in which another window can be on its way
                for (;;) {
                    if (handsBusy(bot)) {
                        await new Promise(resolve => setTimeout(resolve, REFUSAL_MS));
                        throw Object.assign(new Error('my hands are busy with a window that is in use'),
                            { handsBusy: true });
                    }
                    if (!bot.currentWindow) break;
                    await closeStray(bot);
                }
                const call = real.apply(this, args);
                state.calls.add(call);
                try {
                    return await call;
                } finally {
                    state.calls.delete(call);
                }
            };
        }
    };
    // mineflayer's own plugins are not in place until the version is known
    if (bot.equip) guard();
    else bot.once?.('inject_allowed', guard);
}

/**
 * For the storage engine, which is about to open a chest: the hands are refused from here. A call under way is let
 * finish first, since what it has still to click would land in the chest.
 */
export async function takeHands(bot) {
    bot.chest_held = true;
    const calls = guarded.get(bot)?.calls;
    while (calls?.size > 0 && !bot.interrupt_code) await bot.waitForTicks(1);
}

export const freeHands = (bot) => void (bot.chest_held = false);

/** A meal waits for a window that is in use, and one that fails leaves the plugin fit to try again. */
export function guardMeals(bot) {
    const eat = bot.autoEat.eat;
    bot.autoEat.eat = async (...args) => {
        if (handsBusy(bot)) return false;
        try {
            return await eat(...args);
        } catch (err) {
            // the plugin would go on thinking it is eating, for good
            bot.autoEat.isEating = false;
            throw err;
        }
    };
}

/**
 * For a plugin that equips without anybody waiting for it, as the armor manager does from a timer: a refusal would be
 * nobody's to catch, and end the process. The plugin is loaded so that its equip takes no for an answer.
 */
export const acceptingRefusal = (plugin) => (bot, options) => plugin(new Proxy(bot, {
    get: (target, name) => name !== 'equip' ? Reflect.get(target, name)
        : (...args) => target.equip(...args).catch(err => {
            if (!err.handsBusy) throw err;
        }),
}), options);
