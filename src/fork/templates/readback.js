// What is said before a learnt build is saved, and what is kept with it for building a copy. Both work from a
// selection of doubts.js.

import { a, number, plain } from './analyse.js';
import { natureOf } from './natural.js';
import { LABELS, questionsFor } from './doubts.js';
import { key, keyOf, positionsIn } from './scene.js';
import { formatEntry, materialsFor } from './template.js';

export const MAX_READ_BACK = 700;

const FIXTURES = [
    // the second half of a double chest is the same chest
    ['chests', 'chest', c => (/^(chest|trapped_chest|barrel|ender_chest)$|shulker_box$|copper_chest$/.test(c.name)) && c.properties.type !== 'right'],
    ['beds', 'bed', c => c.name.endsWith('_bed') && c.properties.part !== 'head'],
    ['furnaces', 'furnace', c => /^(furnace|blast_furnace|smoker)$/.test(c.name)],
    ['lights', 'light', c => /torch$|lantern$|campfire$|candle$|_froglight$|^(glowstone|shroomlight|redstone_lamp|end_rod)$/.test(c.name)],
    ['crops', 'crop', c => natureOf(c.name) === 'farm' && c.name !== 'farmland'],
];

const included = (selection) => [...selection.include]
    .map(at => selection.analysis.cells.get(at))
    .filter(Boolean)
    .sort((p, q) => p.y - q.y || p.z - q.z || p.x - q.x);

/** A readBlock that shows only the selected blocks and air elsewhere, to hand to captureTemplate with selection.box. */
export function selectedReader(selection) {
    const { readBlock } = selection.analysis;
    return (x, y, z) => {
        const block = readBlock(x, y, z);
        if (!block) return null;
        return selection.include.has(key(x, y, z)) ? block : { name: 'air', properties: {} };
    };
}

// counted the way template.js counts materials, so the read back and the saved template agree
function materialCounts(cells) {
    const palette = cells.map(c => formatEntry(c.name, c.properties));
    const { items } = materialsFor({ palette, blocks: palette.map((entry, i) => [1, i]) });
    return Object.keys(items).sort((p, q) => items[q] - items[p] || p.localeCompare(q)).map(name => `${items[name]} ${plain(name)}`);
}

function entranceWords(entrances) {
    if (entrances.length === 0) return 'No door or doorway that I can see.';
    const words = entrances.slice(0, 3).map(e => {
        const what = e.type === 'doorway' ? 'open doorway' : plain(e.name);
        const one = e.width > 1 ? `${e.type === 'doorway' ? 'an' : 'a'} ${what} ${number(e.width)} wide` : a(what);
        return `${one} on the ${e.side} side`;
    });
    const more = entrances.length > 3 ? ` and ${entrances.length - 3} more` : '';
    return `${entrances.length === 1 ? 'Entrance' : 'Entrances'}: ${words.join(', ')}${more}.`;
}

function frontWords(front) {
    if (!front.side) return 'I can\'t tell which side is the front.';
    if (front.clear) return `The front faces ${front.side}.`;
    const others = front.candidates.filter(side => side !== front.side);
    return others.length > 0
        ? `The front could face ${front.side} or ${others.join(' or ')}, which is it?`
        : `I guess the front faces ${front.side}, is that right?`;
}

// every kind of doubt, asked about or not
function allQuestions(analysis) {
    const { questions, rest } = questionsFor(analysis);
    return [...questions, ...(rest?.questions ?? [])];
}

function leftOutWords(selection) {
    const { analysis } = selection;
    const left = [];
    for (const question of allQuestions(analysis)) {
        const out = question.parts.filter(p => (selection.answered[p.id] ?? p.default) === 'exclude').length;
        if (out === question.parts.length) left.push(question.what);
        else if (out > 0) left.push(`${LABELS[question.kind]} in part`);
    }
    const ground = {};
    for (const at of analysis.surroundings) {
        const cell = analysis.cells.get(at);
        if (cell && !selection.include.has(at)) ground[cell.name] = (ground[cell.name] ?? 0) + 1;
    }
    const names = Object.keys(ground).sort((p, q) => ground[q] - ground[p] || p.localeCompare(q));
    if (names.length > 0) left.push(`the surroundings (${names.slice(0, 2).map(plain).join(', ')})`);
    return left.length > 0 ? `Left out: ${left.join(', ')}.` : '';
}

/** The build in at most about 700 characters, for the model to say before anything is saved. */
export function readBack(selection) {
    const { analysis, box, front } = selection;
    const size = (axis) => box.max[axis] - box.min[axis] + 1;
    const sideways = front.side === 'east' || front.side === 'west';
    const cells = included(selection);
    const cellar = cells.some(c => c.y < analysis.ground.level) && analysis.cellar;
    const storeys = analysis.storeys === 0 ? 'no roofed floor'
        : `${number(analysis.storeys)} ${analysis.storeys === 1 ? 'storey' : 'storeys'}`;

    const sentences = [];
    if (analysis.unloaded > 0) sentences.push('Part of it is not loaded, so this is not the whole of it.');
    sentences.push(`It is ${size(sideways ? 'z' : 'x')} wide, ${size(sideways ? 'x' : 'z')} deep and ${size('y')} high, with ${storeys}${cellar ? ' and a cellar' : ''}.`);
    const counts = materialCounts(cells);
    const materialsAt = sentences.push(`Mostly ${counts.slice(0, 6).join(', ')}.`) - 1;
    sentences.push(frontWords(front), entranceWords(analysis.entrances));

    const fixtures = [];
    for (const [plural, one, matches] of FIXTURES) {
        const count = cells.filter(matches).length;
        if (count > 0) fixtures.push(`${count} ${count === 1 ? one : plural}`);
    }
    if (fixtures.length > 0) sentences.push(`In it: ${fixtures.join(', ')}.`);
    if (analysis.ground.varies >= 2) sentences.push(`The ground around it differs by ${analysis.ground.varies} blocks.`);
    const leftAt = sentences.push(leftOutWords(selection)) - 1;
    const ending = 'Shall I save it like this?';

    const text = () => [...sentences, ending].filter(Boolean).join(' ');
    // the lists give way first, the shape and the front are what the owner has to check
    if (text().length > MAX_READ_BACK) sentences[materialsAt] = `Mostly ${counts.slice(0, 3).join(', ')}.`;
    if (text().length > MAX_READ_BACK) sentences[leftAt] = 'The surroundings are left out.';
    const result = text();
    return result.length > MAX_READ_BACK ? `${result.slice(0, MAX_READ_BACK - ending.length - 5)}... ${ending}` : result;
}

/**
 * The facts a copy needs, to store with the template as template.learned. Positions are relative to the lowest
 * corner of selection.box, as the blocks of the template are; the anchor may lie just outside it.
 */
export function keptFacts(selection) {
    const { analysis, box, front, floor, anchor, include, answered } = selection;
    const relative = (p) => ({ x: p.x - box.min.x, y: p.y - box.min.y, z: p.z - box.min.z });
    const triple = (p) => [p.x - box.min.x, p.y - box.min.y, p.z - box.min.z];
    const cells = included(selection);

    const fixtures = {};
    for (const [plural, , matches] of FIXTURES)
        fixtures[plural] = cells.filter(matches).map(c => ({ ...relative(c), name: c.name }));

    const byAnswer = [];
    for (const doubt of analysis.doubts) {
        const added = doubt.cells.filter(c => include.has(keyOf(c)));
        if (added.length === 0) continue;
        const asked = Object.entries(answered).some(([id, answer]) => answer === 'include' && id.startsWith(doubt.kind));
        if (asked) byAnswer.push({ kind: doubt.kind, blocks: added.map(triple) });
    }

    const leftOut = [];
    for (const p of positionsIn(box)) {
        const cell = analysis.cells.get(keyOf(p));
        if (cell && !include.has(keyOf(p))) leftOut.push([...triple(p), formatEntry(cell.name, cell.properties)]);
    }

    // the ground the build stood on, one block under the lowest kept block of every column
    const lowest = new Map();
    for (const cell of cells) {
        const column = `${cell.x},${cell.z}`;
        if (!lowest.has(column)) lowest.set(column, cell);
    }
    const under = {};
    for (const cell of lowest.values()) {
        const block = analysis.readBlock(cell.x, cell.y - 1, cell.z);
        if (block && natureOf(block.name) !== 'air') under[block.name] = (under[block.name] ?? 0) + 1;
    }
    const around = {};
    for (const at of analysis.surroundings) {
        const cell = analysis.cells.get(at);
        if (cell && cell.y === analysis.ground.level) around[cell.name] = (around[cell.name] ?? 0) + 1;
    }

    return {
        front: front.side,
        front_clear: front.clear,
        anchor: anchor ? relative(anchor) : null,
        floor: floor - box.min.y,
        ground: analysis.ground.level - floor,
        ground_varies: analysis.ground.varies,
        storeys: analysis.storeys,
        entrances: analysis.entrances.map(e => ({ ...relative(e), side: e.side, type: e.type, width: e.width })),
        fixtures,
        included_by_answer: byAnswer,
        left_out: leftOut,
        under,
        around,
        questions: allQuestions(analysis).map(q => ({
            id: q.id,
            text: q.text,
            default: q.default,
            answers: Object.fromEntries(q.parts.filter(p => answered[p.id]).map(p => [p.id, answered[p.id]])),
        })),
    };
}
