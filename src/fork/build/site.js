// Where near the bot a template would fit: a search over the ground for a footprint that is clear, nearly level and
// dry, and that may be built on. Pure: the world is read through readBlock and the zones are given, and nothing here
// changes either. It only finds and counts; the choice is the owner's and the model's.

import { isWorkZone, overlaps, verdict, zonesAt } from '../base/zones.js';
import { natureOf } from '../templates/natural.js';
import { lie } from '../templates/repair.js';
import { rotateTemplate } from '../templates/rotate.js';
import { decodeBlocks, parseEntry, VOID } from '../templates/template.js';

export const RADIUS = 24;
export const MAX_RADIUS = 48;
const OFFERED = 3;
const LOOK = 16; // how far above and below the bot the ground is looked for
const RING = 1; // the repair plan fills the ground this far around the footprint
const DEEPEST = 2; // how far below the level a column may lie, and still be filled
const HIGHEST = 1; // how far above it a column may stand, and still be cut
const ROUGH = 0.25; // of the columns, the blocks of filling and cutting a nearly level site may take
const GROUND = ['soil', 'loose', 'rock'];
// what stands on a site that has to stay: work of people, trees, water, crops
const KEPT = { built: 'built', trunk: 'tree', liquid: 'wet', farm: 'built' };
const WHY = {
    uneven: 'too uneven', built: 'something built there', tree: 'a tree in the way', wet: 'water or lava',
    unloaded: 'not loaded', zone: 'a protected zone',
};
// what a zone is asked about: a plank is what no farm, mine or lumber area may put down
const ASKED = 'oak_planks';

/**
 * How many layers of a template belong in the ground, so that its lowest corner lies at (ground + 1 - sink). The
 * door says where the floor is; without one, a bottom layer that is nearly all blocks is taken to be the floor.
 */
export function sinkOf(template) {
    const { size } = template;
    const names = template.palette.map(entry => parseEntry(entry));
    const indexes = decodeBlocks(template);
    let door = Infinity, floor = 0;
    indexes.forEach((index, i) => {
        const { name, properties } = names[index];
        const y = Math.floor(i / (size.x * size.z));
        if (name.endsWith('_door') && properties.half === 'lower') door = Math.min(door, y);
        if (y === 0 && name !== 'air' && name !== VOID) floor++;
    });
    if (door !== Infinity) return door;
    return floor > size.x * size.z * 0.8 ? 1 : 0;
}

// the ground of one column and what stands on it, or why it can not be told
function surveyColumn(readBlock, x, z, top, bottom) {
    const above = [];
    for (let y = top; y >= bottom; y--) {
        const block = readBlock(x, y, z);
        if (!block) return { unloaded: true };
        const nature = natureOf(block.name);
        if (GROUND.includes(nature))
            return y === top ? { uneven: true } : { surface: y, above };
        if (nature !== 'air') above.push({ y, name: block.name, nature });
    }
    return { uneven: true };
}

/**
 * The zones that refuse building anywhere in a box, and the build areas that open it. The verdict only changes at the
 * edge of a zone, so one cell between each two edges is asked.
 * @returns {{refused: string|null, opened: string|null}} names of zones.
 */
export function zonesOver(zones, dimension, box) {
    const near = zones.filter(zone => overlaps(zone.box, box));
    if (!near.some(zone => zone.kind === 'protected')) return { refused: null, opened: null };
    const samples = [0, 1, 2].map(i => {
        const edges = near.flatMap(zone => [Math.min(zone.box[0][i], zone.box[1][i]), Math.max(zone.box[0][i], zone.box[1][i]) + 1]);
        return [...new Set([box[0][i], ...edges.filter(edge => edge > box[0][i] && edge <= box[1][i])])];
    });
    let opened = null;
    for (const x of samples[0]) {
        for (const y of samples[1]) {
            for (const z of samples[2]) {
                const spot = { x, y, z };
                const said = verdict(zones, dimension, spot, { action: 'place', block: ASKED });
                if (!said.allowed) return { refused: said.zone.name, opened: null };
                const here = zonesAt(zones, dimension, spot);
                if (here.some(zone => zone.kind === 'protected'))
                    opened ??= here.find(zone => isWorkZone(zone) && zone.kind === 'build')?.name ?? null;
            }
        }
    }
    return { refused: null, opened };
}

// what one placement would take, or { why } it is not one
function judge(survey, shape, ox, oz) {
    const { size, sink } = shape;
    const columns = [];
    const heights = new Map();
    for (let dx = -RING; dx < size.x + RING; dx++) {
        for (let dz = -RING; dz < size.z + RING; dz++) {
            const column = survey(ox + dx, oz + dz);
            if (column.unloaded) return { why: 'unloaded' };
            if (column.uneven) return { why: 'uneven' };
            columns.push({ column, x: ox + dx, z: oz + dz, inside: dx >= 0 && dz >= 0 && dx < size.x && dz < size.z });
            heights.set(column.surface, (heights.get(column.surface) ?? 0) + 1);
        }
    }
    let level, most = 0;
    for (const [height, count] of heights) {
        if (count > most || (count === most && height < level)) [level, most] = [height, count];
    }
    const y = level + 1 - sink;
    const top = y + size.y - 1;
    let fill = 0, cut = 0;
    const clear = new Map();
    let box = null; // around what is to be cut or cleared
    const mark = (x, height, z) => {
        const spot = [x, height, z];
        box = box ? [box[0].map((v, i) => Math.min(v, spot[i])), box[1].map((v, i) => Math.max(v, spot[i]))] : [spot, spot];
    };
    for (const { column, x, z, inside } of columns) {
        const { surface, above } = column;
        if (surface < level - DEEPEST || surface > level + HIGHEST) return { why: 'uneven' };
        fill += Math.max(0, level - surface);
        if (inside && surface > level) {
            cut += surface - level;
            mark(x, surface, z);
        }
        for (const thing of above) {
            if (thing.y > top) continue;
            if (KEPT[thing.nature]) return { why: KEPT[thing.nature] };
            if (inside && thing.y >= y) {
                clear.set(thing.name, (clear.get(thing.name) ?? 0) + 1);
                mark(x, thing.y, z);
            }
        }
    }
    if (fill + cut > Math.max(4, columns.length * ROUGH)) return { why: 'uneven' };
    return { y, fill, cut, clear: Object.fromEntries(clear), box };
}

/**
 * The best places for a template around a spot. Each is { x, y, z, turns, side, fill, cut, clear, distance, zone },
 * x, y and z the lowest corner for repairPlan, box the corners around what is to be cut or cleared, zone the build area that opens it or null; best first, no two on the
 * same ground. rejected counts, by reason, the placements that were none.
 * @param {object} template
 * @param {(x: number, y: number, z: number) => object|null} readBlock
 * @param {object} options - around: the spot, block coordinates; turns: the turns to try; zones and dimension: as
 * zones.js takes them.
 */
export function findSites(template, readBlock, { around, radius = RADIUS, turns = [0, 1, 2, 3], zones = [], dimension }) {
    const sink = sinkOf(template);
    // each column is read once; an array, since a wide search asks for one a million times
    const out = radius + Math.max(template.size.x, template.size.z) + RING;
    const width = 2 * out + 1;
    const columns = new Array(width * width);
    const survey = (x, z) => columns[(x - around.x + out) * width + z - around.z + out] ??=
        surveyColumn(readBlock, x, z, around.y + LOOK, around.y - LOOK);
    const found = [];
    const rejected = {};
    const judged = new Map(); // turns of the same footprint find the same
    for (const turn of turns) {
        const turned = rotateTemplate(template, turn);
        const { size } = turned;
        const shape = { size, sink };
        const side = lie(template, turned, turn);
        const footprint = `${size.x}x${size.z}`;
        let places = judged.get(footprint);
        if (!places) {
            places = [];
            // the centre of the footprint stays within the radius
            const cx = around.x - Math.floor(size.x / 2), cz = around.z - Math.floor(size.z / 2);
            for (let ox = cx - radius; ox <= cx + radius; ox++) {
                for (let oz = cz - radius; oz <= cz + radius; oz++) {
                    const distance = Math.hypot(ox - cx, oz - cz);
                    if (distance > radius) continue;
                    const result = judge(survey, shape, ox, oz);
                    if (result.why) {
                        rejected[result.why] = (rejected[result.why] ?? 0) + 1;
                        continue;
                    }
                    const cleared = Object.values(result.clear).reduce((sum, n) => sum + n, 0);
                    places.push({ x: ox, z: oz, ...result, distance,
                        score: result.fill + 3 * result.cut + 0.5 * cleared + 0.2 * distance });
                }
            }
            judged.set(footprint, places);
        }
        for (const place of places) found.push({ ...place, turns: turn, side, size });
    }
    found.sort((a, b) => a.score - b.score || a.turns - b.turns);

    const sites = [], taken = [];
    const apart = (a, b) => a.x > b.x + b.size.x || b.x > a.x + a.size.x || a.z > b.z + b.size.z || b.z > a.z + a.size.z;
    for (const place of found) {
        if (sites.length === OFFERED) break;
        if (!taken.every(other => apart(place, other))) continue;
        const { x, y, z, size } = place;
        // asked only of what would be offered, as there are thousands of placements
        const over = zonesOver(zones, dimension, [[x - RING, y - 1, z - RING],
            [x + size.x - 1 + RING, y + size.y - 1, z + size.z - 1 + RING]]);
        if (over.refused) {
            rejected.zone = (rejected.zone ?? 0) + 1;
            continue;
        }
        taken.push(place);
        sites.push({ x, y, z, turns: place.turns, side: place.side, fill: place.fill, cut: place.cut,
            clear: place.clear, box: place.box, distance: Math.round(place.distance), zone: over.opened });
    }
    return { sites, rejected };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The answer of findSite. */
export function siteText(name, { sites, rejected }, radius) {
    if (sites.length === 0) {
        const reasons = Object.entries(rejected).sort((a, b) => b[1] - a[1]).slice(0, 3)
            .map(([why, n]) => `${WHY[why]} (${n})`).join(', ');
        return `There is no place for ${name} within ${radius} blocks. Most spots failed as: ${reasons}. ` +
            'Go somewhere flatter and ask again, or give a larger radius.';
    }
    const lines = sites.map((site, i) => {
        const work = [];
        if (site.fill > 0) work.push(`${plural(site.fill, 'block')} of ground to fill`);
        if (site.cut > 0) work.push(`${plural(site.cut, 'block')} of ground to cut`);
        const clear = Object.entries(site.clear).sort((a, b) => b[1] - a[1]);
        if (clear.length > 0)
            work.push(`to clear ${clear.slice(0, 4).map(([block, n]) => `${n} ${block}`).join(', ')}${clear.length > 4 ? ' and more' : ''}`);
        if (site.box) {
            const [low, high] = site.box;
            work.push(`which fillBlocks "air" ${low.join(' ')} to ${high.join(' ')} takes away before building`);
        }
        if (site.zone) work.push(`inside the build area "${site.zone}"`);
        return `${i + 1}. turns ${site.turns} (${site.side}), x ${site.x}, y ${site.y}, z ${site.z}, ` +
            `${site.distance} blocks away: ${work.join(', ') || 'level and clear'}.`;
    });
    return [`Places for ${name}, best first:`, ...lines,
        `repairPlan with name "${name}" and the turns, x, y, z of one shows the full plan; nothing is built before that is agreed.`].join('\n');
}
