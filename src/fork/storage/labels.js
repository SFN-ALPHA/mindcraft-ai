// What a word means to the storage registry: an item, a category, a theme of several categories, or nothing. Labels on signs, targets and
// requests are all read here, and nothing is guessed: a word that fits neither stays unknown.

import { readFileSync } from 'node:fs';

export const DEFAULT_CATEGORIES = JSON.parse(readFileSync(new URL('./categories.json', import.meta.url), 'utf8'));
export const DEFAULT_THEMES = JSON.parse(readFileSync(new URL('./themes.json', import.meta.url), 'utf8'));
export const MISC = 'misc';

// what people write for a thing whose name in the game is different
const ALIASES = new Map([['redstone_dust', 'redstone'], ['armour', 'armor']]);

export const normalize = (text) => String(text).trim().toLowerCase().replace(/[\s_]+/g, '_');

/** A category name as it is said: "mob drops", not "mob_drops". */
export const spoken = (name) => name.replace(/^category:/, '').replace(/_/g, ' ');

/** Whether an item name fits a pattern, where * stands for any run of characters. */
export function fits(pattern, name) {
    if (!pattern.includes('*')) return pattern === name;
    return new RegExp(`^${pattern.split('*').map(part => part.replace(/[^a-z0-9_]/g, '\\$&')).join('.*')}$`).test(name);
}

function layer(categories) {
    const exact = new Map();
    const patterns = [];
    for (const [category, entries] of categories)
        for (const entry of entries) {
            if (entry.includes('*')) patterns.push([entry, category]);
            else if (!exact.has(entry)) exact.set(entry, category);
        }
    return { exact, patterns };
}

export class Catalog {
    /**
     * @param overrides the world's own categories, name to list; each replaces the default list of that name
     * @param items the names of all items in the game
     * @param themes the world's own themes, name to categories; each replaces the default one of that name
     */
    constructor(overrides = {}, items = [], themes = {}) {
        this.themes = new Map(Object.entries({ ...DEFAULT_THEMES, ...themes })
            .map(([name, list]) => [normalize(name), new Set(list.map(normalize))]));
        this.items = items instanceof Set ? items : new Set(items);
        const own = Object.entries(overrides).map(([name, list]) => [normalize(name), list]);
        const replaced = new Set(own.map(([name]) => name));
        const defaults = Object.entries(DEFAULT_CATEGORIES).map(([name, list]) => [normalize(name), list])
            .filter(([name]) => !replaced.has(name));
        this.categories = new Set([...defaults, ...own].map(([name]) => name).concat(MISC));
        // the owner's word comes first, and in each layer a name in a list beats a pattern
        this.layers = [layer(own), layer(defaults)];
        this.known = new Map();
    }

    /** The one category of an item; what no list holds is misc. */
    categoryOf(item) {
        let found = this.known.get(item);
        if (found !== undefined) return found;
        for (const { exact, patterns } of this.layers) {
            found = exact.get(item) ?? patterns.find(([pattern]) => fits(pattern, item))?.[1];
            if (found !== undefined) break;
        }
        this.known.set(item, found ??= MISC);
        return found;
    }

    /**
     * What a word names, as { item, category }, either of which may be null. Both are set for "stone" and
     * "redstone". "minecraft:stone" means only the item and "category:stone" only the category. A theme, which is
     * neither, gives a `theme` besides.
     */
    parse(text) {
        let word = normalize(text ?? '');
        const prefix = /^(minecraft|category):_?/.exec(word);
        if (prefix) word = word.slice(prefix[0].length);
        const as_item = prefix?.[1] !== 'category';
        const as_category = prefix?.[1] !== 'minecraft';
        const isItem = (name) => as_item && this.items.has(name);
        const isCategory = (name) => as_category && this.categories.has(name);
        const isTheme = (name) => as_category && this.themes.has(name);
        const isKnown = (name) => isItem(name) || isCategory(name) || isTheme(name);
        word = ALIASES.get(word) ?? word;
        if (!isKnown(word)) {
            // one of many or many of one, but only when just one name comes of it
            const forms = [`${word}s`, `${word}es`, word.replace(/s$/, ''), word.replace(/es$/, ''),
                word.replace(/ies$/, 'y')];
            const found = new Set(forms.filter(form => form !== word && isKnown(form)));
            word = found.size === 1 ? [...found][0] : '';
        }
        const named = { item: isItem(word) ? word : null, category: isCategory(word) ? word : null };
        return !named.item && !named.category && isTheme(word) ? { ...named, theme: word } : named;
    }

    /**
     * What a request or a target is about: the item if the word names one, otherwise the category, as
     * { key, item }, { key, category } or { key, theme }, or null. The key names it again without doubt.
     */
    resolve(text) {
        const { item, category, theme } = this.parse(text);
        if (theme) return { key: theme, theme };
        if (item) return { key: item, item };
        if (category) return { key: this.items.has(category) ? `category:${category}` : category, category };
        return null;
    }

    /** Whether an item is what was asked for. */
    isOf(item, { item: wanted, category, theme }) {
        if (theme) return !!this.themes.get(theme)?.has(this.categoryOf(item));
        return wanted ? item === wanted : this.categoryOf(item) === category;
    }

    /** How well a label covers an item: 0 its name, 1 its category, 1.5 its theme, 2 misc, null not at all. */
    tier({ item: named, category, theme }, item) {
        if (named === item) return 0;
        if (category === MISC) return 2;
        if (theme) return this.isOf(item, { theme }) ? 1.5 : null;
        return category && this.categoryOf(item) === category ? 1 : null;
    }
}
