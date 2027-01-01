// Which template a damaged build is, and how it is placed. Pure: the world is read once through readBlock into an
// array, and every placement is judged against that. A damaged building has much of itself missing, so a missing
// block costs next to nothing and a block that contradicts the template costs a lot.
// See docs/design/structures.md, "Finding the reference and listing a repair".

import { natureOf } from './natural.js';
import { rotateEntry, rotatePoint } from './rotate.js';
import { EQUIVALENT, sameKind } from './structure_nbt.js';
import { decodeBlocks, formatEntry, IGNORED_PROPERTIES, MAX_VOLUME, parseEntry, VOID } from './template.js';

export const THRESHOLDS = {
    share: 0.25, // of the template's blocks must stand
    matched: 12, // blocks of the building itself that must match, or half of a template smaller than that
    contradictions: 4, // always allowed, and beyond it this part of the matched blocks
    contradiction_part: 0.15,
    explained: 0.4, // of the built blocks standing in the box must be the template's
};
const COST = { other: 3, turned: 2, extra: 2, missing: 0.05, uncovered: 0.5 };
const SLACK = 2; // how far beyond the box a placement may reach, for a roof or a wall that is gone
const KEPT = 8;
const WINDOW = 15; // a placement this far below the best is not worth working out to the end
// what matchCell says, as numbers for the table of a search; 0 is not worked out yet
const CLASSES = [undefined, 'free', 'same', 'kin', 'missing', 'turned', 'other', 'extra', 'unloaded'];
const [, , SAME, KIN, MISSING, TURNED, OTHER, EXTRA, UNLOADED] = CLASSES.keys();

// what flows, falls or grows into a hole by itself
const DEBRIS = ['soil', 'loose', 'plant', 'liquid', 'foliage'];
// ground and greenery say little about which building this is
const SLIGHT = ['soil', 'loose', 'plant', 'liquid', 'farm', 'foliage'];
// blocks whose sides follow what stands next to them
const CONNECTS = /(_fence|_wall|_pane|_bars)$|^(redstone_wire|tripwire)$/;

// what the game works out from the neighbours, so damage changes it and a builder cannot choose it
function derived(name, key) {
    if (key === 'snowy' || key === 'in_wall') return true;
    if (key === 'shape') return name.endsWith('_stairs');
    if (key === 'type') return name.endsWith('chest');
    return ['north', 'east', 'south', 'west', 'up'].includes(key) && CONNECTS.test(name);
}

const listed = ({ name, properties }) => Object.keys(properties)
    .filter(key => !IGNORED_PROPERTIES.includes(key) && !derived(name, key));

/**
 * How a world block answers to a template entry: 'same', 'kin' (stands for it), 'turned', 'missing', 'other',
 * 'extra' (a built block where the template has air), 'free' or 'unloaded'. Only the properties the template lists
 * count.
 */
export function matchCell(want, block) {
    const expected = typeof want === 'string' ? parseEntry(want) : want;
    if (expected.name === VOID) return 'free';
    if (!block) return 'unloaded';
    const nature = natureOf(block.name);
    if (expected.name === 'air') return nature === 'built' ? 'extra' : 'free';
    if (nature === 'air') return 'missing';
    if (sameKind(expected.name, block.name)) {
        const differs = listed(expected).some(key => {
            const have = block.properties?.[key];
            if (have === undefined) return expected.name === block.name;
            return String(have) !== String(expected.properties[key]);
        });
        if (differs) return 'turned';
        return expected.name === block.name ? 'same' : 'kin';
    }
    return DEBRIS.includes(nature) ? 'missing' : 'other';
}

const kindOf = (name) => EQUIVALENT.find(group => group.includes(name))?.[0] ?? name;

// a template's blocks at each turn, the rare ones first so a wrong placement is found out early
const compiled = new WeakMap();
function compile(template) {
    let shapes = compiled.get(template);
    if (shapes) return shapes;
    const { size } = template;
    const indexes = decodeBlocks(template);
    const tally = template.palette.map(() => 0);
    for (const index of indexes) tally[index]++;

    const upright = [];
    indexes.forEach((p, i) => {
        const { name } = parseEntry(template.palette[p]);
        if (name === VOID) return;
        const at = [i % size.x, Math.floor(i / (size.x * size.z)), Math.floor(i / size.x) % size.z];
        const air = name === 'air';
        upright.push({ at, p, air, weight: air ? 0 : SLIGHT.includes(natureOf(name)) ? 0.1 : 1 });
    });
    upright.sort((a, b) => a.air - b.air || b.weight - a.weight || tally[a.p] - tally[b.p]);
    // the most that the cells from here on can still add
    const rest = new Float64Array(upright.length + 1);
    for (let i = upright.length - 1; i >= 0; i--) rest[i] = rest[i + 1] + upright[i].weight;

    const turns = [0, 1, 2, 3].map(turn => {
        const wants = template.palette.map(entry => parseEntry(rotateEntry(entry, turn)));
        const cells = upright.map(({ at, p, air, weight }) => {
            const [x, y, z] = rotatePoint(size, at, turn);
            return { x, y, z, p, air, weight };
        });
        return { turn, wants, cells, rest, size: turn % 2 ? { x: size.z, y: size.y, z: size.x } : { ...size } };
    });

    const kinds = {};
    let solid = 0, telling = 0;
    for (const cell of turns[0].cells) {
        if (cell.air) continue;
        solid++;
        if (cell.weight === 1) telling++;
        const kind = kindOf(turns[0].wants[cell.p].name);
        kinds[kind] = (kinds[kind] ?? 0) + 1;
    }
    shapes = { turns, kinds, solid, telling };
    compiled.set(template, shapes);
    return shapes;
}

// where the lowest corner may lie: the template inside the box, or the box inside it, and a little beyond
function originRange(box, size, axis) {
    const inside = box.min[axis], around = box.max[axis] - size[axis] + 1;
    return [Math.min(inside, around) - SLACK, Math.max(inside, around) + SLACK];
}

// the world around the box, read once, with the built blocks of the box counted so any part of it can be summed
function readRegion(readBlock, box, widest, tallest) {
    const reach = { x: widest, y: tallest, z: widest };
    const min = {}, max = {}, dims = {};
    for (const a of ['x', 'y', 'z']) {
        min[a] = Math.min(box.min[a], box.max[a] - reach[a] + 1) - SLACK;
        max[a] = Math.max(box.max[a], box.min[a] + reach[a] - 1) + SLACK;
        dims[a] = max[a] - min[a] + 1;
    }
    const states = [null];
    const keys = new Map();
    const codes = new Int32Array(dims.x * dims.y * dims.z);
    let i = 0;
    for (let y = min.y; y <= max.y; y++) {
        for (let z = min.z; z <= max.z; z++) {
            for (let x = min.x; x <= max.x; x++, i++) {
                const block = readBlock(x, y, z);
                if (!block) continue;
                const key = formatEntry(block.name, block.properties);
                let code = keys.get(key);
                if (code === undefined) {
                    code = states.push({ name: key === 'air' ? 'air' : block.name, properties: block.properties ?? {} }) - 1;
                    keys.set(key, code);
                }
                codes[i] = code;
            }
        }
    }

    const span = { x: box.max.x - box.min.x + 1, y: box.max.y - box.min.y + 1, z: box.max.z - box.min.z + 1 };
    const sums = new Int32Array((span.x + 1) * (span.y + 1) * (span.z + 1));
    const at = (x, y, z) => (y * (span.z + 1) + z) * (span.x + 1) + x;
    const standing = []; // the built blocks of the box
    for (let y = 1; y <= span.y; y++) {
        for (let z = 1; z <= span.z; z++) {
            for (let x = 1; x <= span.x; x++) {
                const p = { x: box.min.x + x - 1, y: box.min.y + y - 1, z: box.min.z + z - 1 };
                const code = codes[((p.y - min.y) * dims.z + (p.z - min.z)) * dims.x + (p.x - min.x)];
                const built = code > 0 && natureOf(states[code].name) === 'built' ? 1 : 0;
                if (built) standing.push({ ...p, code });
                sums[at(x, y, z)] = built + sums[at(x - 1, y, z)] + sums[at(x, y - 1, z)] + sums[at(x, y, z - 1)]
                    - sums[at(x - 1, y - 1, z)] - sums[at(x - 1, y, z - 1)] - sums[at(x, y - 1, z - 1)]
                    + sums[at(x - 1, y - 1, z - 1)];
            }
        }
    }
    // written without objects: it is asked once for every placement
    const builtWithin = (origin, size) => {
        const x0 = Math.max(0, origin.x - box.min.x), x1 = Math.min(span.x, origin.x + size.x - box.min.x);
        const y0 = Math.max(0, origin.y - box.min.y), y1 = Math.min(span.y, origin.y + size.y - box.min.y);
        const z0 = Math.max(0, origin.z - box.min.z), z1 = Math.min(span.z, origin.z + size.z - box.min.z);
        if (x1 <= x0 || y1 <= y0 || z1 <= z0) return 0;
        return sums[at(x1, y1, z1)] - sums[at(x0, y1, z1)] - sums[at(x1, y0, z1)] - sums[at(x1, y1, z0)]
            + sums[at(x0, y0, z1)] + sums[at(x0, y1, z0)] + sums[at(x1, y0, z0)] - sums[at(x0, y0, z0)];
    };
    return { min, dims, codes, states, standing, builtWithin };
}

// how the cells of a palette index answer to a world block, worked out once
function classOf(region, shape, table, p, code) {
    const slot = p * region.states.length + code;
    return table[slot] || (table[slot] = CLASSES.indexOf(matchCell(shape.wants[p], region.states[code])));
}

// one placement, or null as soon as it cannot reach the cutoff
function judge(region, shape, table, offsets, base, origin, cutoff) {
    const { cells, rest } = shape;
    const { codes } = region;
    const uncovered = region.standing.length - region.builtWithin(origin, shape.size);
    let evidence = -COST.uncovered * uncovered;
    let matched = 0, kin = 0, missing = 0, turned = 0, other = 0, extra = 0, unloaded = 0, contradictions = 0, told = 0;
    for (let i = 0; i < cells.length; i++) {
        if (evidence + rest[i] < cutoff) return null;
        const cell = cells[i];
        switch (classOf(region, shape, table, cell.p, codes[base + offsets[i]])) {
            case SAME: matched++; evidence += cell.weight; if (cell.weight === 1) told++; break;
            case KIN: kin++; evidence += cell.weight; if (cell.weight === 1) told++; break;
            case MISSING: missing++; break;
            case TURNED: turned++; evidence -= COST.turned * cell.weight; if (cell.weight === 1) contradictions++; break;
            case OTHER: other++; evidence -= COST.other * cell.weight; if (cell.weight === 1) contradictions++; break;
            case EXTRA: extra++; contradictions++; evidence -= COST.extra; break;
            case UNLOADED: unloaded++; break;
        }
    }
    return { matched, kin, missing, turned, other, extra, unloaded, contradictions, told, uncovered, evidence,
        score: evidence - COST.missing * missing };
}

// origins where the template's rarest blocks would lie on blocks that stand, the likeliest first
function anchors(region, shape, table) {
    const groups = new Map();
    for (const cell of shape.cells) {
        if (cell.weight !== 1) continue;
        if (!groups.has(cell.p)) groups.set(cell.p, []);
        groups.get(cell.p).push(cell);
    }
    const shared = [];
    for (const [p, cells] of groups) {
        const blocks = region.standing.filter(({ code }) => [SAME, KIN].includes(classOf(region, shape, table, p, code)));
        if (blocks.length > 0) shared.push({ cells, blocks, pairs: cells.length * blocks.length });
    }
    const votes = new Map();
    for (const { cells, blocks } of shared.sort((a, b) => a.pairs - b.pairs).slice(0, 3)) {
        for (const cell of cells) {
            for (const block of blocks) {
                const key = `${block.x - cell.x},${block.y - cell.y},${block.z - cell.z}`;
                votes.set(key, (votes.get(key) ?? 0) + 1);
            }
        }
    }
    return [...votes.keys()].sort((a, b) => votes.get(b) - votes.get(a)).slice(0, 24)
        .map(key => key.split(',').map(Number));
}

// the best placements of one template in a region that was read for it
function search(region, box, template, cutoff = -Infinity) {
    const shapes = compile(template);
    const kept = [];
    const floor = () => Math.max(cutoff, kept.length ? kept[0].score - WINDOW : -Infinity,
        kept.length < KEPT ? -Infinity : kept[KEPT - 1].score);
    const { dims } = region;

    const turns = shapes.turns.map(shape => ({
        shape,
        table: new Uint8Array(shape.wants.length * region.states.length),
        offsets: Int32Array.from(shape.cells, c => (c.y * dims.z + c.z) * dims.x + c.x),
        range: ['x', 'y', 'z'].map(axis => originRange(box, shape.size, axis)),
        tried: new Set(),
    }));
    const attempt = ({ shape, table, offsets, range, tried }, x, y, z) => {
        if (x < range[0][0] || x > range[0][1] || y < range[1][0] || y > range[1][1] || z < range[2][0] || z > range[2][1])
            return;
        const base = ((y - region.min.y) * dims.z + (z - region.min.z)) * dims.x + (x - region.min.x);
        if (tried.has(base)) return;
        const origin = { x, y, z };
        const result = judge(region, shape, table, offsets, base, origin, floor());
        if (!result || result.score < floor()) return;
        let at = kept.findIndex(k => k.score < result.score);
        if (at < 0) at = kept.length;
        kept.splice(at, 0, { turns: shape.turn, origin, size: shape.size, ...result,
            share: shapes.solid ? (result.matched + result.kin) / shapes.solid : 0 });
        if (kept.length > KEPT) kept.pop();
    };

    // the likely places of every turn first, so that the rest is dropped early
    for (const turn of turns) {
        for (const [x, y, z] of anchors(region, turn.shape, turn.table)) {
            attempt(turn, x, y, z);
            turn.tried.add(((y - region.min.y) * dims.z + (z - region.min.z)) * dims.x + (x - region.min.x));
        }
    }
    for (const turn of turns) {
        const [xs, ys, zs] = turn.range;
        for (let y = ys[0]; y <= ys[1]; y++)
            for (let z = zs[0]; z <= zs[1]; z++)
                for (let x = xs[0]; x <= xs[1]; x++)
                    attempt(turn, x, y, z);
    }
    return kept;
}

// why a placement is not good enough to name, or null
function refusal(region, template, best) {
    const { telling } = compile(template);
    const percent = Math.round(best.share * 100);
    const found = best.matched + best.kin;
    const reasons = [];
    if (best.share < THRESHOLDS.share) reasons.push(`only ${percent}% of it is there`);
    if (best.told < Math.min(THRESHOLDS.matched, Math.ceil(telling / 2))) reasons.push(`only ${best.told} of its own blocks match`);
    if (best.contradictions > Math.max(THRESHOLDS.contradictions, THRESHOLDS.contradiction_part * found))
        reasons.push(`${best.contradictions} blocks contradict it`);
    if (best.told < THRESHOLDS.explained * region.standing.length)
        reasons.push(`it accounts for only ${best.told} of the ${region.standing.length} built blocks that stand there`);
    if (reasons.length === 0) return null;
    if (best.share >= THRESHOLDS.share) reasons.unshift(`${percent}% of it is there`);
    return reasons.join(' and ');
}

const margin = (best) => Math.max(2, 0.03 * (best.matched + best.kin));
const isClose = (best, other) => best.evidence - other.evidence <= margin(best) && Math.abs(best.share - other.share) < 0.2;

// what a placement expects at each world position, to tell placements that differ from ones that only look turned
function expected(template, { turns, origin }) {
    const shape = compile(template).turns[turns];
    const cells = new Map();
    for (const cell of shape.cells) {
        if (cell.air) continue;
        const want = shape.wants[cell.p];
        const state = listed(want).map(key => `${key}=${want.properties[key]}`).join(',');
        const key = `${origin.x + cell.x},${origin.y + cell.y},${origin.z + cell.z}`;
        cells.set(key, { name: want.name, entry: state ? `${want.name}[${state}]` : want.name });
    }
    return cells;
}

function differences(a, b) {
    const one = expected(a.template, a), two = expected(b.template, b);
    const result = { count: 0, first: {}, second: {}, low: Infinity, high: -Infinity };
    for (const key of new Set([...one.keys(), ...two.keys()])) {
        const x = one.get(key), y = two.get(key);
        if (x?.entry === y?.entry) continue;
        result.count++;
        const height = Number(key.split(',')[1]);
        result.low = Math.min(result.low, height);
        result.high = Math.max(result.high, height);
        if (x) result.first[x.name] = (result.first[x.name] ?? 0) + 1;
        if (y) result.second[y.name] = (result.second[y.name] ?? 0) + 1;
    }
    return result;
}

const tallyText = (tally) => Object.keys(tally).sort((a, b) => tally[b] - tally[a]).slice(0, 5)
    .map(name => `${tally[name]} ${name.replaceAll('_', ' ')}`).join(', ') || 'nothing';

const TURN_WORDS = ['as it is stored', 'turned a quarter clockwise', 'turned half round', 'turned a quarter anticlockwise'];
const describePlacement = (match) =>
    `${match.name ?? match.template.name} ${TURN_WORDS[match.turns]} at (${match.origin.x}, ${match.origin.y}, ${match.origin.z})`;

function describeRival(best, rival) {
    const d = differences(best, rival);
    const where = d.low === d.high ? `at height ${d.low}` : `between heights ${d.low} and ${d.high}`;
    return `Too close to call: ${describePlacement(best)}, or ${describePlacement(rival)}. They differ in ${d.count} blocks ${where}: ` +
        `the first has ${tallyText(d.first)} there, the second ${tallyText(d.second)}. Ask the owner which it was, or look closer.`;
}

// the placements that expect something else than the ones before them
function distinct(matches) {
    const kept = [];
    for (const match of matches) {
        if (kept.every(other => differences(other, match).count > 0)) kept.push(match);
        if (kept.length === KEPT) break;
    }
    return kept;
}

const checkBox = (box) => {
    const axes = ['x', 'y', 'z'];
    if (!axes.every(a => Number.isInteger(box?.min?.[a]) && Number.isInteger(box?.max?.[a]) && box.max[a] >= box.min[a]))
        return 'The box needs a min and a max corner with whole x, y and z.';
    const volume = axes.reduce((product, a) => product * (box.max[a] - box.min[a] + 1), 1);
    return volume > MAX_VOLUME ? `The box is too large to look at (${volume} blocks, the limit is ${MAX_VOLUME}).` : null;
};

const strip = ({ template, told, ...match }) => match;

/**
 * The best placement of a template on what stands in box { min, max }: { ok, candidates, close, rivals }, each
 * candidate { turns, origin, size, matched, kin, missing, turned, other, extra, contradictions, uncovered,
 * unloaded, share, evidence, score }. When none is good enough, { ok: false, error, candidates }.
 */
export function fitTemplate(template, readBlock, box, { top = 3 } = {}) {
    try {
        const problem = checkBox(box);
        if (problem) return { ok: false, error: problem, candidates: [] };
        const { size } = template;
        const region = readRegion(readBlock, box, Math.max(size.x, size.z), size.y);
        const found = distinct(search(region, box, template).map(c => ({ ...c, template })));
        const best = found[0];
        const candidates = found.slice(0, top).map(strip);
        const reason = best ? refusal(region, template, best) : 'there is no place for it';
        if (reason) return { ok: false, error: `This is not ${template.name}: ${reason}.`, candidates };
        const rivals = found.slice(1).filter(c => isClose(best, c)).map(strip);
        return { ok: true, candidates, close: rivals.length > 0, rivals };
    } catch (err) {
        return { ok: false, error: `Could not fit the template: ${err.message}`, candidates: [] };
    }
}

// how much of what stands there could be this template's, from the block names alone
function overlap(region, template) {
    const { kinds, telling } = compile(template);
    const standing = {};
    for (const { code } of region.standing) {
        const kind = kindOf(region.states[code].name);
        standing[kind] = (standing[kind] ?? 0) + 1;
    }
    let shared = 0;
    for (const kind of Object.keys(standing)) shared += Math.min(standing[kind], kinds[kind] ?? 0);
    const part = region.standing.length ? shared / region.standing.length : 0;
    // too small or made of other things to account for what stands
    const possible = part >= THRESHOLDS.explained && telling >= THRESHOLDS.explained * region.standing.length;
    return { template, part, possible };
}

/**
 * Which of these templates stands in box { min, max }: { ok, matches, close, rivals, text }. A match is a candidate
 * of fitTemplate with its name and template; matches holds the best few, one a template. close says that a rival
 * explains the blocks as well and expects others, and text then says how they differ. When none is good enough,
 * { ok: false, error, matches }.
 */
export function identify(templates, readBlock, box, { top = 3 } = {}) {
    try {
        const problem = checkBox(box);
        if (problem) return { ok: false, error: problem, matches: [] };
        if (!templates?.length) return { ok: false, error: 'There are no templates to compare with.', matches: [] };
        const widest = Math.max(...templates.map(t => Math.max(t.size.x, t.size.z)));
        const tallest = Math.max(...templates.map(t => t.size.y));
        const region = readRegion(readBlock, box, widest, tallest);
        if (region.standing.length === 0)
            return { ok: false, error: 'Nothing built stands in that box, so there is nothing to tell a building by.', matches: [] };

        const ranked = templates.map(t => overlap(region, t)).sort((a, b) => b.part - a.part);
        const likely = ranked.filter(r => r.possible);
        const accepted = [];
        let nearest = null; // the best of the refused, for the reason
        let cutoff = -Infinity;
        for (const { template } of likely.length > 0 ? likely : ranked.slice(0, 3)) {
            const found = search(region, box, template, cutoff)
                .map(c => ({ name: template.name, ...c, template }));
            if (found.length === 0) continue;
            const reason = refusal(region, template, found[0]);
            if (reason) {
                if (!nearest || found[0].score > nearest.match.score) nearest = { match: found[0], reason };
                continue;
            }
            accepted.push(...found.filter(c => isClose(found[0], c)));
            // what falls clearly short of the best so far need not be worked out to the end
            cutoff = Math.max(cutoff, found[0].score - margin(found[0]) - 5);
        }

        if (accepted.length === 0) {
            const why = nearest
                ? `The nearest is ${nearest.match.name}, but ${nearest.reason}.`
                : 'None of them is made of the blocks that stand there.';
            return { ok: false, error: `None of the ${templates.length} templates fits. ${why}`, matches: nearest ? [nearest.match] : [] };
        }

        accepted.sort((a, b) => b.score - a.score);
        const best = accepted[0];
        const rivals = distinct(accepted.filter(c => isClose(best, c))).slice(1);
        const matches = [best];
        for (const match of accepted) {
            if (matches.length < top && matches.every(m => m.name !== match.name)) matches.push(match);
        }
        const clean = ({ told, ...match }) => match;
        const text = rivals.length > 0
            ? describeRival(best, rivals.find(r => r.name !== best.name) ?? rivals[0])
            : `This is ${describePlacement(best)}: ${Math.round(best.share * 100)}% of it stands, ${best.contradictions} blocks contradict it.`;
        return { ok: true, matches: matches.map(clean), close: rivals.length > 0, rivals: rivals.map(clean), text };
    } catch (err) {
        return { ok: false, error: `Could not compare with the templates: ${err.message}`, matches: [] };
    }
}
