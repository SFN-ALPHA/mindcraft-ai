// What it takes to make the world match a template that was found in it (fit.js): the ground to fill, the blocks to
// place in an order a builder can follow, and what differs, which is left alone until the owner says. Pure: the
// world is only read through readBlock, and nothing here changes it.
// See docs/design/structures.md, "Finding the reference and listing a repair".

import { matchCell } from './fit.js';
import { natureOf } from './natural.js';
import { rotateTemplate } from './rotate.js';
import { decodeBlocks, formatEntry, materialsFor, parseEntry, VOID } from './template.js';

export const MAX_TEXT = 1500;
const MAX_DEPTH = 8;
const AROUND = 1; // how far around the footprint the ground is filled
const RING = [2, 4]; // how far out the ground is looked at, to see what belongs there
const MAX_KINDS = 8;

// what needs a neighbour to stay where it is, placed after everything that stands by itself
const ATTACHED = /(_door|trapdoor|_bed|torch|_carpet|rail|_sign|_button|_pressure_plate|_banner|_head|_skull|_sapling)$|(^|soul_|copper_)lantern$|^(ladder|lever|bell|vine|glow_lichen|redstone_wire|repeater|comparator|tripwire|tripwire_hook|flower_pot|snow)$|^potted_/;
// what stands by itself but joins its neighbours, placed after them
const JOINING = /(_fence|_fence_gate|_wall|_pane|_bars)$/;
export const GRASSY = ['grass_block', 'podzol', 'mycelium', 'dirt_path'];
const GROUND = ['soil', 'loose', 'rock'];
const DOOR_SIDES = { north: 'south', south: 'north', east: 'west', west: 'east' };

const isGround = (block) => !!block && block.name !== 'snow' && GROUND.includes(natureOf(block.name));
// what would hold a block placed on it
const isFirm = (block) => !['air', 'plant', 'liquid'].includes(natureOf(block.name));

const isAttached = (name) => ATTACHED.test(name) || ['plant', 'farm'].includes(natureOf(name)) && name !== 'farmland';

function buildOrder(a, b) {
    return a.stage - b.stage || a.y - b.y || a.joins - b.joins || a.z - b.z || a.x - b.x;
}

const commonest = (values) => {
    const tally = new Map();
    for (const value of values) tally.set(value, (tally.get(value) ?? 0) + 1);
    let best;
    for (const [value, count] of tally) {
        if (best === undefined || count > tally.get(best) || (count === tally.get(best) && value > best)) best = value;
    }
    return best;
};

// the level of the land around the footprint, what lies at each depth below it, and whether snow lies on it
function surroundings(readBlock, origin, size, maxDepth) {
    const columns = [];
    for (let x = origin.x - RING[1]; x < origin.x + size.x + RING[1]; x++) {
        for (let z = origin.z - RING[1]; z < origin.z + size.z + RING[1]; z++) {
            const out = Math.max(origin.x - x, x - (origin.x + size.x - 1), origin.z - z, z - (origin.z + size.z - 1));
            if (out < RING[0]) continue;
            for (let y = origin.y + 4; y >= origin.y - maxDepth; y--) {
                const block = readBlock(x, y, z);
                if (!block) break;
                if (!isGround(block)) continue;
                columns.push({ x, z, top: y, snow: readBlock(x, y + 1, z)?.name === 'snow' });
                break;
            }
        }
    }
    const level = commonest(columns.map(c => c.top));
    const near = columns.filter(c => Math.abs(c.top - level) <= 1);
    const layers = [];
    const soilAt = (depth) => {
        if (layers[depth] === undefined) {
            const names = near.map(c => readBlock(c.x, c.top - depth, c.z)).filter(isGround).map(b => b.name);
            layers[depth] = commonest(names) ?? (depth > 0 ? soilAt(depth - 1) : 'dirt');
        }
        return layers[depth];
    };
    return { level, soilAt, snowy: near.filter(c => c.snow).length * 2 > near.length };
}

// the cells missing under and right around the footprint, column by column down to something firm
function groundFill(readBlock, turned, wants, indexes, origin, maxDepth) {
    const { size } = turned;
    const land = surroundings(readBlock, origin, size, maxDepth);
    const surface = land.level ?? origin.y - 1;
    const fill = { cells: [], columns: 0, depth: 0, surface, deep: 0, unloaded: 0, blind: land.level === undefined };
    const wanted = (x, y, z) => wants[indexes[(y * size.z + z) * size.x + x]].name;
    for (let z = -AROUND; z < size.z + AROUND; z++) {
        for (let x = -AROUND; x < size.x + AROUND; x++) {
            const inside = x >= 0 && x < size.x && z >= 0 && z < size.z;
            const bottom = inside ? wanted(x, 0, z) : VOID;
            // under a block of the template the ground starts below it, elsewhere the bottom layer is ground level
            const start = Math.min(bottom === VOID ? origin.y : origin.y - 1, surface);
            const covered = inside && (bottom !== VOID ||
                [1, 2].some(y => y < size.y && !['air', VOID].includes(wanted(x, y, z))));
            const column = [];
            let y = start;
            let firm = false;
            for (; y > start - maxDepth; y--) {
                const block = readBlock(origin.x + x, y, origin.z + z);
                if (!block) {
                    fill.unloaded++;
                    break;
                }
                if (isFirm(block)) {
                    firm = true;
                    break;
                }
                let name = land.soilAt(Math.max(0, surface - y));
                if (GRASSY.includes(name) && (covered || y < start)) name = 'dirt';
                column.push({ x: origin.x + x, y, z: origin.z + z, entry: name });
            }
            if (column.length === 0) continue;
            if (!firm && y <= start - maxDepth) {
                const below = readBlock(origin.x + x, y, origin.z + z);
                if (below && !isFirm(below)) fill.deep++;
            }
            fill.columns++;
            fill.depth = Math.max(fill.depth, column.length);
            fill.cells.push(...column);
            const above = { x: origin.x + x, y: start + 1, z: origin.z + z };
            if (land.snowy && !covered && start === surface && readBlock(above.x, above.y, above.z)?.name === 'air')
                fill.cells.push({ ...above, entry: 'snow' });
        }
    }
    fill.cells.sort((a, b) => a.y - b.y || a.z - b.z || a.x - b.x);
    return fill;
}

const tallied = (names) => names.reduce((tally, name) => ({ ...tally, [name]: (tally[name] ?? 0) + 1 }), {});
const plain = (name) => name.replaceAll('_', ' ');
function listCounts(tally) {
    const keys = Object.keys(tally).sort((a, b) => tally[b] - tally[a]);
    const shown = keys.slice(0, MAX_KINDS).map(key => `${tally[key]} ${plain(key)}`).join(', ');
    return keys.length > MAX_KINDS ? `${shown} and ${keys.length - MAX_KINDS} more kinds` : shown;
}

// how the template lies, told by its door if it has one
function lie(template, turned, turns) {
    const front = turned.learned?.front;
    if (front) return `front to the ${front}`;
    const door = turned.palette.map(parseEntry)
        .find(b => b.name.endsWith('_door') && b.properties.half === 'lower' && DOOR_SIDES[b.properties.facing]);
    if (door) return `door on the ${DOOR_SIDES[door.properties.facing]} side`;
    return ['as it is stored', 'turned a quarter clockwise', 'turned half round', 'turned a quarter anticlockwise'][turns];
}

function planText(plan, how) {
    const { origin, counts, place, replace, extra, debris, ground, materials, unsure } = plan;
    const lines = [`This is ${plan.name}, ${how}, lowest corner (${origin.x}, ${origin.y}, ${origin.z}). ` +
        `${counts.stands} of its ${counts.blocks} blocks stand, ${place.length} are missing` +
        `${replace.length ? `, ${replace.length} differ` : ''}.`];
    if (place.length === 0 && ground.cells.length === 0 && replace.length === 0) lines.push('Nothing needs repair.');
    if (ground.cells.length > 0)
        lines.push(`First the ground, missing in ${ground.columns} columns, up to ${ground.depth} deep: ${listCounts(materials.ground)}.`);
    const items = listCounts(materials.items);
    if (place.length > 0 && items) lines.push(`To put back: ${items}.`);
    const loose = { ...materials.not_items };
    delete loose.air;
    if (Object.keys(loose).length > 0) lines.push(`Also wanted but not items: ${listCounts(loose)}.`);
    const dig = place.filter(cell => cell.clear && !['plant', 'liquid'].includes(natureOf(cell.clear)));
    if (dig.length > 0) lines.push(`Dig out first where blocks go: ${listCounts(tallied(dig.map(c => c.clear)))}.`);
    if (replace.length > 0) {
        const examples = replace.slice(0, 3).map(cell => {
            const want = parseEntry(cell.entry).name, have = parseEntry(cell.found).name;
            const what = want === have ? `${plain(have)} turned wrong` : `${plain(have)} for ${plain(want)}`;
            return `${what} at (${cell.x}, ${cell.y}, ${cell.z})`;
        });
        lines.push(`Left as it is until you say, since you may have changed it: ${replace.length} blocks, such as ${examples.join('; ')}.`);
    }
    if (extra.length > 0)
        lines.push(`Not in the template and not removed: ${listCounts(tallied(extra.map(c => parseEntry(c.found).name)))}.`);
    if (debris.length > 0)
        lines.push(`Natural blocks where it should be empty: ${listCounts(tallied(debris.map(c => parseEntry(c.found).name)))}.`);
    if (unsure.length > 0) lines.push(`Unsure: ${unsure.join(' ')}`);
    const text = lines.join('\n');
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 3)}...` : text;
}

/**
 * What it takes to make the world match a template placed as { turns, origin }, a match of fit.js:
 * { ok, name, turns, origin, size, counts, place, replace, extra, debris, ground, materials, unsure, text }.
 * ground.cells and then place are to be set in their order; replace needs the owner's word; extra and debris are
 * only listed. doubt is a sentence about the match itself, such as the text of identify when two are close.
 */
export function repairPlan(template, placement, readBlock, { itemExists, maxDepth = MAX_DEPTH, doubt } = {}) {
    try {
        const { turns, origin } = placement ?? {};
        if (!Number.isInteger(turns) || !['x', 'y', 'z'].every(a => Number.isInteger(origin?.[a])))
            return { ok: false, error: 'A repair plan needs the turn and the lowest corner of the placement.' };
        const turned = rotateTemplate(template, turns);
        const { size } = turned;
        const wants = turned.palette.map(parseEntry);
        const indexes = decodeBlocks(turned);
        const signs = new Map((turned.signs ?? []).map(({ x, y, z, front, back }) => [`${x},${y},${z}`, { front, back }]));

        const ground = groundFill(readBlock, turned, wants, indexes, origin, maxDepth);
        const place = [], replace = [], extra = [], debris = [];
        const counts = { blocks: 0, stands: 0, kin: 0, unloaded: 0 };
        indexes.forEach((index, i) => {
            const want = wants[index];
            if (want.name === VOID) return;
            const local = [i % size.x, Math.floor(i / (size.x * size.z)), Math.floor(i / size.x) % size.z];
            const at = { x: origin.x + local[0], y: origin.y + local[1], z: origin.z + local[2] };
            if (want.name !== 'air') counts.blocks++;
            const block = readBlock(at.x, at.y, at.z);
            const found = matchCell(want, block);
            if (found === 'unloaded') {
                counts.unloaded++;
                return;
            }
            const entry = turned.palette[index];
            const standing = formatEntry(block.name, block.properties);
            if (found === 'same' || found === 'kin') {
                counts.stands++;
                if (found === 'kin') counts.kin++;
            } else if (found === 'missing') {
                const sign = signs.get(local.join(','));
                place.push({ ...at, entry, ...(standing !== 'air' && { clear: block.name }), ...(sign && { sign }) });
            } else if (found === 'other' || found === 'turned') {
                replace.push({ ...at, entry, found: standing, kind: found });
            } else if (found === 'extra') {
                extra.push({ ...at, found: standing });
            } else if (standing !== 'air' && at.y > ground.surface) {
                debris.push({ ...at, found: standing });
            }
        });

        const ordered = place.map(cell => {
            const { name } = parseEntry(cell.entry);
            return { cell, x: cell.x, y: cell.y, z: cell.z, stage: Number(isAttached(name)), joins: Number(JOINING.test(name)) };
        }).sort(buildOrder).map(one => one.cell);

        const entries = ordered.map(cell => cell.entry);
        const { items, not_items } = materialsFor({ palette: entries, blocks: entries.map((_, i) => [1, i]) }, itemExists);
        // grass grows onto dirt by itself and can hardly be carried
        const soil = tallied(ground.cells.map(cell => GRASSY.includes(cell.entry) ? 'dirt' : cell.entry));

        const unsure = [];
        if (doubt) unsure.push(doubt.slice(0, 500));
        const hidden = counts.unloaded + ground.unloaded;
        if (hidden > 0) unsure.push(`${hidden} positions are not loaded and are left out. Go closer and plan again.`);
        if (ground.deep > 0) unsure.push(`The hole goes on below ${maxDepth} blocks in ${ground.deep} columns.`);
        if (ground.blind) unsure.push('I see no ground around it, so the fill is a guess.');

        const plan = {
            ok: true,
            name: template.name,
            turns, origin: { ...origin }, size, counts,
            place: ordered, replace, extra, debris,
            ground: { cells: ground.cells, columns: ground.columns, depth: ground.depth, surface: ground.surface },
            materials: { items, not_items, ground: soil },
            unsure,
        };
        plan.text = planText(plan, lie(template, turned, turns));
        return plan;
    } catch (err) {
        return { ok: false, error: `Could not plan the repair: ${err.message}` };
    }
}
