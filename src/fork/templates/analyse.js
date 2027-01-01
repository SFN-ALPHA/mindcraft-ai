// Telling a build from its surroundings. Every block of a box goes into one of three heaps: built, surroundings, or
// in doubt. Code finds the facts and the doubts; the model asks the owner about them, and nothing is decided for the
// owner (doubts.js holds the questions, readback.js what is said before saving). No game in here: the world is read
// through the same readBlock(x, y, z) that template.js describes.

import { isAmbient, PATH_NAMES, natureOf } from './natural.js';
import {
    boxOf, clumps, CORNERS, EDGES, enclosure, FACES, grow, groundAround, inside, key, keyOf, passable, positionsIn,
    treeAt, volumeOf, worldView,
} from './scene.js';
import { MAX_VOLUME } from './template.js';

export const MAX_GROWN = 6000;

// how far from the walls, in blocks, something is still close enough to ask about
const NEAR = 3;
const NEAR_TREE = 4;
const NEAR_PLANT = 2;
const NEAR_APART = 5;
const MAX_FOUNDATION = 8;

export const SIDES = { south: [0, 1], east: [1, 0], north: [0, -1], west: [-1, 0] };
const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
export const number = (n) => WORDS[n] ?? String(n);
export const plain = (name) => name.replaceAll('_', ' ');
export const a = (word) => `${/^[aeiou]/.test(word) ? 'an' : 'a'} ${word}`;

const isCorner = (p) => ['x', 'y', 'z'].every(axis => Number.isFinite(p?.[axis]));
const floored = (p) => ({ x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z) });
const fail = (error) => ({ ok: false, error });

/** How many blocks a position stands out from a box, seen from above, and on which side. 0 is inside it. */
export function offsetFrom(box, p) {
    const out = {
        south: p.z - box.max.z,
        east: p.x - box.max.x,
        north: box.min.z - p.z,
        west: box.min.x - p.x,
    };
    const side = Object.keys(out).reduce((best, next) => out[next] > out[best] ? next : best);
    return out[side] > 0 ? { distance: out[side], side } : { distance: 0, side: null };
}

/** Where some cells are, relative to the walls of the build, as words. */
export function placeOf(cells, walls, floor) {
    let best = null;
    for (const cell of cells) {
        const offset = offsetFrom(walls, cell);
        if (!best || offset.distance < best.distance) best = offset;
        if (best.distance === 0) break;
    }
    if (best.distance === 0) {
        if (cells.every(cell => cell.y <= floor)) return { ...best, where: 'under the floor' };
        return { ...best, where: 'inside it' };
    }
    const where = best.distance === 1 ? `against the ${best.side} wall` : `${number(best.distance)} blocks from the ${best.side} wall`;
    return { ...best, where };
}

// ---- entrances and front ----

const solid = (view, x, y, z) => {
    const cell = view(x, y, z);
    return !!cell && !passable(cell);
};
const empty = (view, x, y, z) => {
    const cell = view(x, y, z);
    return !!cell && passable(cell);
};

// a gap in a wall, one or two wide and at least two high under a lintel, with a floor in it and beside it
function doorways(view, box) {
    const found = [];
    for (const p of positionsIn(box)) {
        const { x, y, z } = p;
        if (!empty(view, x, y, z) || !empty(view, x, y + 1, z) || !solid(view, x, y - 1, z) || !solid(view, x, y + 2, z)) continue;
        for (const [axis, along] of [['z', [1, 0]], ['x', [0, 1]]]) {
            const [sx, sz] = along;
            const [px, pz] = [sz, sx];
            const jamb = (n) => solid(view, x + sx * n, y, z + sz * n) && solid(view, x + sx * n, y + 1, z + sz * n);
            const gap = (n) => empty(view, x + sx * n, y, z + sz * n) && empty(view, x + sx * n, y + 1, z + sz * n);
            if (!(jamb(-1) && (jamb(1) || (gap(1) && jamb(2)))) && !(jamb(1) && gap(-1) && jamb(-2))) continue;
            const passage = [-1, 1].every(n => empty(view, x + px * n, y, z + pz * n) && empty(view, x + px * n, y + 1, z + pz * n));
            const floored_side = [-1, 1].some(n => solid(view, x + px * n, y - 1, z + pz * n));
            if (passage && floored_side) found.push({ x, y, z, axis, type: 'doorway', name: 'air' });
        }
    }
    return found;
}

function findEntrances(view, box, walls, cells) {
    const doors = cells
        .filter(c => (c.name.endsWith('_door') && c.properties.half !== 'upper') || c.name.endsWith('_fence_gate'))
        .map(c => ({
            x: c.x, y: c.y, z: c.z, name: c.name,
            type: c.name.endsWith('_door') ? 'door' : 'gate',
            axis: ['east', 'west'].includes(c.properties.facing) ? 'x' : 'z',
        }));
    const gaps = doorways(view, box);
    const blocked = new Set(gaps.flatMap(g => [keyOf(g), key(g.x, g.y + 1, g.z)]));
    const { reached, shut } = enclosure(view, box, blocked);
    const enclosed = new Set(shut.map(keyOf));

    const found = [];
    for (const opening of [...doors, ...gaps]) {
        const { x, y, z, axis } = opening;
        const sides = (axis === 'z' ? ['north', 'south'] : ['west', 'east']).map(side => {
            const [dx, dz] = SIDES[side];
            const has = (set) => set.has(key(x + dx, y, z + dz)) || set.has(key(x + dx, y + 1, z + dz));
            return { side, open: has(reached), shut: has(enclosed) };
        });
        const outer = sides.filter(s => s.open && !s.shut);
        let side = null;
        if (outer.length === 1) {
            side = outer[0].side;
        } else if (outer.length === 2 && shut.length === 0 && opening.type !== 'doorway') {
            // nothing is shut in, as in a roofless or half open build: a door in the outer wall still counts
            side = sides.map(s => s.side).find(name => {
                const [dx, dz] = SIDES[name];
                return offsetFrom(walls, { x: x + dx, z: z + dz }).distance > 0;
            }) ?? null;
        }
        if (side) found.push({ x, y, z, side, type: opening.type, name: opening.name });
    }

    // two doors or gaps side by side are one entrance
    const entrances = [];
    for (const entrance of found.sort((p, q) => p.y - q.y || p.z - q.z || p.x - q.x)) {
        const beside = entrances.find(e => e.side === entrance.side && e.type === entrance.type && e.y === entrance.y &&
            Math.abs(e.x - entrance.x) + Math.abs(e.z - entrance.z) <= e.width);
        if (beside) beside.width++;
        else entrances.push({ ...entrance, width: 1 });
    }
    return { entrances, shut };
}

/**
 * The side that is most likely the front: { side, clear, by, candidates }. clear is false when two answers are
 * likely. The owner's position settles it when they stand outside the build and not too far from it.
 */
export function chooseFront(entrances, walls, owner, level) {
    const low = entrances.filter(e => e.y <= level + 3);
    const used = low.length > 0 ? low : entrances;
    const order = Object.keys(SIDES);
    const widths = {};
    for (const entrance of used) widths[entrance.side] = (widths[entrance.side] ?? 0) + entrance.width;
    const candidates = Object.keys(widths).sort((p, q) => widths[q] - widths[p] || order.indexOf(p) - order.indexOf(q));

    const outside = isCorner(owner) ? offsetFrom(walls, owner) : null;
    const settles = outside && outside.distance > 0 && outside.distance <= 32;
    if (candidates.length === 0)
        return { side: settles ? outside.side : null, clear: false, by: settles ? 'owner' : null, candidates };
    if (candidates.length === 1) return { side: candidates[0], clear: true, by: 'entrance', candidates };
    if (settles) {
        const away = (e) => Math.hypot(e.x - owner.x, e.z - owner.z);
        const nearest = [...used].sort((p, q) => away(p) - away(q))[0];
        return { side: nearest.side, clear: true, by: 'owner', candidates };
    }
    return { side: candidates[0], clear: widths[candidates[0]] > widths[candidates[1]], by: 'entrance', candidates };
}

/** The doorstep of a front: the position a copy is placed by. */
export function anchorFor(side, entrances, walls, floor) {
    if (!side) return null;
    const [dx, dz] = SIDES[side];
    const entrance = entrances.filter(e => e.side === side).sort((p, q) => p.y - q.y || q.width - p.width)[0];
    if (entrance) return { x: entrance.x + dx, y: entrance.y, z: entrance.z + dz };
    const middle = (axis) => Math.floor((walls.min[axis] + walls.max[axis]) / 2);
    return {
        x: dx === 0 ? middle('x') : (dx > 0 ? walls.max.x + 1 : walls.min.x - 1),
        y: floor + 1,
        z: dz === 0 ? middle('z') : (dz > 0 ? walls.max.z + 1 : walls.min.z - 1),
    };
}

// ---- storeys ----

// the heights people stand at under a roof, as the y of the floor block
function findFloors(view, walls, box) {
    const area = Math.max(1, (walls.max.x - walls.min.x - 1) * (walls.max.z - walls.min.z - 1));
    const counts = new Map();
    for (let z = walls.min.z; z <= walls.max.z; z++) {
        for (let x = walls.min.x; x <= walls.max.x; x++) {
            let roofed = false;
            for (let y = box.max.y; y > box.min.y; y--) {
                if (roofed && empty(view, x, y, z) && empty(view, x, y + 1, z) && solid(view, x, y - 1, z))
                    counts.set(y - 1, (counts.get(y - 1) ?? 0) + 1);
                const cell = view(x, y, z);
                // leaves overhead are not a roof
                if (cell && (cell.nature === 'built' || cell.nature === 'rock') && !passable(cell)) roofed = true;
            }
        }
    }
    const least = Math.max(3, Math.ceil(area / 4));
    const floors = [];
    // the fullest height first, and nothing within a room's height of one already taken
    for (const [y] of [...counts].filter(([, n]) => n >= least).sort((p, q) => q[1] - p[1] || p[0] - q[0])) {
        if (floors.every(taken => Math.abs(taken - y) >= 3)) floors.push(y);
    }
    return floors.sort((p, q) => p - q);
}

// ---- the three heaps ----

// how a group of natural blocks above the ground stands to what is built
function standing(view, clump, isBuilt, box) {
    const members = new Set(clump.map(keyOf));
    const beside = new Set();
    let stacked = false, continues = false;
    for (const cell of clump) {
        for (const [dx, dy, dz] of FACES) {
            const next = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
            if (members.has(keyOf(next))) continue;
            if (isBuilt(next)) {
                beside.add(key(dx, dy, dz));
                if (dy !== 0) stacked = true;
            } else if (dy === 0 && !inside(box, next)) {
                const out = view(next.x, next.y, next.z);
                if (out && out.name === cell.name) continues = true;
            }
        }
    }
    const heights = clump.map(cell => cell.y);
    return { stacked, continues, sides: beside.size, tall: Math.max(...heights) - Math.min(...heights) + 1 };
}

const SOFT = ['soil', 'loose'];

/**
 * Sorts the blocks of the box between two corners. Returns { ok: true, ... } with the three heaps, the ground, the
 * floors, the entrances, the front and the doubts, or { ok: false, error }. owner is where the owner stands;
 * joined, from growBox, holds the positions of the build that was pointed at, so that other things are asked about.
 */
export function analyseBox(readBlock, corner1, corner2, { owner, joined } = {}) {
    if (typeof readBlock !== 'function') return fail('There is no way to read the world.');
    if (!isCorner(corner1) || !isCorner(corner2)) return fail('Both corners need x, y and z coordinates.');
    const box = boxOf([floored(corner1), floored(corner2)]);
    if (volumeOf(box) > MAX_VOLUME)
        return fail(`The box is too large to look at (${volumeOf(box)} blocks, the limit is ${MAX_VOLUME}). Choose corners closer together.`);
    try {
        return sortBox(worldView(readBlock), readBlock, box, { owner, joined });
    } catch (err) {
        return fail(`Could not look at the build: ${err.message}`);
    }
}

function sortBox(view, readBlock, box, { owner, joined }) {
    const cells = [];
    let unloaded = 0;
    for (const p of positionsIn(box)) {
        const cell = view(p.x, p.y, p.z);
        if (!cell) unloaded++;
        else if (cell.nature !== 'air') cells.push(cell);
    }
    if (cells.length === 0) {
        return fail(unloaded > 0
            ? `${unloaded} positions of that box are not loaded and the rest is air. Go closer and look again.`
            : 'There is nothing but air in that box. Check the corner coordinates.');
    }

    const ground = groundAround(view, box);
    const level = ground.level ?? box.min.y - 1;
    const built = new Set(cells.filter(c => c.nature === 'built').map(keyOf));
    const isBuilt = (p) => built.has(keyOf(p));
    const surroundings = new Set();
    const known = new Map();
    const trees = new Map();
    for (const cell of cells) {
        if (cell.nature !== 'trunk') continue;
        const tree = treeAt(view, cell, known);
        if (tree) trees.set(keyOf(tree.logs[0]), tree);
    }
    const isTreeLog = (cell) => cell.nature === 'trunk' && !!known.get(keyOf(cell));

    // natural material standing above the ground: part of the build, terrain, or neither yet
    const standingCells = cells.filter(c => c.y > level && ['soil', 'loose', 'rock', 'trunk'].includes(c.nature) && !isTreeLog(c));
    let open = clumps(standingCells, FACES, (p, q) => p.name === q.name || (p.nature === 'soil' && q.nature === 'soil'));
    // taking one group can make its neighbour part of the build too, so go round until nothing changes
    for (let changed = true; changed;) {
        changed = false;
        open = open.filter(clump => {
            const { stacked, continues, sides, tall } = standing(view, clump, isBuilt, box);
            if (continues) {
                for (const cell of clump) surroundings.add(keyOf(cell));
                return false;
            }
            if (stacked || (!SOFT.includes(clump[0].nature) && (tall >= 3 || sides >= 2))) {
                for (const cell of clump) built.add(keyOf(cell));
                changed = true;
                return false;
            }
            return true;
        });
    }

    // what the build is, for measuring from: the pointed at build, or the largest clump of built blocks
    const builtCells = cells.filter(isBuilt);
    const groups = clumps(builtCells, EDGES);
    const apartGroups = joined ? groups.filter(group => !group.some(c => joined.has(keyOf(c)))) : [];
    const own = joined
        ? groups.filter(group => !apartGroups.includes(group)).flat()
        : groups.reduce((best, group) => group.length > best.length ? group : best, []);
    const core = own.length > 0 ? own : cells;
    // the walls, measured above any roof edge or paving, when there is enough there
    const midway = core.filter(c => c.y === level + 2);
    const walls = boxOf(midway.length >= 8 ? midway : core);

    const { entrances, shut } = findEntrances(view, box, walls, cells);
    const front = chooseFront(entrances, walls, owner, level);
    const floors = findFloors(view, walls, box);
    const main = entrances.filter(e => e.side === front.side).sort((p, q) => p.y - q.y)[0];
    const floor = main ? main.y - 1 : floors.find(y => y >= level) ?? level;
    const anchor = anchorFor(front.side, entrances, walls, floor);

    const apart = new Set(apartGroups.flat().map(keyOf));
    const footprint = new Set((joined ? core : builtCells).filter(c => c.y >= level).map(c => `${c.x},${c.z}`));

    const doubts = [];
    const taken = new Set();
    // one doubt about some cells; they leave the other heaps
    const doubt = (kind, group, keep, { measure = group, ...extra } = {}) => {
        const solids = group.filter(c => c.nature !== 'air');
        for (const cell of group) {
            const at = keyOf(cell);
            taken.add(at);
            built.delete(at);
            surroundings.delete(at);
        }
        const names = {};
        for (const cell of solids) names[cell.name] = (names[cell.name] ?? 0) + 1;
        doubts.push({
            kind, cells: solids, count: solids.length, names, default: keep ? 'include' : 'exclude',
            ...placeOf(measure, walls, floor), ...extra,
        });
    };

    for (const group of apartGroups) doubt('apart', group, false);

    // cellar: space shut in below the ground under the build, with what was put in and around it. Natural walls
    // stay for the foundation, so that the two can be answered apart.
    const below = shut.filter(p => p.y <= level).map(p => view(p.x, p.y, p.z));
    for (const air of clumps(below, FACES)) {
        if (air.length < 4 || !air.some(p => footprint.has(`${p.x},${p.z}`))) continue;
        const group = new Map(air.map(c => [keyOf(c), c]));
        let lined = false;
        for (const p of air) {
            for (const [dx, dy, dz] of EDGES) {
                const next = view(p.x + dx, p.y + dy, p.z + dz);
                if (!next || next.nature === 'air' || next.y >= level || !inside(box, next) || taken.has(keyOf(next))) continue;
                if (next.nature === 'built') group.set(keyOf(next), next);
                else lined = lined || !ground.ordinary(next.name, next.y);
            }
        }
        const all = [...group.values()];
        const solids = all.filter(c => c.nature !== 'air').length;
        // a bare hole in the ordinary ground is more likely a cave than a cellar
        doubt('cellar', all, solids > 0 || lined, { space: all.length - solids, depth: level - Math.min(...air.map(c => c.y)) });
    }

    const pending = cells.filter(c => !taken.has(keyOf(c)) && !surroundings.has(keyOf(c)) && !apart.has(keyOf(c)));
    const distance = (cell) => offsetFrom(walls, cell).distance;
    const leftAlone = (group) => {
        for (const cell of group) surroundings.add(keyOf(cell));
    };

    // trees, each as one thing
    for (const tree of trees.values()) {
        const group = [...tree.logs, ...tree.leaves].filter(c => inside(box, c) && !taken.has(keyOf(c)));
        if (group.length === 0) continue;
        const trunk = tree.logs.filter(c => inside(box, c));
        if (Math.min(...tree.logs.map(distance)) > NEAR_TREE) {
            leftAlone(group);
            continue;
        }
        const species = plain(tree.logs[0].name.replace(/_(log|stem)$/, ''));
        doubt('tree', group, false, { species, measure: trunk.length > 0 ? trunk : group });
    }

    const rest = pending.filter(c => !taken.has(keyOf(c)) && !surroundings.has(keyOf(c)));
    const of = (...natures) => rest.filter(c => natures.includes(c.nature));

    for (const group of clumps(of('foliage'), CORNERS)) {
        const placed = group.filter(c => c.properties.persistent === true).length * 2 > group.length;
        if (Math.min(...group.map(distance)) > NEAR_TREE) leftAlone(group);
        else if (placed) doubt('hedge', group, true);
        else doubt('tree', group, false, { species: null });
    }

    for (const group of clumps(of('farm'), CORNERS)) doubt('farm', group, Math.min(...group.map(distance)) <= NEAR);

    for (const group of clumps(of('liquid'), FACES)) {
        const runs_on = group.some(c => FACES.some(([dx, dy, dz]) => {
            const next = { x: c.x + dx, y: c.y + dy, z: c.z + dz };
            return dy === 0 && !inside(box, next) && view(next.x, next.y, next.z)?.name === c.name;
        }));
        if (runs_on || Math.min(...group.map(distance)) > NEAR) leftAlone(group);
        else doubt('pond', group, group.some(c => c.y > level));
    }

    const indoors = new Set(shut.map(keyOf));
    const plants = [];
    for (const cell of of('plant')) {
        if (indoors.has(keyOf(cell))) plants.push(cell);
        else if (isAmbient(cell.name) || distance(cell) > NEAR_PLANT) surroundings.add(keyOf(cell));
        else plants.push(cell);
    }
    for (const group of clumps(plants, CORNERS))
        doubt('plants', group, group.some(c => indoors.has(keyOf(c)) || distance(c) === 1));

    const foundation = [];
    const patches = [];
    for (const cell of of('soil', 'loose', 'rock', 'trunk')) {
        const under = footprint.has(`${cell.x},${cell.z}`);
        if (cell.y > level) continue;
        // a shovelled path is a work on the ground wherever it is
        const ordinary = cell.name !== 'dirt_path' && ground.ordinary(cell.name, cell.y);
        if (ordinary) surroundings.add(keyOf(cell));
        else if (under) foundation.push(cell);
        else if (cell.y === level) patches.push(cell);
        else surroundings.add(keyOf(cell));
    }
    for (const group of clumps(foundation, CORNERS)) doubt('foundation', group, true);
    for (const group of clumps(patches, CORNERS, (p, q) => p.name === q.name)) {
        const at_door = !!anchor && group.some(c => Math.abs(c.x - anchor.x) <= 1 && Math.abs(c.z - anchor.z) <= 1);
        const near = Math.min(...group.map(distance));
        if (group[0].name === 'dirt_path' ? near <= NEAR_APART : PATH_NAMES.includes(group[0].name) && (at_door || near <= 1))
            doubt('path', group, false, { at_door });
        else if (near <= NEAR) doubt('patch', group, false);
        else leftAlone(group);
    }

    // natural material above the ground that is neither clearly the build nor terrain
    for (const clump of open) {
        const group = clump.filter(c => !taken.has(keyOf(c)));
        if (group.length === 0) continue;
        if (Math.min(...group.map(distance)) <= NEAR) doubt('ground', group, !SOFT.includes(group[0].nature));
        else leftAlone(group);
    }

    // anything not sorted by now is natural and stands for nothing
    for (const cell of cells) {
        const at = keyOf(cell);
        if (!built.has(at) && !taken.has(at)) surroundings.add(at);
    }

    const rooms = clumps(shut.map(p => view(p.x, p.y, p.z)).filter(Boolean), FACES)
        .filter(room => room.length >= 2)
        .map(room => ({ size: room.length, below_ground: room.every(c => c.y <= level) }));
    const varies = ground.level === null ? 0 : ground.high - ground.low;
    const warnings = [];
    if (unloaded > 0) warnings.push(`${unloaded} positions of the box are not loaded, so this is not the whole picture. Go closer and look again before saving.`);
    if (ground.level === null) warnings.push('I could not see the ground around it.');
    else if (varies >= 2) warnings.push(`The ground around it is uneven, it differs by ${varies} blocks.`);
    if (own.length === 0) warnings.push('Nothing in that box looks built: it is all natural blocks.');

    return {
        ok: true,
        box,
        readBlock,
        owner,
        joined,
        cells: new Map(cells.map(c => [keyOf(c), c])),
        built,
        surroundings,
        doubts,
        unloaded,
        warnings,
        ground: { level, known: ground.level !== null, low: ground.low, high: ground.high, varies },
        walls,
        footprint: { x: walls.max.x - walls.min.x + 1, z: walls.max.z - walls.min.z + 1, columns: footprint.size },
        floors,
        storeys: floors.filter(y => y >= level).length,
        cellar: doubts.some(d => d.kind === 'cellar'),
        rooms,
        entrances,
        front,
        floor,
        anchor,
    };
}

// ---- growing a box from a block ----

// the ground some way around a position, skipping what stands on it
function groundNear(view, seed) {
    const heights = new Map();
    for (const reach of [6, 10, 16]) {
        for (let n = -reach; n <= reach; n += 4) {
            for (const [x, z] of [[n, -reach], [n, reach], [-reach, n], [reach, n]]) {
                for (let y = seed.y + 6; y >= seed.y - 20; y--) {
                    const cell = view(seed.x + x, y, seed.z + z);
                    if (cell && (cell.nature === 'soil' || cell.nature === 'loose' || cell.nature === 'rock')) {
                        heights.set(y, (heights.get(y) ?? 0) + 1);
                        break;
                    }
                }
            }
        }
    }
    return [...heights].sort((p, q) => q[1] - p[1] || p[0] - q[0])[0]?.[0] ?? seed.y - 1;
}

function describeApart(group, walls) {
    const share = (pattern) => group.filter(c => pattern.test(c.name)).length / group.length;
    const size = boxOf(group);
    const narrow = size.max.x === size.min.x && size.max.z === size.min.z;
    const names = {};
    for (const cell of group) names[cell.name] = (names[cell.name] ?? 0) + 1;
    const most = Object.keys(names).sort((p, q) => names[q] - names[p])[0];
    let what;
    if (share(/_fence(_gate)?$|_wall$/) > 0.6) what = 'a fence or low wall';
    else if (narrow && share(/torch$|lantern$/) > 0) what = 'a lamp post';
    else if (group.length >= 8) what = `a structure (${group.length} blocks, mostly ${plain(most)})`;
    else what = group.length === 1 ? a(plain(most)) : `${group.length} blocks, mostly ${plain(most)}`;
    return { what, count: group.length, box: size, ...placeOf(group, walls, -Infinity) };
}

/**
 * Finds everything built that is joined to one block, by faces, edges or a shared enclosed space. Returns
 * { ok, box, look, joined, near, note }: box is the tight box, look the box to analyse (with room for the garden,
 * the foundation and the things nearby), near what stands close without being joined.
 */
export function growBox(readBlock, seed, { maxBlocks = MAX_GROWN } = {}) {
    if (typeof readBlock !== 'function') return fail('There is no way to read the world.');
    if (!isCorner(seed)) return fail('The block to start from needs x, y and z coordinates.');
    try {
        return growFrom(worldView(readBlock), floored(seed), maxBlocks);
    } catch (err) {
        return fail(`Could not look for the build: ${err.message}`);
    }
}

function growFrom(view, seed, maxBlocks) {
    const first = view(seed.x, seed.y, seed.z);
    if (!first) return fail('That block is not loaded. Go closer and point at it again.');
    if (first.nature === 'air') return fail('There is only air at that position. Point at a block of the build.');

    const level = groundNear(view, seed);
    const known = new Map();
    // natural stone and logs above the ground can be walls; soil only when the owner pointed at it
    const joins = (cell) => natureOf(cell.name) === 'built' || (cell.y > level &&
        (cell.nature === 'rock' || (cell.nature === 'trunk' && !treeAt(view, cell, known)) ||
            (cell.name === first.name && ['soil', 'loose'].includes(cell.nature))));

    const joined = new Map([[keyOf(first), first]]);
    const queue = [first];
    let next_index = 0;
    const take = (p) => {
        if (joined.has(keyOf(p))) return;
        const cell = view(p.x, p.y, p.z);
        if (!cell || cell.nature === 'air' || !joins(cell)) return;
        joined.set(keyOf(cell), cell);
        queue.push(cell);
    };
    let unloaded = false;
    while (next_index < queue.length) {
        for (; next_index < queue.length && joined.size <= maxBlocks; next_index++) {
            const { x, y, z } = queue[next_index];
            for (const [dx, dy, dz] of EDGES) {
                if (!view(x + dx, y + dy, z + dz)) unloaded = true;
                take({ x: x + dx, y: y + dy, z: z + dz });
            }
        }
        const size = boxOf(queue);
        if (joined.size > maxBlocks || volumeOf(size) > MAX_VOLUME)
            return fail(`I stopped at ${joined.size} joined blocks: this is joined to more than I can take in at once. Point at a smaller part, or give me two corners around the build.`);
        // what hangs or stands free in a room of the build belongs to it
        for (const p of enclosure(view, size).shut) {
            for (const [dx, dy, dz] of FACES) take({ x: p.x + dx, y: p.y + dy, z: p.z + dz });
        }
    }

    const cells = [...joined.values()];
    const tight = boxOf(cells);
    const around = grow(tight, NEAR_APART, 0, 2);
    const others = [];
    for (const p of positionsIn(around)) {
        const cell = view(p.x, p.y, p.z);
        if (cell && cell.nature === 'built' && !joined.has(keyOf(cell))) others.push(cell);
    }
    // a thing that reaches past that range is still taken whole, so that it can be saved whole
    const seen = new Set(others.map(keyOf));
    for (let i = 0; i < others.length && others.length <= maxBlocks; i++) {
        const { x, y, z } = others[i];
        for (const [dx, dy, dz] of EDGES) {
            const cell = view(x + dx, y + dy, z + dz);
            if (!cell || cell.nature !== 'built' || joined.has(keyOf(cell)) || seen.has(keyOf(cell))) continue;
            seen.add(keyOf(cell));
            others.push(cell);
        }
    }
    const near = clumps(others, EDGES).map(group => describeApart(group, tight)).sort((p, q) => q.count - p.count);

    // look a little wider for trees and paths, and downwards as far as the ground under the build is unusual
    const ground = groundAround(view, tight);
    const columns = [...new Map(cells.map(c => [`${c.x},${c.z}`, c])).values()];
    let bottom = tight.min.y;
    for (let y = tight.min.y - 1; y >= tight.min.y - MAX_FOUNDATION; y--) {
        const unusual = columns.some(({ x, z }) => {
            const cell = view(x, y, z);
            return cell && (cell.nature === 'air' || !ground.ordinary(cell.name, y));
        });
        if (!unusual) break;
        bottom = y;
    }
    const wide = grow(tight, NEAR);
    wide.min.y = bottom;
    const look = boxOf([wide.min, wide.max, ...near.flatMap(n => [n.box.min, n.box.max])]);

    const size = `${tight.max.x - tight.min.x + 1} by ${tight.max.z - tight.min.z + 1} and ${tight.max.y - tight.min.y + 1} high`;
    let note = `From that block I found ${joined.size} joined blocks, ${size}.`;
    if (near.length > 0) note += ` Nearby and not joined: ${near.slice(0, 4).map(n => `${n.what} ${n.where}`).join(', ')}.`;
    if (unloaded) note += ' It reaches into blocks that are not loaded, so there may be more of it.';
    return { ok: true, box: tight, look, joined: new Set(joined.keys()), near, level, note };
}

/** growBox, then analyseBox over what it found: what stands nearby unjoined becomes a doubt. */
export function analyseSeed(readBlock, seed, { owner, maxBlocks } = {}) {
    const grown = growBox(readBlock, seed, { maxBlocks });
    if (!grown.ok) return grown;
    const analysis = analyseBox(readBlock, grown.look.min, grown.look.max, { owner, joined: grown.joined });
    return analysis.ok ? { ...analysis, grown } : analysis;
}
