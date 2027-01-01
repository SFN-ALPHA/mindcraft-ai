// The game's own structure files (gzipped NBT, shipped in the server jar) as templates, so that a village house can
// be compared with what it should be. Pure apart from reading the buffer. The files are Mojang's: nothing read from
// a jar, converted or not, goes into this repository.

import { gunzipSync } from 'zlib';
import nbt from 'prismarine-nbt';
import { FORMAT, formatEntry, materialsFor, MAX_VOLUME, parseEntry, validateTemplate, VOID } from './template.js';

// far above what a structure of MAX_VOLUME blocks unpacks to
const MAX_UNPACKED = 32 * 1024 * 1024;
// from this data version a sign's text is NBT, before it each line was JSON
const NBT_TEXT_VERSION = 4290;

/** Blocks that stand for each other in generated structures, which age some of them as they are placed. */
export const EQUIVALENT = [
    ['cobblestone', 'mossy_cobblestone'],
    ['cobblestone_stairs', 'mossy_cobblestone_stairs'],
    ['cobblestone_slab', 'mossy_cobblestone_slab'],
    ['cobblestone_wall', 'mossy_cobblestone_wall'],
    ['stone_bricks', 'mossy_stone_bricks', 'cracked_stone_bricks'],
    ['stone_brick_stairs', 'mossy_stone_brick_stairs'],
    ['stone_brick_slab', 'mossy_stone_brick_slab'],
    ['stone_brick_wall', 'mossy_stone_brick_wall'],
    ['grass_block', 'dirt', 'dirt_path'],
];

/** Whether two block names are the same block, or stand for each other. */
export function sameKind(a, b) {
    return a === b || EQUIVALENT.some(group => group.includes(a) && group.includes(b));
}

const strip = (name) => String(name).replace(/^minecraft:/, '');

// a jigsaw block turns into its final_state, written like "minecraft:oak_stairs[facing=east,half=bottom]"
function finalState(text = 'minecraft:air') {
    const block = parseEntry(strip(text).replace(/\{.*\}$/, '').replace('[]', ''));
    if (!block) throw new Error(`a jigsaw block ends as ${JSON.stringify(text)}, which is not a block`);
    return block;
}

// the text of a sign's text component: a string, or a compound with "text" and "extra"
function plainText(component) {
    if (typeof component === 'string') return component;
    if (Array.isArray(component)) return component.map(plainText).join('');
    if (!component || typeof component !== 'object') return '';
    return plainText(component.text ?? component[''] ?? '') + plainText(component.extra ?? []);
}

function signText(entity = {}, version) {
    const line = (message) => {
        if (version >= NBT_TEXT_VERSION || typeof message !== 'string') return plainText(message);
        try {
            return plainText(JSON.parse(message));
        } catch {
            return message;
        }
    };
    const side = (messages) => messages.map(line).join('\n').trimEnd();
    return {
        front: side(entity.front_text?.messages ?? [1, 2, 3, 4].map(n => entity[`Text${n}`] ?? '')),
        back: side(entity.back_text?.messages ?? []),
    };
}

// the template of a parsed structure, throwing on what is wrong with it
function convert(root, { name, now, itemExists }) {
    const { size, blocks: listed } = root;
    const palette = root.palette ?? root.palettes?.[0];
    if (!Array.isArray(size) || size.length !== 3 || !size.every(n => Number.isInteger(n) && n > 0) ||
        !Array.isArray(palette) || !Array.isArray(listed))
        return { error: 'It is not a structure file: it has no size, palette and blocks.' };
    const [width, height, depth] = size;
    const volume = width * height * depth;
    if (volume > MAX_VOLUME)
        return { error: `The structure is too large (${volume} blocks, the limit is ${MAX_VOLUME}).` };

    // what the file does not list is left as the world has it
    const cells = new Array(volume).fill(VOID);
    const signs = new Map();
    for (const { pos, state, nbt: entity } of listed) {
        const inside = Array.isArray(pos) && pos.length === 3 && pos.every((n, i) => Number.isInteger(n) && n >= 0 && n < size[i]);
        if (!inside || !palette[state]) return { error: 'It is damaged: a block lies outside its size or its palette.' };
        const [x, y, z] = pos;
        let block = { name: strip(palette[state].Name), properties: palette[state].Properties ?? {} };
        if (block.name === 'jigsaw') block = finalState(entity?.final_state);
        const at = (y * depth + z) * width + x;
        cells[at] = block.name === VOID ? VOID : formatEntry(block.name, block.properties);
        if (block.name.endsWith('_sign')) {
            const sign = signText(entity, root.DataVersion);
            if (sign.front || sign.back) signs.set(at, { x, y, z, ...sign });
        }
    }
    if (cells.every(entry => entry === VOID || entry === 'air')) return { error: 'The structure holds no blocks.' };

    const entries = [];
    const indexes = new Map();
    const runs = [];
    for (const entry of cells) {
        if (!indexes.has(entry)) indexes.set(entry, entries.push(entry) - 1);
        const index = indexes.get(entry);
        const run = runs[runs.length - 1];
        if (run && run[1] === index) run[0]++;
        else runs.push([1, index]);
    }

    const template = {
        format: FORMAT,
        name,
        size: { x: width, y: height, z: depth },
        palette: entries,
        blocks: runs,
        ...(signs.size > 0 && { signs: [...signs.keys()].sort((a, b) => a - b).map(at => signs.get(at)) }),
        materials: {},
        captured: { at: now.toISOString(), origin: { x: 0, y: 0, z: 0 }, dimension: 'overworld' },
        notes: 'Imported from the game\'s own structure files, so it has no place in the world.',
    };
    const problems = validateTemplate(template);
    if (problems.length > 0) return { error: `It does not make a template: ${problems.slice(0, 3).join('; ')}.` };
    template.materials = materialsFor(template, itemExists).items;
    return template;
}

/** A structure file, as its bytes, as a template of a name, or { error } saying why it can't be. Never throws. */
export function templateFromStructure(buffer, { name = 'structure', now = new Date(), itemExists } = {}) {
    try {
        const unpacked = gunzipSync(buffer, { maxOutputLength: MAX_UNPACKED });
        const root = nbt.simplify(nbt.parseUncompressed(unpacked, 'big'));
        return convert(root, { name, now, itemExists });
    } catch (err) {
        return { error: `It can't be read, it is damaged or not a structure file (${err.message}).` };
    }
}
