// Which stacks are the same item, and moving exact stacks through an open chest window. mineflayer tells items apart
// by type and NBT only, and on this version all that sets an enchanted, named, worn or filled item apart is in its
// components: its own deposit and withdraw swap one such item for another and call it done. So the clicks are made
// here, slot by slot, and nothing counts as moved until the server has sent the window back.

import { createHash } from 'node:crypto';

// how long the server has to answer
const ANSWER_TICKS = 200;
// a stopped action has ten seconds before the process is ended, and what is known to be carried with it
const STOPPING_TICKS = 60;
// no window for this long, and no answer is still on its way
const QUIET_TICKS = 10;
const SYNC_TICKS = 40;
// mineflayer holds a click back after digging, and a window closed meanwhile would let it land on the bot itself
const AFTER_DIG_MS = 1000;
// where the bot has things that no chest window shows
const WORN = { 5: 'head', 6: 'torso', 7: 'legs', 8: 'feet', 45: 'off-hand' };
// lists whose order the server does not keep to, also inside a box or a bundle
const UNORDERED = new Set(['enchantments', 'components', 'removeComponents', 'properties']);
const MOST_KINDS = 8;
/** Reasons a move stops short that a caller acts on: the chest full, the bot full, no such kind where it looked. */
export const CHEST_FULL = 'there is no room for more';
export const BOT_FULL = 'I have no room for more';
export const noSuch = (label) => `there is no ${label} there`;

function canonical(value, name) {
    if (Array.isArray(value)) {
        const parts = value.map(one => canonical(one));
        return `[${(UNORDERED.has(name) ? parts.sort() : parts).join(',')}]`;
    }
    if (typeof value === 'bigint') return `${value}n`;
    if (!value || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical(value[key], key)}`).join(',')}}`;
}

// mineflayer gives every tool the server sends an NBT of its own making, { Damage: 0 }: on an item with components
// that says nothing
const nbtOf = (item) => item.components && Object.keys(item.nbt?.value ?? {}).every(key => key === 'Damage')
    ? null : item.nbt ?? null;

const identityOf = (item, components) => canonical([item.type ?? item.name, item.metadata ?? 0, nbtOf(item),
    components.map(one => canonical(one)).sort(), (item.removedComponents ?? []).map(one => canonical(one)).sort()]);

/** What a stack is, as text: its type and all it carries. Only stacks with the same text are the same item. */
export const identity = (item) => identityOf(item, item.components ?? []);

/** As identity, but for wear: a tool that has been used since is still that tool. */
export const kin = (item) => identityOf(item, (item.components ?? []).filter(one => one.type !== 'damage'));

const damageOf = (item) => (item.components ?? []).find(one => one.type === 'damage')?.data ?? 0;

/** Whether a stack is the item as the game makes it, with nothing added or taken away. */
export const plain = (item) => !nbtOf(item) && !item.components?.length && !item.removedComponents?.length;

// whether anything but wear sets it apart
const marked = (item) => !!nbtOf(item) || !!item.removedComponents?.length
    || (item.components ?? []).some(one => one.type !== 'damage');

function digest(item) {
    const hash = createHash('sha1').update(kin(item)).digest('hex');
    // 000 is said of the plain one
    return hash.startsWith('000') ? `f${hash.slice(1)}` : hash;
}

/** The short name of a kind, made from what sets it apart: 000 for the item as the game makes it. */
export const tagOf = (item, length = 3) => marked(item) ? digest(item).slice(0, length) : '000';

export const hasTag = (item, tag) => tag === '000' ? !marked(item) : marked(item) && digest(item).startsWith(tag);

/** "diamond_pickaxe#a3f" as { name, tag }, the tag null without one. */
export function splitLabel(label) {
    const [name, tag] = String(label).split('#');
    return { name: name.trim(), tag: tag?.trim().toLowerCase() || null };
}

// the text of a name, as a component holds it: NBT, with the words in "text" and "extra"
function words(node) {
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(words).join('');
    if (!node || typeof node !== 'object') return '';
    if (typeof node.type === 'string' && 'value' in node) return words(node.value);
    return words(node.text ?? node[''] ?? '') + words(node.extra ?? []);
}

/** What sets a stack apart, in a few words for the owner and the model. */
export function describe(item, registry) {
    const parts = [];
    let other = !!nbtOf(item) || !!item.removedComponents?.length;
    for (const { type, data } of item.components ?? []) {
        if (type === 'damage') continue;
        if ((type === 'enchantments' || type === 'stored_enchantments') && Array.isArray(data?.enchantments)) {
            parts.push(...data.enchantments
                .map(({ id, level }) => `${registry?.enchantments?.[id]?.name ?? `enchantment ${id}`} ${level}`).sort());
        } else if (type === 'custom_name') {
            parts.push(`"${words(data).replace(/\s+/g, ' ').slice(0, 32)}"`);
        } else if ((type === 'container' || type === 'bundle_contents')
            && (data?.contents ?? data)?.some?.(one => one && one.itemCount !== 0)) {
            parts.push('holds items');
        } else {
            other = true;
        }
    }
    if (other) parts.push('differs otherwise');
    return parts.join(', ') || 'plain';
}

/** The kinds among some stacks of one name, wear aside: [{ tag, what, count }], with tags long enough to differ. */
export function kindsOf(items, registry) {
    const kinds = new Map();
    for (const item of items) {
        const key = kin(item);
        if (!kinds.has(key)) kinds.set(key, { item, count: 0 });
        kinds.get(key).count += item.count;
    }
    const all = [...kinds.values()];
    let length = 3;
    while (length < 12 && new Set(all.map(({ item }) => tagOf(item, length))).size < all.length) length++;
    return all.map(({ item, count }) => ({ tag: tagOf(item, length), what: describe(item, registry), count }))
        .sort((a, b) => a.tag < b.tag ? -1 : 1);
}

/** The kinds of a name and how to ask for one: what to say instead of choosing. */
export function differs(name, kinds) {
    const listed = kinds.slice(0, MOST_KINDS).map(({ tag, what, count }) => `#${tag} ${what} (${count})`).join(', ');
    const example = kinds.find(kind => kind.tag !== '000') ?? kinds[0];
    return `${name} differs: ${listed}${kinds.length > MOST_KINDS ? `, and ${kinds.length - MOST_KINDS} more kinds` : ''}. `
        + `Ask for one as ${name}#${example.tag}.`;
}

/** What recordAudit takes: the container's own slots, those that hold something. */
export const contents = (window, registry) => ({
    size: window.inventoryStart,
    slots: window.containerItems().map(item => ({ name: item.name, count: item.count, stackSize: item.stackSize,
        ...(!plain(item) && { plain: false }),
        ...(marked(item) && { tag: tagOf(item), what: describe(item, registry) }) })),
});

const range = (from, to) => Array.from({ length: to - from }, (_, i) => from + i);

const holding = (window, slots, key) => slots.reduce((sum, slot) => {
    const item = window.slots[slot];
    return sum + (item && identity(item) === key ? item.count : 0);
}, 0);

// whether a slot takes more of a stack: empty, or the very same item with room
const takes = (window, slot, key, stackSize) => {
    const there = window.slots[slot];
    return !there || (there.count < stackSize && identity(there) === key);
};

const roomFor = (window, slots, key, stackSize) => slots.reduce((sum, slot) =>
    takes(window, slot, key, stackSize) ? sum + stackSize - (window.slots[slot]?.count ?? 0) : sum, 0);

// like stacks are filled before empty slots are, as the room was counted
const place = (window, slots, key, stackSize) =>
    slots.find(slot => window.slots[slot] && takes(window, slot, key, stackSize))
    ?? slots.find(slot => !window.slots[slot]) ?? null;

const CLOSED = 'the chest window closed while I was moving things';

const stillOpen = ({ bot, window }) => {
    if (bot.currentWindow !== window) throw new Error(CLOSED);
};

async function click(session, slot, button) {
    const { bot } = session;
    // mineflayer takes the time of a dig from performance.now
    if (bot.lastDigTime && performance.now() - bot.lastDigTime < AFTER_DIG_MS) await bot.waitForTicks(AFTER_DIG_MS / 50);
    stillOpen(session);
    session.clicks++;
    await bot.clickWindow(slot, button, 0);
}

// Asks the server for the window until it shows what the clicks should have done, or an answer can't be from before
// them. mineflayer's own copy shows a move as done at once, also one the server then refuses. Every click of the
// window's life can draw an answer of its own, and answers can be late, so all that was sent is counted: one more
// answer than every click and every earlier question is after these clicks. Answers come in the order of the asking.
async function confirmed(session, done) {
    const { bot, window } = session;
    // before 1.17 every click waits for the server to accept it
    if (bot.supportFeature && !bot.supportFeature('stateIdUsed')) return;
    const before = session.asks;
    let waited = 0;
    let stopping = 0;
    for (let round = 0; ; round++) {
        stillOpen(session);
        const owing = session.clicks + before + 2 - session.answers;
        const batch = round === 0 ? 1 : Math.max(1, Math.min(8, owing));
        const seen = session.answers;
        for (let i = 0; i < batch; i++) {
            session.asks++;
            bot._syncWindow(window)?.catch(() => {});
        }
        let last = seen;
        waited = 0;
        while (session.answers < seen + batch) {
            if (waited++ >= ANSWER_TICKS || (bot.interrupt_code && stopping++ >= STOPPING_TICKS))
                throw new Error('the server did not say what the chest holds');
            await bot.waitForTicks(1);
            stillOpen(session);
            if (session.answers > last && done()) return;
            if (session.answers > last) waited = 0;
            last = session.answers;
        }
        if (done()) return;
        if (session.answers > session.clicks + before + 1) return await untilQuiet(session, done);
    }
}

// The server sends whole windows of its own accord too, and with such ones counted an old answer passes for the last
// one. So before a move is taken as not made, no more of them are to come.
async function untilQuiet(session, done) {
    const { bot } = session;
    let last = session.answers;
    for (let quiet = 0, ticks = 0; quiet < QUIET_TICKS && ticks < ANSWER_TICKS && !done(); ticks++) {
        if (bot.interrupt_code && ticks >= STOPPING_TICKS) return;
        await bot.waitForTicks(1);
        stillOpen(session);
        quiet = session.answers > last ? 0 : quiet + 1;
        last = session.answers;
    }
}

// n from one slot into another, which is empty or holds the same item with room for them
async function shift(session, from, to, n) {
    const all = session.window.slots[from].count;
    const clicks = [[from, 0]];
    if (n === all) clicks.push([to, 0]);
    // one by one: either into the target, or back where they came from, whichever is fewer
    else if (n <= all - n) clicks.push(...Array(n).fill([to, 1]), [from, 0]);
    else clicks.push(...Array(all - n).fill([from, 1]), [to, 0]);
    for (const [slot, button] of clicks) await click(session, slot, button);
}

// sets what is on the cursor down in the first of these slots that takes it: the slot, or null if none does
async function setDown(session, slots) {
    const { window } = session;
    const item = window.selectedItem;
    const to = slots.find(slot => takes(window, slot, identity(item), item.stackSize)) ?? null;
    if (to === null) return null;
    await click(session, to, 0);
    await confirmed(session, () => !window.selectedItem);
    return to;
}

// Moves one stack's worth, through as many places as it takes; whether to go on with the others of its name. What
// counts is what arrived on the bot's side, or left it: the chest is also other people's, and hoppers'.
async function movePick(session, side, label, pick, tally) {
    const { bot, window } = session;
    const { source, target, deposit, inventorySlot } = side;
    const { name } = splitLabel(label);
    const unsure = (what, count) => tally.unsure[what] = (tally.unsure[what] ?? 0) + count;
    const place_of = (slot) => slot < window.inventoryStart ? 'in the chest' : 'with me';
    let left = pick.count;
    // a hopper can fill one place after another, but not for ever
    for (let tries = 0; left > 0 && !bot.interrupt_code && tries <= target.length; tries++) {
        stillOpen(session);
        const item = window.slots[pick.slot];
        if (!item || identity(item) !== pick.key) {
            tally.why[label] ??= 'it is not where I saw it any more';
            return true;
        }
        const to = place(window, target, pick.key, item.stackSize);
        if (to === null) {
            tally.why[label] = deposit ? CHEST_FULL : BOT_FULL;
            return true;
        }
        const n = Math.min(left, item.count, item.stackSize - (window.slots[to]?.count ?? 0));
        // the clicks change the count of this very object
        const all = item.count;
        const had = holding(window, source, pick.key);
        const got = holding(window, target, pick.key);
        const mine = () => deposit ? had - holding(window, source, pick.key) : holding(window, target, pick.key) - got;
        // cut off from here on, what may be anywhere is what the hand takes: out of a chest all of the stack, which
        // comes to me or, with no room for it, to the ground; into one, only what was meant for it can get there
        Object.assign(session, { flying: deposit ? n : all, sent: session.clicks,
            spills: !deposit && roomFor(window, target, pick.key, item.stackSize) < all });
        await shift(session, pick.slot, to, n);
        await confirmed(session, () => !window.selectedItem && mine() >= n);
        stillOpen(session);
        const held = window.selectedItem;
        const stray = held && identity(held) !== pick.key ? held : null;
        const there = window.slots[to];
        // what came to the target in its stead
        const other = there && identity(there) !== pick.key ? there : null;
        const full = !!there && !other && there.count >= item.stackSize;
        // part of a stack is put down by clicks on where it came from too, and what has got into the target in flight
        // is swapped to and fro: it can end up there, with the hand empty and the target as it should be
        const behind = n < all ? window.slots[pick.slot] : null;
        const swapped = behind && identity(behind) !== pick.key ? behind : null;
        // one from elsewhere goes back to the side it was on, my own to where I took it from
        const aside = held ? await setDown(session, stray ? [...target, ...source] : [pick.slot, ...source]) : null;
        stillOpen(session);
        session.flying = 0;
        const went = mine();
        const moved = Math.max(0, went);
        if (moved > 0) {
            tally.moved[label] = (tally.moved[label] ?? 0) + moved;
            tally.stacks.push({ name: item.name, label, key: pick.held ?? pick.key, kin: pick.kin, count: moved,
                slot: inventorySlot(deposit ? pick.slot : to), damage: damageOf(item) });
            if (pick.note) tally.said[label] = pick.note;
        }
        const wrong = [];
        if (stray) {
            unsure(stray.name, stray.count);
            wrong.push(`a ${stray.name} turned up where I was putting the ${name}, and `
                + (aside === null ? 'it is still in my hand' : `it is ${place_of(aside)} now`));
        } else if (other) {
            unsure(other.name, other.count);
            wrong.push(`what I picked up was no longer the ${name}: a ${other.name} is ${place_of(to)} now`);
        }
        if (swapped) {
            unsure(swapped.name, swapped.count);
            wrong.push(`a ${swapped.name} is ${place_of(pick.slot)} now, where I took the ${name} from`);
        }
        // the stack had gone, and the clicks took up what was on the other side and put it down where that had been
        if (went < 0) {
            unsure(label, -went);
            wrong.push(deposit ? `I have ${-went} more ${name} than before I put any in`
                : `${-went} of the ${name} I had went the other way`);
        }
        if (wrong.length === 0 && window.selectedItem) {
            unsure(label, window.selectedItem.count);
            wrong.push('something stayed in my hand');
        } else if (wrong.length === 0 && held && !full && moved < n) {
            // only a full slot leaves part of a stack in the hand: what looked like the same item was not
            unsure(label, n - moved);
            wrong.push(`the ${name} did not join as the same item would`);
        }
        if (wrong.length > 0) {
            tally.broken = wrong.join(', and ');
            return false;
        }
        if (moved < n && !full) {
            tally.why[label] = moved === 0 ? 'the server did not take the move' : 'there were fewer than I saw';
            return false;
        }
        left -= moved;
    }
    return true;
}

// the stacks to move of a name, unless that would mean choosing between items that differ in more than wear
function choose(bot, window, slots, label, asked, wanted, deposit, tally) {
    const { name, tag } = splitLabel(label);
    const named = slots.filter(slot => window.slots[slot]?.name === name);
    const matching = tag ? named.filter(slot => hasTag(window.slots[slot], tag)) : named;
    if (tag && matching.length === 0 && named.length > 0) {
        tally.why[label] = `${noSuch(label)}. `
            + differs(name, kindsOf(named.map(slot => window.slots[slot]), bot.registry));
        return [];
    }
    const stacks = matching.map(slot => window.slots[slot]);
    const all = stacks.reduce((sum, item) => sum + item.count, 0);
    const kinds = kindsOf(stacks, bot.registry);
    if (kinds.length > 1 && (tag || wanted < all)) {
        tally.why[label] = differs(name, kinds);
        return [];
    }
    // the least worn first
    const order = [...matching].sort((a, b) => damageOf(window.slots[a]) - damageOf(window.slots[b]));
    let left = asked;
    const picks = order.flatMap(slot => {
        const item = window.slots[slot];
        const count = Math.min(left, item.count);
        left -= count;
        return count > 0 ? [{ slot, key: identity(item), kin: kin(item), count }] : [];
    });
    if (picks.length > 0 && wanted < all && new Set(stacks.map(damageOf)).size > 1) {
        const best = window.slots[picks[0].slot];
        const uses = best.maxDurability ? `${best.maxDurability - damageOf(best)} of ${best.maxDurability} uses left`
            : 'the least wear';
        const note = `${deposit ? 'Put in' : 'Took'} the ${name} with ${uses}; ${all - (asked - left)} more `
            + `${deposit ? 'on me' : 'there'}, none less worn.`;
        for (const pick of picks) pick.note = note;
    }
    return picks;
}

// the very stacks that were taken earlier, from their own slot or wherever the same item has got to. A tool that was
// used since is the same tool with more wear on it; what can't be told for sure stays owed
function recall(bot, window, slots, label, stacks, slotOf, tally) {
    const { name } = splitLabel(label);
    const reserved = new Map();
    const picks = [];
    const free = (slot) => window.slots[slot] ? window.slots[slot].count - (reserved.get(slot) ?? 0) : 0;
    for (const stack of stacks) {
        let left = stack.count;
        const take = (slot) => {
            const count = Math.min(left, free(slot));
            if (count <= 0) return;
            reserved.set(slot, (reserved.get(slot) ?? 0) + count);
            picks.push({ slot, key: identity(window.slots[slot]), held: stack.key, kin: stack.kin, count });
            left -= count;
        };
        for (const slot of [slotOf(stack.slot), ...slots])
            if (left > 0 && window.slots[slot] && identity(window.slots[slot]) === stack.key) take(slot);
        if (left === 0) continue;
        // use only wears a tool, so one with less wear is another. Its old slot says nothing: a tool drawn into a
        // full hotbar leaves the one that was there in its place
        const worn_since = slots.filter(slot => free(slot) > 0 && kin(window.slots[slot]) === stack.kin
            && damageOf(window.slots[slot]) >= (stack.damage ?? 0));
        // putting armour on swaps the old piece into the slot the new one came from: with one of the kind on me, one
        // that is not the very item may well be my own
        const on_me = Object.keys(WORN).some(slot => {
            const item = bot.inventory.slots?.[slot];
            return item && kin(item) === stack.kin;
        });
        if (!on_me && !stack.rival && worn_since.length === 1) take(worn_since[0]);
        if (left === 0) continue;
        if (on_me && worn_since.length > 0) {
            tally.why[label] = `I wear one ${name} like the one I took and carry another, and can't tell which is `
                + 'which, so I keep them';
        } else if (on_me && stack.rival) {
            tally.why[label] = `the ${name} I wear may be my own, as I had one before I took the other, so I keep it`;
        } else if (on_me) {
            tally.why[label] = `I wear the ${name} I took, or hold it in my other hand, and could not take it off`;
        } else if (worn_since.length > 1) {
            tally.why[label] = `I carry ${worn_since.length} ${name} that differ only in wear and can't tell which `
                + 'one I took, so I keep them';
        } else if (worn_since.length === 1) {
            tally.why[label] = `I had a ${name} of my own when I took one, and can't tell whether the one I carry is `
                + 'that or mine, so I keep it';
        } else if (slots.some(slot => free(slot) > 0 && window.slots[slot].name === name
            && identity(window.slots[slot]) !== stack.key)) {
            tally.why[label] = `I carry ${name} that I can't match to the ${left} I took, so I keep them`;
        } else {
            tally.missing.push({ name, label, key: stack.key, count: left });
            tally.why[label] = `I no longer carry ${left} of the ${name} I took, and send nothing else in their place`;
        }
    }
    return picks;
}

/**
 * Moves items through an open window, into the chest with `deposit` and out of it without. It does not throw.
 * @param items { name or name#tag: count }
 * @param options wanted: { label: how many are meant to be moved from there in all }, if more than these; exact:
 *   { label: [{ key, kin, slot, count, damage, rival }] }, the stacks of the inventory to deposit, and no others,
 *   `rival` saying that one of its kind was the bot's own when it was taken
 * @returns { moved: { label: count }, stacks: [{ name, label, key, kin, slot, count }], with the slot of the
 *   inventory that took or gave them; why: { label: reason }; said: { label: which of several was moved };
 *   missing: as stacks, what `exact` named and is not carried; unsure: { name: count } that may or may not have
 *   moved; broken: why nothing more can be trusted, or null; audit }, the last null if the window can't be relied on
 */
export async function moveStacks(bot, window, items, { deposit = false, wanted = items, exact = null } = {}) {
    const tally = { moved: {}, stacks: [], why: {}, said: {}, missing: [], unsure: {}, broken: null, audit: null };
    const session = { bot, window, clicks: 0, asks: 0, answers: 0, flying: 0, sent: 0, spills: false };
    const chest = range(0, window.inventoryStart);
    const own = range(window.inventoryStart, window.inventoryEnd);
    // the inventory's own numbering, which stays the same from window to window
    const first = bot.inventory.inventoryStart ?? 9;
    const side = { deposit, source: deposit ? own : chest, target: deposit ? chest : own,
        inventorySlot: (slot) => slot - window.inventoryStart + first };
    const slotOf = (slot) => slot - first + window.inventoryStart;
    const event = `setWindowItems:${window.id}`;
    const answered = () => session.answers++;
    bot.on?.(event, answered);
    try {
        for (const [label, asked] of Object.entries(items)) {
            if (bot.interrupt_code || tally.broken) break;
            session.flying = 0;
            try {
                stillOpen(session);
                const picks = exact
                    ? recall(bot, window, side.source, label, exact[label] ?? [], slotOf, tally)
                    : choose(bot, window, side.source, label, asked, wanted[label] ?? asked, deposit, tally);
                for (const pick of picks) {
                    if (tally.broken || !await movePick(session, side, label, pick, tally)) break;
                }
            } catch (err) {
                console.warn(`Could not move all of the ${label}:`, err.message);
                // before its first click a move has put nothing in doubt
                const cut = session.flying > 0 && session.clicks > session.sent;
                if (cut) tally.unsure[label] = (tally.unsure[label] ?? 0) + session.flying;
                tally.broken = err.message + (cut && session.spills && err.message === CLOSED
                    ? ', and with no room for all I held, some may lie on the ground' : '');
            }
        }
    } finally {
        bot.off?.(event, answered);
    }
    if (!tally.broken && bot.currentWindow === window) tally.audit = contents(window, bot.registry);
    else tally.broken ??= CLOSED;
    return tally;
}

/** Everything the bot carries and wears. */
export const onMe = (bot) => [...bot.inventory.items(),
    ...Object.keys(WORN).map(at => bot.inventory.slots?.[at]).filter(Boolean)];

/** Takes off what was picked up for a plan and is worn now, where a chest window can't reach it. */
export async function takeOff(bot, exact) {
    for (const stack of Object.values(exact).flat()) {
        const items = bot.inventory.items();
        if (items.some(item => identity(item) === stack.key)) continue;
        const worn = Object.keys(WORN).filter(at => bot.inventory.slots[at]);
        // the very item, or else one that can be no other: none of its kind carried, none of the bot's own when it
        // was taken, and no less worn than it was then
        const no_other = !stack.rival && !items.some(item => kin(item) === stack.kin);
        const slot = worn.find(at => identity(bot.inventory.slots[at]) === stack.key)
            ?? (no_other ? worn.find(at => kin(bot.inventory.slots[at]) === stack.kin
                && damageOf(bot.inventory.slots[at]) >= (stack.damage ?? 0)) : undefined);
        // with no room, taking it off would drop it
        if (slot === undefined || bot.inventory.emptySlotCount() === 0) continue;
        try {
            await bot.unequip(WORN[slot]);
        } catch (err) {
            console.warn(`Could not take off what I picked up:`, err.message);
        }
    }
}

// the server sends nothing after closing a window of its own accord, so the inventory is asked for: whether it came
async function syncInventory(bot) {
    if (!bot._syncWindow || !bot.inventory) return false;
    let answered = null;
    bot._syncWindow(bot.inventory)?.then(() => answered = true, () => answered = false);
    // a stopped action has little time left
    const ticks = bot.interrupt_code ? SYNC_TICKS / 2 : SYNC_TICKS;
    for (let tick = 0; answered === null && tick < ticks; tick++) await bot.waitForTicks(1);
    return answered === true;
}

/**
 * Closes a window that is still open. mineflayer takes the inventory over from it, but skips a slot whose new item
 * has the type and count of the old one, so one pickaxe would go on being taken for another.
 * @returns whether the inventory is then as the server says it is: it is asked for when the server closed the window,
 *   and with `check`, for one whose own view can't be trusted
 */
export async function closeChest(bot, window, { check = false } = {}) {
    if (bot.currentWindow !== window) {
        // one the server closed has nothing true left to hand over
        return !bot.currentWindow && await syncInventory(bot);
    }
    window.close();
    const inventory = bot.inventory;
    if (inventory?.updateSlot) {
        for (let at = window.inventoryStart; at < window.inventoryEnd; at++) {
            const slot = at - window.inventoryStart + inventory.inventoryStart;
            const item = window.slots[at] ?? null;
            const had = inventory.slots[slot] ?? null;
            if (!had && !item) continue;
            if (!had || !item || had.count !== item.count || identity(had) !== identity(item))
                inventory.updateSlot(slot, item);
        }
    }
    // the inventory takes on what the window held as it closes
    await bot.waitForTicks(2);
    return check && await syncInventory(bot);
}

/** Closes a window that nobody is using: one that a command or a program opened and left. */
export async function closeStray(bot) {
    const window = bot.currentWindow;
    if (!window) return;
    if (window.close) return void await closeChest(bot, window);
    // mineflayer gives a window its close with its contents: these never came, so there is nothing to hand over
    bot._client.write('close_window', { windowId: window.id });
    // or its wait for them would take the next window of this number for this one
    bot.removeAllListeners(`setWindowItems:${window.id}`);
    bot.currentWindow = null;
    bot.emit('windowClose', window);
    await syncInventory(bot);
}
