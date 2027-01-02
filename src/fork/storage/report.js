// What the registry holds, said in short and regular lines for the model to reason over.

import { normalize, spoken } from './labels.js';
import { saidLabel, wordOf } from './meaning.js';
import { chestsFor, number } from './plans.js';

export const REPORT_CHARS = 1500;
const MOST_NAMED = 8; // entries of one flag line, so that the flags can't crowd out the totals

const byName = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const inOrder = (chests) => [...chests].sort((a, b) => number(a.id) - number(b.id));
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const some = (entries) => entries.length > MOST_NAMED
    ? `${entries.slice(0, MOST_NAMED).join(', ')}, and ${entries.length - MOST_NAMED} more`
    : entries.join(', ');

export function age(ms) {
    const minutes = Math.floor(Math.max(0, ms) / 60_000);
    if (minutes < 1) return 'under a minute';
    if (minutes < 120) return plural(minutes, 'minute');
    if (minutes < 48 * 60) return plural(Math.floor(minutes / 60), 'hour');
    return plural(Math.floor(minutes / (24 * 60)), 'day');
}

const named = (view, chest) => `${chest.id} (${saidLabel(view, chest)})`;

/** What a move through a chest has to say beyond what went where; `look` names the chest. */
export function doubtLines(result, look) {
    const unsure = Object.entries(result.unsure ?? {}).map(([name, count]) => `${name} ${count}`).join(', ');
    return [
        unsure && `I can't tell where ${unsure} went: look in ${look} and at what I carry.`,
        result.broken && `I stopped because ${result.broken}.`,
        ...Object.values(result.said ?? {}),
    ].filter(Boolean);
}

/** Lines up to a length, then a line saying how many were left out; `foot` is kept whatever is cut. */
export function capLines(lines, { limit, more, foot = null }) {
    const write = (kept) => [...lines.slice(0, kept), kept < lines.length && more(lines.length - kept), foot]
        .filter(Boolean).join('\n');
    let kept = lines.length;
    let text = write(kept);
    while (text.length > limit && kept > 0) text = write(--kept);
    return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 3))}...`;
}

// rows are [name, count] in the order shown; over the limit the largest go first, since what is short matters most
function capped(head, rows, limit) {
    const going = rows.map((row, i) => [row, i]).sort(([a, i], [b, j]) => b[1] - a[1] || j - i);
    const gone = new Set();
    const write = () => [
        ...head,
        ...rows.filter((row, i) => !gone.has(i)).map(([name, count]) => `${name} ${count}`),
        gone.size > 0 && `${plural(gone.size, 'more line')} left out.`,
    ].filter(Boolean).join('\n');
    let text = write();
    for (const [, i] of going) {
        if (text.length <= limit) break;
        gone.add(i);
        text = write();
    }
    return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 3))}...`;
}

/** Totals over all chests, with what is below target, in the wrong chest and full. */
export function reportText(view, { now, targets, byCategory = false, filter, limit = REPORT_CHARS }) {
    const { catalog } = view;
    const chests = inOrder(view.chests);
    if (chests.length === 0) return 'Storage: no chest is registered yet. Scan the storage room first.';
    const here = chests.filter(chest => !chest.missing);
    const counted = here.filter(chest => view.stock[chest.id]);

    const asked = filter ? catalog.parse(filter) : null;
    const word = filter ? asked.item ?? normalize(filter) : '';
    const wanted = (item) => !filter || item.includes(word)
        || (!!asked.category && catalog.categoryOf(item) === asked.category)
        || (!!asked.theme && catalog.isOf(item, { theme: asked.theme }));

    const oldest = Math.min(...counted.map(chest => view.stock[chest.id].at));
    const head = [`Storage: ${plural(chests.length, 'chest')}, ` + (counted.length === 0
        ? 'none counted yet. Audit the storage first.'
        : `${counted.length} counted, the oldest count used is ${age(now - oldest)} old.`)];
    const note = (title, entries) => entries.length > 0 && head.push(`${title}: ${some(entries)}.`);
    note('Changed since counted', counted.filter(chest => view.stock[chest.id].stale).map(chest => chest.id));
    if (counted.length > 0) note('Never counted', here.filter(chest => !view.stock[chest.id]).map(chest => chest.id));
    note('Not found at the last scan and left out', chests.filter(chest => chest.missing).map(chest => chest.id));
    note('Labels I can\'t read', here.filter(chest => chest.label && !wordOf(view.meaning(chest))
        && !view.meaning(chest).frame).map(chest => named(view, chest)));
    note('Frames I can\'t make out', counted.filter(chest => view.meaning(chest).unclear)
        .map(chest => `${chest.id} (${view.meaning(chest).frame})`));

    const totals = new Map();
    const wrong = [];
    for (const chest of counted) {
        const label = view.meaning(chest);
        const readable = !!wordOf(label);
        for (const [item, count] of Object.entries(view.stock[chest.id].items).sort(([a], [b]) => byName(a, b))) {
            totals.set(item, (totals.get(item) ?? 0) + count);
            if (!readable || !wanted(item) || catalog.tier(label, item) !== null) continue;
            const right = chestsFor(view, item)[0]?.chest;
            wrong.push(`${item} ${count} in ${named(view, chest)}, `
                + (right ? `belongs in ${named(view, right)}` : 'no chest is labelled for it'));
        }
    }

    // with nothing counted, everything would look short
    if (counted.length > 0) {
        note('Below target', Object.entries(targets).sort(([a], [b]) => byName(a, b)).flatMap(([key, target]) => {
            const want = catalog.resolve(key);
            if (!want) return [];
            const group = want.category ?? want.theme;
            if (filter && !(want.item ? wanted(want.item) : group === (asked.category ?? asked.theme))) return [];
            const have = [...totals].reduce((sum, [item, count]) => sum + (catalog.isOf(item, want) ? count : 0), 0);
            return have < target ? [`${want.item ?? spoken(group)} ${have} of ${target}`] : [];
        }));
    }
    note('Wrong chest', wrong);
    note('Full', counted.filter(chest => view.stock[chest.id].free === 0).map(chest => named(view, chest)));

    const rows = new Map();
    for (const [item, count] of totals) {
        if (!wanted(item)) continue;
        const name = byCategory ? spoken(catalog.categoryOf(item)) : item;
        rows.set(name, (rows.get(name) ?? 0) + count);
    }
    if (rows.size > 0) head.push(byCategory ? 'Totals by category:' : 'Totals:');
    else if (counted.length > 0) head.push(filter ? `Nothing stored matches ${JSON.stringify(filter)}.` : 'Nothing is stored.');
    return capped(head, [...rows].sort(([a], [b]) => byName(a, b)), limit);
}

/** What is in each of the given chests. */
export function chestText(view, chests, { now, limit = REPORT_CHARS }) {
    // an equal share each, so that one crowded chest does not hide the next
    const share = Math.max(80, Math.floor(limit / chests.length) - 1);
    const text = inOrder(chests).map(chest => {
        const stock = view.stock[chest.id];
        const kind = `${chest.positions.length === 2 ? 'double ' : ''}${spoken(chest.kind)}`;
        const where = `${chest.positions[0].join(' ')}${chest.dimension === 'overworld' ? '' : ` in ${chest.dimension}`}`;
        const { frame, basis } = view.meaning(chest);
        const by = !frame ? chest.source : `frame (${frame}${basis === 'owner' ? ', meaning told by the owner' : ''})`;
        const label = chest.label ? `labelled ${saidLabel(view, chest)} by ${by}` : 'unlabelled';
        const head = [`${chest.id}: ${kind} at ${where}, ${label}.`];
        if (chest.missing) head.push('It was not found at the last scan.');
        if (!stock) head.push('It has not been counted yet.');
        else {
            head.push(`Counted ${age(now - stock.at)} ago` + (stock.stale
                ? ' and changed since, so the free slots are not known.'
                : `, ${plural(stock.free, 'free slot')}.`));
            if (Object.keys(stock.items).length === 0) head.push('It is empty.');
            // the kinds of what is there more than one way, by the tags to ask for them with
            for (const [name, kinds] of Object.entries(stock.variants ?? {})) {
                head.push(`${name} kinds: ${some(kinds.map(({ tag, what, count }) => `#${tag} ${what} (${count})`))}.`);
            }
        }
        const rows = Object.entries(stock?.items ?? {}).sort(([a], [b]) => byName(a, b));
        return capped(head, rows, share);
    }).join('\n');
    return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 3))}...`;
}
