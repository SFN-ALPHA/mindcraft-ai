import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildArea, cellOf, indexOf, neighbours } from '../../src/fork/patrol/area.js';
import { createCoverage, markSeen } from '../../src/fork/patrol/coverage.js';
import { estimate, frontier, lawnmower, makeRoute, perimeter, randomRoute, reroute, resumeIndex, spiral,
    waypointRound } from '../../src/fork/patrol/routes.js';

const box = (w, d) => ({ box: [[0, 64, 0], [w - 1, 64, d - 1]], dimension: 'overworld' });
const flat = () => 64;
const plain = buildArea(box(20, 30), flat);

// a lake in the middle, a wall with a pocket behind it in the north-east, and a cliff 5 high along the south
const lake = (x, z) => x >= 7 && x <= 12 && z >= 10 && z <= 20;
const rough = (x, z) => {
    if (lake(x, z)) return null;
    if ((x === 14 && z <= 5) || (z === 5 && x >= 14)) return null;
    return z >= 27 ? 59 : 64;
};
const broken = buildArea(box(20, 30), rough, { start: { x: 2, y: 64, z: 2 } });

// every cell walked between the waypoints of a route, found by walking each leg in a straight line
const walked = (route) => route.waypoints.flatMap((b, n) => {
    const a = route.waypoints[n - 1] ?? b;
    const steps = Math.max(Math.abs(b.x - a.x), Math.abs(b.z - a.z), 1);
    return Array.from({ length: steps + 1 }, (_, i) => ({ x: Math.round(a.x + (b.x - a.x) * i / steps),
        z: Math.round(a.z + (b.z - a.z) * i / steps) }));
});
const farthest = (ground, route) => {
    const path = walked(route);
    let worst = 0;
    ground.reach.forEach((walkable, i) => {
        if (!walkable) return;
        const { x, z } = cellOf(ground, i);
        worst = Math.max(worst, Math.min(...path.map(p => Math.hypot(p.x - x, p.z - z))));
    });
    return worst;
};
const onGround = (ground, route) => walked(route).every(p => ground.reach[indexOf(ground, p.x, p.z)] === 1);
const same = (a, b) => a.x === b.x && a.z === b.z;

test('a flat area is all one piece of ground', () => {
    assert.equal(plain.size, 600);
    assert.deepEqual(plain.pockets, []);
    assert.equal(plain.summary, '600 cells to walk');
});

test('a lake is not ground, a walled pocket is reported, and the foot of a cliff is no way back', () => {
    assert.ok(broken.ok);
    assert.equal(broken.reach[indexOf(broken, 9, 15)], 0);
    assert.equal(broken.reach[indexOf(broken, 17, 2)], 0);
    assert.equal(broken.reach[indexOf(broken, 5, 28)], 0);
    assert.deepEqual(broken.pockets.map(p => [p.size, p.oneWay]), [[60, false], [25, false]]);
    // a drop of three can be walked down and not back up
    const step = buildArea(box(10, 10), (x) => x < 5 ? 64 : 61, { start: [0, 64, 0] });
    assert.equal(step.size, 50);
    assert.deepEqual(step.pockets.map(p => [p.size, p.oneWay]), [[50, true]]);
});

test('a diagonal is not cut past a corner', () => {
    const corner = buildArea(box(2, 2), (x, z) => x === 1 && z === 0 ? null : 64);
    assert.ok(!neighbours(corner, indexOf(corner, 0, 0)).includes(indexOf(corner, 1, 1)));
});

test('a centre and radius is a disc, and an area over the limit answers with a sentence', () => {
    const disc = buildArea({ center: [0, 64, 0], radius: 5 }, flat);
    assert.equal(disc.size, 81);
    const huge = buildArea(box(600, 500), flat);
    assert.equal(huge.ok, false);
    assert.match(huge.error, /600 by 500.*limit is 250000/);
    assert.equal(perimeter(huge).ok, false);
    assert.match(buildArea({}, flat).error, /box of two corners/);
    assert.match(buildArea(box(3, 3), () => null).error, /nowhere to stand/);
    assert.match(buildArea(box(3, 3), () => { throw new Error('chunk gone'); }).error, /chunk gone/);
    assert.match(makeRoute(plain, 'zigzag').error, /patterns are/);
    assert.match(randomRoute(plain).error, /seed/);
});

test('lawnmower passes within 4 blocks of every cell', (t) => {
    const route = lawnmower(plain, { from: { x: 0, y: 64, z: 0 } });
    t.diagnostic(route.summary);
    assert.ok(farthest(plain, route) <= 4);
    assert.ok(onGround(plain, route));
    assert.match(route.summary, /^3 lanes north-south 8 apart, \d+ blocks, \d+ waypoints, about \d+ seconds$/);
});

test('lawnmower joins its lanes round a lake and stays on reachable ground', () => {
    const route = lawnmower(broken);
    assert.ok(onGround(broken, route));
    assert.deepEqual(route.skipped, []);
    assert.ok(route.waypoints.some(p => p.z > 20) && route.waypoints.some(p => p.z < 10));
    assert.ok(farthest(broken, route) <= 7);
});

test('a perimeter round returns to its start and stays inside', (t) => {
    const route = perimeter(plain, { margin: 0, from: { x: 0, z: 0 } });
    t.diagnostic(route.summary);
    const points = route.waypoints;
    assert.ok(same(points[0], points[points.length - 1]));
    assert.equal(route.length, 96);
    assert.ok(walked(route).every(p => p.x === 0 || p.x === 19 || p.z === 0 || p.z === 29));
    // clockwise with north up: east first
    assert.ok(points[1].x > 0 && points[1].z === 0);
    const other = perimeter(plain, { margin: 0, from: { x: 0, z: 0 }, clockwise: false });
    assert.ok(other.waypoints[1].x === 0 && other.waypoints[1].z > 0);
    assert.equal(other.length, 96);

    const inset = perimeter(plain, { margin: 3 });
    assert.ok(walked(inset).every(p => p.x >= 3 && p.x <= 16 && p.z >= 3 && p.z <= 26));
    const both = perimeter(plain, { margin: 0, backAndForth: true });
    assert.equal(both.length, 192);
    assert.match(perimeter(plain, { margin: 20 }).error, /too narrow/);
    assert.ok(onGround(broken, perimeter(broken)));
});

test('a spiral out from the centre reaches the edge, and inward ends where it began', (t) => {
    const route = spiral(plain);
    t.diagnostic(route.summary);
    assert.ok(onGround(plain, route));
    assert.ok(route.waypoints.some(p => p.x === 0) && route.waypoints.some(p => p.x === 19));
    assert.ok(route.waypoints.some(p => p.z === 0) && route.waypoints.some(p => p.z === 29));
    assert.ok(farthest(plain, route) <= 5);
    const inward = spiral(plain, { inward: true });
    assert.ok(same(inward.waypoints[inward.waypoints.length - 1], route.waypoints[0]));
    assert.ok(onGround(broken, spiral(broken, { centre: { x: 2, z: 2 } })));
});

test('the shortest round is no longer than the given order, open or closed', (t) => {
    const points = [['farm', 1, 1], ['gate', 18, 28], ['shed', 2, 27], ['well', 17, 2], ['pen', 3, 3]]
        .map(([name, x, z]) => ({ name, x, y: 64, z }));
    for (const closed of [true, false]) {
        const given = waypointRound(plain, { points, order: 'given', closed });
        const best = waypointRound(plain, { points, closed, from: { x: 0, z: 0 } });
        t.diagnostic(best.summary);
        assert.ok(best.length < given.length, `${best.length} against ${given.length}`);
        assert.equal(best.waypoints.filter(p => p.name).length, closed ? 6 : 5);
        assert.equal(same(best.waypoints[0], best.waypoints[best.waypoints.length - 1]), closed);
        assert.equal(best.roundsPerHour > 0, closed);
    }
    const lost = waypointRound(broken, { points: [...points.slice(0, 2), { name: 'cellar', x: 18, y: 64, z: 1 }] });
    assert.deepEqual(lost.skipped.map(p => p.name), ['cellar']);
    assert.match(lost.summary, /1 point skipped$/);
});

test('random points are the same for a seed, spread out, and lean to where it has been least', (t) => {
    const route = randomRoute(plain, { seed: 7, count: 12 });
    t.diagnostic(route.summary);
    assert.deepEqual(route, randomRoute(plain, { seed: 7, count: 12 }));
    assert.notDeepEqual(route.waypoints, randomRoute(plain, { seed: 8, count: 12 }).waypoints);
    assert.ok(onGround(plain, route));
    assert.ok(route.waypoints.some(p => p.z < 10) && route.waypoints.some(p => p.z > 20));
    const pair = randomRoute(plain, { seed: 3, count: 20, apart: 15, every: 1000 });
    assert.ok(pair.waypoints.length > 1);

    const coverage = createCoverage(plain);
    for (let n = 0; n < 10; n++) markSeen(coverage, { x: 10, z: 7 }, 12);
    for (let z = 0; z < 15; z += 4) for (let x = 0; x < 20; x += 4) for (let n = 0; n < 5; n++) markSeen(coverage, { x, z }, 3);
    const chosen = [1, 2, 3, 4, 5].map(seed => randomRoute(plain, { seed, count: 1, coverage }).waypoints[0]);
    assert.ok(chosen.filter(p => p.z > 15).length >= 4);
    assert.match(randomRoute(plain, { seed: 1, count: 5, apart: 100 }).summary, /no more points lie 100 blocks apart/);
});

test('frontier goes to the edge of what has not been seen, and says when nothing is left', (t) => {
    const coverage = createCoverage(plain);
    for (let z = 0; z < 15; z++) for (let x = 0; x < 20; x++) markSeen(coverage, { x, z }, 0);
    const route = frontier(plain, { coverage, from: { x: 5, y: 64, z: 2 } });
    t.diagnostic(route.summary);
    assert.equal(route.done, false);
    assert.ok(route.waypoints.some(p => p.x === 5 && p.z === 15));
    assert.ok(onGround(plain, route));

    markSeen(coverage, { x: 10, z: 15 }, 40);
    const done = frontier(plain, { coverage });
    assert.equal(done.done, true);
    assert.deepEqual(done.waypoints, []);
    assert.match(done.summary, /Nothing left to see/);
    assert.equal(frontier(plain, { from: { x: 0, z: 0 } }).done, false);
});

test('a walk is taken up again where it was left', () => {
    const route = lawnmower(plain, { from: { x: 0, z: 0 } });
    const mid = 5;
    const [a, b] = [route.waypoints[mid - 1], route.waypoints[mid]];
    const between = { x: a.x + (b.x - a.x) * 0.5, z: a.z + (b.z - a.z) * 0.5 };
    assert.equal(resumeIndex(route, between).index, mid);
    assert.equal(resumeIndex(route, between, { passed: mid }).index, mid);
    // far off, having gone to eat: nothing is jumped over but the few just ahead
    assert.ok(resumeIndex(route, { x: 16, z: 0 }, { passed: 1 }).index <= 4);
    assert.equal(resumeIndex(route, between, { passed: route.waypoints.length }).done, true);
    assert.equal(resumeIndex({}, between).ok, false);
});

test('a blocked waypoint is skipped, reported and gone round', () => {
    const route = lawnmower(plain, { from: { x: 0, z: 0 } });
    const bad = route.waypoints[3];
    const next = reroute(plain, route, 3);
    assert.equal(next.ok, true);
    assert.equal(next.index, 3);
    assert.deepEqual(next.waypoints.slice(0, 3), route.waypoints.slice(0, 3));
    assert.ok(!next.waypoints.slice(3).some(p => same(p, bad)));
    assert.ok(walked({ waypoints: next.waypoints.slice(2) }).every(p => !same(p, bad)));
    assert.ok(same(next.skipped[0], bad));
    assert.match(next.summary, /blocked/);
    const again = reroute(plain, next, 4, { from: next.waypoints[3] });
    assert.equal(again.blocked.length, 2);
    assert.equal(reroute(plain, route, 999).ok, false);
});

test('length and time', () => {
    assert.deepEqual(estimate({ length: 430, closed: true }), { length: 430, seconds: 100, roundsPerHour: 36 });
    assert.equal(estimate({ length: 430, closed: false }, 8.6).seconds, 50);
});
