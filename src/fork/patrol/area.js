// The ground a patrol walks: an area turned into cells the bot can stand in, which of them it can walk to and back
// from, and the shortest way between two. No game here: the world is standAt(x, z, nearY). North is -z, east is +x.

export const AREA_LIMIT = 250000;
const UP = 1;
const DOWN = 3;
// clockwise from north, so that the even ones are the four straight steps
export const AROUND = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
const STRAIGHT = AROUND.filter((_, i) => i % 2 === 0);

export const fail = (error) => ({ ok: false, error });
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const pointOf = (p) => {
    const point = Array.isArray(p) ? { x: p[0], y: p[1], z: p[2] } : p;
    return point && [point.x, point.z].every(Number.isFinite)
        ? { x: Math.floor(point.x), y: Math.floor(point.y ?? 64), z: Math.floor(point.z) } : null;
};

// { box } or { center, radius } to bounds, a test for "inside" and the height to look near
function shapeOf(area) {
    if (Array.isArray(area?.box)) {
        const [a, b] = area.box.map(pointOf);
        if (!a || !b) return null;
        return { minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minZ: Math.min(a.z, b.z), maxZ: Math.max(a.z, b.z),
            refY: Math.min(a.y, b.y), inside: () => true };
    }
    const c = pointOf(area?.center);
    const r = Math.floor(area?.radius);
    if (!c || !Number.isFinite(r) || r < 0) return null;
    return { minX: c.x - r, maxX: c.x + r, minZ: c.z - r, maxZ: c.z + r, refY: c.y,
        inside: (x, z) => (x - c.x) ** 2 + (z - c.z) ** 2 <= r * r };
}

export const indexOf = (ground, x, z) => x < ground.minX || z < ground.minZ || x >= ground.minX + ground.width
    || z >= ground.minZ + ground.depth ? -1 : (z - ground.minZ) * ground.width + (x - ground.minX);
export const cellOf = (ground, i) => ({ x: ground.minX + i % ground.width, y: ground.ys[i],
    z: ground.minZ + Math.floor(i / ground.width) });
export const isReachable = (ground, x, z) => ground.reach[indexOf(ground, x, z)] === 1;

const climbable = (ys, a, b) => ys[b] - ys[a] <= UP && ys[a] - ys[b] <= DOWN;

// the cells one step from i; a diagonal only where both ways round the corner can be walked
export function neighbours(ground, i) {
    const { width, depth, ys, known } = ground;
    const x = i % width;
    const z = (i - x) / width;
    const at = (dx, dz) => x + dx < 0 || x + dx >= width || z + dz < 0 || z + dz >= depth ? -1 : i + dz * width + dx;
    const found = [];
    for (const [dx, dz] of AROUND) {
        const to = at(dx, dz);
        if (to < 0 || !known[to] || !climbable(ys, i, to)) continue;
        if (dx && dz && ![at(dx, 0), at(0, dz)].every(o => known[o] && climbable(ys, i, o) && climbable(ys, o, to)))
            continue;
        found.push(to);
    }
    return found;
}

// every column the bot can stand in, each looked for near the height of the ground that leads to it
function survey(ground, shape, standAt, first) {
    const { width, depth, minX, minZ, ys, known } = ground;
    const ask = (x, z, nearY) => {
        if (!shape.inside(x, z)) return null;
        const y = standAt(x, z, nearY);
        return Number.isFinite(y) ? y : null;
    };
    const claim = (i, y) => {
        known[i] = 1;
        ys[i] = y;
        const queue = [i];
        for (let head = 0; head < queue.length; head++) {
            const from = queue[head];
            const { x, z, y: fromY } = cellOf(ground, from);
            for (const [dx, dz] of STRAIGHT) {
                const to = indexOf(ground, x + dx, z + dz);
                if (to < 0 || known[to]) continue;
                const toY = ask(x + dx, z + dz, fromY);
                if (toY === null || toY - fromY > UP || fromY - toY > DOWN) continue;
                known[to] = 1;
                ys[to] = toY;
                queue.push(to);
            }
        }
    };
    const seed = (i, nearY) => {
        if (i < 0 || known[i]) return;
        const y = ask(minX + i % width, minZ + Math.floor(i / width), nearY);
        if (y !== null) claim(i, y);
    };
    if (first) seed(indexOf(ground, first.x, first.z), first.y);
    for (let i = 0; i < width * depth; i++) seed(i, first?.y ?? shape.refY);
}

// Tarjan's strongly connected parts, without recursion: a drop of two or three is a step that cannot be taken back
function partsOf(ground) {
    const size = ground.width * ground.depth;
    const order = new Int32Array(size);
    const low = new Int32Array(size);
    const part = new Int32Array(size).fill(-1);
    const stack = [];
    const parts = [];
    let count = 0;
    for (let root = 0; root < size; root++) {
        if (!ground.known[root] || order[root]) continue;
        const work = [];
        const enter = (i) => {
            order[i] = low[i] = ++count;
            stack.push(i);
            work.push({ i, next: neighbours(ground, i), at: 0 });
        };
        enter(root);
        while (work.length) {
            const top = work[work.length - 1];
            if (top.at < top.next.length) {
                const to = top.next[top.at++];
                if (!order[to]) enter(to);
                else if (part[to] < 0) low[top.i] = Math.min(low[top.i], order[to]);
                continue;
            }
            work.pop();
            const parent = work[work.length - 1];
            if (parent) low[parent.i] = Math.min(low[parent.i], low[top.i]);
            if (low[top.i] !== order[top.i]) continue;
            const cells = [];
            let cell;
            do {
                cell = stack.pop();
                part[cell] = parts.length;
                cells.push(cell);
            } while (cell !== top.i);
            parts.push(cells);
        }
    }
    return parts;
}

export function nearestIndex(ground, point, only = ground.reach) {
    let best = -1;
    let distance = Infinity;
    for (let i = 0; i < only.length; i++) {
        if (!only[i]) continue;
        const cell = cellOf(ground, i);
        const away = (cell.x - point.x) ** 2 + (cell.z - point.z) ** 2 + ((cell.y - (point.y ?? cell.y)) ** 2);
        if (away < distance) [best, distance] = [i, away];
    }
    return best;
}

function reachedFrom(ground, start) {
    const seen = new Uint8Array(ground.width * ground.depth);
    seen[start] = 1;
    const queue = [start];
    for (let head = 0; head < queue.length; head++)
        for (const to of neighbours(ground, queue[head]))
            if (!seen[to]) {
                seen[to] = 1;
                queue.push(to);
            }
    return seen;
}

function pocketOf(ground, cells, oneWay) {
    const points = cells.map(i => cellOf(ground, i));
    const span = (key) => points.reduce(([a, b], p) => [Math.min(a, p[key]), Math.max(b, p[key])], [Infinity, -Infinity]);
    const [x, y, z] = ['x', 'y', 'z'].map(span);
    return { size: cells.length, box: [[x[0], y[0], z[0]], [x[1], y[1], z[1]]], oneWay };
}

// area: { box: [[x,y,z],[x,y,z]] } or { center, radius }, with a dimension. start: where the bot is; without one,
// the largest piece of ground is taken.
export function buildArea(area, standAt, { start = null, limit = AREA_LIMIT } = {}) {
    const shape = shapeOf(area);
    if (!shape) return fail('An area is a box of two corners, or a centre and a radius.');
    const width = shape.maxX - shape.minX + 1;
    const depth = shape.maxZ - shape.minZ + 1;
    if (width * depth > limit)
        return fail(`That area is ${width} by ${depth}, ${width * depth} columns, and the limit is ${limit}. Take a smaller part of it.`);
    const from = start ? pointOf(start) : null;
    const ground = { ok: true, dimension: area.dimension ?? 'overworld', minX: shape.minX, minZ: shape.minZ, width, depth,
        ys: new Int32Array(width * depth), known: new Uint8Array(width * depth), reach: new Uint8Array(width * depth) };
    try {
        survey(ground, shape, standAt, from);
    } catch (error) {
        return fail(`The ground could not be read: ${error?.message ?? error}.`);
    }
    const parts = partsOf(ground);
    if (!parts.length) return fail('There is nowhere to stand in that area.');
    const nearest = from && nearestIndex(ground, from, ground.known);
    const main = from ? parts.find(cells => cells.includes(nearest))
        : parts.reduce((best, cells) => cells.length > best.length ? cells : best);
    for (const i of main) ground.reach[i] = 1;
    ground.size = main.length;
    const first = from ? nearest : nearestIndex(ground, { x: shape.minX + (width - 1) / 2, z: shape.minZ + (depth - 1) / 2 });
    ground.start = cellOf(ground, first);
    const down = reachedFrom(ground, first);
    ground.pockets = parts.filter(cells => cells !== main).map(cells => pocketOf(ground, cells, down[cells[0]] === 1))
        .sort((a, b) => b.size - a.size);
    const lost = ground.pockets.reduce((sum, pocket) => sum + pocket.size, 0);
    ground.summary = `${plural(ground.size, 'cell')} to walk` + (lost
        ? `; ${plural(lost, 'cell')} in ${plural(ground.pockets.length, 'pocket')} cannot be walked to and back from` : '');
    return ground;
}

// a binary heap of [priority, value]
function push(heap, item) {
    let i = heap.push(item) - 1;
    while (i > 0) {
        const parent = (i - 1) >> 1;
        if (heap[parent][0] <= item[0]) break;
        heap[i] = heap[parent];
        i = parent;
    }
    heap[i] = item;
}

function pop(heap) {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
        let i = 0;
        for (;;) {
            let child = 2 * i + 1;
            if (child >= heap.length) break;
            if (child + 1 < heap.length && heap[child + 1][0] < heap[child][0]) child++;
            if (heap[child][0] >= last[0]) break;
            heap[i] = heap[child];
            i = child;
        }
        heap[i] = last;
    }
    return top;
}

export const stepLength = (ground, a, b) => a % ground.width !== b % ground.width
    && Math.floor(a / ground.width) !== Math.floor(b / ground.width) ? Math.SQRT2 : a === b ? 0 : 1;

// A* to `to`, or with to = -1 the distance to every cell. Only reachable cells, and none of `blocked`.
function search(ground, from, to, blocked) {
    const goal = to < 0 ? null : cellOf(ground, to);
    const guess = (i) => {
        if (!goal) return 0;
        const cell = cellOf(ground, i);
        const dx = Math.abs(cell.x - goal.x);
        const dz = Math.abs(cell.z - goal.z);
        return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz);
    };
    const cost = new Map([[from, 0]]);
    const back = new Map();
    const done = new Set();
    const heap = [[guess(from), from]];
    while (heap.length) {
        const [, i] = pop(heap);
        if (done.has(i)) continue;
        done.add(i);
        if (i === to) break;
        for (const next of neighbours(ground, i)) {
            if (!ground.reach[next] || blocked?.has(next)) continue;
            const total = cost.get(i) + stepLength(ground, i, next);
            if (total >= (cost.get(next) ?? Infinity)) continue;
            cost.set(next, total);
            back.set(next, i);
            push(heap, [total + guess(next), next]);
        }
    }
    return { cost, back };
}

export const distancesFrom = (ground, from) => search(ground, from, -1).cost;

// the cell indices from one cell to another, both included, or null
export function pathBetween(ground, from, to, blocked = null) {
    if (from === to) return [from];
    const { back } = search(ground, from, to, blocked);
    if (!back.has(to)) return null;
    const path = [to];
    while (path[path.length - 1] !== from) path.push(back.get(path[path.length - 1]));
    return path.reverse();
}
