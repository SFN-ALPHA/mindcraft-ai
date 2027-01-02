// Changing a template and designing a new one: a box, a layer, one block kind for another, the size, a turn, and a
// check for mistakes. Pure: no world and no bot. Each edit leaves its argument alone and returns { template, ... }
// with counts of what changed, or { error } with a sentence. The registry is minecraft-data's or the bot's.
// Positions are the template's own, from 0 at its lowest west north corner, x east, y up, z south.

import { cannotPlace, FALLS, NEEDS_FLOOR } from '../build/placement.js';
import { rotateTemplate } from './rotate.js';
import { decodeBlocks, FORMAT, formatEntry, materialsFor, MAX_VOLUME, parseEntry, sourceOf, VOID } from './template.js';

/** In a written layer, the symbol for a cell that stays as it is. Not one that describeTemplate uses. */
export const KEEP = '~';
// more kinds than this that can not be placed are only counted
const MAX_KINDS = 8;
const AIR = /^(air|cave_air|void_air)$/;
const STEP = { north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0], up: [0, 1, 0], down: [0, -1, 0] };
const OPPOSITE = { north: 'south', south: 'north', west: 'east', east: 'west' };

export const isImported = (template) => sourceOf(template) === 'imported';

const cellsOf = (template) => decodeBlocks(template).map(index => template.palette[index]);
const indexOf = (size, x, y, z) => (y * size.z + z) * size.x + x;
const add = (tally, key) => tally[key] = (tally[key] ?? 0) + 1;

// the template made of one entry per cell. Of the learned facts only the front still holds after a change of blocks
// or of size: the others are positions and lists of what stood there
function rebuild(template, cells, registry, { size = template.size, captured = template.captured } = {}, moved = [0, 0, 0]) {
    const palette = [];
    const indexes = new Map();
    const blocks = [];
    for (const entry of cells) {
        if (!indexes.has(entry)) indexes.set(entry, palette.push(entry) - 1);
        const index = indexes.get(entry);
        const run = blocks[blocks.length - 1];
        if (run && run[1] === index) run[0]++;
        else blocks.push([1, index]);
    }
    const signs = (template.signs ?? [])
        .map(sign => ({ ...sign, x: sign.x + moved[0], y: sign.y + moved[1], z: sign.z + moved[2] }))
        .filter(({ x, y, z }) => x >= 0 && x < size.x && y >= 0 && y < size.y && z >= 0 && z < size.z &&
            parseEntry(cells[indexOf(size, x, y, z)]).name.endsWith('_sign'));
    const next = structuredClone({ ...template, size, captured });
    Object.assign(next, { palette, blocks });
    delete next.signs;
    delete next.learned;
    if (signs.length > 0) next.signs = signs;
    if (template.learned?.front) next.learned = { front: template.learned.front };
    next.materials = materialsFor(next, name => registry.itemsByName[name] !== undefined).items;
    return next;
}

// the values a property of a block may have, as text
const valuesOf = (state) => state.values?.map(String) ??
    (state.type === 'bool' ? ['true', 'false'] : Array.from({ length: state.num_values }, (_, i) => String(i)));

// the properties of a block as it is placed without saying anything: the state id counts through the properties,
// the last one fastest
function defaultsOf(block) {
    const states = block.states ?? [];
    let offset = block.defaultState - block.minStateId;
    const defaults = {};
    for (let i = states.length - 1; i >= 0; i--) {
        defaults[states[i].name] = valuesOf(states[i])[offset % states[i].num_values];
        offset = Math.floor(offset / states[i].num_values);
    }
    return defaults;
}

// what is wrong with a block name and its properties, or null
function wrongWith(name, properties, registry) {
    const block = registry.blocksByName[name];
    if (!block) {
        const near = [`${name}s`, name.replace(/s$/, '')].find(other => other !== name && registry.blocksByName[other]);
        return `There is no block called ${name}.${near ? ` Did you mean ${near}?` : ''}`;
    }
    const states = block.states ?? [];
    for (const [key, value] of Object.entries(properties)) {
        const state = states.find(s => s.name === key);
        if (!state)
            return `${name} has no property ${key}. ${states.length > 0 ? `It has ${states.map(s => s.name).join(', ')}.` : 'It has none.'}`;
        if (!valuesOf(state).includes(String(value)))
            return `${key} of ${name} can not be ${value}. It can be ${valuesOf(state).join(', ')}.`;
    }
    return null;
}

/**
 * A block as it is written, like oak_stairs[facing=north], as { entry, name, properties, given }: entry holds every
 * property, the ones left out at their defaults, and given only the ones that were written.
 */
export function readEntry(text, registry) {
    const written = String(text).replace(/\s+/g, '').replace(/^minecraft:/, '').replace(/\[\]$/, '').toLowerCase();
    const parsed = parseEntry(written);
    if (!parsed)
        return { error: `${JSON.stringify(text)} is not a block. Write a block name, or one with properties like oak_stairs[facing=north,half=bottom].` };
    const { name, properties: given } = parsed;
    if (AIR.test(name)) return { entry: 'air', name: 'air', properties: {}, given: {} };
    const wrong = wrongWith(name, given, registry);
    if (wrong) return { error: wrong };
    const properties = { ...defaultsOf(registry.blocksByName[name]), ...given };
    const entry = formatEntry(name, properties);
    return { entry, ...parseEntry(entry), given };
}

/** A template of air of a size, { template } or { error }. It is marked as designed, which has no place. */
export function emptyTemplate({ name, x, y, z, now = new Date() }) {
    if (![x, y, z].every(n => Number.isInteger(n) && n > 0))
        return { error: 'The size must be whole numbers of 1 or more along x, y and z.' };
    if (x * y * z > MAX_VOLUME) return { error: `That is ${x * y * z} blocks, and a template holds ${MAX_VOLUME} at most.` };
    return {
        template: {
            format: FORMAT,
            name,
            size: { x, y, z },
            palette: ['air'],
            blocks: [[x * y * z, 0]],
            materials: {},
            source: 'designed',
            // the format wants these: only the time means anything
            captured: { at: now.toISOString(), origin: { x: 0, y: 0, z: 0 }, dimension: 'overworld' },
            notes: '',
        },
    };
}

/** A copy under another name. A copy of a structure of the game is the bot's own, and can be changed. */
export function copyTemplate(template, name) {
    const copy = { ...structuredClone(template), name };
    if (isImported(copy)) {
        copy.source = 'designed';
        copy.notes = `Copied from ${template.name}, a structure of the game.`;
    }
    return { template: copy };
}

const outside = (size, text) =>
    ({ error: `${text} The template is ${size.x} x ${size.y} x ${size.z}: x runs 0 to ${size.x - 1}, y 0 to ${size.y - 1} and z 0 to ${size.z - 1}.` });

/** Sets the box between two corners [x, y, z] to a block. Hollow sets its faces alone and leaves the inside. */
export function setBox(template, { from, to, block, hollow = false }, registry) {
    const { size } = template;
    const axes = ['x', 'y', 'z'];
    if (![from, to].every(corner => corner.every((n, i) => Number.isInteger(n) && n >= 0 && n < size[axes[i]])))
        return outside(size, `The box from (${from}) to (${to}) reaches outside it.`);
    const read = readEntry(block, registry);
    if (read.error) return read;
    const low = from.map((n, i) => Math.min(n, to[i]));
    const high = from.map((n, i) => Math.max(n, to[i]));

    const cells = cellsOf(template);
    const was = {};
    let changed = 0, same = 0;
    for (let y = low[1]; y <= high[1]; y++) {
        for (let z = low[2]; z <= high[2]; z++) {
            for (let x = low[0]; x <= high[0]; x++) {
                if (hollow && ![x, y, z].some((n, i) => n === low[i] || n === high[i])) continue;
                const at = indexOf(size, x, y, z);
                if (cells[at] === read.entry) {
                    same++;
                    continue;
                }
                add(was, parseEntry(cells[at]).name);
                cells[at] = read.entry;
                changed++;
            }
        }
    }
    return { template: rebuild(template, cells, registry), entry: read.entry, changed, same, was };
}

// the entries of a legend are parted by spaces, commas or semicolons, but not inside the brackets of a block
function legendParts(text) {
    const parts = [''];
    let depth = 0;
    for (const char of text.replace(/\s*=\s*/g, '=').replace(/\s+\[/g, '[')) {
        if (char === '[') depth++;
        if (char === ']') depth--;
        if (depth === 0 && /[\s,;]/.test(char)) parts.push('');
        else parts[parts.length - 1] += char;
    }
    return parts.filter(part => part !== '');
}

// the blocks of a legend by symbol, in the form describeTemplate prints it or with commas
function readLegend(text, registry) {
    // describeTemplate's own words for the two symbols that need no entry here
    const legend = String(text).replace(/^\s*map legend:/i, '').replace(/_=whatever is there/g, '');
    const symbols = new Map([['.', readEntry('air', registry)], ['_', { entry: VOID, name: VOID, given: {} }]]);
    const named = new Set();
    for (const part of legendParts(legend)) {
        const match = part.match(/^([^\s,;/=[\]])=(.+)$/);
        if (!match) return { error: `I can not read ${JSON.stringify(part)} in the legend. Write it like A=oak_planks B=oak_stairs[facing=north].` };
        const [, symbol, block] = match;
        if (symbol === KEEP) return { error: `${KEEP} always means leave the cell as it is, so the legend can not give it a block.` };
        const read = block.trim() === VOID ? symbols.get('_') : readEntry(block, registry);
        if (read.error) return read;
        if ((symbol === '.' && read.entry !== 'air') || (symbol === '_' && read.entry !== VOID))
            return { error: '. always means air and _ whatever is there. Use another symbol for a block.' };
        if (named.has(symbol) && symbols.get(symbol).entry !== read.entry)
            return { error: `The legend gives ${symbol} two blocks.` };
        named.add(symbol);
        symbols.set(symbol, read);
    }
    return { symbols, named };
}

// whether a cell already holds what was written: the same block with every property that was written
function holds(entry, wanted) {
    const found = parseEntry(entry);
    return found.name === wanted.name &&
        Object.entries(wanted.given).every(([key, value]) => String(found.properties[key]) === String(value));
}

/**
 * Writes layer y from rows of symbols, north to south, a row running west to east, as describeTemplate prints one;
 * with up_to, every layer up to it the same. Rows are parted by new lines or "/". A cell that already holds the
 * block of its symbol is not touched, so that what the legend does not say, like a hinge, is kept.
 */
export function writeLayer(template, { y, rows, legend, up_to = y }, registry) {
    const { size } = template;
    if (![y, up_to].every(n => Number.isInteger(n) && n >= 0 && n < size.y))
        return outside(size, `There is no layer ${y >= 0 && y < size.y ? up_to : y}.`);
    if (up_to < y) return { error: `up_to is ${up_to}, below layer ${y}. Give a layer from ${y} up, or -1 for one layer.` };
    const lines = String(rows).split(/[\n/]/).map(line => line.trim()).filter(line => line !== '');
    const shape = `a layer is ${size.z} rows (z=0 to ${size.z - 1}, north to south) of ${size.x} symbols (x=0 to ${size.x - 1}, west to east), rows parted by "/"`;
    if (lines.length !== size.z) return { error: `There are ${lines.length} rows, but ${shape}.` };
    const short = lines.findIndex(line => [...line].length !== size.x);
    if (short >= 0) return { error: `Row z=${short} is "${lines[short]}", ${[...lines[short]].length} symbols, but ${shape}.` };
    const read = readLegend(legend, registry);
    if (read.error) return read;
    const { symbols } = read;
    const unknown = [...new Set(lines.join(''))].filter(symbol => symbol !== KEEP && !symbols.has(symbol));
    if (unknown.length > 0)
        return { error: `The legend has no ${unknown.join(' ')}. Every symbol needs a block there, except . for air, _ for whatever is there and ${KEEP} for leave as it is.` };

    const cells = cellsOf(template);
    const was = {};
    let changed = 0, same = 0;
    for (let level = y; level <= up_to; level++) {
        lines.forEach((line, z) => [...line].forEach((symbol, x) => {
            if (symbol === KEEP) return;
            const wanted = symbols.get(symbol);
            const at = indexOf(size, x, level, z);
            if (holds(cells[at], wanted)) {
                same++;
                return;
            }
            add(was, parseEntry(cells[at]).name);
            cells[at] = wanted.entry;
            changed++;
        }));
    }
    const used = [...read.named].map(symbol => `${symbol}=${symbols.get(symbol).entry}`);
    return { template: rebuild(template, cells, registry), changed, same, was, used };
}

/**
 * Every block of one kind as another, keeping each property the new one also has. Properties written with from
 * narrow what is replaced, and those written with to are set.
 */
export function replaceBlocks(template, { from, to }, registry) {
    const old = readEntry(from, registry);
    if (old.error) return old;
    const next = readEntry(to, registry);
    if (next.error) return next;
    const states = registry.blocksByName[next.name].states ?? [];
    const defaults = defaultsOf(registry.blocksByName[next.name]);

    const turned = (entry) => {
        const { properties } = parseEntry(entry);
        const kept = Object.entries(properties).filter(([key, value]) => {
            const state = states.find(s => s.name === key);
            return state && valuesOf(state).includes(String(value));
        });
        return next.name === VOID ? VOID : formatEntry(next.name, { ...defaults, ...Object.fromEntries(kept), ...next.given });
    };
    let found = 0, changed = 0;
    const cells = cellsOf(template).map(entry => {
        if (!holds(entry, old)) return entry;
        found++;
        const result = turned(entry);
        if (result !== entry) changed++;
        return result;
    });
    if (found === 0) {
        const names = [...new Set(template.palette.map(entry => parseEntry(entry).name))].filter(name => name !== 'air');
        return { error: `Template "${template.name}" has no ${from}. It holds ${names.slice(0, 20).join(', ') || 'nothing but air'}.` };
    }
    return { template: rebuild(template, cells, registry), from: old.name, to: next.name, found, changed };
}

/** Grows (a positive number) or crops (negative) each side. New cells are air. Its place moves with its corner. */
export function resizeTemplate(template, { west = 0, east = 0, north = 0, south = 0, down = 0, up = 0 }, registry) {
    const old = template.size;
    const size = { x: old.x + west + east, y: old.y + down + up, z: old.z + north + south };
    const text = `${size.x} x ${size.y} x ${size.z}`;
    if (!Object.values(size).every(n => Number.isInteger(n) && n > 0))
        return { error: `That would leave ${text}: every side needs at least 1. The template is ${old.x} x ${old.y} x ${old.z}.` };
    const volume = size.x * size.y * size.z;
    if (volume > MAX_VOLUME) return { error: `That would make ${text}, ${volume} blocks, and a template holds ${MAX_VOLUME} at most.` };

    const before = cellsOf(template);
    const cells = new Array(volume).fill('air');
    let kept = 0;
    const lost = {};
    for (let y = 0; y < old.y; y++) {
        for (let z = 0; z < old.z; z++) {
            for (let x = 0; x < old.x; x++) {
                const entry = before[indexOf(old, x, y, z)];
                const [nx, ny, nz] = [x + west, y + down, z + north];
                if (nx >= 0 && nx < size.x && ny >= 0 && ny < size.y && nz >= 0 && nz < size.z) {
                    cells[indexOf(size, nx, ny, nz)] = entry;
                    kept++;
                } else if (entry !== 'air' && entry !== VOID) {
                    add(lost, parseEntry(entry).name);
                }
            }
        }
    }
    const { origin } = template.captured;
    const captured = { ...template.captured, origin: { x: origin.x - west, y: origin.y - down, z: origin.z - north } };
    const next = rebuild(template, cells, registry, { size, captured }, [west, down, north]);
    return { template: next, added: volume - kept, removed: before.length - kept, lost };
}

/** Turned clockwise by quarter turns, seen from above. */
export function turnTemplate(template, quarter_turns) {
    if (!Number.isInteger(quarter_turns)) return { error: 'The quarter turns must be a whole number.' };
    const turns = ((quarter_turns % 4) + 4) % 4;
    return { template: rotateTemplate(template, turns), turns };
}

// the side a block needs something on to stay where it is, or null if it stays by itself
function supportSide(name, { face, facing, hanging, half }) {
    if (FALLS.test(name) || NEEDS_FLOOR.test(name)) return 'down';
    if (name.endsWith('_button') || name === 'lever')
        return face === 'wall' ? OPPOSITE[facing] ?? null : face === 'ceiling' ? 'up' : 'down';
    if (name.endsWith('wall_hanging_sign')) return null;
    if (name.endsWith('_hanging_sign')) return 'up';
    if (/(^|_)wall_(torch|sign|banner)$/.test(name) || name === 'ladder') return OPPOSITE[facing] ?? null;
    if (name.endsWith('lantern') && name !== 'sea_lantern' && name !== 'jack_o_lantern') return hanging === true ? 'up' : 'down';
    if (/(torch|_sign|_banner|rail|_sapling)$|^(redstone_wire|repeater|comparator)$/.test(name)) return 'down';
    // the lower half of a door or a tall plant
    return half === 'lower' ? 'down' : null;
}

/**
 * What is wrong in a template, as [{ x, y, z, text }]: blocks that are not real, two block things with a half
 * missing or halves that disagree, and blocks with nothing to stand on or hang from.
 */
export function templateProblems(template, registry) {
    const { size } = template;
    const parsed = template.palette.map(parseEntry);
    const wrong = parsed.map(({ name, properties }) => AIR.test(name) ? null : wrongWith(name, properties, registry));
    const indexes = decodeBlocks(template);
    // what lies on a side of a cell, null outside the template
    const beside = (x, y, z, side) => {
        const [dx, dy, dz] = STEP[side];
        const [nx, ny, nz] = [x + dx, y + dy, z + dz];
        if (nx < 0 || nx >= size.x || ny < 0 || ny >= size.y || nz < 0 || nz >= size.z) return null;
        return parsed[indexes[indexOf(size, nx, ny, nz)]];
    };

    // the other block of a two block thing: where it is, what it must say, and what the two must agree on
    const partner = ({ half, part, facing }) => {
        if (half === 'lower') return { side: 'up', key: 'half', value: 'upper', what: 'upper half', same: ['facing', 'hinge'] };
        if (half === 'upper') return { side: 'down', key: 'half', value: 'lower', what: 'lower half', same: [] };
        if (part === 'foot' && STEP[facing]) return { side: facing, key: 'part', value: 'head', what: 'head', same: ['facing'] };
        if (part === 'head' && OPPOSITE[facing]) return { side: OPPOSITE[facing], key: 'part', value: 'foot', what: 'foot', same: [] };
        return null;
    };

    const problems = [];
    indexes.forEach((index, i) => {
        const { name, properties } = parsed[index];
        if (AIR.test(name) || name === VOID) return;
        const x = i % size.x, y = Math.floor(i / (size.x * size.z)), z = Math.floor(i / size.x) % size.z;
        const report = (text) => problems.push({ x, y, z, text });
        if (wrong[index]) return report(wrong[index]);

        const other = name === 'pitcher_crop' ? null : partner(properties);
        if (other) {
            const found = beside(x, y, z, other.side);
            const where = other.side === 'up' ? 'above it' : other.side === 'down' ? 'below it' : `to its ${other.side}`;
            if (found?.name !== VOID) {
                if (found?.name !== name || found.properties[other.key] !== other.value)
                    report(`the ${other.what} of this ${name} is missing ${where}.`);
                else {
                    const differs = other.same.filter(key => found.properties[key] !== properties[key]);
                    if (differs.length > 0) report(`the two halves of this ${name} differ in ${differs.join(' and ')}.`);
                }
            }
        }

        const side = supportSide(name, properties);
        if (!side) return;
        const support = beside(x, y, z, side);
        // under the lowest layer is the ground
        if (!support && side === 'down' && y === 0) return;
        if (support && !AIR.test(support.name) && !['water', 'lava'].includes(support.name)) return;
        const where = side === 'down' ? 'under it' : side === 'up' ? 'above it' : `behind it, to its ${side}`;
        report(`${name} ${FALLS.test(name) ? 'would fall' : 'would not stay'}: there is no block ${where}${support ? '' : ' (that is outside the template)'}.`);
    });
    return problems;
}

/** The problems as text, the first limit of them. */
export function problemsText(problems, limit) {
    if (problems.length === 0) return 'No problems found.';
    const lines = problems.slice(0, limit).map(({ x, y, z, text }) => `\n- (${x}, ${y}, ${z}): ${text}`);
    const more = problems.length - limit;
    return `${problems.length} problem${problems.length === 1 ? '' : 's'}:${lines.join('')}${more > 0 ? `\n... and ${more} more.` : ''}`;
}

/** What the builder can not place, as { block name: how many }. The second half of a door or bed comes with the first. */
export function unplaceable(template, registry) {
    const names = template.palette.map(entry => {
        const block = parseEntry(entry);
        const { name, properties } = block;
        if (AIR.test(name) || name === VOID || properties.half === 'upper' || properties.part === 'head') return null;
        return !wrongWith(name, properties, registry) && cannotPlace(block) ? name : null;
    });
    const tally = {};
    for (const [count, index] of template.blocks) {
        if (names[index]) tally[names[index]] = (tally[names[index]] ?? 0) + count;
    }
    return tally;
}

/** What the check has to say: the problems, and apart from them what would be left out when it is built. */
export function checkText(template, registry, limit) {
    const text = problemsText(templateProblems(template, registry), limit);
    const tally = unplaceable(template, registry);
    const names = Object.keys(tally).sort((a, b) => tally[b] - tally[a]);
    if (names.length === 0) return text;
    const kinds = names.slice(0, MAX_KINDS).map(name => `${tally[name]} ${name}`).join(', ');
    const more = names.length - MAX_KINDS;
    const one = names.length === 1 && tally[names[0]] === 1;
    return `${text}\nThe builder cannot place yet: ${kinds}${more > 0 ? ` and ${more} more kinds` : ''}. ` +
        `${one ? 'It is' : 'They are'} left out when this is built.`;
}
