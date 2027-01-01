// The chest room in words: the whole of it in a few lines, one section chest by chest, and where a thing is. Every
// answer has a length it keeps to, says what it left out, and keeps old or missing counts apart from current ones.

import { MISC, spoken } from './labels.js';
import { byName, categoryTotals, chestBroad, mainPurpose, purposeOf, ranked, related, saidLabel, totalOf,
    wordOf } from './meaning.js';
import { chestsFor } from './plans.js';
import { namedSections } from './room.js';
import { REPORT_CHARS, age, capLines, plural } from './report.js';

const FLAG_NAMED = 3;
const FLAG_ROOM = 600;
// chests of one label nearer each other than this are one place
const ONE_PLACE = 6;

const number = (id) => Number(id.slice(1));
const some = (entries, most = FLAG_NAMED) => entries.length > most
    ? `${entries.slice(0, most).join(', ')}, and ${entries.length - most} more` : entries.join(', ');
const clip = (text, limit) => text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 3))}...`;

const oldestOf = (view, chests, now) => {
    const times = chests.flatMap(chest => view.stock[chest.id] ? [view.stock[chest.id].at] : []);
    return times.length > 0 ? age(now - Math.min(...times)) : null;
};
const current = (view, chest) => {
    const stock = view.stock[chest.id];
    return stock && !stock.stale ? stock : null;
};

function fillOf(view, chests) {
    let size = 0;
    let free = 0;
    for (const chest of chests) {
        const stock = current(view, chest);
        if (!stock) continue;
        size += stock.size ?? 27 * chest.positions.length;
        free += stock.free;
    }
    return size > 0 ? `${Math.round(100 * (size - free) / size)}% full` : 'fill unknown';
}

function purposeText(view, chests) {
    const purpose = purposeOf(view, chests);
    if (purpose.length === 0) {
        const items = {};
        for (const chest of chests)
            for (const [item, count] of Object.entries(current(view, chest)?.items ?? {}))
                items[item] = (items[item] ?? 0) + count;
        const [category, count] = ranked(categoryTotals(view.catalog, items))[0] ?? [];
        return category && category !== MISC && count >= totalOf(items) / 2
            ? `no labels (holds mostly ${spoken(category)})` : 'no labels';
    }
    const text = purpose.slice(0, FLAG_NAMED).map(([word]) => spoken(word)).join(', ');
    return purpose.length > FLAG_NAMED ? `${text} +${purpose.length - FLAG_NAMED}` : text;
}

function sectionLine(view, name, chests) {
    const unlabelled = chests.filter(chest => !chest.label).length;
    const uncounted = chests.filter(chest => !view.stock[chest.id]).length;
    const stale = chests.filter(chest => view.stock[chest.id]?.stale).length;
    return [`${name}: ${plural(chests.length, 'chest')}, ${purposeText(view, chests)}; ${fillOf(view, chests)}`,
        unlabelled > 0 && `${unlabelled} unlabelled`, uncounted > 0 && `${uncounted} not counted`,
        stale > 0 && `${stale} changed`].filter(Boolean).join(', ');
}

// the groups chests fall into when those within ONE_PLACE of each other are taken together
function places(chests) {
    const left = new Set(chests);
    const groups = [];
    for (const first of chests) {
        if (!left.delete(first)) continue;
        const group = [first];
        for (let i = 0; i < group.length; i++)
            for (const other of left)
                if (other.dimension === first.dimension
                    && Math.hypot(...other.positions[0].map((n, k) => n - group[i].positions[0][k])) <= ONE_PLACE) {
                    left.delete(other);
                    group.push(other);
                }
        groups.push(group);
    }
    return groups;
}

// what is worth a sentence: things that don't fit, are spread about, or have run out of room
function oddities(view, sections, chests, where) {
    const here = view.chests.filter(chest => !chest.missing);
    const lines = [];
    const note = (title, entries) => entries.length > 0 && lines.push(clip(`${title}: ${some(entries)}.`, 160));
    const meanings = here.map(chest => [chest, view.meaning(chest)]);
    // those not counted yet are in their section's line, and an audit may settle them
    note('Frames to ask about', meanings.filter(([chest, m]) => m.unclear && view.stock[chest.id])
        .map(([chest, m]) => `${chest.id} (${m.frame}, ${m.unclear})`));
    note('Signs I can\'t read', meanings.filter(([chest, m]) => chest.label && !m.frame && !wordOf(m))
        .map(([chest]) => `${chest.id} (${JSON.stringify(chest.label)})`));

    note('Label does not fit its section', sections.flatMap(section => {
        const members = section.chests.map(id => chests.get(id));
        const main = mainPurpose(view, members, 0.6);
        return main ? members.filter(chest => {
            const word = chestBroad(view, chest);
            return word && word !== MISC && !related(view.catalog, word, main);
        }).map(chest => `${chest.id} (${saidLabel(view, chest)}) in ${section.name}`) : [];
    }));

    const labels = new Map();
    for (const [chest, meaning] of meanings) {
        const word = wordOf(meaning);
        if (!word || word === MISC) continue;
        if (!labels.has(word)) labels.set(word, []);
        labels.get(word).push(chest);
    }
    note('Same label far apart', [...labels].sort(([a], [b]) => byName(a, b)).flatMap(([word, list]) => {
        const names = [...new Set(places(list).map(group => where.get(group[0].id)?.wall))];
        return names.length > 1 ? [`${spoken(word)} in ${names[0]} and ${names[1]}`] : [];
    }));

    const walls = new Map();
    for (const chest of here) {
        for (const item of Object.keys(current(view, chest)?.items ?? {})) {
            if (!walls.has(item)) walls.set(item, new Set());
            walls.get(item).add(where.get(chest.id)?.wall);
        }
    }
    note('Kept in several places', [...walls].filter(([, set]) => set.size > 1)
        .sort(([a, m], [b, n]) => n.size - m.size || byName(a, b))
        .map(([item, set]) => `${item} (${set.size} places)`));
    note('No free room', sections.filter(section => section.chests
        .every(id => current(view, chests.get(id))?.free === 0)).map(section => section.name));
    note('Not found at the last scan', view.chests.filter(chest => chest.missing).map(chest => chest.id));
    return lines;
}

/** The whole room: a line per section, then what is odd about it. */
export function overviewText(view, sections, { now, limit = REPORT_CHARS }) {
    const chests = new Map(view.chests.map(chest => [chest.id, chest]));
    const here = view.chests.filter(chest => !chest.missing);
    if (here.length === 0) return 'No chest is registered. Scan the storage room first.';
    const where = new Map(sections.flatMap(section => section.chests.map(id => [id, section])));
    const counted = here.filter(chest => view.stock[chest.id]);
    const head = clip(`Chest room: ${plural(here.length, 'chest')} in ${plural(sections.length, 'section')}, `
        + (counted.length === 0 ? 'none counted yet.'
            : `${counted.length} counted; the oldest count is ${oldestOf(view, counted, now)} old.`), limit);

    const flags = [];
    let used = 0;
    let cut = false;
    for (const flag of oddities(view, sections, chests, where)) {
        if (used + flag.length > Math.min(FLAG_ROOM, limit / 2)) {
            cut = true;
            continue;
        }
        used += flag.length + 1;
        flags.push(flag);
        cut ||= / more\.$/.test(flag);
    }
    if (cut) {
        flags.push('For the rest, ask for a section by name or where an item is.');
        used += flags.at(-1).length + 1;
    }
    const room = limit - head.length - used - 1;

    const line = (name, ids) => ({ chests: ids.length, text: sectionLine(view, name, ids.map(id => chests.get(id))) });
    let rows = sections.map(section => line(section.name, section.chests));
    // too long: the rows of a wall are said as one
    if (rows.reduce((sum, row) => sum + row.text.length + 1, 0) > room) {
        const walls = new Map();
        for (const section of sections) {
            if (!walls.has(section.wall)) walls.set(section.wall, []);
            walls.get(section.wall).push(section);
        }
        rows = [...walls].map(([wall, group]) => line(group.length > 1 ? `${wall} (${group.length} sections)` : wall,
            group.flatMap(section => section.chests)));
    }
    const body = capLines(rows.map(row => row.text), { limit: room,
        more: (n) => `${plural(n, 'more section')} (${rows.slice(-n).reduce((sum, row) => sum + row.chests, 0)} `
            + 'chests): ask for a section by name.' });
    return clip([head, body, ...flags].filter(Boolean).join('\n'), limit);
}

function chestLine(view, chest) {
    const meaning = view.meaning(chest);
    const label = meaning.frame && wordOf(meaning) ? `${saidLabel(view, chest)} (${meaning.frame} frame)`
        : saidLabel(view, chest);
    const stock = view.stock[chest.id];
    if (!stock) return `${chest.id} ${label}: not counted`;
    const items = ranked(stock.items);
    const held = items.length === 0 ? 'empty'
        : items.slice(0, 3).map(([name, count]) => `${name} ${count}`).join(', ')
            + (items.length > 3 ? `, +${plural(items.length - 3, 'kind')}` : '');
    return `${chest.id} ${label}: ${stock.stale ? 'changed since counted, was ' : ''}${held}`;
}

/** The chests of a section in order. `after` is the id to carry on from. */
export function sectionText(view, sections, name, { now, after, limit = REPORT_CHARS }) {
    const chests = new Map(view.chests.map(chest => [chest.id, chest]));
    const found = namedSections(sections, name);
    let entries = found.flatMap(section => section.chests.map(id => ({ section, chest: chests.get(id) })));
    if (after) entries = entries.slice(entries.findIndex(one => one.chest.id === after) + 1);
    const lines = [];
    const ids = [];
    let last = null;
    for (const { section, chest } of entries) {
        let head = '';
        if (section !== last) {
            const way = section.axis === 'z' ? 'north to south' : 'west to east';
            const oldest = oldestOf(view, section.chests.map(id => chests.get(id)), now);
            head = `${section.name}: ${plural(section.chests.length, 'chest')}, ${way}`
                + `${oldest ? `, counts up to ${oldest} old` : ''}.\n`;
        }
        last = section;
        lines.push(head + chestLine(view, chest));
        ids.push(chest.id);
    }
    if (lines.length === 0) return 'There are no more chests there.';
    return capLines(lines, { limit,
        more: (n) => `${plural(n, 'more chest')}: ask again after ${ids[ids.length - n - 1] ?? after}.` });
}

/** Where an item, or everything of a category or theme, is kept, and which chests are labelled for it. */
export function whereIsText(view, sections, word, { now, limit = 900 }) {
    const want = view.catalog.resolve(word);
    if (!want) return clip(`I don't know an item or category called ${String(word).slice(0, 40)}.`, limit);
    const where = new Map(sections.flatMap(section => section.chests.map(id => [id, section.name])));
    const here = view.chests.filter(chest => !chest.missing).sort((a, b) => number(a.id) - number(b.id));
    const items = {};
    const holders = [];
    let stale = 0;
    let stale_chests = 0;
    for (const chest of here) {
        const stock = view.stock[chest.id];
        const held = Object.entries(stock?.items ?? {}).filter(([item]) => view.catalog.isOf(item, want));
        const count = held.reduce((sum, [, n]) => sum + n, 0);
        if (count === 0) continue;
        if (stock.stale) {
            stale += count;
            stale_chests++;
            continue;
        }
        for (const [item, n] of held) items[item] = (items[item] ?? 0) + n;
        holders.push({ chest, count });
    }
    holders.sort((a, b) => b.count - a.count || number(a.chest.id) - number(b.chest.id));

    const name = spoken(want.item ?? want.category ?? want.theme);
    const total = holders.reduce((sum, one) => sum + one.count, 0);
    const counted = holders.map(one => one.chest);
    const lines = [total > 0
        ? `${name}: ${total} in ${plural(holders.length, 'chest')}, counted up to ${oldestOf(view, counted, now)} ago.`
        : `${name}: none in the chests with a current count.`];
    if (!want.item && total > 0) {
        const kinds = ranked(items);
        lines.push(`By item: ${some(kinds.map(([item, n]) => `${item} ${n}`), 6)}.`);
    }
    if (holders.length > 0)
        lines.push(`Most: ${some(holders.map(one => `${one.chest.id} ${one.count} (${where.get(one.chest.id)})`), 4)}.`);

    const labelled = want.item ? chestsFor(view, want.item).filter(one => one.tier < 2).map(one => one.chest)
        : here.filter(chest => {
            const meaning = view.meaning(chest);
            return meaning.item ? view.catalog.isOf(meaning.item, want)
                : wordOf(meaning) === (want.category ?? want.theme);
        });
    const bySection = new Map();
    for (const chest of labelled) {
        const section = where.get(chest.id);
        if (!bySection.has(section)) bySection.set(section, []);
        bySection.get(section).push(chest.id);
    }
    lines.push(labelled.length === 0 ? 'No chest is labelled for it.'
        : `Labelled for it: ${[...bySection].slice(0, 3).map(([section, ids]) => `${section} (${some(ids, 3)})`)
            .join('; ')}${bySection.size > 3 ? `; and ${bySection.size - 3} more sections` : ''}.`);
    if (stale > 0) lines.push(`${stale} more was in ${plural(stale_chests, 'chest')} that changed since counted.`);
    const unknown = here.filter(chest => !view.stock[chest.id]).length;
    if (unknown > 0) lines.push(`${plural(unknown, 'chest')} not counted, so there may be more.`);
    if (holders.length > 4 || labelled.length > 3) lines.push('Ask for a section by name to see its chests.');
    return clip(lines.join('\n'), limit);
}
