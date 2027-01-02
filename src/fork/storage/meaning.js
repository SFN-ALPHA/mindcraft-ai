// What a chest's label means. A sign or the owner's word says it; an item in a frame only stands for the contents, so
// it is read against what was counted. Everything that routes or judges goes by this, not by the label's text.

import { MISC, normalize, spoken } from './labels.js';

// how much of a chest's contents must agree before it is said to be for one thing
export const MOSTLY = 0.7;

export const byName = (a, b) => a < b ? -1 : a > b ? 1 : 0;
export const totalOf = (counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);
/** [name, count], the largest first. */
export const ranked = (counts) => Object.entries(counts).sort(([a, m], [b, n]) => n - m || byName(a, b));

export function categoryTotals(catalog, items) {
    const totals = {};
    for (const [item, count] of Object.entries(items)) {
        const category = catalog.categoryOf(item);
        totals[category] = (totals[category] ?? 0) + count;
    }
    return totals;
}

export const frameItem = (label) => normalize(label).replace(/^minecraft:/, '');

/** The word a meaning is routed by, like oak_log or wood, or null. */
export const wordOf = ({ item, category, theme }) => item ?? category ?? theme ?? null;

/** What a framed item stands for, going by these contents: 'item:name', 'category:name' or null. */
export function readFrame(catalog, frame, items) {
    const total = totalOf(items);
    if (total === 0) return null;
    if ((items[frame] ?? 0) >= MOSTLY * total) return `item:${frame}`;
    const category = catalog.categoryOf(frame);
    // misc is everything no list names, so a framed painting does not make a chest take anything at all
    if (category !== MISC && (categoryTotals(catalog, items)[category] ?? 0) >= MOSTLY * total)
        return `category:${category}`;
    return null;
}

/**
 * The reading to go by, given the one before. What was read as a category does not narrow to the item by itself: that
 * happens when the rest is merely taken out, and would leave it with no chest to go back to. The owner's word can.
 */
export const keptReading = (read, before) =>
    read?.startsWith('item:') && before?.startsWith('category:') ? before : read || before;

/**
 * { item, category, theme, basis: 'sign'|'hand'|'owner'|'frame'|null, frame, unclear }. `unclear` is set when a frame
 * can't be made out, and says what was found instead.
 */
export function meaningOf(catalog, chest, stock) {
    const none = { item: null, category: null };
    if (!chest.label) return { ...none, basis: null };
    if (chest.source !== 'frame') return { ...catalog.parse(chest.label), basis: chest.source };
    const frame = frameItem(chest.label);
    if (chest.meaning) return { ...catalog.parse(chest.meaning), basis: 'owner', frame };
    // what was once clear stands while the chest is empty or muddled, so that it can still be filled and tidied
    const read = keptReading(stock && readFrame(catalog, frame, stock.items), chest.last_read);
    if (read) {
        const [kind, name] = read.split(':');
        return { ...none, [kind]: name, basis: 'frame', frame };
    }
    const top = stock && ranked(stock.items).slice(0, 2).map(([name, count]) => `${name} ${count}`).join(', ');
    const unclear = !stock ? 'not counted yet'
        : !top ? 'it is empty' : `it holds ${top} of ${totalOf(stock.items)}`;
    return { ...none, basis: 'frame', frame, unclear };
}

/** How a chest's label is said in a report. */
export function saidLabel(view, chest) {
    if (!chest.label) return 'unlabelled';
    const meaning = view.meaning(chest);
    const word = wordOf(meaning);
    if (word) return spoken(word);
    // a sign is written by a player, so a label that names nothing is quoted as such
    return meaning.frame ? `unclear, ${meaning.frame} in a frame` : JSON.stringify(chest.label);
}

// what a label is about in broad terms: the category of an item, or the category or theme itself
const broad = (catalog, { item, category, theme }) => category ?? (item ? catalog.categoryOf(item) : theme ?? null);

/** What the labels of some chests are about, as [category or theme, chests], the commonest first. */
export function purposeOf(view, chests) {
    const counts = {};
    for (const chest of chests) {
        const word = broad(view.catalog, view.meaning(chest));
        if (word) counts[word] = (counts[word] ?? 0) + 1;
    }
    return ranked(counts);
}

/** The one purpose of a section, if at least `share` of its labelled chests, and two of them, agree; else null. */
export function mainPurpose(view, chests, share = 0.5) {
    const purpose = purposeOf(view, chests);
    const labelled = purpose.reduce((sum, [, n]) => sum + n, 0);
    const [word, n] = purpose[0] ?? [];
    return n >= 2 && n >= share * labelled && word !== MISC ? word : null;
}

/** The categories a category or theme stands for. */
export const categoriesOf = (catalog, word) => catalog.themes.has(word) ? [...catalog.themes.get(word)] : [word];

/** Whether two categories or themes belong together: the same one, or both within one theme. */
export function related(catalog, a, b) {
    const both = [...categoriesOf(catalog, a), ...categoriesOf(catalog, b)];
    return a === b || [...catalog.themes.values()].some(theme => both.every(category => theme.has(category)));
}

export const chestBroad = (view, chest) => broad(view.catalog, view.meaning(chest));
