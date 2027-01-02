import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { markSeen, shareSeen } from '../../src/fork/patrol/coverage.js';
import { groundOf, loadPatrol, newRecord, patrolFile, savePatrol } from '../../src/fork/patrol/record.js';

const start = process.cwd();
const dir = mkdtempSync(path.join(tmpdir(), 'patrol-record-'));
before(() => process.chdir(dir));
after(() => {
    process.chdir(start);
    rmSync(dir, { recursive: true, force: true });
});

const ground = { minX: 0, minZ: 0, width: 20, depth: 10, reach: new Uint8Array(200).fill(1), ys: new Int32Array(200), size: 200 };
const record = () => newRecord({ area: { label: 'farm', dimension: 'overworld', box: [[0, 64, 0], [19, 64, 9]] },
    pattern: 'lawnmower', options: { sight: 8, watch: ['hostiles'] }, ground, now: 5 });

test('a record comes back as it was saved', () => {
    assert.deepEqual(loadPatrol('Nobody'), { ok: false, error: 'There is no patrol on record.' });
    const saved = record();
    markSeen(saved.coverage, { x: 0, z: 0 }, 5);
    saved.sightings.push({ what: 'zombie', count: 1, at: { x: 1, y: 64, z: 2 }, when: 6 });
    savePatrol('Jarvis', saved);
    assert.ok(!existsSync(`${patrolFile('Jarvis')}.tmp`));
    const { ok, record: loaded } = loadPatrol('Jarvis');
    assert.ok(ok);
    assert.deepEqual(loaded, saved);
    assert.equal(shareSeen(groundOf(loaded), loaded.coverage), shareSeen(ground, saved.coverage));
});

test('a damaged file is no patrol on record, said in a sentence', () => {
    savePatrol('Jarvis', record());
    for (const text of ['{"version": 1,', '{"version": 9}', '{"version": 1, "area": {}}', 'null']) {
        writeFileSync(patrolFile('Jarvis'), text);
        const loaded = loadPatrol('Jarvis');
        assert.equal(loaded.ok, false, text);
        assert.match(loaded.error, /^There is no patrol on record: the file is damaged \(.+\)\.$/, text);
    }
});

test('a bot name cannot lead out of its folder', () => {
    assert.throws(() => patrolFile('../x'), /not a valid bot name/);
    assert.equal(loadPatrol('a/b').ok, false);
});
