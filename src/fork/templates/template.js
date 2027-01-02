// A template is what a build looks like block by block, relative to its lowest corner, so that it can be described,
// compared with the world, and later built again. These functions are pure: the world is only read through a
// readBlock(x, y, z) function, which returns { name, properties, sign? } or null for a position that is not loaded.
//
// Blocks are run-length encoded as [count, paletteIndex] pairs, ordered by y (bottom to top), then z (north to
// south), then x (west to east). A palette entry is the block name with all of its properties: name[k=v,...].
// The entry structure_void means "whatever is there": it is not built, not a material and not compared.

export const FORMAT = 1;
export const VOID = 'structure_void';
export const MAX_VOLUME = 100000;
const MAX_MAP_BLOCKS = 2048;
const MAX_DIFFERENCES = 40;

/** Properties that change by themselves or with use, so a comparison skips them. */
export const IGNORED_PROPERTIES = ['powered', 'lit', 'open', 'age', 'moisture', 'level', 'distance', 'persistent',
    'waterlogged', 'occupied', 'triggered', 'extended', 'honey_level', 'power'];

const AIR_NAMES = ['air', 'cave_air', 'void_air'];
// how the notes end of a template saved before source was a field, which is all that tells it has no place
const NO_PLACE_NOTE = 'so it has no place in the world.';
const IMPORT_NOTE = 'Imported from the game\'s own structure files';
const SOURCES = ['designed', 'imported'];
const ENTRY = /^([a-z0-9_]+)(?:\[([a-z0-9_]+=[a-z0-9_]+(?:,[a-z0-9_]+=[a-z0-9_]+)*)\])?$/;

/** The palette entry of a block: its name, then all of its properties in sorted key order. */
export function formatEntry(name, properties = {}) {
    if (AIR_NAMES.includes(name)) return 'air';
    const state = Object.keys(properties).sort().map(key => `${key}=${properties[key]}`).join(',');
    return state ? `${name}[${state}]` : name;
}

/** The { name, properties } of a palette entry, with booleans and numbers typed as getProperties() does, or null. */
export function parseEntry(entry) {
    const match = typeof entry === 'string' ? entry.match(ENTRY) : null;
    if (!match) return null;
    const properties = {};
    for (const pair of match[2] ? match[2].split(',') : []) {
        const [key, value] = pair.split('=');
        properties[key] = value === 'true' ? true : value === 'false' ? false : /^\d+$/.test(value) ? Number(value) : value;
    }
    return { name: match[1], properties };
}

/**
 * Reads the box between two corners {x, y, z} into a template, or returns { error } saying why it can't.
 * With trim, the box is shrunk to the blocks that are not air.
 */
export function captureTemplate(readBlock, corner1, corner2, { name, by, dimension, trim = true, now = new Date(), itemExists } = {}) {
    const axes = ['x', 'y', 'z'];
    if (!axes.every(a => Number.isFinite(corner1?.[a]) && Number.isFinite(corner2?.[a])))
        return { error: 'Both corners need x, y and z coordinates.' };
    const min = {}, max = {};
    for (const a of axes) {
        min[a] = Math.floor(Math.min(corner1[a], corner2[a]));
        max[a] = Math.floor(Math.max(corner1[a], corner2[a]));
    }
    const volume = (max.x - min.x + 1) * (max.y - min.y + 1) * (max.z - min.z + 1);
    if (volume > MAX_VOLUME)
        return { error: `The box is too large to capture (${volume} blocks, the limit is ${MAX_VOLUME}). Choose corners closer together.` };

    const cells = [];
    let unloaded = 0;
    const low = { x: Infinity, y: Infinity, z: Infinity };
    const high = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (let y = min.y; y <= max.y; y++) {
        for (let z = min.z; z <= max.z; z++) {
            for (let x = min.x; x <= max.x; x++) {
                const block = readBlock(x, y, z);
                if (!block) {
                    unloaded++;
                    continue;
                }
                const entry = formatEntry(block.name, block.properties);
                cells.push({ x, y, z, entry, sign: block.sign });
                if (entry === 'air') continue;
                const pos = { x, y, z };
                for (const a of axes) {
                    low[a] = Math.min(low[a], pos[a]);
                    high[a] = Math.max(high[a], pos[a]);
                }
            }
        }
    }
    if (unloaded > 0)
        return { error: `${unloaded} of the ${volume} positions are not loaded, they are too far away to read. Go closer to the build and capture it again.` };
    if (low.x === Infinity)
        return { error: 'There is nothing but air in that box, so there is nothing to capture. Check the corner coordinates.' };

    const [from, to] = trim ? [low, high] : [min, max];
    const palette = [];
    const indexes = new Map();
    const blocks = [];
    const signs = [];
    for (const { x, y, z, entry, sign } of cells) {
        if (x < from.x || x > to.x || y < from.y || y > to.y || z < from.z || z > to.z) continue;
        if (!indexes.has(entry)) indexes.set(entry, palette.push(entry) - 1);
        const index = indexes.get(entry);
        const run = blocks[blocks.length - 1];
        if (run && run[1] === index) run[0]++;
        else blocks.push([1, index]);
        if (sign?.front || sign?.back)
            signs.push({ x: x - from.x, y: y - from.y, z: z - from.z, front: sign.front ?? '', back: sign.back ?? '' });
    }

    const template = {
        format: FORMAT,
        name,
        size: { x: to.x - from.x + 1, y: to.y - from.y + 1, z: to.z - from.z + 1 },
        palette,
        blocks,
        ...(signs.length > 0 && { signs }),
        materials: {},
        captured: {
            at: now.toISOString(),
            origin: { x: from.x, y: from.y, z: from.z },
            dimension: String(dimension ?? 'overworld').replace(/^minecraft:/, ''),
            ...(by && { by }),
        },
        notes: '',
    };
    template.materials = materialsFor(template, itemExists).items;
    return template;
}

/** 'designed' or 'imported' for a template that has no place in the world, null for one that was taken from it. */
export function sourceOf(template) {
    if (template.source) return template.source;
    if (template.notes?.startsWith(IMPORT_NOTE)) return 'imported';
    return template.notes?.endsWith(NO_PLACE_NOTE) ? 'designed' : null;
}

/** A list of what is wrong with a loaded template, empty when it can be used. */
export function validateTemplate(object) {
    const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
    if (!isObject(object)) return ['it is not a template object'];
    const problems = [];
    if (object.format !== FORMAT) problems.push(`the format is ${JSON.stringify(object.format)}, only ${FORMAT} is known`);
    if (typeof object.name !== 'string' || !object.name) problems.push('it has no name');

    const size = object.size;
    let volume = null;
    if (!isObject(size) || !['x', 'y', 'z'].every(a => Number.isInteger(size[a]) && size[a] > 0))
        problems.push('the size must have positive whole numbers x, y and z');
    else if (size.x * size.y * size.z > MAX_VOLUME)
        problems.push(`the size is over ${MAX_VOLUME} blocks`);
    else
        volume = size.x * size.y * size.z;

    const palette = Array.isArray(object.palette) ? object.palette : [];
    if (palette.length === 0) problems.push('the palette is missing or empty');
    for (const entry of palette) {
        if (!parseEntry(entry)) problems.push(`the palette entry ${JSON.stringify(entry)} is not a block`);
    }

    if (!Array.isArray(object.blocks)) {
        problems.push('the blocks are missing');
    } else {
        let total = 0;
        for (const run of object.blocks) {
            if (!Array.isArray(run) || run.length !== 2 || !Number.isInteger(run[0]) || run[0] < 1) {
                problems.push(`the run ${JSON.stringify(run)} is not a [count, palette index] pair`);
                total = null;
                break;
            }
            if (!Number.isInteger(run[1]) || run[1] < 0 || run[1] >= palette.length)
                problems.push(`the run ${JSON.stringify(run)} points outside the palette`);
            total += run[0];
        }
        if (volume !== null && total !== null && total !== volume)
            problems.push(`the runs add up to ${total} blocks, the size holds ${volume}`);
    }

    const captured = object.captured;
    if (!isObject(captured) || typeof captured.at !== 'string' || typeof captured.dimension !== 'string' ||
        !['x', 'y', 'z'].every(a => Number.isInteger(captured.origin?.[a])))
        problems.push('the capture information (at, origin, dimension) is missing or damaged');

    // captured then holds when it was made, and a place that means nothing
    if (object.source !== undefined && !SOURCES.includes(object.source)) problems.push('the source is neither designed nor imported');

    if (object.signs !== undefined) {
        const valid = (sign) => isObject(sign) && typeof sign.front === 'string' && typeof sign.back === 'string' &&
            ['x', 'y', 'z'].every(a => Number.isInteger(sign[a]) && sign[a] >= 0 && sign[a] < size?.[a]);
        if (!Array.isArray(object.signs) || !object.signs.every(valid)) problems.push('the signs are damaged');
    }
    if (object.notes !== undefined && typeof object.notes !== 'string') problems.push('the notes are not text');
    // what was learnt with the owner (readback.js keptFacts), absent from a template captured by corners
    if (object.learned !== undefined && !isObject(object.learned)) problems.push('the learned facts are damaged');
    return problems;
}

/** The palette index of every position of a valid template, in encoding order. */
export function decodeBlocks(template) {
    const indexes = [];
    for (const [count, index] of template.blocks) {
        for (let i = 0; i < count; i++) indexes.push(index);
    }
    return indexes;
}

/** The { name, properties } at a position relative to the lowest corner, or null outside the template. */
export function blockAt(template, x, y, z) {
    const { size } = template;
    if (x < 0 || x >= size.x || y < 0 || y >= size.y || z < 0 || z >= size.z) return null;
    let offset = (y * size.z + z) * size.x + x;
    for (const [count, index] of template.blocks) {
        if (offset < count) return parseEntry(template.palette[index]);
        offset -= count;
    }
    return null;
}

// every position of the template with its palette index, in encoding order
function* positions(template) {
    const { size } = template;
    let i = 0;
    for (const [count, index] of template.blocks) {
        for (let n = 0; n < count; n++, i++)
            yield { x: i % size.x, y: Math.floor(i / (size.x * size.z)), z: Math.floor(i / size.x) % size.z, index };
    }
}

/** Iterates the blocks that are not air or structure_void, as { x, y, z, name, properties } with relative positions. */
export function* nonAirBlocks(template) {
    const parsed = template.palette.map(parseEntry);
    for (const { x, y, z, index } of positions(template)) {
        if (parsed[index].name !== 'air' && parsed[index].name !== VOID) yield { x, y, z, ...parsed[index] };
    }
}

// blocks that are placed with an item of another name, because they hang on a wall
const itemName = (name) => name.replace(/(^|_)wall_(torch|sign|hanging_sign|banner|head|skull|fan)$/, '$1$2');
const NEVER_ITEMS = ['air', 'water', 'lava', 'fire', 'soul_fire'];

/**
 * What it takes to build a template: items as { item: count }, and not_items, also counts, for what can't be
 * carried. Only the source blocks of water and lava are counted. Without itemExists, every other name is an item.
 */
export function materialsFor(template, itemExists) {
    const parsed = template.palette.map(parseEntry);
    const items = {};
    const not_items = {};
    for (const [count, index] of template.blocks) {
        const { name, properties } = parsed[index];
        if (name === VOID) continue;
        // the second block of a door, tall plant or bed comes with the first
        if (properties.half === 'upper' || properties.part === 'head') continue;
        if ((name === 'water' || name === 'lava') && (properties.level ?? 0) !== 0) continue;
        const item = itemName(name);
        if (NEVER_ITEMS.includes(item) || (itemExists && !itemExists(item))) {
            not_items[name] = (not_items[name] || 0) + count;
            continue;
        }
        const each = name.endsWith('_slab') && properties.type === 'double' ? 2 : 1;
        items[item] = (items[item] || 0) + count * each;
    }
    return { items, not_items };
}

const byCount = (tally) => Object.keys(tally).sort((a, b) => tally[b] - tally[a]);
const listCounts = (tally) => byCount(tally).map(key => `${tally[key]} ${key}`).join(', ');

/**
 * A template as text: size, where it was captured, materials, and a map of its layers, numbered from 0 at the
 * bottom, in the form world.scanBlocks uses. Large templates get a map only of the layer asked for.
 */
export function describeTemplate(template, { layer, itemExists } = {}) {
    const symbols = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const { size, captured } = template;
    const chosen = layer !== undefined && layer !== null;
    if (chosen && (!Number.isInteger(layer) || layer < 0 || layer >= size.y))
        return `There is no layer ${layer}: template "${template.name}" has layers 0 to ${size.y - 1}.`;

    // the parts of a block's state that say how it was placed, the same as world.scanBlocks shows
    const shown_properties = ['facing', 'half', 'type', 'axis', 'hanging', 'part', 'face'];
    const cells = template.palette.map(entry => {
        const { name, properties } = parseEntry(entry);
        const state = shown_properties.filter(p => properties[p] !== undefined).map(p => `${p}=${properties[p]}`).join(',');
        return { name, state: state ? `${name}[${state}]` : name };
    });

    let total = 0;
    for (const [count, index] of template.blocks) {
        if (cells[index].name !== 'air' && cells[index].name !== VOID) total += count;
    }
    const { items, not_items } = materialsFor(template, itemExists);
    delete not_items.air;
    const { x, y, z } = captured.origin;
    let res = `Template "${template.name}": ${size.x} x ${size.y} x ${size.z} (x by y by z), ${total} blocks.`;
    const source = sourceOf(template);
    if (source) {
        const how = source === 'designed' ? `Designed ${captured.at}` : `Imported ${captured.at} from the game's own structure files`;
        res += `\n${how}, ${NO_PLACE_NOTE}`;
    } else {
        res += `\nCaptured ${captured.at} at (${x}, ${y}, ${z}) in ${captured.dimension}${captured.by ? ` for ${captured.by}` : ''}.`;
    }
    // a note that only says there is no place has been said
    if (template.notes && !(source && template.notes.endsWith(NO_PLACE_NOTE))) res += `\nNotes: ${template.notes}`;
    res += `\nMaterials: ${listCounts(items) || 'none'}`;
    if (Object.keys(not_items).length > 0) res += `\nAlso in it, but not items: ${listCounts(not_items)}`;
    if (!chosen && size.x * size.y * size.z > MAX_MAP_BLOCKS)
        return res + `\nNo map, the template is larger than ${MAX_MAP_BLOCKS} blocks. Pass layer (0 to ${size.y - 1}) to see one layer.`;

    const indexes = decodeBlocks(template);
    const shown = chosen ? [layer] : [...Array(size.y).keys()];
    const counts = {};
    const state_counts = {};
    for (const level of shown) {
        for (let i = level * size.x * size.z; i < (level + 1) * size.x * size.z; i++) {
            const { name, state } = cells[indexes[i]];
            if (name === 'air' || name === VOID) continue;
            counts[name] = (counts[name] || 0) + 1;
            state_counts[state] = (state_counts[state] || 0) + 1;
        }
    }
    const names = byCount(counts);
    if (names.length > symbols.length) return res + '\nNo map, the template is too varied. Pass layer to see one layer.';

    // one symbol per block state if there are enough symbols, otherwise one per block type
    const use_states = Object.keys(state_counts).length <= symbols.length;
    const keys = use_states ? byCount(state_counts) : names;
    const symbol_of = { air: '.', [VOID]: '_' };
    keys.forEach((key, i) => symbol_of[key] = symbols[i]);
    const has_void = cells.some(cell => cell.name === VOID);
    res += `\nMap legend: .=air ${has_void ? '_=whatever is there ' : ''}` + keys.map(key => `${symbol_of[key]}=${key}`).join(' ');
    res += `\nEach layer is seen from above, layer 0 is the bottom. Columns are x=0 to ${size.x - 1} (west to east), rows are z=0 to ${size.z - 1} (north to south).`;
    let prev_map = null;
    let prev_level = null;
    for (const level of shown) {
        const rows = [];
        for (let row = 0; row < size.z; row++) {
            const start = (level * size.z + row) * size.x;
            rows.push(indexes.slice(start, start + size.x).map(index => symbol_of[use_states ? cells[index].state : cells[index].name]).join(''));
        }
        const map = rows.join('\n');
        if (/^[.\n]*$/.test(map)) res += `\nlayer ${level}: all air`;
        else if (/^[_\n]*$/.test(map)) res += `\nlayer ${level}: whatever is there`;
        else if (map === prev_map) res += `\nlayer ${level}: same as layer ${prev_level}`;
        else {
            res += `\nlayer ${level}:\n${map}`;
            prev_map = map;
            prev_level = level;
        }
    }
    return res;
}

/**
 * Compares a template with the world, its lowest corner at origin. Returns counts of matching, missing, extra,
 * wrong and unloaded positions, tallies by block for each kind, and the first 40 differences in world coordinates.
 */
export function compareTemplate(template, readBlock, origin, { ignore_properties = IGNORED_PROPERTIES } = {}) {
    const expected = template.palette.map(parseEntry);
    const result = {
        matching: 0, missing: 0, extra: 0, wrong: 0, unloaded: 0,
        tallies: { missing: {}, extra: {}, wrong: {} },
        differences: [],
    };
    const comparable = (properties) => Object.fromEntries(
        Object.entries(properties).filter(([key]) => !ignore_properties.includes(key)));
    for (const position of positions(template)) {
        const want = expected[position.index];
        if (want.name === VOID) continue;
        const x = origin.x + position.x, y = origin.y + position.y, z = origin.z + position.z;
        const block = readBlock(x, y, z);
        if (!block) {
            result.unloaded++;
            continue;
        }
        const name = AIR_NAMES.includes(block.name) ? 'air' : block.name;
        let kind = null;
        if (want.name === 'air') {
            if (name !== 'air') kind = 'extra';
        } else if (name === 'air') {
            kind = 'missing';
        } else if (name !== want.name ||
            formatEntry(name, comparable(block.properties ?? {})) !== formatEntry(want.name, comparable(want.properties))) {
            kind = 'wrong';
        }
        if (!kind) {
            result.matching++;
            continue;
        }
        result[kind]++;
        const key = kind === 'extra' ? name : want.name;
        result.tallies[kind][key] = (result.tallies[kind][key] || 0) + 1;
        if (result.differences.length < MAX_DIFFERENCES)
            result.differences.push({ x, y, z, expected: template.palette[position.index], found: formatEntry(name, block.properties), kind });
    }
    return result;
}

// what differs between an expected and a found entry: the blocks, or the properties of the same block
function describeDifference({ kind, expected, found }) {
    const want = parseEntry(expected);
    const have = parseEntry(found);
    if (kind === 'missing') return want.name;
    if (kind === 'extra') return have.name;
    if (want.name !== have.name) return `expected ${want.name}, found ${have.name}`;
    const differing = Object.keys({ ...want.properties, ...have.properties })
        .filter(key => !IGNORED_PROPERTIES.includes(key) && want.properties[key] !== have.properties[key]);
    const state = (properties) => differing.map(key => `${key}=${properties[key] ?? 'none'}`).join(',');
    return `${want.name} expected with ${state(want.properties)}, found with ${state(have.properties)}`;
}

/** The result of compareTemplate as short text: totals by kind and block, then the positions. */
export function describeComparison(result) {
    const total = result.missing + result.extra + result.wrong;
    let res;
    if (total > 0) res = `Found ${total} differences from the template.`;
    else if (result.unloaded > 0) res = `No differences in the ${result.matching} positions that could be read.`;
    else res = `The world matches the template at all ${result.matching} positions.`;
    for (const kind of ['missing', 'wrong', 'extra']) {
        if (result[kind] > 0) res += `\n${kind}: ${listCounts(result.tallies[kind])}`;
    }
    for (const difference of result.differences)
        res += `\n- ${difference.kind} at (${difference.x}, ${difference.y}, ${difference.z}): ${describeDifference(difference)}`;
    if (total > result.differences.length) res += `\n... and ${total - result.differences.length} more.`;
    if (result.unloaded > 0) res += `\n${result.unloaded} positions are not loaded (too far away). Go closer and compare again.`;
    return res;
}
