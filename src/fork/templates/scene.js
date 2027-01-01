// Looking at a piece of the world for the analysis: cached reading, connected clumps, the ground around a box,
// what is shut in, and trees. Pure: the world is only read through readBlock, and a position that is not loaded is
// null, never air.

import { groundFamily, natureOf } from './natural.js';

export const key = (x, y, z) => `${x},${y},${z}`;
export const keyOf = (p) => key(p.x, p.y, p.z);

const steps = (most) => {
    const result = [];
    for (let x = -1; x <= 1; x++)
        for (let y = -1; y <= 1; y++)
            for (let z = -1; z <= 1; z++) {
                const moved = Math.abs(x) + Math.abs(y) + Math.abs(z);
                if (moved > 0 && moved <= most) result.push([x, y, z]);
            }
    return result;
};
export const FACES = steps(1);
export const EDGES = steps(2);
export const CORNERS = steps(3);

/** Reads the world once per position, as { x, y, z, name, properties, sign, nature } or null. */
export function worldView(readBlock) {
    const cache = new Map();
    return (x, y, z) => {
        const at = key(x, y, z);
        let cell = cache.get(at);
        if (cell === undefined) {
            const block = readBlock(x, y, z);
            cell = block ? { x, y, z, name: block.name, properties: block.properties ?? {}, sign: block.sign, nature: natureOf(block.name) } : null;
            cache.set(at, cell);
        }
        return cell;
    };
}

/** The cells in connected clumps, in the order of their first cell. */
export function clumps(cells, neighbours = EDGES, same = () => true) {
    const left = new Map(cells.map(cell => [keyOf(cell), cell]));
    const result = [];
    for (const first of cells) {
        if (!left.delete(keyOf(first))) continue;
        const clump = [first];
        for (let i = 0; i < clump.length; i++) {
            const { x, y, z } = clump[i];
            for (const [dx, dy, dz] of neighbours) {
                const at = key(x + dx, y + dy, z + dz);
                const next = left.get(at);
                if (next && same(clump[i], next)) {
                    left.delete(at);
                    clump.push(next);
                }
            }
        }
        result.push(clump);
    }
    return result;
}

export function boxOf(cells) {
    const min = { x: Infinity, y: Infinity, z: Infinity };
    const max = { x: -Infinity, y: -Infinity, z: -Infinity };
    for (const cell of cells) {
        for (const a of ['x', 'y', 'z']) {
            min[a] = Math.min(min[a], cell[a]);
            max[a] = Math.max(max[a], cell[a]);
        }
    }
    return { min, max };
}

export const grow = (box, out, down = 0, up = 0) => ({
    min: { x: box.min.x - out, y: box.min.y - down, z: box.min.z - out },
    max: { x: box.max.x + out, y: box.max.y + up, z: box.max.z + out },
});

export const inside = (box, p) => ['x', 'y', 'z'].every(a => p[a] >= box.min[a] && p[a] <= box.max[a]);

export const volumeOf = (box) => ['x', 'y', 'z'].reduce((v, a) => v * (box.max[a] - box.min[a] + 1), 1);

export function* positionsIn(box) {
    for (let y = box.min.y; y <= box.max.y; y++)
        for (let z = box.min.z; z <= box.max.z; z++)
            for (let x = box.min.x; x <= box.max.x; x++)
                yield { x, y, z };
}

// the most frequent value, the smaller one when two are as frequent
function mode(values) {
    const tally = new Map();
    for (const value of values) tally.set(value, (tally.get(value) ?? 0) + 1);
    return [...tally].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0];
}

const isGround = (cell) => ['soil', 'loose', 'rock', 'liquid'].includes(cell.nature) || cell.name === 'farmland';

// a ground block counts as ordinary from this share of the ground beside it
const ORDINARY_SHARE = 0.15;

/**
 * The ground just outside a box: the most common surface height, the lowest and highest, and whether a block at
 * some height is the same as what lies around at that height. level is null when no ground could be seen.
 */
export function groundAround(view, box, margin = 3) {
    const columns = [];
    for (let z = box.min.z - margin; z <= box.max.z + margin; z++)
        for (let x = box.min.x - margin; x <= box.max.x + margin; x++)
            if (x < box.min.x || x > box.max.x || z < box.min.z || z > box.max.z) columns.push({ x, z });

    const surfaces = [];
    for (const { x, z } of columns) {
        for (let y = box.max.y + 6; y >= box.min.y - 8; y--) {
            const cell = view(x, y, z);
            if (cell && isGround(cell)) {
                surfaces.push(y);
                break;
            }
        }
    }

    const layers = new Map();
    const layer = (y) => {
        if (!layers.has(y)) {
            const tally = { total: 0 };
            for (const { x, z } of columns) {
                const cell = view(x, y, z);
                if (!cell || !isGround(cell)) continue;
                const family = groundFamily(cell.name);
                tally[family] = (tally[family] ?? 0) + 1;
                tally.total++;
            }
            layers.set(y, tally);
        }
        return layers.get(y);
    };
    // above the ground beside it, a block is compared with the layer under it
    const ordinary = (name, y) => {
        const tally = layer(y).total > 0 ? layer(y) : layer(y - 1);
        return tally.total > 0 && (tally[groundFamily(name)] ?? 0) / tally.total >= ORDINARY_SHARE;
    };

    return {
        level: mode(surfaces) ?? null,
        low: surfaces.length > 0 ? Math.min(...surfaces) : null,
        high: surfaces.length > 0 ? Math.max(...surfaces) : null,
        ordinary,
    };
}

// things that a person or the air gets past, so they do not shut a room
const THIN = /(torch|_sign|_carpet|rail|_button|ladder|_banner)$|^(lever|redstone_wire|tripwire)$/;

export const passable = (cell) => cell.nature === 'air' || cell.nature === 'plant' ||
    (cell.nature === 'farm' && cell.name !== 'farmland') || THIN.test(cell.name);

/**
 * The open positions of a box that the outside reaches (reached) and those it does not (shut). blocked holds
 * positions to treat as closed, so that a doorway does not open the room behind it. Anything next to an unloaded
 * position counts as reached: a room is not claimed on what can't be seen.
 */
export function enclosure(view, box, blocked = new Set()) {
    const region = grow(box, 1, 1, 1);
    const open = (p) => {
        const cell = view(p.x, p.y, p.z);
        return !cell || (passable(cell) && !blocked.has(keyOf(p)));
    };
    const reached = new Set();
    const queue = [];
    const visit = (p) => {
        const at = keyOf(p);
        if (reached.has(at) || !open(p)) return;
        reached.add(at);
        queue.push(p);
    };
    for (const p of positionsIn(region)) {
        const edge = ['x', 'y', 'z'].some(a => p[a] === region.min[a] || p[a] === region.max[a]);
        if (edge || !view(p.x, p.y, p.z)) visit(p);
    }
    for (let i = 0; i < queue.length; i++) {
        for (const [dx, dy, dz] of FACES) {
            const next = { x: queue[i].x + dx, y: queue[i].y + dy, z: queue[i].z + dz };
            if (inside(region, next)) visit(next);
        }
    }
    const shut = [];
    for (const p of positionsIn(box)) {
        if (!reached.has(keyOf(p)) && open(p)) shut.push(p);
    }
    return { reached, shut };
}

const MAX_TRUNK = 400;
const LEAF_REACH = 4;

/**
 * The tree a log belongs to, as { logs, leaves }, or null when it has too few natural leaves to be a tree (a beam
 * or a log wall with a tree beside it). known caches the answer for every log of the same clump.
 */
export function treeAt(view, cell, known = new Map()) {
    const start = keyOf(cell);
    if (known.has(start)) return known.get(start);
    const seen = new Set([start]);
    const logs = [cell];
    const look = (from, neighbours, wanted, into) => {
        for (const [dx, dy, dz] of neighbours) {
            const next = view(from.x + dx, from.y + dy, from.z + dz);
            if (!next || seen.has(keyOf(next)) || !wanted(next)) continue;
            seen.add(keyOf(next));
            into.push(next);
        }
    };
    for (let i = 0; i < logs.length && logs.length < MAX_TRUNK; i++)
        look(logs[i], CORNERS, next => next.nature === 'trunk', logs);

    // leaves that were placed by hand never make a tree
    const natural = (next) => next.nature === 'foliage' && next.properties.persistent !== true;
    const leaves = [];
    let front = logs;
    for (let step = 0; step < LEAF_REACH; step++) {
        const next = [];
        for (const from of front) look(from, FACES, natural, next);
        leaves.push(...next);
        front = next;
    }
    const tree = leaves.length >= Math.max(3, logs.length) ? { logs, leaves } : null;
    for (const log of logs) known.set(keyOf(log), tree);
    return tree;
}
