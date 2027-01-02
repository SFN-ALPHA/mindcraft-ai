// Carrying out a plan over many chests, and counting many of them: the work a chain of model turns could not do. A
// plan is a list of numbered steps, each one item from a chest, the inventory to a chest, or a chest to a chest. A run
// walks the room once for each load the bot can carry, and records what it finds in every chest it opens.

import { walkOrder } from './room.js';
import { closeStray, hasTag, identity, kin, onMe, plain, splitLabel } from './stacks.js';

/** The visits of a store or fetch plan, in walking order, as steps. */
export function visitSteps(route, direction) {
    return route.flatMap(stop => stop.visits).flatMap(visit => visit.items.map(({ name, count }) =>
        ({ item: name, count, from: direction === 'fetch' ? visit.chest : null,
            to: direction === 'store' ? visit.chest : null })));
}

// what of a chest a plan was made from: its place, its label and what it held. Not when it was counted, since a count
// that finds the same does not change the plan
const signature = (chest) => JSON.stringify(chest ? [chest.positions, chest.label, chest.source, chest.meaning ?? null,
    !!chest.missing, chest.stock && [Object.entries(chest.stock.items).sort(), chest.stock.free]] : null);

export const chestsById = (registry) => new Map((registry.chests().chests ?? []).map(chest => [chest.id, chest]));

const idsOf = (steps) => [...new Set(steps.flatMap(step => [step.from, step.to]).filter(Boolean))];

/** The state of the chests the steps use. */
export function snapshot(registry, steps) {
    const chests = chestsById(registry);
    return new Map(idsOf(steps).map(id => [id, signature(chests.get(id))]));
}

/** The chests of these steps that are not as they were when the plan was made. */
export function changedSince(registry, steps, taken) {
    const now = snapshot(registry, steps);
    return [...now].filter(([id, state]) => taken.get(id) !== state).map(([id]) => id);
}

export const dimensionOf = (bot) => String(bot.game.dimension).replace(/^minecraft:/, '');

/** Where the bot is, as the plans take it. */
export function standing(bot) {
    const { x, y, z } = bot.entity.position;
    return { x, y, z, dimension: dimensionOf(bot) };
}

const held = (bot, label) => {
    const { name, tag } = splitLabel(label);
    return bot.inventory.items().filter(stack => stack.name === name && (!tag || hasTag(stack, tag)))
        .reduce((sum, stack) => sum + stack.count, 0);
};

// how many the bot carries and wears of each, by identity or by kin
const tally = (bot, keyOf) => onMe(bot).reduce((counts, stack) =>
    counts.set(keyOf(stack), (counts.get(keyOf(stack)) ?? 0) + stack.count), new Map());

// The kinds the bot has some of beyond what this plan owes: its own. Once one of two of a kind has been used, which is
// whose can't be told.
function ownKinds(bot, holding) {
    const exact = tally(bot, identity);
    const own = tally(bot, kin);
    for (const stack of [...holding.values()].flat()) {
        const count = Math.min(stack.count, exact.get(stack.key) ?? 0);
        exact.set(stack.key, (exact.get(stack.key) ?? 0) - count);
        own.set(stack.kin, (own.get(stack.kin) ?? 0) - count);
    }
    return new Set([...own].filter(([, count]) => count > 0).map(([key]) => key));
}

// what more of each item the inventory takes, as the load is put together
function carrier(bot) {
    let empty = bot.inventory.emptySlotCount();
    const partial = new Map();
    // one that is named or worn is not counted on to take what comes from a chest
    for (const stack of bot.inventory.items().filter(plain))
        partial.set(stack.name, (partial.get(stack.name) ?? 0) + Math.max(0, (stack.stackSize ?? 64) - stack.count));
    return (label, count) => {
        const item = splitLabel(label).name;
        const size = bot.registry.itemsByName[item]?.stackSize ?? 64;
        const part = partial.get(item) ?? 0;
        const taken = Math.min(count, part + empty * size);
        const over = Math.max(0, taken - part);
        const slots = Math.ceil(over / size);
        empty -= slots;
        partial.set(item, Math.max(0, part - taken) + slots * size - over);
        return taken;
    };
}

// the jobs of one end of a load, chest by chest in walking order
function byChest(registry, bot, jobs, end) {
    const groups = new Map();
    for (const job of jobs) {
        const id = job.step[end];
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(job);
    }
    const chests = registry.chests().chests ?? [];
    const sections = registry.sections().sections ?? [];
    const order = walkOrder(chests, sections, groups.keys(), standing(bot)).flatMap(stop => stop.chests);
    const where = new Map(chests.map(chest => [chest.id, chest]));
    // a chest that is no longer there to walk to is still answered for
    for (const id of groups.keys()) if (!order.includes(id)) order.push(id);
    return order.map(id => ({ id, chest: where.get(id), jobs: groups.get(id) }));
}

const itemCounts = (jobs, amount) => jobs.reduce((items, job) => {
    const count = amount(job);
    if (count > 0) items[job.step.item] = (items[job.step.item] ?? 0) + count;
    return items;
}, {});

/** Records what came of opening a chest: what it holds, or that it is gone or can't be relied on. */
export function noteChest(registry, id, result) {
    let done = { ok: true };
    if (result.code === 'gone') done = registry.markMissing(id);
    // reshaped, or moved about in a window that closed or stopped answering
    else if (result.code === 'reshaped' || (result.ok && result.audit === null)) done = registry.markStale(id);
    else if (result.ok && result.audit) done = registry.recordAudit(id, result.audit);
    if (!done.ok) console.warn(`Could not record ${id}: ${done.error}`);
    return done;
}

// opens one chest to take from it or put into it, and records what it then holds
async function useChest(registry, world, bot, chest, items, take, options) {
    if (!chest || chest.missing) return { ok: false, error: 'that chest is not there any more' };
    if (chest.dimension !== dimensionOf(bot)) return { ok: false, error: `that chest is in the ${chest.dimension}` };
    const use = take ? world.withdrawFrom : world.depositInto;
    const result = await use(bot, chest.positions, items, options);
    const noted = noteChest(registry, chest.id, result);
    return noted.ok ? result : { ...result, unrecorded: noted.error };
}

const sentence = (text) => String(text).trim().replace(/\.$/, '');

/** How many items are in a list of stacks. */
export const total = (stacks = []) => stacks.reduce((sum, stack) => sum + stack.count, 0);

// takes a number of items off the front of a list of stacks, giving the stacks they make
function split(stacks, count) {
    const taken = [];
    let left = count;
    for (const stack of stacks) {
        const n = Math.min(left, stack.count);
        if (n <= 0) continue;
        taken.push({ ...stack, count: n });
        stack.count -= n;
        left -= n;
    }
    return taken;
}

/**
 * Carries out steps, as many at a time as the bot can carry: it takes a load from the sources, then puts it where it
 * belongs. What an earlier run took and never delivered goes first, and what can't be delivered goes back to where
 * it came from. Stops when the bot is interrupted, or when a chest window can't be relied on.
 * @param steps [{ n, item, count, from: chest id or null, to: chest id or null }], count being what is still to take
 * @param holding Map of step n to [{ name, key, kin, slot, count, damage, rival }], the very stacks taken for a step
 *   and still carried. It is kept up to date as things move, so that nothing is forgotten however the run ends
 * A step's item may be name#tag, for one kind of it.
 * @returns { results: Map of n to { got, put, back, why }, stopped, broken, touched: Set of chest ids, said: Set of
 *   which of several was moved, unrecorded: why the registry was not told, or null }, results for every step begun
 */
export async function carryOut({ bot, registry, world }, steps, holding = new Map()) {
    const results = new Map();
    const touched = new Set();
    let broken = null;
    let unrecorded = null;
    const said = new Set();
    const halted = () => !!bot.interrupt_code || !!broken;
    const result = (step) => {
        if (!results.has(step.n)) results.set(step.n, { step, got: 0, put: 0, back: 0, why: null });
        return results.get(step.n);
    };
    const owed = (step) => total(holding.get(step.n));
    const visit = async (chest, id, items, take, options) => {
        const answer = await useChest(registry, world, bot, chest, items, take, options);
        if (answer.ok) touched.add(id);
        broken ??= answer.broken ?? null;
        unrecorded ??= answer.unrecorded ?? null;
        for (const note of Object.values(answer.said ?? {})) said.add(note);
        return answer;
    };

    // takes what has left the bot off what is held, by the very item it was
    const settle = (jobs, stacks, into) => {
        for (const { name, label = name, key, count } of stacks) {
            let left = count;
            for (const job of jobs) {
                if (job.step.item !== label) continue;
                const held = (holding.get(job.step.n) ?? []).filter(stack => stack.key === key);
                const n = total(split(held, left));
                if (into) result(job.step)[into] += n;
                left -= n;
            }
        }
        for (const job of jobs) {
            const rest = (holding.get(job.step.n) ?? []).filter(stack => stack.count > 0);
            if (rest.length > 0) holding.set(job.step.n, rest);
            else holding.delete(job.step.n);
        }
    };

    // What a run cut off in mid-move may or may not have delivered is not left owed on a guess, or the next run would
    // send whatever of the kind is on the bot in its place. With the inventory fresh from the server, what has left the
    // bot is counted; without, all that was in doubt is given up.
    const doubted = (jobs, answer, had) => {
        const now = tally(bot, kin);
        return Object.entries(answer.unsure ?? {}).flatMap(([label, doubt]) => {
            let left = doubt;
            // of each kind, how many have left the bot beyond those counted as moved
            const gone = new Map();
            return jobs.filter(job => job.step.item === label).flatMap(job => holding.get(job.step.n) ?? [])
                .flatMap(stack => {
                    if (!gone.has(stack.kin)) gone.set(stack.kin, !answer.fresh ? Infinity : (had.get(stack.kin) ?? 0)
                        - total(answer.stacks?.filter(moved => moved.kin === stack.kin)) - (now.get(stack.kin) ?? 0));
                    const count = Math.min(left, stack.count, gone.get(stack.kin));
                    if (count <= 0) return [];
                    left -= count;
                    gone.set(stack.kin, gone.get(stack.kin) - count);
                    return [{ label, key: stack.key, count }];
                });
        });
    };

    // a stack can have grown between the look and the move, and then all of it goes
    const surplus = (answer, meant, id) => {
        for (const [item, count] of Object.entries(answer.moved ?? {}))
            if (count > meant[item]) said.add(`${count - meant[item]} more ${item} than planned went into ${id}.`);
    };

    // puts what is held for some steps into the chest at one end of them: 'to', or 'from' to give it back
    const unload = async (waiting, end) => {
        const jobs = waiting.map(step => ({ step }));
        for (const { chest, id, jobs: there } of byChest(registry, bot, jobs, end)) {
            if (halted()) break;
            const exact = {};
            for (const job of there)
                for (const stack of holding.get(job.step.n) ?? [])
                    (exact[stack.label ?? stack.name] ??= []).push({ ...stack });
            const items = Object.fromEntries(Object.entries(exact).map(([name, stacks]) => [name, total(stacks)]));
            const had = tally(bot, kin);
            const answer = await visit(chest, id, items, false, { exact });
            settle(there, answer.stacks ?? [], end === 'to' ? 'put' : 'back');
            settle(there, answer.missing ?? []);
            surplus(answer, items, id);
            const before = new Map(there.map(job => [job.step.n, owed(job.step)]));
            settle(there, doubted(there, answer, had));
            for (const job of there) {
                const done = result(job.step);
                const name = job.step.item;
                const lost = before.get(job.step.n) - owed(job.step);
                if (lost > 0) {
                    done.why = answer.fresh
                        ? `${lost} ${name} are not on me any more, so they are in ${id} or on the ground by it `
                            + `(${answer.broken})`
                        : `I can't tell whether ${lost} ${name} reached ${id} (${answer.broken}), so I send nothing `
                            + `in their place: look in ${id} and at what I carry`;
                } else if (answer.missing?.some(stack => (stack.label ?? stack.name) === name)) {
                    done.why = sentence(answer.why[name]);
                } else if (answer.unsure?.[name] && owed(job.step) > 0) {
                    done.why = `none of it left me: ${answer.broken}`;
                } else if (owed(job.step) > 0 && !bot.interrupt_code && end === 'to') {
                    done.why = answer.ok ? `${id} did not take ${owed(job.step)}: ${sentence(answer.why?.[name]
                        ?? answer.broken ?? 'there is no room')}` : sentence(answer.error);
                }
            }
        }
    };

    const deliver = async (waiting) => {
        await unload(waiting.filter(step => owed(step) > 0), 'to');
        const failed = waiting.filter(step => step.from && owed(step) > 0 && results.get(step.n)?.why);
        await unload(failed, 'from');
    };

    // until a window left open is closed, the inventory does not show what is carried
    await closeStray(bot);
    await deliver(steps);
    const left = new Map(steps.map(step => [step.n, step.count]));
    // a step whose earlier load could not be delivered is not fetched for again
    let waiting = steps.filter(step => step.count > 0 && !results.get(step.n)?.why);
    while (waiting.length > 0 && !halted()) {
        const room = carrier(bot);
        const spare = new Map();
        const load = [];
        const later = [];
        for (const step of waiting) {
            if (!step.from) {
                // what is carried already: no more than is there once the other steps have theirs
                if (!spare.has(step.item)) spare.set(step.item, held(bot, step.item));
                const carried = Math.min(left.get(step.n), spare.get(step.item));
                spare.set(step.item, spare.get(step.item) - carried);
                left.set(step.n, 0);
                const done = result(step);
                done.got = carried;
                if (carried < step.count) done.why = carried > 0 ? `I only had ${carried}` : 'I carry none';
                if (carried > 0) load.push({ step, carried });
                continue;
            }
            const want = room(step.item, left.get(step.n));
            if (want > 0) load.push({ step, want, carried: 0 });
            if (want < left.get(step.n)) later.push(step);
        }
        if (load.length === 0) {
            for (const step of later) result(step).why ??= 'I have no room to carry it';
            break;
        }

        const pickups = byChest(registry, bot, load.filter(job => job.step.from), 'from');
        for (const { chest, id, jobs } of pickups) {
            if (halted()) break;
            // all that is meant to leave this chest, over every load: short of that, which of unlike stacks to take
            // would be a choice
            const wanted = {};
            const ends = {};
            for (const step of waiting) {
                if (step.from !== id) continue;
                wanted[step.item] = (wanted[step.item] ?? 0) + left.get(step.n);
                (ends[step.item] ??= new Set()).add(step.to);
            }
            // unlike stacks bound for two places would have to be shared out by chance
            for (const [item, places] of Object.entries(ends)) if (places.size > 1) wanted[item] = 0;
            const own = ownKinds(bot, holding);
            const answer = await visit(chest, id, itemCounts(jobs, job => job.want), true, { wanted });
            const moved = { ...answer.moved };
            const landed = (answer.stacks ?? []).map(stack => ({ ...stack, rival: own.has(stack.kin) }));
            for (const job of jobs) {
                const done = result(job.step);
                const name = job.step.item;
                job.carried = Math.min(job.want, moved[name] ?? 0);
                done.got += job.carried;
                if (job.carried > 0) {
                    moved[name] -= job.carried;
                    if (job.step.to) {
                        holding.set(job.step.n, [...holding.get(job.step.n) ?? [],
                            ...split(landed.filter(stack => (stack.label ?? stack.name) === name), job.carried)]);
                    }
                }
                if (answer.unsure?.[name]) {
                    left.set(job.step.n, 0);
                    done.why = `I can't tell where ${answer.unsure[name]} ${name} went, to me or still in ${id} `
                        + `(${answer.broken})`;
                    continue;
                }
                if (bot.interrupt_code && job.carried === 0) continue;
                left.set(job.step.n, left.get(job.step.n) - job.carried);
                if (job.carried === job.want || halted()) continue;
                // short here: there is no use coming back for the rest
                left.set(job.step.n, 0);
                const reason = answer.why?.[name];
                done.why = answer.ok ? `only ${done.got} could be taken from ${id}${reason ? `: ${reason}` : ''}`
                    : sentence(answer.error);
            }
            // a stack can grow between the look and the pick-up, and then all of it comes
            for (const [item, more] of Object.entries(moved))
                if (more > 0) said.add(`${more} more ${item} than planned came out of ${id} with it, and are on me.`);
        }

        // what the bot had of its own is put away by name
        const own = load.filter(job => !job.step.from && job.step.to);
        for (const { chest, id, jobs } of byChest(registry, bot, own, 'to')) {
            if (halted()) break;
            const wanted = {};
            for (const step of steps) if (!step.from) wanted[step.item] = (wanted[step.item] ?? 0) + step.count;
            const items = itemCounts(jobs, job => job.carried);
            const answer = await visit(chest, id, items, false, { wanted });
            surplus(answer, items, id);
            const moved = { ...answer.moved };
            for (const job of jobs) {
                const done = result(job.step);
                const name = job.step.item;
                const put = Math.min(job.carried, moved[name] ?? 0);
                done.put += put;
                if (put > 0) moved[name] -= put;
                if (put === job.carried || bot.interrupt_code) continue;
                done.why = answer.unsure?.[name] ? `I can't tell whether ${answer.unsure[name]} reached ${id}`
                    : answer.ok ? `${id} did not take ${job.carried - put}: ${sentence(answer.why?.[name]
                        ?? answer.broken ?? 'there is no room')}` : sentence(answer.error);
            }
        }
        await deliver(load.filter(job => job.step.from && job.step.to).map(job => job.step));

        // a step that could not be put away is not fetched again
        waiting = later.filter(step => left.get(step.n) > 0 && !(results.get(step.n)?.why));
    }
    return { results, stopped: !!bot.interrupt_code, broken, touched, said, unrecorded };
}

/**
 * Counts the chests of an audit plan in turn and records each.
 * @returns { counted: [ids], failed: [{ id, why }], stopped }
 */
export async function countAll({ bot, registry, world }, visits) {
    const counted = [];
    const failed = [];
    for (const { chest, positions } of visits) {
        if (bot.interrupt_code) break;
        const answer = await world.countContainer(bot, positions);
        if (bot.interrupt_code && !answer.ok) break;
        if (!answer.ok) noteChest(registry, chest, answer);
        const recorded = answer.ok ? registry.recordAudit(chest, answer) : answer;
        if (recorded.ok) counted.push(chest);
        else failed.push({ id: chest, why: sentence(recorded.error) });
    }
    return { counted, failed, stopped: !!bot.interrupt_code };
}
