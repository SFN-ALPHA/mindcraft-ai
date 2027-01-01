import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildArea } from '../../src/fork/patrol/area.js';
import { createCoverage, describeUnseen, loadCoverage, markSeen, saveCoverage, shareSeen,
    visitsAt } from '../../src/fork/patrol/coverage.js';
import { lawnmower } from '../../src/fork/patrol/routes.js';

const box = (w, d) => ({ box: [[0, 64, 0], [w - 1, 64, d - 1]] });
const ground = (w, d) => buildArea(box(w, d), () => 64);

test('share seen and what is left, in compass words', () => {
    const area = ground(20, 30);
    const coverage = createCoverage(area);
    assert.equal(shareSeen(area, coverage), 0);
    assert.equal(describeUnseen(area, coverage).summary, '0% seen. Not yet: all over, about 600 blocks.');
    for (let z = 0; z < 15; z++) for (let x = 0; x < 20; x++) markSeen(coverage, { x, z }, 0);
    assert.equal(shareSeen(area, coverage), 0.5);
    const told = describeUnseen(area, coverage);
    assert.equal(told.summary, '50% seen. Not yet: the south side, about 300 blocks.');
    assert.deepEqual(told.parts[0].box, [[0, 64, 15], [19, 64, 29]]);
    markSeen(coverage, { x: 0, z: 15 }, 20);
    assert.match(describeUnseen(area, coverage).summary, /the south-east corner/);
    markSeen(coverage, { x: 10, z: 20 }, 40);
    assert.equal(describeUnseen(area, coverage).summary, 'All of the area has been seen.');
});

test('standing somewhere sees a circle and counts the visit', () => {
    const coverage = createCoverage(ground(20, 30));
    assert.equal(markSeen(coverage, { x: 10, z: 10 }, 2), 13);
    assert.equal(markSeen(coverage, { x: 10, z: 10 }, 2), 0);
    assert.equal(visitsAt(coverage, 10, 10), 2);
    assert.equal(markSeen(coverage, null), 0);
});

test('saved as plain data and read back, small for a large area', (t) => {
    const area = ground(200, 200);
    const coverage = createCoverage(area);
    const route = lawnmower(area, { sight: 16 });
    // half a walk, so that what is seen has a ragged edge
    for (const point of route.waypoints.slice(0, route.waypoints.length / 2)) markSeen(coverage, point, 8);
    const text = JSON.stringify(saveCoverage(coverage));
    t.diagnostic(`${text.length} characters for 200 by 200, ${Math.round(shareSeen(area, coverage) * 100)}% seen`);
    assert.ok(text.length < 8000, `${text.length} characters`);
    const loaded = loadCoverage(JSON.parse(text));
    assert.deepEqual(loaded.coverage, coverage);
});

test('a damaged record answers with a sentence', () => {
    const saved = saveCoverage(createCoverage(ground(20, 30)));
    for (const bad of [null, {}, { ...saved, width: 1e6 }, { ...saved, seen: [0, 5] }, { ...saved, seen: [0, 1e9] },
        { ...saved, visits: 'x' }]) {
        const loaded = loadCoverage(bad);
        assert.equal(loaded.ok, false);
        assert.match(loaded.error, /\.$/);
    }
});
