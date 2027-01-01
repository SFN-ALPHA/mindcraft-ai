// Plans for walking the room: what to count, how to tidy it, and how to carry out moves the owner or the model asks
// for. Plans are data, in walking order; nothing is changed until real moves are reported back through an audit.

import { saidLabel, wordOf, byName } from './meaning.js';
import { chestsFor, fill } from './plans.js';
import { findSections, namedSections, walkOrder } from './room.js';
import { capLines, plural } from './report.js';

const MOST_MOVES = 40;
const MOST_ASKED = 50;

const number = (id) => Number(id.slice(1));
const dimensionOf = (from) => from?.dimension?.replace(/^minecraft:/, '');
const reachable = (view, from) => view.chests.filter(chest => !chest.missing
    && (!from?.dimension || chest.dimension === dimensionOf(from)));

// the current counts, to be changed as the plan goes
const spaceOf = (view) => Object.fromEntries(Object.entries(view.stock)
    .filter(([, stock]) => !stock.stale)
    .map(([id, stock]) => [id, { ...stock, items: { ...stock.items }, room: { ...stock.room } }]));

/**
 * The chests that want counting: never counted, changed since, or counted longer than `maxAge` ms ago. With
 * `onlyStale` those never counted are left out.
 * @returns { visits: [{ chest, positions, dimension, section, why: 'never'|'changed'|'old' }], summary }
 */
export function auditPlan(view, sections, { from, maxAge, section, onlyStale = false, now } = {}) {
    if (maxAge !== undefined && !(Number.isFinite(maxAge) && maxAge >= 0))
        throw new Error('A greatest age must be a number of milliseconds.');
    const asked = section ? new Set(namedSections(sections, section).flatMap(one => one.chests)) : null;
    const scope = reachable(view, from).filter(chest => !asked || asked.has(chest.id));
    const why = new Map();
    let left_out = 0;
    for (const chest of scope) {
        const stock = view.stock[chest.id];
        if (!stock && onlyStale) left_out++;
        else if (!stock) why.set(chest.id, 'never');
        else if (stock.stale) why.set(chest.id, 'changed');
        else if (maxAge !== undefined && now - stock.at > maxAge) why.set(chest.id, 'old');
    }
    const chests = new Map(scope.map(chest => [chest.id, chest]));
    const route = walkOrder(view.chests, sections, why.keys(), from);
    const visits = route.flatMap(stop => stop.chests.map(id => ({ chest: id,
        positions: chests.get(id).positions.map(p => [...p]), dimension: chests.get(id).dimension,
        section: stop.section, why: why.get(id) })));
    const note = left_out > 0 ? ` ${plural(left_out, 'chest')} never counted left out.` : '';
    const summary = (visits.length === 0 ? `None of ${plural(scope.length, 'chest')} needs counting.`
        : `${visits.length} of ${plural(scope.length, 'chest')} need counting, `
            + `in ${plural(route.length, 'section')}.`) + note;
    return { visits, summary };
}

// moves in the order their source chests are walked past
function walked(view, sections, moves, from) {
    const order = walkOrder(view.chests, sections, moves.map(move => move.from), from).flatMap(stop => stop.chests);
    const place = new Map(order.map((id, i) => [id, i]));
    return [...moves].sort((a, b) => place.get(a.from) - place.get(b.from) || byName(a.item, b.item)
        || number(a.to) - number(b.to));
}

// puts as much of an item as fits into these chests in turn, and returns what is left over
function spread(view, space, moves, { item, count, source, chests, reason }) {
    let left = count;
    for (const chest of chests) {
        if (left === 0) break;
        if (chest.id === source.id || chest.dimension !== source.dimension) continue;
        const to = space[chest.id];
        const taken = fill(to, item, left, view.stackSize(item));
        if (taken === 0) continue;
        if (to) to.items[item] = (to.items[item] ?? 0) + taken;
        moves.push({ item, count: taken, from: source.id, to: chest.id, reason });
        left -= taken;
    }
    // what has left is not counted as free room, so the moves can be made in any order
    const held = space[source.id].items;
    held[item] -= count - left;
    if (held[item] <= 0) delete held[item];
    return left;
}

// moves of part stacks that leave a chest of the same label with one slot fewer in use
function merges(view, space, scope) {
    const groups = new Map();
    for (const chest of scope) {
        const word = space[chest.id] && wordOf(view.meaning(chest));
        if (!word) continue;
        const key = `${chest.dimension} ${word}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(chest.id);
    }
    const moves = [];
    for (const ids of groups.values()) {
        const items = [...new Set(ids.flatMap(id => Object.keys(space[id].items)))].sort(byName);
        for (const item of items) {
            const stack = view.stackSize(item);
            // the smallest part stack is moved, so that as little as possible is carried
            const holders = ids.filter(id => space[id].items[item] > 0)
                .sort((a, b) => space[a].items[item] % stack - space[b].items[item] % stack
                    || space[a].items[item] - space[b].items[item] || number(b) - number(a));
            if (stack < 2 || holders.length < 2) continue;
            const gave = new Set();
            const got = new Set();
            for (const donor of holders) {
                const loose = space[donor].items[item] % stack;
                if (got.has(donor) || loose === 0) continue;
                const takers = holders.filter(id => id !== donor && !gave.has(id) && space[id].room[item] > 0)
                    .sort((a, b) => space[b].items[item] - space[a].items[item] || number(a) - number(b));
                if (takers.reduce((sum, id) => sum + space[id].room[item], 0) < loose) continue;
                let left = loose;
                for (const taker of takers) {
                    const count = Math.min(left, space[taker].room[item]);
                    if (count === 0) break;
                    space[taker].room[item] -= count;
                    space[taker].items[item] += count;
                    moves.push({ item, count, from: donor, to: taker, reason: `fills a part stack in ${taker}` });
                    got.add(taker);
                    left -= count;
                }
                space[donor].items[item] -= loose;
                gave.add(donor);
            }
        }
    }
    return moves;
}

const moveLine = (move, i) => `${i + 1}. ${move.item} ${move.count} from ${move.from} to ${move.to}: ${move.reason}`;

function planText(title, { moves, unplaced, more }, notes, limit) {
    const head = `${title}: ${moves.length === 0 ? 'no moves' : plural(moves.length, 'move')}`
        + `${more > 0 ? `, and ${more} more: plan again once these are done` : ''}.`;
    const tail = [...notes];
    if (unplaced.length > 0) {
        const named = unplaced.slice(0, 4).map(one => `${one.item ?? 'moves'}${one.count ? ` ${one.count}` : ''}`
            + `${one.from ? ` in ${one.from}` : ''} (${one.why})`).join('; ');
        tail.push(`Not placed: ${named}${unplaced.length > 4 ? `; and ${unplaced.length - 4} more, seen by planning one section` : ''}.`);
    }
    const foot = tail.join('\n').slice(0, Math.floor(limit / 2));
    const body = capLines(moves.map(moveLine), { limit: limit - head.length - 1, foot,
        more: (n) => `${plural(n, 'more move')} not listed: plan one section at a time to see them.` });
    return [head, body].filter(Boolean).join('\n');
}

/**
 * Moves that put what is in the wrong chest where it belongs, then moves that merge part stacks of one item among
 * chests of one label. Only chests with a current count are taken from.
 * @returns { moves: [{ item, count, from, to, reason }], unplaced: [{ item, count, from, why }], more, skipped, text }
 */
export function tidyPlan(view, sections, { section, limit = MOST_MOVES, from, chars = 1500 } = {}) {
    const asked = section ? new Set(namedSections(sections, section).flatMap(one => one.chests)) : null;
    const scope = reachable(view, from).filter(chest => !asked || asked.has(chest.id))
        .sort((a, b) => number(a.id) - number(b.id));
    const space = spaceOf(view);
    const wrong = [];
    const unplaced = [];
    for (const chest of scope) {
        const meaning = view.meaning(chest);
        if (!space[chest.id] || !wordOf(meaning)) continue;
        for (const [item, count] of Object.entries(view.stock[chest.id].items).sort(([a], [b]) => byName(a, b))) {
            if (count === 0 || view.catalog.tier(meaning, item) !== null) continue;
            const chests = chestsFor(view, item, { from, space }).map(one => one.chest);
            const left = spread(view, space, wrong, { item, count, source: chest, chests,
                reason: `does not belong in ${chest.id} (${saidLabel(view, chest)})` });
            if (left > 0) unplaced.push({ item, count: left, from: chest.id,
                why: chests.length > 0 ? 'the chests for it are full' : 'no chest is labelled for it' });
        }
    }
    const all = [...walked(view, sections, wrong, from), ...walked(view, sections, merges(view, space, scope), from)];
    const skipped = scope.filter(chest => !space[chest.id]).map(chest => chest.id);
    const plan = { moves: all.slice(0, limit), unplaced, more: Math.max(0, all.length - limit), skipped };
    const notes = skipped.length > 0
        ? [`${plural(skipped.length, 'chest')} not looked in, never counted or changed since: audit first.`] : [];
    return { ...plan, text: planText('Tidy plan', plan, notes, chars) };
}

const unlabelledFirst = (view, item, chests) => {
    const rank = (chest) => view.catalog.tier(view.meaning(chest), item) ?? (chest.label ? null : 3);
    return chests.filter(chest => rank(chest) !== null).sort((a, b) => rank(a) - rank(b));
};

// the chests a ref means: by id, position or label, else by section name
function referred(view, sections, ref) {
    const direct = view.matching(ref);
    if (direct.length > 0) return { chests: direct, section: false };
    const ids = new Set(typeof ref === 'string' ? findSections(sections, ref).flatMap(one => one.chests) : []);
    return { chests: view.chests.filter(chest => ids.has(chest.id)), section: true };
}

/**
 * The moves asked for, as far as they can be made.
 * @param asked [{ item or category, count?, from: chest ref, section or 'anywhere', to: chest ref, label or section }]
 * @returns as tidyPlan, without skipped
 */
export function movePlan(view, sections, asked, { from, limit = MOST_MOVES, chars = 1500 } = {}) {
    if (!Array.isArray(asked) || asked.length === 0 || asked.length > MOST_ASKED)
        throw new Error(`Moves must be a list of 1 to ${MOST_ASKED}, each like { item, count, from, to }.`);
    const space = spaceOf(view);
    const here = reachable(view, from);
    const all = [];
    const unplaced = [];
    let uncounted = 0;
    for (const one of asked) {
        const word = one?.category ? `category:${one.category}` : one?.item;
        const want = word ? view.catalog.resolve(word) : null;
        const name = want?.key ?? String(one?.item ?? one?.category ?? 'move');
        const fail = (why, more = {}) => unplaced.push({ item: name, ...more, why });
        if (!want) {
            fail('I don\'t know an item or category of that name');
            continue;
        }
        const to = referred(view, sections, one.to);
        const dests = to.chests.filter(chest => here.includes(chest));
        if (dests.length === 0) {
            fail(`there is no chest or section called ${JSON.stringify(one.to)}`);
            continue;
        }
        const anywhere = one.from === undefined || one.from === 'anywhere';
        const named = anywhere ? here.filter(chest => !dests.includes(chest))
            : referred(view, sections, one.from).chests.filter(chest => here.includes(chest));
        if (named.length === 0) {
            fail(`there is no chest or section called ${JSON.stringify(one.from)}`);
            continue;
        }
        const holds = (chest) => Object.entries(space[chest.id]?.items ?? {})
            .filter(([item]) => view.catalog.isOf(item, want)).sort(([a], [b]) => byName(a, b));
        const amount = (chest) => holds(chest).reduce((sum, [, n]) => sum + n, 0);
        for (const chest of named) {
            if (space[chest.id]) continue;
            if (anywhere) uncounted++;
            else fail(view.stock[chest.id] ? 'changed since counted, count it first' : 'never counted, count it first',
                { from: chest.id });
        }
        // the fullest first, so that few chests are opened
        const sources = named.filter(chest => amount(chest) > 0)
            .sort((a, b) => amount(b) - amount(a) || number(a.id) - number(b.id));
        let left = one.count ?? Infinity;
        const moves = [];
        for (const source of sources) {
            for (const [item, held] of holds(source)) {
                const count = Math.min(left, held);
                if (!(count > 0)) continue;
                left -= count;
                let chests = dests;
                if (dests.length > 1) chests = to.section ? unlabelledFirst(view, item, dests)
                    : chestsFor(view, item, { space }).map(found => found.chest).filter(c => dests.includes(c));
                const over = spread(view, space, moves, { item, count, source, chests, reason: 'asked for' });
                if (over > 0) unplaced.push({ item, count: over, from: source.id,
                    why: chests.length === 0 ? 'no chest there is labelled for it or unlabelled' : 'it does not fit' });
            }
        }
        if (one.count !== undefined && left > 0) fail(`only ${one.count - left} found there`, { count: left });
        else if (one.count === undefined && sources.length === 0) fail('none of it is in the chests looked at');
        all.push(...walked(view, sections, moves, from));
    }
    const plan = { moves: all.slice(0, limit), unplaced, more: Math.max(0, all.length - limit) };
    const notes = uncounted > 0
        ? [`${plural(uncounted, 'chest')} without a current count were not looked in.`] : [];
    return { ...plan, text: planText('Move plan', plan, notes, chars) };
}
