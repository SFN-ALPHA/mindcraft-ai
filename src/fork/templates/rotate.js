// Turning a template by quarter turns, clockwise seen from above: north goes to east, east to south. Pure.
// A block's state is turned by what its properties say, not by its name, so a block nobody listed turns too.
// A unit test walks every property of the game data and fails on one that names a direction and is not turned here.

import { decodeBlocks, formatEntry, parseEntry } from './template.js';

const SIDES = ['north', 'east', 'south', 'west'];

const quarters = (turns) => ((turns % 4) + 4) % 4;
const turnSide = (side, turns) => SIDES.includes(side) ? SIDES[(SIDES.indexOf(side) + turns) % 4] : side;

// a rail's shape: where it climbs to, or the two sides it joins, which the game writes north or south first and east
// before west. The shapes of stairs are told from their facing and stay
function turnShape(shape, turns) {
    const words = String(shape).split('_');
    if (words[0] === 'ascending') return `ascending_${turnSide(words[1], turns)}`;
    if (words.length !== 2 || !words.every(word => SIDES.includes(word))) return shape;
    const ends = words.map(word => turnSide(word, turns));
    if (ends.includes('north') && ends.includes('south')) return 'north_south';
    if (ends.includes('east') && ends.includes('west')) return 'east_west';
    return ends.sort((a, b) => Number(a === 'east' || a === 'west') - Number(b === 'east' || b === 'west')).join('_');
}

const TURNED = {
    facing: turnSide,
    axis: (axis, turns) => turns % 2 === 0 ? axis : axis === 'x' ? 'z' : axis === 'z' ? 'x' : axis,
    // signs, banners and heads: sixteen steps round
    rotation: (step, turns) => (step + 4 * turns) % 16,
    // jigsaws and crafters: the side they face, then the side their top is on
    orientation: (value, turns) => String(value).split('_').map(word => turnSide(word, turns)).join('_'),
    shape: turnShape,
};

/** A palette entry turned clockwise by a number of quarter turns. */
export function rotateEntry(entry, quarterTurns) {
    const turns = quarters(quarterTurns);
    const block = parseEntry(entry);
    if (!block || turns === 0) return entry;
    const properties = {};
    for (const [key, value] of Object.entries(block.properties)) {
        // fences, walls, wire and vines name their sides: the value moves to the next side
        if (SIDES.includes(key)) properties[turnSide(key, turns)] = value;
        else properties[key] = TURNED[key] ? TURNED[key](value, turns) : value;
    }
    return formatEntry(block.name, properties);
}

/**
 * Where a position [x, y, z] of a template of this size {x, y, z} lies once the template is turned. A position
 * outside the template, like a doorstep, is turned with it.
 */
export function rotatePoint(size, [x, y, z], quarterTurns) {
    let { x: width, z: depth } = size;
    for (let turn = quarters(quarterTurns); turn > 0; turn--) {
        [x, z] = [depth - 1 - z, x];
        [width, depth] = [depth, width];
    }
    return [x, y, z];
}

// the facts learnt with the owner (readback.js keptFacts) hold sides and positions too
function turnFacts(facts, size, turns) {
    const triple = ([x, y, z, ...rest]) => [...rotatePoint(size, [x, y, z], turns), ...rest];
    const point = (at) => {
        const [x, y, z] = rotatePoint(size, [at.x, at.y, at.z], turns);
        return { ...at, x, y, z };
    };
    // an entrance two wide is told by its lower end, which may be the other one once turned
    const entrance = (e) => {
        const along = e.side === 'north' || e.side === 'south' ? 'x' : 'z';
        const ends = [point(e), point({ ...e, [along]: e[along] + (e.width ?? 1) - 1 })];
        return { ...ends[0], x: Math.min(ends[0].x, ends[1].x), z: Math.min(ends[0].z, ends[1].z), side: turnSide(e.side, turns) };
    };
    return {
        ...facts,
        ...(facts.front && { front: turnSide(facts.front, turns) }),
        ...(facts.anchor && { anchor: point(facts.anchor) }),
        ...(facts.entrances && { entrances: facts.entrances.map(entrance) }),
        ...(facts.fixtures && {
            fixtures: Object.fromEntries(Object.entries(facts.fixtures).map(([kind, list]) => [kind, list.map(point)])),
        }),
        ...(facts.included_by_answer && {
            included_by_answer: facts.included_by_answer.map(one => ({ ...one, blocks: one.blocks.map(triple) })),
        }),
        ...(facts.left_out && {
            left_out: facts.left_out.map(([x, y, z, entry]) => triple([x, y, z, rotateEntry(entry, turns)])),
        }),
    };
}

/**
 * A template turned clockwise by a number of quarter turns, as a new template: every block is moved and turned,
 * and signs and learned facts go with their blocks. Where it was captured stays as it was.
 */
export function rotateTemplate(template, quarterTurns) {
    const turns = quarters(quarterTurns);
    if (turns === 0) return structuredClone(template);
    const { size } = template;
    const turned = turns % 2 === 0 ? { ...size } : { x: size.z, y: size.y, z: size.x };

    const indexes = decodeBlocks(template);
    const moved = new Array(indexes.length);
    indexes.forEach((index, i) => {
        const at = [i % size.x, Math.floor(i / (size.x * size.z)), Math.floor(i / size.x) % size.z];
        const [x, y, z] = rotatePoint(size, at, turns);
        moved[(y * turned.z + z) * turned.x + x] = index;
    });
    const blocks = [];
    for (const index of moved) {
        const run = blocks[blocks.length - 1];
        if (run && run[1] === index) run[0]++;
        else blocks.push([1, index]);
    }

    return {
        ...structuredClone(template),
        size: turned,
        palette: template.palette.map(entry => rotateEntry(entry, turns)),
        blocks,
        ...(template.signs && {
            signs: template.signs.map(sign => {
                const [x, y, z] = rotatePoint(size, [sign.x, sign.y, sign.z], turns);
                return { ...sign, x, y, z };
            }),
        }),
        ...(template.learned && { learned: turnFacts(template.learned, size, turns) }),
    };
}
