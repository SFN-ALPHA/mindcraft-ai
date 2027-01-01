// What an unlabelled chest looks like it is for: one item, one category, two that belong together, a theme, or nothing
// in particular, described so that the owner can be asked. Suggestions only: nothing is labelled here.

import { MISC, spoken } from './labels.js';
import { MOSTLY, byName, categoriesOf, categoryTotals, mainPurpose, ranked, totalOf } from './meaning.js';
import { age, capLines, plural } from './report.js';

const number = (id) => Number(id.slice(1));

/** { label, kind: 'item'|'category'|'pair'|'theme'|'misc'|'none', share, total, kinds, top, categories } */
export function patternOf(catalog, items, share = MOSTLY) {
    const total = totalOf(items);
    const sorted = ranked(items);
    const totals = categoryTotals(catalog, items);
    const categories = ranked(totals);
    const found = (label, kind, part, of = []) => ({ label, kind, share: total ? part / total : 0, total,
        kinds: sorted.length, top: sorted.slice(0, 5).map(([name, count]) => ({ name, count })),
        categories: of.length > 0 ? of : categories.slice(0, 5).map(([name]) => name) });
    if (total === 0) return found(null, 'none', 0);
    const [item, of_item] = sorted[0];
    if (of_item >= share * total) return found(item, 'item', of_item, [catalog.categoryOf(item)]);

    const named = categories.filter(([name]) => name !== MISC);
    const [first, second] = named;
    if (first && first[1] >= share * total) return found(first[0], 'category', first[1], [first[0]]);

    // of the themes, the one that covers most, and of equals the narrowest
    const themes = [...catalog.themes].map(([name, held]) => ({ name, size: held.size,
        parts: named.filter(([category]) => held.has(category)) }))
        .map(theme => ({ ...theme, part: theme.parts.reduce((sum, [, count]) => sum + count, 0) }))
        .sort((a, b) => b.part - a.part || a.size - b.size || byName(a.name, b.name));
    if (second && first[1] + second[1] >= share * total) {
        const both = themes.filter(theme => theme.parts.includes(first) && theme.parts.includes(second))
            .sort((a, b) => a.size - b.size || byName(a.name, b.name))[0];
        if (both) return found(both.name, 'pair', first[1] + second[1], [first[0], second[0]]);
    }
    const [theme] = themes;
    if (theme && theme.part >= share * total)
        return found(theme.name, 'theme', theme.part, theme.parts.map(([name]) => name));
    return found(MISC, 'misc', total);
}

/**
 * A pattern for each unlabelled chest that has been counted. `fits_section` is the purpose of the chest's section if
 * half or more of what it holds is of that, which is a strong hint even when the chest is mixed.
 * @returns [{ chest, positions, dimension, section, fits_section, stale, at, ...patternOf }]
 */
export function suggestLabels(view, { share = MOSTLY, sections = [] } = {}) {
    const chests = new Map(view.chests.map(chest => [chest.id, chest]));
    const places = new Map(sections.flatMap(section => {
        const purpose = mainPurpose(view, section.chests.map(id => chests.get(id)));
        return section.chests.map(id => [id, { section: section.name, purpose }]);
    }));
    return view.chests.filter(chest => !chest.label && !chest.missing && view.stock[chest.id])
        .sort((a, b) => number(a.id) - number(b.id))
        .map(chest => {
            const { items, stale, at } = view.stock[chest.id];
            const pattern = patternOf(view.catalog, items, share);
            const { section = null, purpose = null } = places.get(chest.id) ?? {};
            const held = purpose && categoriesOf(view.catalog, purpose);
            const fitting = held && Object.entries(items)
                .reduce((sum, [item, count]) => sum + (held.includes(view.catalog.categoryOf(item)) ? count : 0), 0);
            return { chest: chest.id, positions: chest.positions.map(p => [...p]), dimension: chest.dimension,
                ...pattern, section, fits_section: pattern.total > 0 && fitting >= pattern.total / 2 ? purpose : null,
                stale, at };
        });
}

const percent = (share) => `${Math.round(share * 100)}%`;
const listed = (names) => names.map(spoken).join(', ');

function line(one, now) {
    const head = `${one.chest}${one.section ? ` (${one.section})` : ''}: `;
    const old = one.stale ? ` It changed since it was counted ${age(now - one.at)} ago.` : '';
    const among = one.fits_section ? ` It sits among ${spoken(one.fits_section)} chests and holds mostly that.` : '';
    if (one.kind === 'none') return `${head}empty.${old}`;
    if (one.kind === 'misc')
        return `${head}mixed, ${plural(one.kinds, 'kind')}: ${one.top.map(i => `${i.name} ${i.count}`).join(', ')}; `
            + `categories ${listed(one.categories)}.${among}${old}`;
    const why = one.kind === 'pair' || one.kind === 'theme' ? `, ${listed(one.categories)}` : '';
    return `${head}${spoken(one.label)} (${one.kind}${why}, ${percent(one.share)} of ${one.total}).${among}${old}`;
}

export function suggestText(view, suggestions, { now, limit = 1500 }) {
    const uncounted = view.chests.filter(chest => !chest.label && !chest.missing && !view.stock[chest.id]).length;
    if (suggestions.length === 0 && uncounted === 0) return 'There is no unlabelled chest.';
    const foot = uncounted > 0 ? `${plural(uncounted, 'unlabelled chest')} not counted yet.` : null;
    return capLines(suggestions.map(one => line(one, now)), { limit, foot,
        more: (n) => `${plural(n, 'more unlabelled chest')}: ask by section name.` });
}
