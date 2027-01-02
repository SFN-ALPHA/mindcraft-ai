// The storage registry: which chests there are, what their signs or item frames say, what was in them at the last audit, what the
// owner wants kept in stock and what the bot keeps on itself. One JSON file per world, beside the base book and with
// its habits: the file may be edited by hand, so it is read again before every change, and one that can't be
// understood is never written over. It touches neither the game nor a model.
// No method throws: they answer { ok: true, ... } or { ok: false, error }, and the reports answer a sentence.

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import agent_settings from '../../agent/settings.js';
import { WORLD_NAME } from '../memory/service.js';
import { Catalog, normalize, spoken } from './labels.js';
import { frameItem, keptReading, meaningOf, readFrame, saidLabel } from './meaning.js';
import { auditPlan, movePlan, tidyPlan } from './moves.js';
import { overviewText, sectionText, whereIsText } from './overview.js';
import { suggestLabels, suggestText } from './patterns.js';
import { DEFAULT_KEEP, fetchPlan, number, storePlan } from './plans.js';
import { chestText, reportText } from './report.js';
import { namedSections, routeOf, sectionsOf } from './room.js';

// version 2 adds item frames. A file without them is still written as 1, which older releases can open
const VERSIONS = [1, 2];
// so that a confused model or a wild scan can't fill the disk
const MAX_CHESTS = 500;
// slots of each block of a chest or barrel
const SLOTS = 27;
const MAX_TARGETS = 200;
const MAX_KEEP_RULES = 20;
const LABEL_CHARS = 32;
// some item names are longer than a sign's line
const FRAME_CHARS = 64;
const FARTHEST = 30_000_000;
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const emptyRegistry = () => ({ next_id: 1, chests: [], stock: {}, targets: {}, keep: null, categories: {}, themes: {},
    extra: {} });
const isCount = (n) => Number.isInteger(n) && n >= 0;
const copyStock = (stock) => stock ? { ...stock, items: { ...stock.items }, room: { ...stock.room },
    ...(stock.variants && { variants: structuredClone(stock.variants) }) } : null;

// which kinds there are of the names that are not all as the game makes them, for telling them apart
function variantsOf(slots) {
    const variants = {};
    for (const name of new Set(slots.filter(slot => slot.tag).map(slot => slot.name))) {
        const kinds = new Map();
        for (const { name: other, count, tag = '000', what = 'plain' } of slots) {
            if (other !== name) continue;
            if (!kinds.has(tag)) kinds.set(tag, { tag: String(tag), what: String(what), count: 0 });
            kinds.get(tag).count += count;
        }
        variants[name] = [...kinds.values()].sort((a, b) => a.tag < b.tag ? -1 : 1);
    }
    return variants;
}

const isKinds = (variants) => isObject(variants) && Object.values(variants).every(kinds => Array.isArray(kinds)
    && kinds.every(kind => isObject(kind) && typeof kind.tag === 'string' && isCount(kind.count)));

const mergeKinds = (mine = {}, theirs = {}) => {
    const merged = structuredClone(mine);
    for (const [name, kinds] of Object.entries(theirs)) {
        for (const kind of kinds) {
            const known = (merged[name] ??= []).find(one => one.tag === kind.tag);
            if (known) known.count += kind.count;
            else merged[name].push({ ...kind });
        }
    }
    return merged;
};
const copyKeep = (rules) => rules.map(rule => ({ ...rule, items: [...rule.items] }));

// what a sign says, on one line and no longer than a sign could mean
const cleanLabel = (text, most = LABEL_CHARS) => typeof text === 'string'
    ? [...text.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()].slice(0, most).join('').trim() || null
    : null;
const cleanFrame = (text) => {
    const label = cleanLabel(text, FRAME_CHARS);
    return label && frameItem(label);
};
const isNameLists = (lists) => isObject(lists)
    && Object.values(lists).every(list => Array.isArray(list) && list.every(name => typeof name === 'string'));

function checkCounts(counts, what) {
    if (!isObject(counts) || !Object.values(counts).every(isCount))
        throw new Error(`${what} must be item names with whole numbers.`);
    return { ...counts };
}

function checkDimension(value) {
    const dimension = typeof value === 'string' ? value.replace(/^minecraft:/, '') : '';
    if (!/^[a-z0-9_./-]{1,64}$/.test(dimension)) throw new Error('A dimension must be a name like overworld.');
    return dimension;
}

function checkPosition(position) {
    if (!Array.isArray(position) || position.length !== 3
        || !position.every(n => Number.isInteger(n) && Math.abs(n) <= FARTHEST))
        throw new Error('A position must be [x, y, z] in whole numbers inside the world.');
    return [...position];
}

// one block, or the two halves of a double chest
function checkContainer(chest) {
    if (!isObject(chest)) throw new Error('A chest must be an object.');
    const { positions, kind } = chest;
    if (typeof kind !== 'string' || !/^[a-z_]{1,48}$/.test(kind)) throw new Error('A chest needs a kind, like barrel.');
    if (!Array.isArray(positions) || positions.length < 1 || positions.length > 2)
        throw new Error('A chest has one position, or two if it is double.');
    const checked = positions.map(checkPosition);
    if (checked.length === 2) {
        const [[x, y, z], [i, j, k]] = checked;
        if (kind === 'barrel' || y !== j || Math.abs(x - i) + Math.abs(z - k) !== 1)
            throw new Error('Only two chests side by side make a double chest.');
    }
    return { positions: checked, dimension: checkDimension(chest.dimension), kind };
}

const spots = ({ dimension, positions }) => positions.map(position => `${dimension} ${position.join(' ')}`);
const share = (a, b) => spots(a).some(spot => spots(b).includes(spot));

function checkKeep(rules) {
    if (!Array.isArray(rules) || rules.length > MAX_KEEP_RULES || !rules.every(rule => isObject(rule)
        && typeof rule.name === 'string' && rule.name && (rule.count === 'all' || isCount(rule.count))
        && Array.isArray(rule.items) && rule.items.every(item => typeof item === 'string' && item)))
        throw new Error(`The keep list must be at most ${MAX_KEEP_RULES} rules, each like `
            + '{ "name": "food", "count": 16, "items": ["bread", "cooked_*"] }, where count may be "all".');
    return copyKeep(rules);
}

// the registry a file's text holds, or a throw if it is not one; keys this version does not know are kept
function parseRegistry(json) {
    const data = JSON.parse(json);
    if (!isObject(data)) throw new Error('It does not hold a JSON object.');
    // a version 2 file is only ever written with its chests
    if (!VERSIONS.includes(data.version) || (data.version === 2 && !Array.isArray(data.chests)))
        throw new Error(`Its version is ${JSON.stringify(data.version)}, and only 1 and a whole 2 are known.`);
    const { next_id = 1, chests = [], stock = {}, targets = {}, keep = null, categories = {}, themes = {},
        ...extra } = data;
    delete extra.version;
    if (!isCount(next_id) || !Array.isArray(chests) || !isObject(stock) || !isObject(categories))
        throw new Error('"next_id" must be a number, "chests" a list, and "stock" and "categories" objects.');
    if (!isNameLists(categories)) throw new Error('Each of the "categories" must be a list of item names.');
    if (!isNameLists(themes)) throw new Error('Each of the "themes" must be a list of category names.');

    const registry = { ...emptyRegistry(), next_id, categories, themes, extra };
    registry.targets = checkCounts(targets, '"targets"');
    if (keep !== null) registry.keep = checkKeep(keep);
    const taken = new Set();
    for (const chest of chests) {
        const checked = { ...chest, ...checkContainer(chest) };
        if (!/^c[1-9]\d{0,8}$/.test(checked.id)) throw new Error('The id of a chest must be like c1.');
        const framed = checked.source === 'frame';
        checked.label = framed ? cleanFrame(checked.label) : cleanLabel(checked.label);
        checked.source = !checked.label ? null : framed || checked.source === 'sign' ? checked.source : 'hand';
        checked.meaning = cleanLabel(checked.meaning, FRAME_CHARS);
        if (checked.source !== 'frame' || !checked.meaning) delete checked.meaning;
        if (checked.source !== 'frame' || !/^(item|category):[^:]{1,64}$/.test(checked.last_read))
            delete checked.last_read;
        for (const key of [checked.id, ...spots(checked)]) {
            if (taken.has(key)) throw new Error(`Two chests have the id or position ${key}.`);
            taken.add(key);
        }
        registry.chests.push(checked);
        const held = stock[checked.id];
        if (held === undefined) continue;
        if (!isObject(held) || !isCount(held.free) || !Number.isFinite(held.at))
            throw new Error(`The stock of ${checked.id} needs "items", "free" and "at".`);
        registry.stock[checked.id] = { ...held, items: checkCounts(held.items, `The stock of ${checked.id}`),
            room: checkCounts(held.room ?? {}, `The room of ${checked.id}`), stale: held.stale === true };
        if (!isKinds(held.variants ?? {})) delete registry.stock[checked.id].variants;
    }
    return registry;
}

// a file that is not there is an empty registry
function readRegistry(file) {
    let json;
    try {
        json = readFileSync(file, 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT') return emptyRegistry();
        throw err;
    }
    return parseRegistry(json);
}

const unusable = (file, err) =>
    `${file} can't be used and is left as it is until it is repaired (${err.message.replace(/\.$/, '')})`;

// written beside the file and moved over it, so that a crash during a save leaves the old one whole
function writeRegistry(file, { next_id, chests, stock, targets, keep, categories, themes, extra }) {
    const version = chests.some(chest => chest.source === 'frame') ? 2 : 1;
    const data = { version, next_id, chests, stock, targets, ...(keep && { keep }),
        ...(Object.keys(categories).length > 0 && { categories }),
        ...(Object.keys(themes).length > 0 && { themes }), ...extra };
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    const fd = openSync(temporary, 'w');
    try {
        try {
            writeFileSync(fd, JSON.stringify(data, null, 2));
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        renameSync(temporary, file);
    } catch (err) {
        rmSync(temporary, { force: true });
        throw err;
    }
}

// a chest by its id, by a block of it ([x, y, z] or { x, y, z, dimension }) or all chests of a label
function chestsMatching(data, catalog, ref, dimension) {
    const at = Array.isArray(ref) ? ref : isObject(ref) ? [ref.x, ref.y, ref.z] : null;
    const where = (isObject(ref) ? ref.dimension : undefined) ?? dimension;
    const there = data.chests.filter(chest => !where || chest.dimension === where.replace(/^minecraft:/, ''));
    if (at) return there.filter(chest => chest.positions.some(p => p.every((n, i) => n === Math.floor(at[i]))));
    const byId = there.filter(chest => chest.id === String(ref).trim().toLowerCase());
    if (byId.length > 0) return byId;
    const { item, category, theme } = catalog.parse(ref);
    return there.filter(chest => {
        if (!chest.label) return false;
        const label = meaningOf(catalog, chest, data.stock[chest.id]);
        return (item && label.item === item) || (category && label.category === category)
            || (theme && label.theme === theme) || normalize(chest.label) === normalize(ref);
    });
}

const describe = (ref) => Array.isArray(ref) ? `at ${ref.join(' ')}`
    : isObject(ref) ? `at ${ref.x} ${ref.y} ${ref.z}` : `called ${ref}`;

function oneChest(data, catalog, ref) {
    const found = chestsMatching(data, catalog, ref);
    if (found.length === 0) throw new Error(`There is no chest ${describe(ref)} in the storage registry.`);
    if (found.length > 1)
        throw new Error(`There are ${found.length} chests ${describe(ref)}: ${found.map(c => c.id).join(', ')}. `
            + 'Say which by its id.');
    return found[0];
}

// what was read from a frame goes when the frame does
const forget = (chest) => {
    delete chest.meaning;
    delete chest.last_read;
};

// keeps what a frame was last found to stand for, for when the chest is empty
function remember(catalog, chest, stock) {
    const read = chest.source === 'frame' && stock && readFrame(catalog, chest.label, stock.items);
    if (read) chest.last_read = keptReading(read, chest.last_read);
}

// the entry two chests become when they are put together
function merge(data, into, other) {
    if (other.label && (!into.label || (into.source !== 'hand' && other.source === 'hand'))) {
        forget(into);
        for (const key of ['label', 'source', 'meaning', 'last_read'])
            if (other[key] !== undefined) into[key] = other[key];
    }
    const mine = data.stock[into.id];
    const theirs = data.stock[other.id];
    // a count taken after the two were joined, but before the scan saw it, holds the other half's items already
    const joined = [[mine, into], [theirs, other]]
        .filter(([stock, chest]) => stock?.size > SLOTS * chest.positions.length)
        .map(([stock]) => stock).sort((a, b) => b.at - a.at);
    if (joined.length > 0) {
        data.stock[into.id] = { ...joined[0], stale: true };
    } else if (mine && theirs) {
        for (const key of ['items', 'room'])
            for (const [item, count] of Object.entries(theirs[key])) mine[key][item] = (mine[key][item] ?? 0) + count;
        mine.free += theirs.free;
        if (mine.variants || theirs.variants) mine.variants = mergeKinds(mine.variants, theirs.variants);
        if (mine.size && theirs.size) mine.size += theirs.size;
        mine.at = Math.min(mine.at, theirs.at);
        mine.stale ||= theirs.stale;
    } else if (mine || theirs) {
        // half of it was never counted
        data.stock[into.id] = { ...(mine ?? theirs), stale: true };
    }
    delete data.stock[other.id];
    data.chests.splice(data.chests.indexOf(other), 1);
}

export class StorageRegistry {
    /**
     * Opens the registry of the world the bot is in. Always returns an object: if the file can't be used it is
     * disabled, and `reason` says why.
     * @param agent its name says whose registry
     * @param options items: the names of all items in the game, as a list, a Set or a function giving either.
     *   stackSize: how many of an item fill a slot. The rest are for tests: settings, the folder of the file,
     *   the clock (now) and log
     */
    static open(agent, { settings = agent_settings, dir = path.join('./bots', agent.name, 'storage'),
        log = console, now = Date.now, items = [], stackSize = () => 64 } = {}) {
        const options = { now, items, stackSize };
        const world = settings.world;
        if (typeof world !== 'string' || !WORLD_NAME.test(world)) {
            log.warn('Storage is off: set "world" in settings.js or SETTINGS_JSON to a name for this world.');
            return new StorageRegistry(null, null, 'the world setting is missing or invalid', options);
        }
        const file = path.join(dir, `${world}.json`);
        try {
            return new StorageRegistry(file, readRegistry(file), null, options);
        } catch (err) {
            const reason = unusable(file, err);
            log.warn(`Storage is off: ${reason}.`);
            return new StorageRegistry(file, null, reason, options);
        }
    }

    constructor(file, data, reason, { now, items, stackSize }) {
        this.file = file;
        this.data = data;
        this.reason = reason;
        this.now = now;
        this.items = items;
        this.stackSize = stackSize;
    }

    get enabled() {
        return this.data !== null;
    }

    get unknown() {
        return `Storage is unknown: ${this.reason}.`;
    }

    catalogOf(data) {
        const { categories, themes } = data;
        if (this.cached?.categories === categories && this.cached.themes === themes) return this.cached.catalog;
        const items = typeof this.items === 'function' ? this.items() : this.items;
        const catalog = new Catalog(categories, items, themes);
        // the game's items are not known before the bot has joined
        if (catalog.items.size > 0) this.cached = { categories, themes, catalog };
        return catalog;
    }

    view(data = this.data) {
        const catalog = this.catalogOf(data);
        const meanings = new Map();
        const meaning = (chest) => {
            if (!meanings.has(chest.id)) meanings.set(chest.id, meaningOf(catalog, chest, data.stock[chest.id]));
            return meanings.get(chest.id);
        };
        return { chests: data.chests, stock: data.stock, catalog, meaning,
            matching: (ref) => chestsMatching(data, catalog, ref),
            keep: data.keep ?? DEFAULT_KEEP, stackSize: (item) => this.stackSize(item) || 64 };
    }

    ask(run) {
        if (!this.data) return { ok: false, error: this.unknown };
        try {
            return { ok: true, ...run(this.view()) };
        } catch (err) {
            return { ok: false, error: err.message };
        }
    }

    // changes a fresh reading of the file, so that an edit by hand is kept, and takes it on only once it is saved
    change(run) {
        if (!this.data) return { ok: false, error: this.unknown };
        let data, result;
        // a file that went away under a running bot would be written anew with next to nothing in it
        const { chests, targets, keep, categories, themes } = this.data;
        const held = chests.length > 0 || !!keep
            || [targets, categories, themes].some(map => Object.keys(map ?? {}).length > 0);
        if (held && !existsSync(this.file)) {
            return { ok: false, error: `Storage is unknown: ${this.file} is gone, and I will not write over what I `
                + 'hold of it with an empty one. Put it back, or restart me to start afresh.' };
        }
        try {
            data = readRegistry(this.file);
        } catch (err) {
            return { ok: false, error: `Storage is unknown: ${unusable(this.file, err)}.` };
        }
        try {
            result = run(data, this.catalogOf(data));
        } catch (err) {
            return { ok: false, error: err.message };
        }
        try {
            writeRegistry(this.file, data);
        } catch (err) {
            console.warn('Could not save the storage registry:', err);
            return { ok: false, error: `The storage registry could not be saved (${err.message}).` };
        }
        this.data = data;
        return { ok: true, ...result };
    }

    /** What a word names: { item, category }, both null if it is neither. */
    parseLabel(text) {
        return this.catalogOf(this.data ?? emptyRegistry()).parse(text);
    }

    /** All chests, or those matching an id, a position or a label, as copies with their stock or null. */
    chests(ref) {
        return this.ask(({ catalog, stock }) => ({
            chests: (ref === undefined ? this.data.chests : chestsMatching(this.data, catalog, ref))
                .map(chest => ({ ...chest, positions: chest.positions.map(p => [...p]),
                    stock: copyStock(stock[chest.id]) })),
        }));
    }

    /**
     * Takes on what a scan saw.
     * @param found [{ positions, dimension, kind, label, source }], the label as the sign reads, or null; with
     *   source 'frame' it is the name of the item in a frame on the chest
     * @param options zone: { box, dimension } that was looked through all over; chests in it that were not seen are
     *   marked missing, and stay until removeChests
     * @returns { added, updated, merged: [{ into, from }], vanished, unlabelled, unreadable }, lists of ids
     */
    recordScan(found, { zone } = {}) {
        return this.change((data, catalog) => {
            const scanned = found.map(chest => {
                const framed = chest?.source === 'frame';
                return { ...checkContainer(chest), framed,
                    label: framed ? cleanFrame(chest.label) : cleanLabel(chest.label) };
            });
            const all = scanned.flatMap(spots);
            if (new Set(all).size !== all.length) throw new Error('The scan gives one position to two chests.');
            const readable = (label) => {
                const { item, category, theme } = catalog.parse(label ?? '');
                return !!(item || category || theme);
            };
            const result = { added: [], updated: [], merged: [], vanished: [], unlabelled: [], unreadable: [] };
            const seen = new Set();
            for (const one of scanned) {
                const [into, ...others] = data.chests.filter(chest => !seen.has(chest.id) && share(chest, one))
                    .sort((a, b) => number(a.id) - number(b.id));
                const chest = into ?? { id: `c${Math.max(data.next_id, ...data.chests.map(c => number(c.id) + 1))}`,
                    label: null, source: null };
                if (!into) {
                    data.chests.push(chest);
                    data.next_id = number(chest.id) + 1;
                }
                // a chest that grew or shrank is not what was counted; two singles joined into a double still are
                const before = into ? [into, ...others].flatMap(spots) : [];
                const resized = !!into && (before.length !== one.positions.length
                    || !before.every(spot => spots(one).includes(spot)));
                for (const other of others) {
                    merge(data, chest, other);
                    result.merged.push({ into: chest.id, from: other.id });
                }
                if (resized && data.stock[chest.id]) data.stock[chest.id].stale = true;
                // a sign wins, but one that names nothing does not undo a label given by hand. A sign that is gone
                // takes its label with it, unless the chest has just changed shape
                // The owner's own word for a chest that gets a frame becomes what the frame means
                if (one.label && one.framed) {
                    if (chest.source !== 'frame' || chest.label !== one.label) {
                        forget(chest);
                        if (chest.source === 'hand') chest.meaning = chest.label;
                    }
                    chest.label = one.label;
                    chest.source = 'frame';
                } else if (one.label && (readable(one.label) || (chest.source !== 'hand' && !chest.meaning))) {
                    forget(chest);
                    chest.label = one.label;
                    chest.source = 'sign';
                } else if (!one.label && (chest.source === 'sign' || chest.source === 'frame') && !resized
                    // a frame with nothing to be seen in it may only be slow to show it
                    && !(one.framed && chest.source === 'frame') && others.length === 0) {
                    chest.label = chest.meaning ?? null;
                    chest.source = chest.label ? 'hand' : null;
                    forget(chest);
                }
                Object.assign(chest, { positions: one.positions, dimension: one.dimension, kind: one.kind,
                    seen: this.now() });
                delete chest.missing;
                remember(catalog, chest, data.stock[chest.id]);
                seen.add(chest.id);
                result[into ? 'updated' : 'added'].push(chest.id);
                if (!chest.label) result.unlabelled.push(chest.id);
                else if (chest.source !== 'frame' && !readable(chest.label)) result.unreadable.push(chest.id);
            }
            if (data.chests.length > MAX_CHESTS)
                throw new Error(`That would be more than ${MAX_CHESTS} chests, which is the most.`);
            if (zone) {
                const dimension = checkDimension(zone.dimension);
                const [low, high] = zone.box;
                const inside = (p) => p.every((n, i) => n >= Math.min(low[i], high[i]) && n <= Math.max(low[i], high[i]));
                for (const chest of data.chests) {
                    if (seen.has(chest.id) || chest.dimension !== dimension || !chest.positions.some(inside)) continue;
                    chest.missing = true;
                    result.vanished.push(chest.id);
                }
            }
            return result;
        });
    }

    /** Notes that a chest was not where it stood: it is kept, and nothing is sent to it, until a scan finds it. */
    markMissing(ref) {
        return this.change((data, catalog) => {
            const chest = oneChest(data, catalog, ref);
            chest.missing = true;
            return { id: chest.id };
        });
    }

    /** Notes that what was counted in a chest can't be relied on any more. */
    markStale(ref) {
        return this.change((data, catalog) => {
            const chest = oneChest(data, catalog, ref);
            if (data.stock[chest.id]) data.stock[chest.id].stale = true;
            return { id: chest.id };
        });
    }

    /** Drops chests and what was counted in them: for those a scan no longer finds, once the caller is sure. */
    removeChests(ids) {
        return this.change(data => {
            for (const id of ids) {
                const index = data.chests.findIndex(chest => chest.id === id);
                if (index < 0) throw new Error(`There is no chest ${id} in the storage registry.`);
                data.next_id = Math.max(data.next_id, number(id) + 1);
                data.chests.splice(index, 1);
                delete data.stock[id];
            }
            return { removed: [...ids] };
        });
    }

    /**
     * Labels a chest by hand; an empty label takes it off. A word that names nothing is refused. On a chest with an
     * item frame the word is what the frame means, and an empty one goes back to working that out.
     */
    labelChest(ref, label) {
        return this.change((data, catalog) => {
            const chest = oneChest(data, catalog, ref);
            const text = cleanLabel(label);
            const { item, category, theme } = catalog.parse(text ?? '');
            if (text && !item && !category && !theme)
                throw new Error(`I don't know an item or category called ${text}.`);
            if (chest.source === 'frame') {
                if (text) chest.meaning = text;
                else delete chest.meaning;
            } else {
                chest.label = text;
                chest.source = text ? 'hand' : null;
            }
            return { id: chest.id, label: text && spoken(item ?? category ?? theme) };
        });
    }

    /**
     * Replaces what is known of a chest's contents with what is in it now.
     * @param audit { size: slots of the chest, slots: [{ name, count, stackSize }] for those that hold something }
     */
    recordAudit(ref, { size, slots }) {
        return this.change((data, catalog) => {
            const chest = oneChest(data, catalog, ref);
            if (!Array.isArray(slots) || !isCount(size) || slots.length > size)
                throw new Error('An audit needs the size of the chest and its filled slots.');
            const items = {};
            const room = {};
            for (const { name, count, stackSize = this.stackSize(name), plain = true } of slots) {
                if (typeof name !== 'string' || !isCount(count)) throw new Error('A slot needs a name and a count.');
                items[name] = (items[name] ?? 0) + count;
                // what is named, worn or filled takes nothing on top of it but its own like
                if (plain && stackSize > count) room[name] = (room[name] ?? 0) + stackSize - count;
            }
            // a count that does not fit the chest on record is of one that has grown or shrunk since the last scan
            const variants = variantsOf(slots);
            data.stock[chest.id] = { items, room, free: size - slots.length, size, at: this.now(),
                // neither a chest nor half of one is smaller than a single
                stale: size >= SLOTS && size !== SLOTS * chest.positions.length,
                ...(Object.keys(variants).length > 0 && { variants }) };
            remember(catalog, chest, data.stock[chest.id]);
            return { id: chest.id };
        });
    }

    /** Counts items put into a chest. An audit of the open chest is better, since it also knows the room left. */
    deposit(ref, items) {
        return this.move(ref, items, 1);
    }

    /** Counts items taken out of a chest. */
    withdraw(ref, items) {
        return this.move(ref, items, -1);
    }

    // the slots that changed are not known, so the free slots and room stand as audited and are marked stale
    move(ref, items, sign) {
        return this.change((data, catalog) => {
            const chest = oneChest(data, catalog, ref);
            const changes = checkCounts(items, 'What was moved');
            const stock = data.stock[chest.id];
            // a chest that was never counted stays uncounted: the rest of it is not known
            if (!stock) return { id: chest.id, counted: false };
            for (const [name, count] of Object.entries(changes)) {
                const left = Math.max(0, (stock.items[name] ?? 0) + sign * count);
                if (left > 0) stock.items[name] = left;
                else delete stock.items[name];
            }
            stock.stale = true;
            return { id: chest.id, counted: true };
        });
    }

    /** The counts the owner wants in stock, as a copy: item or category to count. */
    targets() {
        return { ...this.data?.targets };
    }

    /** Sets a target; 0 removes it. */
    setTarget(name, count) {
        return this.change((data, catalog) => {
            const want = catalog.resolve(name);
            if (!want) throw new Error(`I don't know an item or category called ${name}.`);
            if (!isCount(count)) throw new Error('A target must be a whole number, or 0 to remove it.');
            if (count === 0) delete data.targets[want.key];
            else if (!(want.key in data.targets) && Object.keys(data.targets).length >= MAX_TARGETS)
                throw new Error(`There are ${MAX_TARGETS} targets already, which is the most.`);
            else data.targets[want.key] = count;
            return { name: want.key, count };
        });
    }

    /** The keep list in force, as a copy: [{ name, count: 'all' or a number per item, items: names or patterns }]. */
    keepRules() {
        return copyKeep(this.data?.keep ?? DEFAULT_KEEP);
    }

    /** Replaces the keep list; null goes back to the default one. */
    setKeep(rules) {
        return this.change(data => {
            data.keep = rules === null ? null : checkKeep(rules);
            return {};
        });
    }

    // The methods below that take options pass `zones`, [{ name, box, dimension }], to name the rooms they hold.
    // Give the same ones every time, or section names will not match from one call to the next.
    sectionsIn(options) {
        return sectionsOf(this.data.chests, { zones: options?.zones });
    }

    // an answer in words: the text, or why there is none
    say(run) {
        const result = this.ask(view => ({ text: run(view) }));
        return result.ok ? result.text : result.error;
    }

    routed(view, plan, options) {
        return { ...plan, route: routeOf(view.chests, this.sectionsIn(options), plan.visits, options?.from) };
    }

    /** See plans.js; `route` is the same visits by section, in walking order. */
    storePlan(inventory, options) {
        return this.ask(view => this.routed(view, storePlan(view, checkCounts(inventory, 'An inventory'), options),
            options));
    }

    /** See plans.js; `route` as for storePlan. */
    fetchPlan(wants, options) {
        return this.ask(view => this.routed(view, fetchPlan(view, wants, options), options));
    }

    /** See patterns.js; `text` says the same in words. With `section`, only the chests of that name. */
    suggestLabels(options) {
        return this.ask(view => {
            let sections = this.sectionsIn(options);
            let scope = view;
            if (options?.section) {
                sections = namedSections(sections, options.section);
                const ids = new Set(sections.flatMap(section => section.chests));
                scope = { ...view, chests: view.chests.filter(chest => ids.has(chest.id)) };
            }
            const suggestions = suggestLabels(scope, { ...options, sections });
            return { suggestions, text: suggestText(scope, suggestions, { now: this.now(), limit: options?.limit }) };
        });
    }

    /** See room.js: { sections }. */
    sections(options) {
        return this.ask(() => ({ sections: this.sectionsIn(options) }));
    }

    /** How the label of one chest is said: { said }, quoted if it is a sign that names nothing. */
    saidLabel(ref) {
        return this.ask(view => ({ said: saidLabel(view, oneChest(this.data, view.catalog, ref)) }));
    }

    /** What the label of one chest means: { id, item, category, theme?, basis, frame?, unclear? }. */
    meaning(ref) {
        return this.ask(view => {
            const chest = oneChest(this.data, view.catalog, ref);
            return { id: chest.id, ...view.meaning(chest) };
        });
    }

    /** The whole room in words: { zones, limit }. */
    overview(options) {
        return this.say(view => overviewText(view, this.sectionsIn(options), { ...options, now: this.now() }));
    }

    /** The chests of the sections of a name, in order: { zones, limit, after }. */
    sectionReport(name, options) {
        return this.say(view => sectionText(view, this.sectionsIn(options), name, { ...options, now: this.now() }));
    }

    /** Where an item or category is: { zones, limit }. */
    whereIs(word, options) {
        return this.say(view => whereIsText(view, this.sectionsIn(options), word, { ...options, now: this.now() }));
    }

    /** See moves.js. */
    auditPlan(options) {
        return this.ask(view => auditPlan(view, this.sectionsIn(options), { ...options, now: this.now() }));
    }

    /** See moves.js. */
    tidyPlan(options) {
        return this.ask(view => tidyPlan(view, this.sectionsIn(options), options));
    }

    /** See moves.js. */
    movePlan(moves, options) {
        return this.ask(view => movePlan(view, this.sectionsIn(options), moves, options));
    }

    /** The stock report: { byCategory, filter, limit }. */
    report(options) {
        const result = this.ask(view =>
            ({ text: reportText(view, { ...options, now: this.now(), targets: this.data.targets }) }));
        return result.ok ? result.text : result.error;
    }

    /** What is in the chest of an id, at a position, or in all chests of a label: { dimension, limit }. */
    chestReport(ref, { dimension, limit } = {}) {
        const result = this.ask(view => {
            const found = chestsMatching(this.data, view.catalog, ref, dimension);
            return { text: found.length === 0 ? `There is no chest ${describe(ref)} in the storage registry.`
                : chestText(view, found, { now: this.now(), limit }) };
        });
        return result.ok ? result.text : result.error;
    }
}
