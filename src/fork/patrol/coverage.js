// What of an area has been seen: a bit for each column, and how often the bot has stood in each 8 by 8 tile. Saved as
// run lengths, so a large area stays small. North is -z, east is +x.

import { AREA_LIMIT, AROUND, cellOf, fail, indexOf, plural } from './area.js';

export const SIGHT = 8;
const TILE = 8;

const tilesOf = (width, depth) => Math.ceil(width / TILE) * Math.ceil(depth / TILE);
const emptyCoverage = (minX, minZ, width, depth) => ({ minX, minZ, width, depth,
    seen: new Uint8Array(width * depth), visits: new Int32Array(tilesOf(width, depth)) });
export const createCoverage = (ground) => emptyCoverage(ground.minX, ground.minZ, ground.width, ground.depth);
export const copyCoverage = (coverage) => ({ ...coverage, seen: coverage.seen.slice(), visits: coverage.visits.slice() });

const tileAt = (coverage, x, z) => indexOf(coverage, x, z) < 0 ? -1
    : Math.floor((z - coverage.minZ) / TILE) * Math.ceil(coverage.width / TILE) + Math.floor((x - coverage.minX) / TILE);
export const hasSeen = (coverage, x, z) => coverage.seen[indexOf(coverage, x, z)] === 1;
export const visitsAt = (coverage, x, z) => coverage.visits[tileAt(coverage, x, z)] ?? 0;

// the bot stands at a point and sees all round it; answers how many columns are new
export function markSeen(coverage, point, radius = SIGHT) {
    const px = Math.floor(point?.x);
    const pz = Math.floor(point?.z);
    if (!Number.isFinite(px) || !Number.isFinite(pz) || !(radius >= 0)) return 0;
    const tile = tileAt(coverage, px, pz);
    if (tile >= 0) coverage.visits[tile]++;
    const r = Math.floor(radius);
    let added = 0;
    for (let z = pz - r; z <= pz + r; z++)
        for (let x = px - r; x <= px + r; x++) {
            const i = indexOf(coverage, x, z);
            if (i < 0 || coverage.seen[i] || (x - px) ** 2 + (z - pz) ** 2 > radius * radius) continue;
            coverage.seen[i] = 1;
            added++;
        }
    return added;
}

const unseenCells = (ground, coverage) => {
    const left = [];
    for (let i = 0; i < ground.reach.length; i++) {
        if (!ground.reach[i]) continue;
        const { x, z } = cellOf(ground, i);
        if (!hasSeen(coverage, x, z)) left.push(i);
    }
    return left;
};

export const shareSeen = (ground, coverage) => ground.size ? 1 - unseenCells(ground, coverage).length / ground.size : 1;

// a compass word for where a patch lies, by thirds of the area
function whereIs(ground, cells) {
    const points = cells.map(i => cellOf(ground, i));
    const wide = (key, size) => (points.reduce((m, p) => Math.max(m, p[key]), -Infinity)
        - points.reduce((m, p) => Math.min(m, p[key]), Infinity) + 1) / size;
    if (wide('x', ground.width) > 0.8 && wide('z', ground.depth) > 0.8) return 'all over';
    const third = (key, min, size) => {
        const middle = points.reduce((sum, p) => sum + p[key], 0) / points.length - min + 0.5;
        return middle < size / 2.6 ? 0 : middle > size - size / 2.6 ? 2 : 1;
    };
    const ns = ['north', '', 'south'][third('z', ground.minZ, ground.depth)];
    const ew = ['west', '', 'east'][third('x', ground.minX, ground.width)];
    if (ns && ew) return `the ${ns}-${ew} corner`;
    return ns || ew ? `the ${ns || ew} side` : 'the middle';
}

// { share, left, parts: [{ where, blocks, box }], summary }, the largest patches first
export function describeUnseen(ground, coverage) {
    const left = unseenCells(ground, coverage);
    const share = ground.size ? 1 - left.length / ground.size : 1;
    const pending = new Set(left);
    const patches = [];
    for (const first of left) {
        if (!pending.delete(first)) continue;
        const cells = [first];
        for (let head = 0; head < cells.length; head++) {
            const { x, z } = cellOf(ground, cells[head]);
            for (const [dx, dz] of AROUND) {
                const next = indexOf(ground, x + dx, z + dz);
                if (pending.delete(next)) cells.push(next);
            }
        }
        patches.push(cells);
    }
    patches.sort((a, b) => b.length - a.length);
    const parts = patches.map(cells => {
        const points = cells.map(i => cellOf(ground, i));
        const box = points.reduce(([a, b], p) => [[Math.min(a[0], p.x), Math.min(a[1], p.y), Math.min(a[2], p.z)],
            [Math.max(b[0], p.x), Math.max(b[1], p.y), Math.max(b[2], p.z)]],
        [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]]);
        return { where: whereIs(ground, cells), blocks: cells.length, box };
    });
    const named = parts.slice(0, 3).map(p => `${p.where}, about ${plural(p.blocks, 'block')}`).join('; ');
    const more = parts.length > 3 ? `; and ${parts.length - 3} smaller ${parts.length === 4 ? 'patch' : 'patches'}` : '';
    // never "100% seen" with something left
    const percent = left.length ? Math.min(99, Math.round(share * 100)) : 100;
    return { ok: true, share, left: left.length, parts,
        summary: left.length ? `${percent}% seen. Not yet: ${named}${more}.` : 'All of the area has been seen.' };
}

// run lengths as [value, length, value, length, ...]
const pack = (values) => {
    const runs = [];
    for (const value of values) {
        if (runs.length && runs[runs.length - 2] === value) runs[runs.length - 1]++;
        else runs.push(value, 1);
    }
    return runs;
};

const unpack = (runs, into) => {
    if (!Array.isArray(runs) || runs.length % 2) return false;
    let at = 0;
    for (let i = 0; i < runs.length; i += 2) {
        const [value, length] = [runs[i], runs[i + 1]];
        if (!Number.isInteger(value) || value < 0 || !Number.isInteger(length) || length < 1 || at + length > into.length)
            return false;
        into.fill(value, at, at + length);
        at += length;
    }
    return at === into.length;
};

export const saveCoverage = ({ minX, minZ, width, depth, seen, visits }) =>
    ({ version: 1, minX, minZ, width, depth, seen: pack(seen), visits: pack(visits) });

export function loadCoverage(data) {
    const { version, minX, minZ, width, depth } = data ?? {};
    const sized = [minX, minZ, width, depth].every(Number.isInteger) && width > 0 && depth > 0 && width * depth <= AREA_LIMIT;
    if (version !== 1 || !sized) return fail('That is not a saved record of what has been seen.');
    const coverage = emptyCoverage(minX, minZ, width, depth);
    if (!unpack(data.seen, coverage.seen) || !unpack(data.visits, coverage.visits))
        return fail('The saved record of what has been seen is damaged.');
    return { ok: true, coverage };
}
