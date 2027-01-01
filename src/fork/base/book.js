// The base book: named places, zones, standing rules and sources, exactly as they were given, one JSON file per world. It
// never passes through the model's memory summary. The file may be edited by hand, so it is read again before every
// change, and one that can't be understood is never written over.
// No method throws: those that change the book answer { ok: true, ... } or { ok: false, error }.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import agent_settings from '../../agent/settings.js';
import { WORLD_NAME } from '../memory/service.js';
import { TREES, treeSpecies } from './zones.js';

export const ZONE_KINDS = ['protected', 'farm', 'lumber', 'mine', 'build', 'storage'];

const VERSION = 1;
// so that a confused model can't fill the prompt or the disk
const MAX_PLACES = 200;
const MAX_ZONES = 100;
const MAX_RULES = 20;
const MAX_SOURCES = 50;
const RESOURCE_CHARS = 40;
const KNOWN_SHOWN = 30;
const NAME_CHARS = 32;
const RULE_CHARS = 200;
const MAX_SPAN = 512; // blocks of a zone along x and z
const MAX_HEIGHT = 384; // and along y: the height of the overworld
const FARTHEST = 30_000_000;
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const MORE = 'There is more in the base book: use baseInfo.';
// a book that is there but can't be read may hold zones nobody can see, so until it is repaired everything is kept
const EVERYTHING = Object.freeze({
    name: 'everything, until the base book is repaired', kind: 'protected', dimension: null,
    box: Object.freeze([Object.freeze([-FARTHEST, -4096, -FARTHEST]), Object.freeze([FARTHEST, 4096, FARTHEST])]),
});
const frozen = (zone) => Object.freeze({ ...zone, box: Object.freeze(zone.box.map(corner => Object.freeze(corner))) });

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const emptyBook = () => ({ places: new Map(), zones: [], rules: [], sources: [], extra: {} });
const same = (a, b) => a.toLowerCase() === String(b).trim().toLowerCase();
const placeNamed = (places, name) => [...places.keys()].find(key => same(key, name));

function checkText(value, what, most) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (!text) throw new Error(`${what} can't be empty.`);
    if (CONTROL.test(text)) throw new Error(`${what} can't hold line breaks or other control characters.`);
    if ([...text].length > most) throw new Error(`${what} can be at most ${most} characters.`);
    return text;
}

const checkName = (name) => checkText(name, 'A name', NAME_CHARS);

function checkDimension(value) {
    const dimension = typeof value === 'string' ? value.replace(/^minecraft:/, '') : '';
    if (!/^[a-z0-9_./-]{1,64}$/.test(dimension)) throw new Error('A dimension must be a name like overworld.');
    return dimension;
}

function checkCoordinates(numbers) {
    if (!numbers.every(n => Number.isInteger(n) && Math.abs(n) <= FARTHEST))
        throw new Error('Coordinates must be whole numbers inside the world.');
}

// keys this version does not know are kept, in places and zones as at the top
function checkPlace(place) {
    if (!isObject(place)) throw new Error('A place must be an object.');
    checkCoordinates([place.x, place.y, place.z]);
    return { ...place, dimension: checkDimension(place.dimension) };
}

function checkZone(zone) {
    if (!isObject(zone)) throw new Error('A zone must be an object.');
    const name = checkName(zone.name);
    if (!ZONE_KINDS.includes(zone.kind))
        throw new Error(`The kind of a zone must be ${ZONE_KINDS.slice(0, -1).join(', ')} or ${ZONE_KINDS.at(-1)}, not ${JSON.stringify(zone.kind)}.`);
    const { box } = zone;
    if (!Array.isArray(box) || box.length !== 2 || !box.every(corner => Array.isArray(corner) && corner.length === 3))
        throw new Error('The box of a zone must be two corners, each [x, y, z].');
    checkCoordinates(box.flat());
    const low = box[0].map((n, i) => Math.min(n, box[1][i]));
    const high = box[0].map((n, i) => Math.max(n, box[1][i]));
    const [wide, tall, deep] = low.map((n, i) => high[i] - n + 1);
    if (wide > MAX_SPAN || deep > MAX_SPAN)
        throw new Error(`A zone can be at most ${MAX_SPAN} blocks along x and z, and this one is ${wide} by ${deep}.`);
    if (tall > MAX_HEIGHT) throw new Error(`A zone can be at most ${MAX_HEIGHT} blocks high, and this one is ${tall}.`);
    const checked = { ...zone, name, dimension: checkDimension(zone.dimension), box: [low, high] };
    if (zone.crop !== undefined) {
        if (zone.kind !== 'farm') throw new Error('Only a farm zone can have a crop.');
        checked.crop = checkText(zone.crop, 'A crop', NAME_CHARS);
    }
    if (zone.tree !== undefined) {
        if (zone.kind !== 'lumber') throw new Error('Only a lumber zone can have a tree.');
        checked.tree = checkText(zone.tree, 'A tree', NAME_CHARS);
    }
    return checked;
}

// one plain word or item name, so that 'Iron Ore' and iron_ore are the same resource
function checkResource(value) {
    const text = typeof value === 'string' ? value.trim().toLowerCase().replace(/^minecraft:/, '').replace(/ +/g, '_') : '';
    if (!/^[a-z0-9_]+$/.test(text) || text.length > RESOURCE_CHARS)
        throw new Error(`A resource is a plain word or item name, like wood, stone or iron_ore, of at most ${RESOURCE_CHARS} characters.`);
    return text;
}

function checkSource(source) {
    if (!isObject(source)) throw new Error('A source must be an object.');
    return { ...source, resource: checkResource(source.resource), place: checkName(source.place) };
}

// the zone or place of a name, as { name, kind }, or null. A zone of the name goes first: its kind says more
function siteNamed({ places, zones }, name) {
    const zone = zones.find(other => same(other.name, name));
    if (zone) return { name: zone.name, kind: zone.kind };
    const place = placeNamed(places, name);
    return place === undefined ? null : { name: place, kind: 'place' };
}

// drops the sources of a name that is now neither a place nor a zone, and answers what they were sources of
function dropSources(book, name) {
    if (siteNamed(book, name)) return [];
    const gone = book.sources.filter(source => same(source.place, name));
    book.sources = book.sources.filter(source => !gone.includes(source));
    return gone.map(source => source.resource);
}

// the book a file's text holds, or a throw if it is not one
function parseBook(json) {
    const data = JSON.parse(json);
    if (!isObject(data)) throw new Error('It does not hold a JSON object.');
    if (data.version !== VERSION)
        throw new Error(`Its version is ${JSON.stringify(data.version)}, and only ${VERSION} is known.`);
    const { places = {}, zones = [], rules = [], sources = [], ...extra } = data;
    delete extra.version;
    if (!isObject(places) || !Array.isArray(zones) || !Array.isArray(rules) || !Array.isArray(sources))
        throw new Error('"places" must be an object, and "zones", "rules" and "sources" lists.');
    if (Object.keys(places).length > MAX_PLACES || zones.length > MAX_ZONES || rules.length > MAX_RULES)
        throw new Error(`It holds more than ${MAX_PLACES} places, ${MAX_ZONES} zones or ${MAX_RULES} rules.`);
    if (sources.length > MAX_SOURCES) throw new Error(`It holds more than ${MAX_SOURCES} sources.`);

    const book = { ...emptyBook(), extra };
    for (const [name, place] of Object.entries(places)) {
        const checked = checkName(name);
        if (placeNamed(book.places, checked) !== undefined) throw new Error(`Two places are called ${checked}.`);
        book.places.set(checked, checkPlace(place));
    }
    for (const zone of zones) {
        const checked = checkZone(zone);
        if (book.zones.some(other => same(other.name, checked.name)))
            throw new Error(`Two zones are called ${checked.name}.`);
        book.zones.push(checked);
    }
    book.rules = rules.map(rule => checkText(rule, 'A rule', RULE_CHARS));
    book.sources = sources.map((source, i) => {
        try {
            return checkSource(source);
        } catch (err) {
            // the whole book is closed over it, so say which to mend
            throw new Error(`Source ${i + 1} of "sources" is wrong: ${err.message}`);
        }
    });
    return book;
}

// a file that is not there is an empty book
function readBook(file) {
    let json;
    try {
        json = readFileSync(file, 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT') return emptyBook();
        throw err;
    }
    return parseBook(json);
}

const unusable = (file, err) =>
    `${file} can't be used and is left as it is until it is repaired (${err.message.replace(/\.$/, '')})`;

// written beside the file and moved over it, so that a crash during a save leaves the old one whole
function writeBook(file, { places, zones, rules, sources, extra }) {
    const data = { version: VERSION, places: Object.fromEntries(places), zones, rules,
        ...(sources.length > 0 && { sources }), ...extra };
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

export class BaseBook {
    /**
     * Opens the book of the world the bot is in. Always returns an object: if the book can't be used it is
     * disabled, and `reason` says why.
     * @param agent its name says whose book
     * @param options all for tests: settings, the folder of the file, and log
     */
    static open(agent, { settings = agent_settings, dir = path.join('./bots', agent.name, 'base'), log = console } = {}) {
        const world = settings.world;
        if (typeof world !== 'string' || !WORLD_NAME.test(world)) {
            log.warn('The base book is off: set "world" in settings.js or SETTINGS_JSON to a name for this world.');
            return new BaseBook(null, null, 'the world setting is missing or invalid');
        }
        const file = path.join(dir, `${world}.json`);
        try {
            return new BaseBook(file, readBook(file), null);
        } catch (err) {
            const reason = unusable(file, err);
            log.warn(`The base book is off: ${reason}.`);
            return new BaseBook(file, null, reason);
        }
    }

    constructor(file, data, reason) {
        this.file = file;
        this.data = data;
        this.reason = reason;
    }

    get enabled() {
        return this.data !== null;
    }

    /**
     * The zones, as copies: { name, kind, dimension, box: [low, high] }, with the crop of a farm or the tree of a
     * lumber zone if one was given.
     */
    zones() {
        return (this.data?.zones ?? []).map(({ name, kind, crop, tree, dimension, box }) =>
            ({ name, kind, ...(crop !== undefined && { crop }), ...(tree !== undefined && { tree }), dimension,
                box: box.map(corner => [...corner]) }));
    }

    /**
     * Every source recorded, best first, as copies: { resource, place, kind }, kind being the zone's or 'place', and
     * null for one whose place is no longer in the book (the file was edited).
     */
    recordedSources() {
        return (this.data?.sources ?? []).map(({ resource, place }) => {
            const site = siteNamed(this.data, place);
            return { resource, place: site?.name ?? place, kind: site?.kind ?? null };
        });
    }

    /** Where resources come from: those recorded whose place is still in the book. */
    sources() {
        return this.recordedSources().filter(source => source.kind !== null);
    }

    /** The sources as the materials planner takes them (context.sources). */
    plannerSources() {
        return this.sources().map(({ resource, place, kind }) => ({ resource, where: place, kind }));
    }

    /**
     * The zones for the block guard, which asks at every block of a path search: one frozen list, made again only
     * when the book changes. A book whose file can't be read protects everything, since its zones are unknown.
     */
    guardZones() {
        if (!this.data) return this.file ? [EVERYTHING] : [];
        return this.guard_zones ??= Object.freeze(this.zones().map(frozen));
    }

    /** The places, as a copy: name to { dimension, x, y, z }. */
    places() {
        return Object.fromEntries([...this.data?.places ?? []]
            .map(([name, { dimension, x, y, z }]) => [name, { dimension, x, y, z }]));
    }

    /** The standing rules, as a copy. Rule 1 is the first. */
    rules() {
        return [...this.data?.rules ?? []];
    }

    /** The place of a name, in any case of letters, as { name, dimension, x, y, z }, or null. */
    findPlace(name) {
        const places = this.places();
        const found = Object.keys(places).find(key => same(key, name));
        return found === undefined ? null : { name: found, ...places[found] };
    }

    // changes a fresh reading of the file, so that an edit by hand is kept, and takes it on only once it is saved
    change(run) {
        if (!this.data) return { ok: false, error: this.reason };
        let data, result;
        try {
            data = readBook(this.file);
        } catch (err) {
            return { ok: false, error: `${unusable(this.file, err)}.` };
        }
        try {
            result = run(data);
        } catch (err) {
            return { ok: false, error: err.message };
        }
        try {
            writeBook(this.file, data);
        } catch (err) {
            console.warn('Could not save the base book:', err);
            return { ok: false, error: `The base book could not be saved (${err.message}).` };
        }
        this.data = data;
        this.guard_zones = null;
        return { ok: true, ...result };
    }

    /** Saves a place, replacing one of the same name. */
    setPlace(name, { dimension, x, y, z }) {
        return this.change(book => {
            const checked = checkName(name);
            const old = placeNamed(book.places, checked);
            if (old === undefined && book.places.size >= MAX_PLACES)
                throw new Error(`There are ${MAX_PLACES} places already, which is the most. Forget one first.`);
            const place = checkPlace({ dimension, x, y, z });
            book.places.delete(old);
            book.places.set(checked, place);
            return { name: checked, place, replaced: old !== undefined };
        });
    }

    removePlace(name) {
        return this.change(book => {
            const old = placeNamed(book.places, name);
            if (old === undefined) throw new Error(`There is no place called ${name}.`);
            const place = book.places.get(old);
            book.places.delete(old);
            return { name: old, place, sources: dropSources(book, old) };
        });
    }

    /** Adds a zone. One of the same name is not replaced, so that no protection shrinks by accident. */
    addZone({ name, kind, crop, tree, dimension, box }) {
        return this.change(book => {
            const zone = checkZone({ name, kind, ...(crop && { crop }), ...(tree && { tree: treeSpecies(tree) ?? tree }),
                dimension, box });
            // not checked when the file is read: a book from a later version must not become unreadable over it
            if (zone.tree !== undefined && !TREES.includes(zone.tree))
                throw new Error(`${zone.tree} is no kind of tree I know. Use one of: ${TREES.join(', ')}.`);
            if (book.zones.some(other => same(other.name, zone.name)))
                throw new Error(`There is already a zone called ${zone.name}. Unmark it first, or use another name.`);
            if (book.zones.length >= MAX_ZONES)
                throw new Error(`There are ${MAX_ZONES} zones already, which is the most. Unmark one first.`);
            book.zones.push(zone);
            return { zone };
        });
    }

    removeZone(name) {
        return this.change(book => {
            const index = book.zones.findIndex(zone => same(zone.name, name));
            if (index < 0) throw new Error(`There is no zone called ${name}.`);
            const [zone] = book.zones.splice(index, 1);
            return { zone, sources: dropSources(book, zone.name) };
        });
    }

    addRule(text) {
        return this.change(book => {
            const rule = checkText(text, 'A rule', RULE_CHARS);
            if (book.rules.length >= MAX_RULES)
                throw new Error(`There are ${MAX_RULES} rules already, which is the most. Remove one first.`);
            book.rules.push(rule);
            return { number: book.rules.length, rule };
        });
    }

    removeRule(number) {
        return this.change(book => {
            if (!Number.isInteger(number) || number < 1 || number > book.rules.length)
                throw new Error(`There is no rule ${number}.`);
            return { rule: book.rules.splice(number - 1, 1)[0] };
        });
    }

    /** Records that a resource comes from a place or zone of the book, after those already recorded for it. */
    addSource(resource, place) {
        return this.change(book => {
            const wanted = checkResource(resource);
            const site = siteNamed(book, place);
            if (!site) {
                const known = [...new Set([...book.places.keys(), ...book.zones.map(zone => zone.name)])];
                const more = known.length > KNOWN_SHOWN ? ' and others' : '';
                throw new Error(`There is no place or zone called ${place}. ${known.length > 0
                    ? `Known: ${known.slice(0, KNOWN_SHOWN).join(', ')}${more}.`
                    : 'The base book has none yet: save the place first.'}`);
            }
            if (book.sources.some(source => source.resource === wanted && same(source.place, site.name)))
                throw new Error(`It is already recorded that ${wanted} comes from ${site.name}.`);
            if (book.sources.length >= MAX_SOURCES)
                throw new Error(`There are ${MAX_SOURCES} sources already, which is the most. Remove one first.`);
            book.sources.push({ resource: wanted, place: site.name });
            return { resource: wanted, place: site.name, kind: site.kind };
        });
    }

    removeSource(resource, place) {
        return this.change(book => {
            const wanted = checkResource(resource);
            const index = book.sources.findIndex(source => source.resource === wanted && same(source.place, place));
            if (index < 0) throw new Error(`No source of ${wanted} at ${place} is recorded.`);
            const [source] = book.sources.splice(index, 1);
            return { resource: source.resource, place: source.place };
        });
    }

    /**
     * What the prompt says of the book, '' when there is nothing to say. Places, zones and sources are left out to
     * keep within the limit, rules never are.
     */
    digest(limit = 600) {
        // said in every prompt, so that the model can explain the refusals and tell the owner
        if (!this.data && this.file)
            return `YOUR BASE BOOK CAN'T BE READ: ${this.reason}. Until it is repaired you may not dig or place any block. Tell your employer.`;
        const places = Object.entries(this.places()).map(([name, { dimension, x, y, z }]) =>
            `${name} (${x}, ${y}, ${z}${dimension === 'overworld' ? '' : ` in ${dimension}`})`);
        const zones = this.zones().map(({ name, kind, crop, tree }) =>
            `${name} (${kind}${crop ?? tree ? `: ${crop ?? tree}` : ''})`);
        // neighbours from one spot are said together. Only neighbours, so that the order of preference stays
        const runs = [];
        for (const { resource, place, kind } of this.sources()) {
            if (runs.at(-1)?.place === place) runs.at(-1).resources.push(resource);
            else runs.push({ place, kind, resources: [resource] });
        }
        const sources = runs.map(({ resources, place, kind }) =>
            `${resources.join(', ')} from ${place}${kind === 'place' ? '' : ` (${kind})`}`);
        const rules = this.rules().map((rule, i) => `${i + 1}. ${rule}`);
        if (places.length + zones.length + sources.length + rules.length === 0) return '';

        const all = [places, zones, sources];
        const shown = [[], [], []];
        const write = () => [
            'YOUR BASE BOOK (exact)',
            shown[0].length > 0 && `Places: ${shown[0].join('; ')}`,
            shown[1].length > 0 && `Zones: ${shown[1].join('; ')}`,
            shown[2].length > 0 && `Sources: ${shown[2].join('; ')}.`,
            rules.length > 0 && `Standing rules:\n${rules.join('\n')}`,
            shown.flat().length < all.flat().length && MORE,
        ].filter(Boolean).join('\n');
        // a place, a zone and a source by turns, so that many of one do not hide all of the others
        const turns = [];
        for (let i = 0; i < Math.max(...all.map(list => list.length)); i++)
            for (const kind of [0, 1, 2]) if (i < all[kind].length) turns.push([kind, all[kind][i]]);
        for (const [kind, entry] of turns) shown[kind].push(entry);
        if (write().length <= limit) return write();

        shown.forEach(list => { list.length = 0; });
        // a source is not shown without the ones preferred to it
        let cut = false;
        for (const [kind, entry] of turns) {
            if (kind === 2 && cut) continue;
            shown[kind].push(entry);
            if (write().length <= limit) continue;
            shown[kind].pop();
            cut ||= kind === 2;
        }
        return write();
    }
}
