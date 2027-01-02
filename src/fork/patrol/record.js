// The one patrol record of a bot, bots/<bot name>/patrol.json: what was asked for, how far the walk has got, what it
// has seen and how it ended. It is what a later call goes on from, and what patrolStatus answers from.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createCoverage, loadCoverage, saveCoverage } from './coverage.js';

const VERSION = 1;
const NONE = 'There is no patrol on record.';

export function patrolFile(botName) {
    if (typeof botName !== 'string' || botName === '' || botName === '.' || /[/\\\0]|\.\./.test(botName))
        throw new Error(`${JSON.stringify(botName)} is not a valid bot name.`);
    return path.join('bots', botName, 'patrol.json');
}

// the ground that can be walked, kept as a record of "seen" columns, so that what is unseen can be told of later
// without reading the world again
export function walkableOf(ground) {
    const walkable = createCoverage(ground);
    walkable.seen.set(ground.reach);
    return walkable;
}

/** The stored mask as the ground that shareSeen and describeUnseen ask for. */
export const groundOf = ({ walkable }) => ({ minX: walkable.minX, minZ: walkable.minZ, width: walkable.width,
    depth: walkable.depth, reach: walkable.seen, ys: new Int32Array(walkable.seen.length),
    size: walkable.seen.reduce((sum, n) => sum + n, 0) });

export function newRecord({ area, pattern, options, ground, now }) {
    return { area, pattern, options, route: null, passed: 0, rounds: 0, coverage: createCoverage(ground),
        walkable: walkableOf(ground), sightings: [], skipped: [], started: now, last: now, ended: null };
}

/** Written beside the file and moved over it, so that a crash during a save leaves the old one whole. */
export function savePatrol(botName, record) {
    const file = patrolFile(botName);
    const data = { version: VERSION, ...record, coverage: saveCoverage(record.coverage),
        walkable: saveCoverage(record.walkable) };
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    try {
        const fd = openSync(temporary, 'w');
        try {
            writeFileSync(fd, JSON.stringify(data));
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        renameSync(temporary, file);
    } catch (err) {
        rmSync(temporary, { force: true });
        throw err;
    }
}

const isPoint = (p) => [p?.x, p?.y, p?.z].every(Number.isFinite);

function check(data) {
    if (data?.version !== VERSION) throw new Error(`its version is not ${VERSION}`);
    const { area, pattern, options, route, passed, rounds, sightings, skipped } = data;
    const shaped = area?.dimension && (Array.isArray(area.box) || isPoint(area.center)) && typeof pattern === 'string'
        && Array.isArray(options?.watch) && Number.isInteger(passed) && Number.isInteger(rounds)
        && (route === null || (Array.isArray(route?.waypoints) && route.waypoints.every(isPoint)))
        && Array.isArray(sightings) && sightings.every(s => typeof s?.what === 'string' && isPoint(s.at))
        && Array.isArray(skipped) && skipped.every(isPoint);
    if (!shaped) throw new Error('parts of it are missing or wrong');
    const [coverage, walkable] = [data.coverage, data.walkable].map(loadCoverage);
    if (!coverage.ok || !walkable.ok) throw new Error('what it had seen cannot be read');
    const record = { ...data, coverage: coverage.coverage, walkable: walkable.coverage };
    delete record.version;
    return record;
}

/** { ok: true, record } or { ok: false, error } with a sentence. Never throws. */
export function loadPatrol(botName) {
    try {
        return { ok: true, record: check(JSON.parse(readFileSync(patrolFile(botName), 'utf8'))) };
    } catch (err) {
        if (err.code === 'ENOENT') return { ok: false, error: NONE };
        console.warn('Could not read the patrol record:', err);
        return { ok: false, error: `${NONE.slice(0, -1)}: the file is damaged (${err.message.replace(/\.$/, '')}).` };
    }
}
