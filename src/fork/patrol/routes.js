// A route over an area for each patrol pattern, as data and one line to tell the owner before walking it. Each pattern
// picks its stops; the shortest reachable ways between them make the walk. Nothing here decides what to do about a find.

import { AROUND, buildArea, cellOf, distancesFrom, fail, indexOf, nearestIndex, neighbours, pathBetween, plural,
    stepLength } from './area.js';
import { SIGHT, copyCoverage, createCoverage, hasSeen, markSeen, visitsAt } from './coverage.js';

export { buildArea };
export const WALK_SPEED = 4.3;
const EVERY = 5;
// a named place further than this from ground the bot can walk to is left out
const NEAR_PLACE = 3;
const MOST_PLACES = 50;
const MOST_RANDOM = 200;
// how far on from the last waypoint reached a resumed walk may jump
const AHEAD = 3;

const duration = (seconds) => seconds < 90 ? plural(Math.round(seconds), 'second')
    : plural(Math.round(seconds / 60), 'minute');

export function estimate(route, speed = WALK_SPEED) {
    const pace = speed > 0 ? speed : WALK_SPEED;
    const seconds = route.length / pace;
    return { length: route.length, seconds,
        roundsPerHour: route.closed && seconds > 0 ? Math.floor(3600 / seconds) : null };
}

// the walk through the stops in order. A stop with `keep` is a waypoint of its own; one that cannot be got to is
// skipped and named in `skipped`.
function walk(ground, stops, { every = EVERY, blocked = null } = {}) {
    const path = [];
    const kept = new Map();
    const skipped = [];
    for (const stop of stops) {
        const leg = blocked?.has(stop.i) ? null
            : path.length ? pathBetween(ground, path[path.length - 1], stop.i, blocked) : [stop.i];
        if (!leg) {
            skipped.push({ ...cellOf(ground, stop.i), ...(stop.name ? { name: stop.name } : {}) });
            continue;
        }
        for (const i of leg.slice(path.length ? 1 : 0)) path.push(i);
        if (stop.keep) kept.set(path.length - 1, stop.name ?? null);
    }
    const waypoints = [];
    let length = 0;
    let since = 0;
    for (let n = 0; n < path.length; n++) {
        if (n) {
            const step = stepLength(ground, path[n - 1], path[n]);
            length += step;
            since += step;
        }
        const end = n === 0 || n === path.length - 1;
        if (!end && !kept.has(n) && since < every && path[n] - path[n - 1] === path[n + 1] - path[n]) continue;
        const name = kept.get(n);
        waypoints.push({ ...cellOf(ground, path[n]), ...(name ? { name } : {}) });
        since = 0;
    }
    return { waypoints, length: Math.round(length), skipped };
}

function finish(pattern, made, { closed = false, speed = WALK_SPEED, every = EVERY, say, note = '' }) {
    const route = { ok: true, pattern, closed, every, speed, ...made };
    const { seconds, roundsPerHour } = estimate(route, speed);
    const time = `about ${duration(seconds)}${closed ? ` a round (${plural(roundsPerHour ?? 0, 'round')} an hour)` : ''}`;
    const lost = made.skipped.length ? `, ${plural(made.skipped.length, 'point')} skipped` : '';
    route.seconds = Math.round(seconds);
    route.roundsPerHour = roundsPerHour;
    route.summary = `${say(route)}, ${plural(route.waypoints.length, 'waypoint')}, ${time}${note}${lost}`;
    return route;
}

// nothing here throws to its caller
const guarded = (make) => (ground, options = {}) => {
    if (!ground?.ok) return fail(ground?.error ?? 'There is no area to walk.');
    try {
        return make(ground, options ?? {});
    } catch (error) {
        return fail(`The route could not be made: ${error?.message ?? error}.`);
    }
};

const startCell = (ground, from) => from ? nearestIndex(ground, from) : indexOf(ground, ground.start.x, ground.start.z);

// how many steps each cell is from the edge of what can be walked: 1 on the edge itself
function depths(ground) {
    const depth = new Int32Array(ground.reach.length);
    const queue = [];
    const around = (i) => {
        const { x, z } = cellOf(ground, i);
        return AROUND.map(([dx, dz]) => indexOf(ground, x + dx, z + dz));
    };
    ground.reach.forEach((walkable, i) => {
        if (walkable && around(i).some(n => !ground.reach[n])) {
            depth[i] = 1;
            queue.push(i);
        }
    });
    for (let head = 0; head < queue.length; head++)
        for (const n of around(queue[head]))
            if (ground.reach[n] && !depth[n]) {
                depth[n] = depth[queue[head]] + 1;
                queue.push(n);
            }
    return depth;
}

function largestPiece(ground, wanted) {
    const left = new Set(wanted);
    let best = [];
    for (const first of wanted) {
        if (!left.delete(first)) continue;
        const piece = [first];
        for (let head = 0; head < piece.length; head++)
            for (const n of neighbours(ground, piece[head]))
                if (left.delete(n)) piece.push(n);
        if (piece.length > best.length) best = piece;
    }
    return best;
}

// Moore's tracing of the outer edge of a piece, clockwise from its north-west cell
function outline(ground, piece) {
    const inside = new Set(piece);
    const first = piece.reduce((a, b) => Math.min(a, b));
    const round = [];
    const states = new Map();
    let cell = first;
    let back = 6;
    for (;;) {
        const state = cell * 8 + back;
        if (states.has(state)) return round.slice(states.get(state));
        states.set(state, round.length);
        round.push(cell);
        const { x, z } = cellOf(ground, cell);
        const at = (d) => indexOf(ground, x + AROUND[d % 8][0], z + AROUND[d % 8][1]);
        let turn = 1;
        while (turn <= 8 && !inside.has(at(back + turn))) turn++;
        if (turn > 8) return round;
        const next = at(back + turn);
        // the new cell looks back at the last one passed over, which is beside it
        const [ax, az] = AROUND[(back + turn - 1) % 8];
        const [bx, bz] = AROUND[(back + turn) % 8];
        back = AROUND.findIndex(([dx, dz]) => dx === ax - bx && dz === az - bz);
        cell = next;
    }
}

// options: margin (blocks in from the edge), clockwise, backAndForth, from
export const perimeter = guarded((ground, options) => {
    const { margin = 1, clockwise = true, backAndForth = false, from } = options;
    const depth = depths(ground);
    const wanted = [];
    ground.reach.forEach((walkable, i) => { if (walkable && depth[i] > margin) wanted.push(i); });
    if (!wanted.length) return fail(`The area is too narrow to walk ${plural(margin, 'block')} in from its edge.`);
    let round = outline(ground, largestPiece(ground, wanted));
    if (!clockwise) round = [round[0], ...round.slice(1).reverse()];
    const here = cellOf(ground, startCell(ground, from));
    const away = (i) => Math.hypot(cellOf(ground, i).x - here.x, cellOf(ground, i).z - here.z);
    const at = round.reduce((best, i, n) => away(i) < away(round[best]) ? n : best, 0);
    const loop = [...round.slice(at), ...round.slice(0, at), round[at]];
    const stops = (backAndForth ? [...loop, ...loop.slice(0, -1).reverse()] : loop).map(i => ({ i }));
    if (backAndForth) stops[loop.length - 1].keep = true;
    const way = backAndForth ? 'back and forth' : clockwise ? 'clockwise' : 'counter-clockwise';
    return finish('perimeter', walk(ground, stops, options), { ...options, closed: true,
        say: r => `perimeter of ${r.length} blocks, ${way}` });
});

// options: sight (blocks between lanes), from
export const lawnmower = guarded((ground, options) => {
    const { sight = SIGHT, from } = options;
    if (!(sight >= 1)) return fail('The lane spacing must be at least 1 block.');
    const alongZ = ground.depth >= ground.width;
    const across = alongZ ? ground.width : ground.depth;
    const along = alongZ ? ground.depth : ground.width;
    const count = Math.ceil(across / sight);
    let lanes = [];
    for (let lane = 0; lane < count; lane++) {
        const offset = Math.floor((lane + 0.5) * across / count);
        const cells = [];
        for (let n = 0; n < along; n++) {
            const i = alongZ ? n * ground.width + offset : offset * ground.width + n;
            if (ground.reach[i]) cells.push(i);
        }
        if (cells.length) lanes.push(cells);
    }
    // a narrow strip of ground can lie wholly between two lanes
    if (!lanes.length) lanes = [[startCell(ground, from)]];
    const here = cellOf(ground, startCell(ground, from));
    const away = (i) => Math.hypot(cellOf(ground, i).x - here.x, cellOf(ground, i).z - here.z);
    const ends = (lane) => Math.min(away(lane[0]), away(lane[lane.length - 1]));
    if (ends(lanes[lanes.length - 1]) < ends(lanes[0])) lanes.reverse();
    let backwards = away(lanes[0][lanes[0].length - 1]) < away(lanes[0][0]);
    const stops = [];
    for (const lane of lanes) {
        const cells = backwards ? [...lane].reverse() : lane;
        cells.forEach((i, n) => stops.push({ i, keep: n === 0 || n === cells.length - 1 }));
        backwards = !backwards;
    }
    return finish('lawnmower', walk(ground, stops, options), { ...options,
        say: r => `${plural(lanes.length, 'lane')} ${alongZ ? 'north-south' : 'east-west'} ${sight} apart, ${r.length} blocks` });
});

// options: centre (the point it winds round), spacing (between turns), inward
export const spiral = guarded((ground, options) => {
    const { spacing = SIGHT, inward = false } = options;
    if (!(spacing >= 1)) return fail('The spiral spacing must be at least 1 block.');
    const gap = Math.floor(spacing);
    const middle = options.centre
        ?? { x: ground.minX + Math.floor((ground.width - 1) / 2), z: ground.minZ + Math.floor((ground.depth - 1) / 2) };
    const [cx, cz] = [Math.floor(middle.x), Math.floor(middle.z)];
    const maxX = ground.minX + ground.width - 1;
    const maxZ = ground.minZ + ground.depth - 1;
    const reachOut = Math.max(cx - ground.minX, maxX - cx, cz - ground.minZ, maxZ - cz, 0);
    const stops = [];
    const taken = new Set();
    let [x, z] = [cx, cz];
    const visit = () => {
        // a turn that would leave the area runs along its edge
        const i = indexOf(ground, Math.max(ground.minX, Math.min(maxX, x)), Math.max(ground.minZ, Math.min(maxZ, z)));
        if (ground.reach[i] && !taken.has(i)) {
            taken.add(i);
            stops.push({ i });
        }
    };
    visit();
    const legs = [[1, 0], [0, 1], [-1, 0], [0, -1]];
    for (let leg = 0; (Math.floor(leg / 2) * gap) <= 2 * reachOut + gap; leg++) {
        const [dx, dz] = legs[leg % 4];
        for (let n = 0; n < (Math.floor(leg / 2) + 1) * gap; n++) {
            x += dx;
            z += dz;
            visit();
        }
    }
    if (!stops.length) return fail('A spiral finds no ground it can walk to there.');
    if (inward) stops.reverse();
    stops[0].keep = stops[stops.length - 1].keep = true;
    return finish('spiral', walk(ground, stops, options), { ...options,
        say: r => `spiral ${inward ? 'inward' : 'outward'} ${gap} apart, ${r.length} blocks` });
});

const tourLength = (order, distance, closed) => order.reduce((sum, place, n) =>
    sum + (n + 1 < order.length ? distance(place, order[n + 1]) : closed ? distance(place, order[0]) : 0), 0);

// nearest neighbour, then 2-opt; lengths are summed whole because a drop makes the two directions differ
function shortest(count, first, distance, closed) {
    const order = [first];
    const left = new Set([...Array(count).keys()].filter(n => n !== first));
    while (left.size) {
        const last = order[order.length - 1];
        const next = [...left].reduce((a, b) => distance(last, b) < distance(last, a) ? b : a);
        left.delete(next);
        order.push(next);
    }
    let best = tourLength(order, distance, closed);
    for (let better = true; better;) {
        better = false;
        for (let a = 1; a < count - 1; a++)
            for (let b = a + 1; b < count; b++) {
                const tried = [...order.slice(0, a), ...order.slice(a, b + 1).reverse(), ...order.slice(b + 1)];
                const length = tourLength(tried, distance, closed);
                if (length >= best - 1e-9) continue;
                order.splice(0, count, ...tried);
                best = length;
                better = true;
            }
    }
    return order;
}

// options: points [{ name, x, y, z }], order 'shortest' or 'given', closed, from
export const waypointRound = guarded((ground, options) => {
    const { points, order = 'shortest', closed = true, from } = options;
    if (!Array.isArray(points) || !points.length) return fail('Name the places to walk between.');
    if (points.length > MOST_PLACES) return fail(`A round takes at most ${MOST_PLACES} places.`);
    const places = [];
    const missed = [];
    for (const point of points) {
        const i = Number.isFinite(point?.x) && Number.isFinite(point?.z) ? nearestIndex(ground, point) : -1;
        const cell = i < 0 ? null : cellOf(ground, i);
        if (cell && Math.hypot(cell.x - Math.floor(point.x), cell.z - Math.floor(point.z)) <= NEAR_PLACE)
            places.push({ i, name: String(point.name ?? `point ${places.length + 1}`), keep: true });
        else missed.push({ ...point });
    }
    if (!places.length) return fail('None of those places is on ground I can walk to in this area.');
    let ordered = places;
    if (order !== 'given' && places.length > 2) {
        const costs = places.map(place => distancesFrom(ground, place.i));
        const distance = (a, b) => costs[a].get(places[b].i) ?? Infinity;
        const here = from ? cellOf(ground, nearestIndex(ground, from)) : null;
        const away = (n) => here ? Math.hypot(cellOf(ground, places[n].i).x - here.x, cellOf(ground, places[n].i).z - here.z) : n;
        const first = [...places.keys()].reduce((a, b) => away(b) < away(a) ? b : a);
        const found = shortest(places.length, first, distance, closed);
        const given = [...places.keys()];
        // the search is a good guess, not the best: never answer with a longer round than the one asked about
        const pick = tourLength(given, distance, closed) < tourLength(found, distance, closed) ? given : found;
        ordered = pick.map(n => places[n]);
    }
    const stops = closed && ordered.length > 1 ? [...ordered, ordered[0]] : ordered;
    const made = walk(ground, stops, options);
    made.skipped.push(...missed);
    return finish('waypoints', made, { ...options, closed,
        say: r => `${closed ? 'round' : 'walk'} of ${ordered.map(p => p.name).join(', ')}, ${r.length} blocks` });
});

// mulberry32: small, and the same everywhere for the same seed
function random(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), state | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// options: count, seed, apart (least distance between one point and the next), coverage
export const randomRoute = guarded((ground, options) => {
    const { count = 10, seed, apart = 8, coverage = null } = options;
    if (!Number.isInteger(seed)) return fail('A random round needs a seed, a whole number.');
    if (!(count >= 1) || count > MOST_RANDOM) return fail(`Ask for 1 to ${MOST_RANDOM} random points.`);
    const next = random(seed);
    const cells = [];
    ground.reach.forEach((walkable, i) => { if (walkable) cells.push(i); });
    const weights = cells.map(i => {
        if (!coverage) return 1;
        const { x, z } = cellOf(ground, i);
        return (hasSeen(coverage, x, z) ? 1 : 4) / (1 + visitsAt(coverage, x, z)) ** 2;
    });
    const chosen = [];
    const taken = new Set();
    while (chosen.length < Math.floor(count)) {
        const last = chosen.length ? cellOf(ground, chosen[chosen.length - 1]) : null;
        const open = cells.map((i, n) => {
            if (taken.has(i)) return 0;
            const cell = last && cellOf(ground, i);
            return last && Math.hypot(cell.x - last.x, cell.z - last.z) < apart ? 0 : weights[n];
        });
        let left = next() * open.reduce((sum, w) => sum + w, 0);
        let pick = open.findIndex(w => w > 0 && (left -= w) < 0);
        if (pick < 0) pick = open.findLastIndex(w => w > 0);
        if (pick < 0) break;
        chosen.push(cells[pick]);
        taken.add(cells[pick]);
    }
    const note = chosen.length < count ? `; no more points lie ${apart} blocks apart` : '';
    return finish('random', walk(ground, chosen.map(i => ({ i, keep: true })), options), { ...options, note,
        say: r => `${plural(chosen.length, 'random point')} (seed ${seed}), ${r.length} blocks` });
});

// options: coverage, count (targets ahead), sight, from (where the bot is)
export const frontier = guarded((ground, options) => {
    const { coverage = createCoverage(ground), count = 3, sight = SIGHT, from } = options;
    const imagined = copyCoverage(coverage);
    let here = startCell(ground, from);
    const stops = [{ i: here }];
    // with nothing seen yet there is no edge: what can be seen from here is taken as the start of one
    if (!imagined.seen.includes(1)) markSeen(imagined, cellOf(ground, here), sight);
    const unseen = (i) => {
        const { x, z } = cellOf(ground, i);
        return !hasSeen(imagined, x, z);
    };
    const onEdge = (i) => {
        const { x, z } = cellOf(ground, i);
        return AROUND.some(([dx, dz]) => hasSeen(imagined, x + dx, z + dz));
    };
    while (stops.length <= count) {
        const costs = distancesFrom(ground, here);
        let best = -1;
        let rank = [2, Infinity];
        for (const [i, cost] of costs) {
            if (!unseen(i)) continue;
            // an edge of what is known comes first; ground touching nothing seen only when there is no edge
            const edge = onEdge(i) ? 0 : 1;
            if (edge < rank[0] || (edge === rank[0] && (cost < rank[1] || (cost === rank[1] && i < best))))
                [best, rank] = [i, [edge, cost]];
        }
        if (best < 0) break;
        stops.push({ i: best, keep: true });
        markSeen(imagined, cellOf(ground, best), sight);
        here = best;
    }
    if (stops.length === 1)
        return { ok: true, pattern: 'frontier', done: true, closed: false, waypoints: [], length: 0, seconds: 0,
            roundsPerHour: null, skipped: [], summary: coverage.seen.includes(1)
                ? 'Nothing left to see: all the ground I can walk to here has been seen.'
                : 'Nothing to walk to: all the ground here is in sight from where I stand.' };
    const target = cellOf(ground, stops[1].i);
    return { ...finish('frontier', walk(ground, stops, options), { ...options,
        say: r => `unseen ground from ${target.x}, ${target.z}, ${plural(stops.length - 1, 'target')}, ${r.length} blocks` }),
    done: false };
});

const PATTERNS = { perimeter, lawnmower, spiral, waypoints: waypointRound, random: randomRoute, frontier };

export function makeRoute(ground, pattern, options) {
    if (!Object.hasOwn(PATTERNS, pattern)) return fail(`The patterns are ${Object.keys(PATTERNS).join(', ')}.`);
    return PATTERNS[pattern](ground, options);
}

const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

// where to take a route up again. `passed` is how many waypoints have been reached; without it the leg nearest the
// bot is taken. Answers the index of the next waypoint to walk to.
export function resumeIndex(route, position, { passed = null } = {}) {
    const points = route?.waypoints;
    if (!Array.isArray(points) || !Number.isFinite(position?.x) || !Number.isFinite(position?.z))
        return fail('Resuming needs a route and where I am.');
    const done = (index) => ({ ok: true, index, done: index >= points.length });
    if (passed !== null) {
        const first = Math.max(0, Math.floor(passed));
        let best = first;
        for (let n = first + 1; n < Math.min(points.length, first + AHEAD + 1); n++)
            if (flat(points[n], position) < flat(points[best], position)) best = n;
        return done(Math.min(best, points.length));
    }
    let best = 0;
    let distance = points.length ? flat(points[0], position) : 0;
    for (let n = 1; n < points.length; n++) {
        const [a, b] = [points[n - 1], points[n]];
        const span = flat(a, b) ** 2;
        const t = span ? Math.max(0, Math.min(1, ((position.x - a.x) * (b.x - a.x) + (position.z - a.z) * (b.z - a.z)) / span)) : 0;
        const away = flat({ x: a.x + t * (b.x - a.x), z: a.z + t * (b.z - a.z) }, position);
        // standing on a waypoint, the one after it is next only if the bot is past it
        if (away < distance - 1e-9) [best, distance] = [n, away];
    }
    return done(best);
}

// the waypoint at `index` cannot be got to: it is left out and the rest linked again, from `from` or the one before
export const reroute = (ground, route, index, { from = null } = {}) => guarded(() => {
    const points = route?.waypoints;
    if (!Array.isArray(points) || !Number.isInteger(index) || index < 0 || index >= points.length)
        return fail('There is no such waypoint on the route.');
    const cellAt = (p) => indexOf(ground, p.x, p.z);
    const bad = points[index];
    const blocked = new Set([...(route.blocked ?? []), [bad.x, bad.z]].map(([x, z]) => indexOf(ground, x, z)));
    const before = from ? nearestIndex(ground, from) : index ? cellAt(points[index - 1]) : -1;
    // where the bot stands is walkable, whatever was marked
    blocked.delete(before);
    const rest = points.slice(index + 1).filter(p => !blocked.has(cellAt(p)))
        .map(p => ({ i: cellAt(p), name: p.name, keep: true }));
    const made = walk(ground, before < 0 ? rest : [{ i: before }, ...rest], { every: route.every, blocked });
    const ahead = before < 0 || from ? made.waypoints : made.waypoints.slice(1);
    const walked = points.slice(0, index);
    const waypoints = [...walked, ...ahead];
    const length = Math.round(waypoints.reduce((sum, p, n) => sum + (n ? flat(waypoints[n - 1], p) : 0), 0));
    const skipped = [bad, ...points.slice(index + 1).filter(p => p.name && blocked.has(cellAt(p))), ...made.skipped];
    const next = finish(route.pattern, { waypoints, length, skipped }, { ...route, note: '',
        say: r => `${route.pattern} of ${r.length} blocks with the way at ${bad.x}, ${bad.z} blocked` });
    return { ...next, index, blocked: [...(route.blocked ?? []), [bad.x, bad.z]] };
})(ground);
