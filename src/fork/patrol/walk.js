// Walks a route as a job: waypoint by waypoint without digging or building, noting at each what has been seen, looking
// for what was asked and keeping the record, so that whatever stops it a later call can go on. It only reports.

import pf from 'mineflayer-pathfinder';
import * as skills from '../../agent/library/skills.js';
import { walkCarefully } from '../walk.js';
import { describeUnseen, markSeen } from './coverage.js';
import { reroute } from './routes.js';
import { addSightings, lookAround, sightingLine } from './watch.js';

export const MAX_ANSWER = 900;
const TRIES = 2;
// this many waypoints in a row that cannot be reached, and it is the bot that is stuck, not the places
const GIVE_UP = 4;
const NEAR = 1;
const SHOWN_SIGHTINGS = 6;
const SHOWN_SKIPPED = 3;

export const clip = (text) => text.length > MAX_ANSWER ? `${text.slice(0, MAX_ANSWER - 3)}...` : text;

const columnOf = (p) => `${p.x},${p.z}`;
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const seenCount = (coverage) => coverage.seen.reduce((sum, n) => sum + n, 0);

// a route made anew must not send the bot back to what it could not reach
export function without(route, skipped) {
    if (!skipped.length) return route;
    const gone = new Set(skipped.map(columnOf));
    return { ...route, waypoints: route.waypoints.filter(p => !gone.has(columnOf(p))) };
}

function noteSkipped(record, points) {
    const known = new Set(record.skipped.map(columnOf));
    for (const { x, y, z, name } of points) {
        if (known.has(columnOf({ x, z }))) continue;
        known.add(columnOf({ x, z }));
        record.skipped.push({ x, y, z, ...(name !== undefined && { name }) });
    }
}

// a patrol passes fences, walls and fields that are not its to change. The cheat mode teleports, which only
// goToPosition does
const carefully = (bot) => (x, y, z) => bot.modes?.isOn('cheat')
    ? skills.goToPosition(bot, x, y, z, NEAR)
    : walkCarefully(bot, new pf.goals.GoalNear(x, y, z, NEAR));

// ground that the route leaves out altogether, which what has been seen does not count
export const leftOut = (cells) => cells
    ? `Not walked: ${cells} cells I cannot walk to and back from without digging or building.` : '';

export const pocketed = (ground) => (ground.pockets ?? []).reduce((sum, pocket) => sum + pocket.size, 0);

const ENDINGS = {
    done: () => 'Done.',
    time: ({ minutes }) => `Stopped: the ${minutes === 1 ? '1 minute is' : `${minutes} minutes are`} up.`,
    found: () => 'Stopped at a find, as asked.',
    interrupted: () => 'Stopped: interrupted.',
    stuck: () => `Stopped: I could not reach ${GIVE_UP} waypoints in a row, something is in the way here.`,
};

function report({ record, ground, reason, minutes, seconds, problem }) {
    const total = record.route.waypoints.length;
    const got = reason === 'done' ? `${many(record.rounds, 'round')} walked`
        : `at waypoint ${record.passed} of ${total} in round ${record.rounds + 1}`;
    const head = [`${ENDINGS[reason]({ minutes })} ${got[0].toUpperCase()}${got.slice(1)}, ${many(Math.round(seconds), 'second')}.`,
        describeUnseen(ground, record.coverage).summary];
    if (pocketed(ground)) head.push(leftOut(pocketed(ground)));
    const tail = [];
    if (record.skipped.length) {
        const shown = record.skipped.slice(-SHOWN_SKIPPED).map(p => p.name ?? `(${p.x}, ${p.y}, ${p.z})`).join(', ');
        tail.push(`Skipped ${many(record.skipped.length, 'waypoint')} I could not reach, such as ${shown}.`);
    }
    if (problem) tail.push(problem);
    if (reason !== 'done') tail.push('Call patrol again with the same area and pattern to go on.');

    const seen = [];
    if (record.options.watch.length && !record.sightings.length) seen.push(`Saw no ${record.options.watch.join(' or ')}.`);
    if (record.sightings.length) {
        // as many as fit, and the count of the rest
        let shown = Math.min(SHOWN_SIGHTINGS, record.sightings.length);
        const list = () => {
            const more = record.sightings.length - shown;
            return ['Seen:', ...record.sightings.slice(0, shown).map(sightingLine),
                ...(more ? [`and ${more} more, ask patrolStatus`] : [])];
        };
        while (shown > 1 && [...head, ...list(), ...tail].join('\n').length > MAX_ANSWER) shown--;
        seen.push(...list());
    }
    return clip([...head, ...seen, ...tail].join('\n'));
}

/**
 * @param {Object} bot
 * @param {Object} route - from a route maker. The one walked and how far are kept in the record as it goes.
 * @param {Object} options
 * @param {Object} options.ground - from buildArea, to link the route again past a blocked waypoint.
 * @param {Object} options.record - from newRecord or loadPatrol. It is changed, and record.passed is where to start.
 * @param {Function} [options.save] - (record), at every waypoint and at the end.
 * @param {Function} [options.next] - (round, position) to the route of the next round.
 * @param {number} [options.rounds] - the record's rounds at which it is done.
 * @param {number|null} [options.minutes] - the most time for this call.
 * @param {boolean} [options.untilSeen] - done as soon as a round shows nothing new.
 * @returns {Promise<{ok: boolean, reason?: string, found?: Object[], text: string}>} never throws.
 */
export async function walkRoute(bot, route, {
    ground, record, save = () => {}, next = null, rounds = 1, minutes = null, stopOnFind = false, untilSeen = false,
    travel = carefully(bot), now = Date.now, look = lookAround,
} = {}) {
    const found = [];
    let problem = null;
    const keep = () => {
        record.last = now();
        try {
            save(record);
        } catch (err) {
            console.warn('Could not save the patrol record:', err);
            problem = `The patrol record could not be saved (${err.message}).`;
        }
    };
    const observe = () => {
        const { watch, sight } = record.options;
        markSeen(record.coverage, bot.entity.position, sight);
        const things = watch.length ? look(bot, watch, { sight }) : [];
        const fresh = addSightings(record.sightings, things, now());
        found.push(...fresh);
        return fresh;
    };
    const go = async (point) => {
        // the travel's own chatter would bury the result
        const before = bot.output;
        try {
            return !!await travel(point.x + 0.5, point.y, point.z + 0.5);
        } catch (err) {
            console.warn('Could not walk to a waypoint:', err);
            return false;
        } finally {
            bot.output = before;
        }
    };

    try {
        const started = now();
        record.route = route;
        record.ended = null;
        let seenBefore = seenCount(record.coverage);
        let failures = 0;
        let reason = null;
        const here = bot.entity.position;
        const inside = here.x >= ground.minX && here.x < ground.minX + ground.width
            && here.z >= ground.minZ && here.z < ground.minZ + ground.depth;
        if (inside && observe().length && stopOnFind) reason = 'found';
        keep();

        while (!reason) {
            const points = record.route.waypoints;
            if (record.passed >= points.length) {
                if (points.length) record.rounds++;
                // a route of one point is nothing to go round again
                if (record.rounds >= rounds || !next || points.length < 2
                    || (untilSeen && seenCount(record.coverage) === seenBefore)) {
                    reason = 'done';
                    break;
                }
                const made = next(record.rounds, bot.entity.position);
                if (!made.ok || made.done) {
                    if (!made.ok) problem = made.error;
                    reason = 'done';
                    break;
                }
                seenBefore = seenCount(record.coverage);
                record.route = without(made, record.skipped);
                record.passed = 0;
                continue;
            }
            if (bot.interrupt_code) reason = 'interrupted';
            else if (minutes && now() - started >= minutes * 60000) reason = 'time';
            if (reason) break;

            const point = points[record.passed];
            let there = false;
            for (let attempt = 0; attempt < TRIES && !there && !bot.interrupt_code; attempt++) there = await go(point);
            // a walk cut short has not failed
            if (bot.interrupt_code) {
                reason = 'interrupted';
                break;
            }
            if (!there) {
                noteSkipped(record, [point]);
                const linked = reroute(ground, record.route, record.passed);
                if (linked.ok) {
                    noteSkipped(record, linked.skipped);
                    record.route = linked;
                } else record.route = { ...record.route, waypoints: points.filter((_, n) => n !== record.passed) };
                if (++failures >= GIVE_UP) reason = 'stuck';
                keep();
                continue;
            }
            failures = 0;
            record.passed++;
            if (observe().length && stopOnFind) reason = 'found';
            keep();
        }

        record.ended = reason;
        keep();
        const seconds = (now() - started) / 1000;
        return { ok: true, reason, found, text: report({ record, ground, reason, minutes, seconds, problem }) };
    } catch (err) {
        console.warn('The patrol failed:', err);
        keep();
        return { ok: false, found, text: clip(`The patrol failed: ${err.message}`) };
    }
}
