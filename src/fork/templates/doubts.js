// The doubts of an analysis as a few questions, and the owner's answers applied to it. The text is short and
// regular, so that the model can read it and ask in its own words. An answer is 'include' or 'exclude'.

import { a, analyseBox, anchorFor, number, plain, SIDES } from './analyse.js';
import { boxOf, keyOf } from './scene.js';

export const MAX_QUESTIONS = 6;

// most important first: what changes a copy the most
const ORDER = ['cellar', 'foundation', 'apart', 'farm', 'tree', 'hedge', 'ground', 'path', 'pond', 'patch', 'plants'];
export const LABELS = {
    cellar: 'the cellar', foundation: 'the foundation', apart: 'things standing apart', farm: 'farmland', tree: 'trees',
    hedge: 'the hedge', ground: 'natural blocks against it', path: 'the path', pond: 'water', patch: 'ground patches', plants: 'plants',
};
const ANSWERS = ['include', 'exclude'];

const total = (parts) => parts.reduce((sum, part) => sum + part.count, 0);
const tally = (parts) => {
    const names = {};
    for (const part of parts)
        for (const [name, count] of Object.entries(part.names)) names[name] = (names[name] ?? 0) + count;
    return Object.keys(names).sort((p, q) => names[q] - names[p] || p.localeCompare(q));
};
const listed = (items) => items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
const materials = (parts) => {
    const names = tally(parts).map(plain);
    return names.length > 2 ? `${names.slice(0, 2).join(', ')} and other` : names.join(' and ');
};
const blocks = (count) => count === 1 ? 'block' : 'blocks';
const places = (parts) => listed([...new Set(parts.map(part => part.where))].slice(0, 3));

function treeWords(parts) {
    const name = (part) => part.species ? `${part.species} tree` : 'part of a tree';
    if (parts.length === 1) return `${parts[0].species ? a(name(parts[0])) : name(parts[0])} ${parts[0].where}`;
    const same = new Set(parts.map(part => part.where)).size === 1;
    const kind = new Set(parts.map(part => part.species)).size === 1 && parts[0].species ? `${parts[0].species} trees` : 'trees';
    if (same) return `${number(parts.length)} ${kind} ${parts[0].where}`;
    return `${number(parts.length)} ${kind}: ${listed(parts.slice(0, 3).map(part => `one ${part.where}`))}${parts.length > 3 ? ' and more' : ''}`;
}

// the question about all doubts of one kind, without the closing line about the default
const ASK = {
    cellar: (parts) => {
        const space = parts.reduce((sum, part) => sum + part.space, 0);
        return [`a cellar ${Math.max(...parts.map(p => p.depth))} deep under the build`,
            `There is a cellar under it: ${space} blocks of space with ${total(parts)} built ${blocks(total(parts))} in and around it. Is it part of the build?`];
    },
    foundation: (parts) => [`${total(parts)} ${materials(parts)} ${blocks(total(parts))} under it`,
        `The build stands on ${total(parts)} ${materials(parts)} ${blocks(total(parts))} in the ground that are not like the ground around. Keep them as a foundation?`],
    apart: (parts) => [listed(parts.map(p => p.thing)),
        `Not joined to it: ${listed(parts.slice(0, 4).map(p => `${p.thing} ${p.where}`))}. Take any of that too?`],
    farm: (parts) => [`farmland and crops ${places(parts)}`,
        `There is farmland with its crops ${places(parts)} (${total(parts)} ${blocks(total(parts))}). Part of the build?`],
    tree: (parts) => [treeWords(parts),
        `There ${parts.length === 1 ? 'is' : 'are'} ${treeWords(parts)} (${total(parts)} ${blocks(total(parts))}). Part of the build?`],
    hedge: (parts) => [`leaves placed by hand ${places(parts)}`,
        `There ${total(parts) === 1 ? 'is' : 'are'} ${total(parts)} placed leaf ${blocks(total(parts))} ${places(parts)}, like a hedge. Part of the build?`],
    ground: (parts) => [`${total(parts)} ${materials(parts)} ${blocks(total(parts))} ${places(parts)}`,
        `There ${total(parts) === 1 ? 'is' : 'are'} ${total(parts)} ${materials(parts)} ${blocks(total(parts))} ${places(parts)}. Part of the build, or just ground?`],
    path: (parts) => {
        const door = parts.some(p => p.at_door) ? ', leading to the door' : '';
        const side = places(parts);
        return [`a ${materials(parts)} path`,
            `There is a ${materials(parts)} path of ${total(parts)} ${blocks(total(parts))} ${side}${door}. Part of the build?`];
    },
    pond: (parts) => [`water ${places(parts)}`,
        `There is water ${places(parts)} (${total(parts)} ${blocks(total(parts))}). Part of the build?`],
    patch: (parts) => [`${materials(parts)} in the ground`,
        `There ${total(parts) === 1 ? 'is' : 'are'} ${total(parts)} ${materials(parts)} ${blocks(total(parts))} in the ground ${places(parts)}. Part of the build?`],
    plants: (parts) => [`${materials(parts)} ${places(parts)}`,
        `There are plants ${places(parts)}: ${total(parts)} ${blocks(total(parts))} of ${materials(parts)}. Part of the build?`],
};

function assumption(parts) {
    const kept = parts.filter(p => p.default === 'include').length;
    if (kept === parts.length) return 'I would keep it.';
    if (kept === 0) return 'I would leave it out.';
    return 'I would keep some and leave some out.';
}

// every kind of doubt that the analysis has, with its parts numbered
function grouped(analysis) {
    return ORDER.map(kind => {
        const parts = analysis.doubts.filter(d => d.kind === kind).sort((p, q) => q.count - p.count)
            .map((d, i) => ({ ...d, id: `${kind}${i + 1}`, thing: kind === 'apart' ? apartThing(analysis, d) : undefined }));
        return { kind, parts };
    }).filter(group => group.parts.length > 0);
}

// what a thing standing apart looks like, as growBox named it
function apartThing(analysis, doubt) {
    const first = doubt.cells[0];
    const near = analysis.grown?.near.find(n => ['x', 'y', 'z'].every(axis => first[axis] >= n.box.min[axis] && first[axis] <= n.box.max[axis]));
    if (near) return near.what;
    const name = plain(tally([doubt])[0]);
    return doubt.count === 1 ? a(name) : `${doubt.count} blocks, mostly ${name}`;
}

/**
 * { questions, rest } for an analysis. A question is { id, kind, what, where, count, default, text, parts }, where
 * id is the kind and each part has its own id (kind1, kind2). rest says what takes the default without asking.
 */
export function questionsFor(analysis) {
    const all = grouped(analysis).map(({ kind, parts }) => {
        const [what, text] = ASK[kind](parts);
        const kept = parts.filter(p => p.default === 'include').length;
        return {
            id: kind,
            kind,
            what,
            where: places(parts),
            count: total(parts),
            default: kept * 2 > parts.length ? 'include' : 'exclude',
            text: `${text} ${assumption(parts)}`,
            parts: parts.map(p => ({ id: p.id, where: p.where, count: p.count, default: p.default })),
        };
    });
    const questions = all.slice(0, MAX_QUESTIONS);
    const left = all.slice(MAX_QUESTIONS);
    const rest = left.length === 0 ? null : {
        kinds: left.map(q => q.kind),
        questions: left,
        text: `Also ${number(left.length)} smaller ${left.length === 1 ? 'doubt' : 'doubts'}, which I will settle myself unless you say: ${left.map(q => `${LABELS[q.kind]} (${q.default === 'include' ? 'keep' : 'leave out'})`).join(', ')}.`,
    };
    return { questions, rest };
}

/**
 * The selection that the owner's answers give: { ok: true, selection } or { ok: false, error }. answers maps a
 * question id or a part id to 'include' or 'exclude'; what is not answered takes its default. front is a side, box
 * a new { min, max } to look at instead.
 */
export function applyAnswers(analysis, answers = {}, { front, box } = {}) {
    if (!analysis?.ok) return { ok: false, error: analysis?.error ?? 'There is no analysis to apply the answers to.' };
    let current = analysis;
    if (box) {
        current = analyseBox(analysis.readBlock, box.min, box.max, { owner: analysis.owner, joined: analysis.joined });
        if (!current.ok) return current;
        if (analysis.grown) current.grown = analysis.grown;
    }

    const groups = grouped(current);
    const ids = new Set(groups.flatMap(g => [g.kind, ...g.parts.map(p => p.id)]));
    for (const [id, answer] of Object.entries(answers ?? {})) {
        if (!ids.has(id)) {
            const asked = groups.map(g => g.kind).join(', ') || 'none';
            return { ok: false, error: `There is no question "${id}". The questions are: ${asked}.` };
        }
        if (!ANSWERS.includes(answer))
            return { ok: false, error: `The answer to "${id}" must be include or exclude, not "${answer}".` };
    }
    if (front !== undefined && front !== null && !Object.hasOwn(SIDES, front))
        return { ok: false, error: `The front must be north, south, east or west, not "${front}".` };

    const include = new Set(current.built);
    const answered = {};
    for (const { kind, parts } of groups) {
        for (const part of parts) {
            const answer = answers?.[part.id] ?? answers?.[kind];
            if (answer) answered[part.id] = answer;
            if ((answer ?? part.default) === 'include')
                for (const cell of part.cells) include.add(keyOf(cell));
        }
    }
    const kept = [...include].map(at => current.cells.get(at)).filter(Boolean);
    if (kept.length === 0) return { ok: false, error: 'With those answers nothing is left to save. Tell me what belongs to the build.' };

    const chosen = front ? { ...current.front, side: front, clear: true, by: 'owner' } : current.front;
    const floor = current.floor;
    return {
        ok: true,
        selection: {
            analysis: current,
            include,
            box: boxOf(kept),
            front: chosen,
            floor,
            anchor: front ? anchorFor(front, current.entrances, current.walls, floor) : current.anchor,
            answered,
        },
    };
}
