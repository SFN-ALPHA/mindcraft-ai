// The rules of storage: which chest an item goes to, what the bot keeps, where to fetch from, and what an
// unlabelled chest looks like it is for. Nothing here changes the registry or touches the game.
// `view` is { chests, stock, catalog, keep, stackSize }.

import { MISC, fits } from './labels.js';

// what the bot holds on to when told to store everything; `count` is per item name
export const DEFAULT_KEEP = Object.freeze([
    { name: 'tools', count: 'all', items: ['*_pickaxe', '*_axe', '*_shovel', '*_hoe', 'shears', 'flint_and_steel',
        'fishing_rod', 'brush'] },
    { name: 'weapons', count: 'all', items: ['*_sword', '*_spear', 'bow', 'crossbow', 'trident', 'mace', 'shield',
        'arrow', 'spectral_arrow', 'tipped_arrow'] },
    { name: 'armor', count: 'all', items: ['*_helmet', '*_chestplate', '*_leggings', '*_boots', 'elytra'] },
    // ready to eat and nothing precious or harmful, which is not the same as the food category
    { name: 'food', count: 16, items: ['bread', 'apple', 'baked_potato', 'carrot', 'golden_carrot', 'melon_slice',
        'pumpkin_pie', 'cookie', 'sweet_berries', 'glow_berries', 'dried_kelp', 'mushroom_stew', 'rabbit_stew',
        'beetroot_soup', 'cooked_*'] },
    { name: 'seeds and saplings', count: 16, items: ['*_seeds', 'pitcher_pod', 'potato', 'nether_wart', '*_sapling',
        'mangrove_propagule'] },
].map(rule => Object.freeze({ ...rule, items: Object.freeze(rule.items) })));

export const number = (id) => Number(id.slice(1));
const byName = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function distance(chest, from) {
    if (!from) return 0;
    const [x, y, z] = chest.positions[0];
    return Math.hypot(x - from.x, y - from.y, z - from.z);
}

// the bot can't walk to another dimension, so chests there are no use to it
const reachable = (chest, from) =>
    !chest.missing && (!from?.dimension || chest.dimension === from.dimension.replace(/^minecraft:/, ''));

const visit = (chest, items) => ({
    chest: chest.id, positions: chest.positions.map(p => [...p]), dimension: chest.dimension,
    items: [...items].sort(([a], [b]) => byName(a, b)).map(([name, count]) => ({ name, count })),
});

/** The first keep rule an item falls under, or null. */
export function keepRule(view, item) {
    return view.keep.find(rule => rule.items.some(entry => entry.startsWith('category:')
        ? view.catalog.categoryOf(item) === view.catalog.parse(entry).category
        : fits(entry, item))) ?? null;
}

/** The chests labelled for an item, the one to use first at the front. Full ones are there too. */
export function chestsFor(view, item, { from, space = view.stock } = {}) {
    return view.chests.flatMap(chest => {
        if (!chest.label || !reachable(chest, from)) return [];
        const tier = view.catalog.tier(view.catalog.parse(chest.label), item);
        if (tier === null) return [];
        const stock = space[chest.id];
        // after a change or before an audit the room is not known, so the chest is tried
        const known = !!stock && !stock.stale;
        const full = known && stock.free === 0 && !(stock.room[item] > 0);
        const holds = !full && (stock?.items[item] ?? 0) > 0;
        return [{ chest, tier, full, holds, free: known ? stock.free : -1, distance: distance(chest, from) }];
    }).sort((a, b) => a.tier - b.tier || b.holds - a.holds || b.free - a.free || a.distance - b.distance
        || number(a.chest.id) - number(b.chest.id));
}

// puts as much as fits in a chest, on the plan's own copy of its room
function fill(stock, item, count, stack) {
    if (!stock || stock.stale) return count;
    const partial = stock.room[item] ?? 0;
    const taken = Math.min(count, partial + stock.free * stack);
    // what the stacks already there can't take goes into free slots, and the last of those has room left
    const over = Math.max(0, taken - partial);
    const slots = Math.ceil(over / stack);
    stock.room[item] = Math.max(0, partial - taken) + slots * stack - over;
    stock.free -= slots;
    return taken;
}

/**
 * What to put where. With `only`, a list of item or category names, just those are stored and the keep list does
 * not apply; without it, everything the keep list lets go.
 * @returns { visits, keep: [{ name, count, reason }], homeless: [{ name, count, reason }], unknown }
 */
export function storePlan(view, inventory, { from, only } = {}) {
    const asked = only?.map(word => ({ word, want: view.catalog.resolve(word) }));
    const space = Object.fromEntries(Object.entries(view.stock)
        .map(([id, stock]) => [id, { ...stock, room: { ...stock.room } }]));
    const visits = new Map();
    const keep = [];
    const homeless = [];
    for (const item of Object.keys(inventory).sort(byName)) {
        let left = Math.floor(inventory[item]);
        if (!(left > 0)) continue;
        if (asked) {
            if (!asked.some(({ want }) => want && view.catalog.isOf(item, want))) continue;
        } else {
            const rule = keepRule(view, item);
            if (rule) {
                const held = rule.count === 'all' ? left : Math.min(left, rule.count);
                if (held > 0) keep.push({ name: item, count: held, reason: rule.name });
                left -= held;
            }
        }
        if (left === 0) continue;
        const chests = chestsFor(view, item, { from, space });
        for (const { chest, full } of chests) {
            if (left === 0) break;
            if (full) continue;
            const taken = fill(space[chest.id], item, left, view.stackSize(item));
            if (taken === 0) continue;
            if (!visits.has(chest.id)) visits.set(chest.id, { chest, items: new Map() });
            visits.get(chest.id).items.set(item, taken);
            left -= taken;
        }
        if (left > 0)
            homeless.push({ name: item, count: left,
                reason: chests.length > 0 ? 'the chests for it are full' : 'no chest is labelled for it' });
    }
    return {
        visits: [...visits.values()].sort((a, b) => number(a.chest.id) - number(b.chest.id))
            .map(({ chest, items }) => visit(chest, items)),
        keep,
        homeless,
        unknown: (asked ?? []).filter(({ want }) => !want).map(({ word }) => word),
    };
}

/**
 * Where to take things from, in as few chests as can be found by always taking next the chest that covers the
 * most of what is still wanted.
 * @param wants [{ name, count }], the name an item or a category; without a count, all there is
 * @returns { visits, short: [{ name, wanted, found }], unknown }
 */
export function fetchPlan(view, wants, { from } = {}) {
    const unknown = [];
    const asked = [];
    for (const { name, count } of wants) {
        const want = view.catalog.resolve(name);
        if (!want) unknown.push(name);
        else asked.push({ name: want.key, want, wanted: count ?? 'all', left: count ?? Infinity, found: 0 });
    }
    let chests = view.chests.filter(chest => reachable(chest, from) && view.stock[chest.id])
        .map(chest => ({ chest, distance: distance(chest, from), items: view.stock[chest.id].items }))
        .sort((a, b) => a.distance - b.distance || number(a.chest.id) - number(b.chest.id));
    for (const one of asked) {
        const there = chests.reduce((sum, { items }) => sum + Object.entries(items)
            .reduce((n, [item, count]) => n + (view.catalog.isOf(item, one.want) ? count : 0), 0), 0);
        one.reach = Math.min(one.left, there);
    }

    // what a chest would give, without taking it
    const offer = ({ items }) => {
        const taken = new Map();
        const parts = asked.map(one => {
            let given = 0;
            for (const item of Object.keys(items).sort(byName)) {
                if (!view.catalog.isOf(item, one.want)) continue;
                const n = Math.min(one.left - given, items[item] - (taken.get(item) ?? 0));
                if (n <= 0) continue;
                taken.set(item, (taken.get(item) ?? 0) + n);
                given += n;
            }
            return given;
        });
        const score = asked.reduce((sum, one, i) => sum + (one.reach > 0 ? parts[i] / one.reach : 0), 0);
        return { taken, parts, score };
    };

    const visits = [];
    for (;;) {
        let best = null;
        for (const entry of chests) {
            const offered = offer(entry);
            if (offered.score > (best?.score ?? 0)) best = { entry, ...offered };
        }
        if (!best) break;
        asked.forEach((one, i) => {
            one.left -= best.parts[i];
            one.found += best.parts[i];
        });
        visits.push(visit(best.entry.chest, best.taken));
        chests = chests.filter(entry => entry !== best.entry);
    }
    const short = asked.filter(one => one.wanted === 'all' ? one.found === 0 : one.found < one.wanted)
        .map(({ name, wanted, found }) => ({ name, wanted, found }));
    return { visits, short, unknown };
}

/**
 * A label for each unlabelled chest that has been audited: the one item, or else the one category, that at least
 * `share` of what it holds falls under, or else misc. An empty chest gets none.
 * @returns [{ chest, positions, dimension, label, kind: 'item'|'category'|'misc'|'none', share, total }]
 */
export function suggestLabels(view, { share = 0.7 } = {}) {
    const most = (counts) => [...counts].sort(([a, m], [b, n]) => n - m || byName(a, b))[0];
    return view.chests.filter(chest => !chest.label && !chest.missing && view.stock[chest.id])
        .sort((a, b) => number(a.id) - number(b.id))
        .map(chest => {
            const items = Object.entries(view.stock[chest.id].items);
            const total = items.reduce((sum, [, count]) => sum + count, 0);
            const found = (label, kind, part) => ({ chest: chest.id, positions: chest.positions.map(p => [...p]),
                dimension: chest.dimension, label, kind, share: total ? part / total : 0, total });
            if (total === 0) return found(null, 'none', 0);
            const [item, of_item] = most(items);
            if (of_item >= share * total) return found(item, 'item', of_item);
            const categories = new Map();
            for (const [name, count] of items) {
                const category = view.catalog.categoryOf(name);
                categories.set(category, (categories.get(category) ?? 0) + count);
            }
            const [category, of_category] = most(categories);
            if (of_category >= share * total && category !== MISC)
                return found(category, 'category', of_category);
            return found(MISC, 'misc', total);
        });
}
