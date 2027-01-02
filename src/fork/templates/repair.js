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
export const AROUND = 1; // how far around the footprint the ground is filled unless the owner wants more
export const LEVEL_REACH = 8; // how far around it a hollow is looked for, and can be levelled
const RIM = 3; // looked at beyond that, so that a hollow at the limit still has its far side
const BESIDE = 3; // a hollow that comes no nearer the footprint than this is not the building's
const RING = [2, 4]; // how far out the ground is looked at, to see what belongs there
const LOOK_UP = 4;
const SIDES_SHARE = 0.15; // of a hollow's columns, for a side to be named
const MAX_KINDS = 8;

// what needs a neighbour to stay where it is, placed after everything that stands by itself
const ATTACHED = /(_door|trapdoor|_bed|torch|_carpet|rail|_sign|_button|_pressure_plate|_banner|_head|_skull|_sapling)$|(^|soul_|copper_)lantern$|^(ladder|lever|bell|vine|glow_lichen|redstone_wire|repeater|comparator|tripwire|tripwire_hook|flower_pot|snow)$|^potted_/;
// what stands by itself but joins its neighbours, placed after them
const JOINING = /(_fence|_fence_gate|_wall|_pane|_bars)$/;
export const GRASSY = ['grass_block', 'podzol', 'mycelium', 'dirt_path'];
const GROUND = ['soil', 'loose', 'rock'];
// what can be found where a template wants it without anyone having built
const NATURAL = [...GROUND, 'plant', 'liquid', 'foliage'];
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

// the highest thing of a column that is not air, greenery or a liquid: { y, ground, liquid, wet }, wet being the
// height the liquid on it reaches. null when not loaded
function surfaceOf(readBlock, x, z, high, low) {
    let liquid, wet;
    for (let y = high; y >= low; y--) {
        const block = readBlock(x, y, z);
        if (!block) return null;
        const nature = natureOf(block.name);
        if (nature === 'liquid') {
            liquid = block.name === 'lava' ? 'lava' : liquid ?? 'water';
            wet ??= y;
        }
        if (['air', 'plant', 'liquid', 'foliage'].includes(nature)) continue;
        return { y, ground: isGround(block), liquid, wet };
    }
    return { y: low - 1, ground: true, liquid, wet, bottomless: true };
}

// the columns around the footprint, out to where the rim of a hollow would be, each with how far out it lies
function columnsAround(readBlock, origin, size, maxDepth) {
    const edge = LEVEL_REACH + RIM;
    const columns = [];
    for (let x = origin.x - edge; x < origin.x + size.x + edge; x++) {
        for (let z = origin.z - edge; z < origin.z + size.z + edge; z++) {
            const out = Math.max(origin.x - x, x - (origin.x + size.x - 1), origin.z - z, z - (origin.z + size.z - 1));
            if (out <= 0) continue;
            const surface = surfaceOf(readBlock, x, z, origin.y + LOOK_UP, origin.y - maxDepth);
            // ground that goes on above what is looked at is a hill, and says nothing about the level
            const hill = surface?.y === origin.y + LOOK_UP && isGround(readBlock(x, origin.y + LOOK_UP + 1, z));
            columns.push({ x, z, out, edge: out === edge, surface, hill });
        }
    }
    return columns;
}

const SIDEWAYS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const index = (columns) => new Map(columns.map(c => [`${c.x},${c.z}`, c]));

// water between farmland is there on purpose: to the rest it is land at the height of the water
function keepChannels(readBlock, columns) {
    return columns.map(c => {
        const { liquid, wet } = c.surface ?? {};
        const channel = liquid === 'water' && SIDEWAYS.some(([dx, dz]) => readBlock(c.x + dx, wet, c.z + dz)?.name === 'farmland');
        return channel ? { ...c, surface: { y: wet, ground: false } } : c;
    });
}

// how high water would stand on each column before it ran off: the border of what is looked at drains, and so does
// what is not loaded, while the building is a wall. Lowest first, each column handing its height on (a priority flood).
// Whatever the slope, only a closed depression ends up under water
function flood(columns) {
    const at = index(columns);
    const water = new Map();
    const waiting = new Map(); // height -> columns
    const add = (column, height) => {
        water.set(column, height);
        if (!waiting.has(height)) waiting.set(height, []);
        waiting.get(height).push(column);
    };
    for (const column of columns)
        if (column.edge || !column.surface) add(column, column.surface?.y ?? -Infinity);
    while (waiting.size > 0) {
        const lowest = Math.min(...waiting.keys());
        // the list grows while it is walked, with what is no higher
        for (const { x, z } of waiting.get(lowest)) {
            for (const [dx, dz] of SIDEWAYS) {
                const next = at.get(`${x + dx},${z + dz}`);
                if (next && !water.has(next)) add(next, Math.max(next.surface?.y ?? -Infinity, lowest));
            }
        }
        waiting.delete(lowest);
    }
    return water;
}

// the level of the land right around the footprint, what lies at each depth below it, and whether snow lies on it.
// It is read with the hollows filled, so that a crater can not drag it down, and only close by, so that higher land
// further off can not raise it
function surroundings(readBlock, columns, water) {
    const dry = columns.filter(c => c.surface?.ground && !c.surface.liquid && !c.surface.bottomless && !c.hill)
        .map(c => ({ x: c.x, z: c.z, out: c.out, top: c.surface.y, filled: water.get(c) }));
    const ring = dry.filter(c => c.out >= RING[0] && c.out <= RING[1]);
    const level = commonest((ring.length > 0 ? ring : dry).map(c => c.filled));
    // what the land is made of is read where it is whole
    const at_level = (list) => list.filter(c => c.filled === c.top && Math.abs(c.top - level) <= 1);
    const near = at_level(ring).length >= 8 ? at_level(ring) : at_level(dry);
    const layers = [];
    const soilAt = (depth) => {
        if (layers[depth] === undefined) {
            const names = near.map(c => readBlock(c.x, c.top - depth, c.z)).filter(isGround).map(b => b.name);
            layers[depth] = commonest(names) ?? (depth > 0 ? soilAt(depth - 1) : 'dirt');
        }
        return layers[depth];
    };
    const snowy = near.filter(c => readBlock(c.x, c.top + 1, c.z)?.name === 'snow').length * 2 > near.length;
    return { level, soilAt, snowy };
}

// what is missing in one column from start down to something firm. covered: the building or a higher cell lies on it
function columnFill(readBlock, land, surface, { x, z, start, covered }, maxDepth) {
    const column = { cells: [], deep: false, unloaded: false, wet: 0, lava: 0 };
    let y = start;
    for (; y > start - maxDepth; y--) {
        const block = readBlock(x, y, z);
        if (!block) {
            column.unloaded = true;
            return column;
        }
        if (isFirm(block)) return column;
        if (natureOf(block.name) === 'liquid') column[block.name === 'lava' ? 'lava' : 'wet']++;
        let name = land.soilAt(Math.max(0, surface - y));
        if (GRASSY.includes(name) && (covered || y < start)) name = 'dirt';
        column.cells.push({ x, y, z, entry: name });
    }
    const below = readBlock(x, y, z);
    column.deep = !!below && !isFirm(below);
    return column;
}

// snow on a column that was filled to the level of the land, where snow lies around
function snowOn(readBlock, land, surface, { x, z, start, covered }) {
    return land.snowy && !covered && start === surface && readBlock(x, start + 1, z)?.name === 'air'
        ? [{ x, y: start + 1, z, entry: 'snow' }] : [];
}

const SIDE_NAMES = ['north', 'east', 'south', 'west'];
// the side or sides of the footprint a column lies on
function sidesOf({ x, z }, origin, size) {
    const out = [origin.z - z, x - (origin.x + size.x - 1), z - (origin.z + size.z - 1), origin.x - x];
    const most = Math.max(...out);
    return SIDE_NAMES.filter((_, i) => out[i] === most);
}

// the pools of the flood: columns that water would stand on, joined side by side
function hollows(columns, water) {
    const at = index(columns);
    const pooled = (c) => !!c?.surface && water.get(c) > c.surface.y;
    const seen = new Set();
    const found = [];
    for (const first of columns) {
        if (seen.has(first) || !pooled(first)) continue;
        seen.add(first);
        const group = [first];
        for (let i = 0; i < group.length; i++) {
            for (const [dx, dz] of SIDEWAYS) {
                const next = at.get(`${group[i].x + dx},${group[i].z + dz}`);
                if (seen.has(next) || !pooled(next)) continue;
                seen.add(next);
                group.push(next);
            }
        }
        found.push(group);
    }
    return found;
}

// what lies hollow beyond the ring that is filled anyway: cells to set now, out to around, and what is left to ask
// about. The owner's yes is to what was asked about, so no other dip in reach is touched
function levelling(readBlock, land, columns, water, origin, size, { around, maxDepth }) {
    const now = [];
    const left = { cells: [], columns: 0, depth: 0, reach: 0, deep: 0, wet: 0, lava: 0, beyond: 0 };
    const sides = Object.fromEntries(SIDE_NAMES.map(side => [side, 0]));
    for (const group of hollows(columns, water)) {
        // each pool is filled to where it would run off
        const filled = group.filter(c => c.out > AROUND && c.surface.ground).map(c => {
            const top = water.get(c);
            const place = { x: c.x, z: c.z, start: top, covered: false };
            const column = columnFill(readBlock, land, top, place, maxDepth);
            if (column.cells.length > 0) column.cells.push(...snowOn(readBlock, land, top, place));
            return { ...c, column };
        }).filter(c => c.column.cells.length > 0);
        if (!group.some(c => c.out <= BESIDE)) continue;
        // one block of one column is how the land is, and not worth a question
        const lone = group.length === 1 && water.get(group[0]) - group[0].surface.y === 1;
        for (const { x, z, out, column } of filled) {
            if (out <= around) {
                now.push({ ...column, out });
                continue;
            }
            if (lone) continue;
            if (out > LEVEL_REACH) {
                left.beyond++;
                continue;
            }
            left.cells.push(...column.cells);
            left.columns++;
            left.depth = Math.max(left.depth, column.cells.filter(cell => cell.entry !== 'snow').length);
            left.reach = Math.max(left.reach, out);
            left.deep += Number(column.deep);
            left.wet += column.wet;
            left.lava += column.lava;
            for (const side of sidesOf({ x, z }, origin, size)) sides[side]++;
        }
    }
    // the far side first: what a call leaves undone then still lies beside the building, and is found again
    now.sort((a, b) => b.out - a.out);
    if (left.columns === 0) return { now, hollow: null };
    left.cells.sort(bottomUp);
    const named = SIDE_NAMES.filter(side => sides[side] >= left.columns * SIDES_SHARE);
    return { now, hollow: { ...left, sides: named, materials: soilCounts(left.cells) } };
}

const bottomUp = (a, b) => a.y - b.y || a.z - b.z || a.x - b.x;

// the cells missing under and around the footprint, column by column down to something firm, and what is hollow
// further out
function groundFill(readBlock, turned, wants, indexes, origin, maxDepth, around) {
    const { size } = turned;
    const columns = keepChannels(readBlock, columnsAround(readBlock, origin, size, maxDepth));
    const water = flood(columns);
    const pools = new Map(columns.filter(c => water.get(c) > c.surface?.y).map(c => [`${c.x},${c.z}`, water.get(c)]));
    const land = surroundings(readBlock, columns, water);
    const surface = land.level ?? origin.y - 1;
    const fill = { cells: [], columns: 0, depth: 0, surface, deep: 0, unloaded: 0, blind: land.level === undefined };
    const add = (column) => {
        if (column.unloaded) fill.unloaded++;
        if (column.cells.length === 0) return;
        fill.deep += Number(column.deep);
        fill.columns++;
        fill.depth = Math.max(fill.depth, column.cells.filter(cell => cell.entry !== 'snow').length);
        fill.cells.push(...column.cells);
    };
    const wanted = (x, y, z) => wants[indexes[(y * size.z + z) * size.x + x]].name;
    for (let z = -AROUND; z < size.z + AROUND; z++) {
        for (let x = -AROUND; x < size.x + AROUND; x++) {
            const inside = x >= 0 && x < size.x && z >= 0 && z < size.z;
            const bottom = inside ? wanted(x, 0, z) : VOID;
            // under a block of the template the ground starts below it, elsewhere the bottom layer is ground level.
            // A column of a pool is filled as high as the pool, or a step would stay between it and the rest
            const top = Math.max(surface, pools.get(`${origin.x + x},${origin.z + z}`) ?? surface);
            const start = Math.min(bottom === VOID ? origin.y : origin.y - 1, top);
            const covered = inside && (bottom !== VOID ||
                [1, 2].some(y => y < size.y && !['air', VOID].includes(wanted(x, y, z))));
            const place = { x: origin.x + x, z: origin.z + z, start, covered };
            const column = columnFill(readBlock, land, top, place, maxDepth);
            if (column.cells.length > 0) column.cells.push(...snowOn(readBlock, land, top, place));
            add(column);
        }
    }
    const ring = fill.cells.splice(0);
    let hollow = null;
    if (land.level !== undefined) {
        const level = levelling(readBlock, land, columns, water, origin, size, { around, maxDepth });
        level.now.forEach(add);
        hollow = level.hollow;
    }
    // bottom up, and in a layer the order the columns were added in
    fill.cells.push(...ring);
    fill.cells.sort((a, b) => a.y - b.y);
    return { ...fill, hollow };
}

const tallied = (names) => names.reduce((tally, name) => ({ ...tally, [name]: (tally[name] ?? 0) + 1 }), {});
const plain = (name) => name.replaceAll('_', ' ');
// grass grows onto dirt by itself and can hardly be carried
const soilCounts = (cells) => tallied(cells.map(cell => GRASSY.includes(cell.entry) ? 'dirt' : cell.entry));
function listCounts(tally) {
    const keys = Object.keys(tally).sort((a, b) => tally[b] - tally[a]);
    const shown = keys.slice(0, MAX_KINDS).map(key => `${tally[key]} ${plain(key)}`).join(', ');
    return keys.length > MAX_KINDS ? `${shown} and ${keys.length - MAX_KINDS} more kinds` : shown;
}

// how the template lies, told by its door if it has one
export function lie(template, turned, turns) {
    const front = turned.learned?.front;
    if (front) return `front to the ${front}`;
    const door = turned.palette.map(parseEntry)
        .find(b => b.name.endsWith('_door') && b.properties.half === 'lower' && DOOR_SIDES[b.properties.facing]);
    if (door) return `door on the ${DOOR_SIDES[door.properties.facing]} side`;
    return ['as it is stored', 'turned a quarter clockwise', 'turned half round', 'turned a quarter anticlockwise'][turns];
}

// said as a finding and a question: levelling land is not part of a repair until the owner says so
function hollowLine({ sides, columns, depth, cells, materials, reach, deep, wet, lava, beyond }) {
    const named = sides.length > 1 ? `${sides.slice(0, -1).join(', ')} and ${sides.at(-1)}` : sides[0];
    const where = sides.length === 4 ? 'all round' : named ? `on the ${named} side` : 'in places';
    let line = `Beside it the ground is hollowed ${where}: ${columns} columns, up to ${depth} deep, ` +
        `${cells.length} blocks to level (${listCounts(materials)}).`;
    if (wet > 0) line += ` ${wet} of them would go into water.`;
    if (lava > 0) line += ` ${lava} of them would go into lava.`;
    if (deep > 0) line += ` It goes on deeper in ${deep} columns.`;
    if (beyond > 0) line += ` ${beyond} columns lie more than ${LEVEL_REACH} blocks out and are not counted.`;
    return `${line} Not in this plan: ask the owner whether to level it, and only on a yes give repairBuild around ${reach}.`;
}

function planText(plan, how) {
    const { origin, counts, place, replace, extra, debris, ground, materials, unsure, building } = plan;
    const corner = `lowest corner (${origin.x}, ${origin.y}, ${origin.z})`;
    const lines = [building
        ? `Building ${plan.name}, ${how}, ${corner}: nothing of it stands yet, ${place.length} of its ${counts.blocks} blocks ` +
            `to set${replace.length ? `, ${replace.length} places hold something else` : ''}.`
        : `This is ${plan.name}, ${how}, ${corner}. ` +
            `${counts.stands} of its ${counts.blocks} blocks stand, ${place.length} are missing` +
            `${replace.length ? `, ${replace.length} differ` : ''}.`];
    if (place.length === 0 && ground.cells.length === 0 && replace.length === 0) lines.push('Nothing needs repair.');
    if (ground.cells.length > 0)
        lines.push(`First the ground, missing in ${ground.columns} columns, up to ${ground.depth} deep: ${listCounts(materials.ground)}.`);
    const items = listCounts(materials.items);
    if (place.length > 0 && items) lines.push(`${building ? 'It takes' : 'To put back'}: ${items}.`);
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
    // the question about the ground is never what gets cut
    const asked = plan.hollow ? `\n${hollowLine(plan.hollow)}` : '';
    const room = MAX_TEXT - asked.length;
    return (text.length > room ? `${text.slice(0, room - 3)}...` : text) + asked;
}

/**
 * What it takes to make the world match a template placed as { turns, origin }, a match of fit.js:
 * { ok, name, turns, origin, size, counts, place, replace, extra, debris, ground, hollow, materials, unsure, text }.
 * ground.cells and then place are to be set in their order; replace needs the owner's word; extra and debris are
 * only listed. doubt is a sentence about the match itself, such as the text of identify when two are close. around
 * is how far out the ground is levelled, up to LEVEL_REACH, and it takes the owner's word to be more than AROUND;
 * building says that nothing of the template has been built yet, so this is a build and not a repair;
 * hollow is what lies hollow beyond it, { columns, depth, cells, sides, materials, reach, ... }, or null.
 */
export function repairPlan(template, placement, readBlock,
    { itemExists, maxDepth = MAX_DEPTH, doubt, around = AROUND } = {}) {
    try {
        const { turns, origin } = placement ?? {};
        if (!Number.isInteger(turns) || !['x', 'y', 'z'].every(a => Number.isInteger(origin?.[a])))
            return { ok: false, error: 'A repair plan needs the turn and the lowest corner of the placement.' };
        const turned = rotateTemplate(template, turns);
        const { size } = turned;
        const wants = turned.palette.map(parseEntry);
        const indexes = decodeBlocks(turned);
        const signs = new Map((turned.signs ?? []).map(({ x, y, z, front, back }) => [`${x},${y},${z}`, { front, back }]));

        const ground = groundFill(readBlock, turned, wants, indexes, origin, maxDepth,
            Math.min(Math.max(around, AROUND), LEVEL_REACH));
        const place = [], replace = [], extra = [], debris = [];
        const counts = { blocks: 0, stands: 0, kin: 0, unloaded: 0 };
        let made = 0; // standing blocks that somebody put there, which the ground that was there already is not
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
                if (at.y > ground.surface || !NATURAL.includes(natureOf(want.name))) made++;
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
        const soil = soilCounts(ground.cells);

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
            building: made === 0 && place.length > 0,
            place: ordered, replace, extra, debris,
            ground: { cells: ground.cells, columns: ground.columns, depth: ground.depth, surface: ground.surface },
            hollow: ground.hollow,
            materials: { items, not_items, ground: soil },
            unsure,
        };
        plan.text = planText(plan, lie(template, turned, turns));
        return plan;
    } catch (err) {
        return { ok: false, error: `Could not plan the repair: ${err.message}` };
    }
}
