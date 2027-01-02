// Commands for patrols and searches: a plan that only looks, the walk as an action, and what the record holds. The
// area and the pattern are the model's to choose, and so is what to do about a sighting.

import * as skills from '../../agent/library/skills.js';
import { buildArea } from '../patrol/area.js';
import { createCoverage, describeUnseen, SIGHT } from '../patrol/coverage.js';
import { standAt } from '../patrol/ground.js';
import { groundOf, loadPatrol, newRecord, savePatrol, walkableOf } from '../patrol/record.js';
import { makeRoute, resumeIndex } from '../patrol/routes.js';
import { clip, leftOut, pocketed, walkRoute, without } from '../patrol/walk.js';
import { parseWatch, sightingLine } from '../patrol/watch.js';
import { safely } from './templates.js';

const PATTERNS = ['perimeter', 'lawnmower', 'spiral', 'waypoints', 'random', 'frontier'];
const MOST_RADIUS = 128;
const PAGE = 8;
const COORDINATES = /^(-?\d+)\s*[,\s]\s*(-?\d+)$/;

const dimensionOf = (bot) => String(bot.game?.dimension ?? 'overworld').replace(/^minecraft:/, '');
// farmland and paths are a little under a block high, hence the extra on y
const cellOf = ({ x, y, z }) => ({ x: Math.floor(x), y: Math.floor(y + 0.2), z: Math.floor(z) });
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const whole = (value, low, high) => Number.isInteger(value) && value >= low && value <= high;

// a zone or a place of the base book, by name in any case of letters
function inBook(agent, name) {
    if (!agent.base?.enabled) return null;
    const lower = name.toLowerCase();
    const zone = agent.base.zones().find(z => z.name.toLowerCase() === lower);
    if (zone) return { zone };
    const place = agent.base.findPlace(name);
    return place ? { place } : null;
}

/** The area a word stands for, as { area } or { error }. An area is { label, dimension, box } or { ..., center, radius }. */
function resolveArea(agent, word, radius) {
    const { bot } = agent;
    if (!bot.entity?.position) return { error: 'I do not know where I am yet.' };
    const own = cellOf(bot.entity.position);
    const dimension = dimensionOf(bot);
    const name = String(word ?? '').trim();
    const circle = (label, center, more = {}) => whole(radius, 1, MOST_RADIUS)
        ? { area: { label, dimension, center, radius, ...more } }
        : { error: `For "${label}", give a radius, a whole number from 1 to ${MOST_RADIUS}.` };
    if (name.toLowerCase() === 'here') return circle('here', own, { here: true });
    const numbers = name.match(COORDINATES);
    if (numbers) return circle(`${numbers[1]},${numbers[2]}`, { x: Number(numbers[1]), y: own.y, z: Number(numbers[2]) });
    const known = inBook(agent, name);
    if (!known) {
        return { error: `I know no zone or place called "${name}". Give a name from the base book, "here" with a radius, or "x,z" with a radius.` };
    }
    const found = known.zone ?? known.place;
    if (found.dimension !== dimension)
        return { error: `"${found.name}" is in ${found.dimension} and I am in ${dimension}.` };
    if (known.place) return circle(found.name, { x: found.x, y: found.y, z: found.z });
    // the ground is looked for near the bot's own height, as far as the zone reaches that high or low
    const [low, high] = found.box;
    const y = clamp(own.y, low[1], high[1]);
    return { area: { label: found.name, dimension, box: [[low[0], y, low[2]], [high[0], y, high[2]]] } };
}

const centreOf = ({ box, center }) => center
    ?? { x: Math.floor((box[0][0] + box[1][0]) / 2), y: box[0][1], z: Math.floor((box[0][2] + box[1][2]) / 2) };

const isInside = ({ box, center, radius }, { x, z }) => box
    ? x >= box[0][0] && x <= box[1][0] && z >= box[0][2] && z <= box[1][2]
    : (x - center.x) ** 2 + (z - center.z) ** 2 <= radius ** 2;

// "here" is where the bot was when the patrol began, so it is the same area while the bot is still within it
function sameArea(kept, wanted, own) {
    if (kept.dimension !== wanted.dimension) return false;
    if (kept.box || wanted.box)
        return !!kept.box && !!wanted.box && [0, 1].every(n => [0, 2].every(a => kept.box[n][a] === wanted.box[n][a]));
    if (kept.radius !== wanted.radius) return false;
    return (kept.center.x === wanted.center.x && kept.center.z === wanted.center.z)
        || (!!wanted.here && isInside(kept, own));
}

function resolvePoints(agent, text) {
    const names = String(text ?? '').split(',').map(name => name.trim()).filter(Boolean);
    if (names.length === 0) return { error: 'For waypoints, give points: names from the base book, with commas between.' };
    const points = [];
    for (const name of names) {
        const known = inBook(agent, name);
        if (!known) return { error: `There is no zone or place called "${name}" in the base book.` };
        if (known.place) {
            const { name: label, x, y, z } = known.place;
            points.push({ name: label, x, y, z });
        } else points.push({ name: known.zone.name, ...centreOf({ box: known.zone.box }) });
    }
    return { points };
}

// everything a call asks for, checked, as { area, options } or { error }
function understand(agent, { area, pattern, radius, margin = 1, sight = SIGHT, points }) {
    if (!PATTERNS.includes(pattern)) return { error: `The patterns are ${PATTERNS.join(', ')}, not "${pattern}".` };
    if (!whole(margin, 0, 32)) return { error: `margin is a whole number from 0 to 32, not ${margin}.` };
    if (!whole(sight, 2, 32)) return { error: `sight is a whole number from 2 to 32, not ${sight}.` };
    const found = resolveArea(agent, area, radius);
    if (found.error) return found;
    const options = { margin, sight, watch: [] };
    if (pattern === 'waypoints') {
        const named = resolvePoints(agent, points);
        if (named.error) return named;
        options.points = named.points;
    }
    return { area: found.area, options };
}

function groundFor(bot, area) {
    const read = standAt(bot);
    const shape = area.box ? { box: area.box } : { center: area.center, radius: area.radius };
    const own = cellOf(bot.entity.position);
    const ground = buildArea({ ...shape, dimension: area.dimension }, read,
        { start: isInside(area, own) ? own : null });
    return { ground, unloaded: read.unloaded.size };
}

const unloadedNote = (unloaded) => unloaded
    ? ` ${unloaded} columns are not loaded yet and are left out: go nearer to take them in.` : '';

const routeFor = (ground, record, round, from) => makeRoute(ground, record.pattern, {
    ...record.options, spacing: record.options.sight, seed: record.options.seed + round, coverage: record.coverage, from,
});

const unfinished = (loaded, area, pattern, own) => loaded.ok && loaded.record.ended !== 'done'
    && loaded.record.pattern === pattern && sameArea(loaded.record.area, area, own);

// the arguments that walk what was planned. "here" is given as where it was, or it would move with the bot
function argumentsFor(area, pattern, { margin, sight, points }) {
    const word = area.here ? `${area.center.x},${area.center.z}` : area.label;
    return [`area "${word}"`, `pattern "${pattern}"`,
        ...(area.radius ? [`radius ${area.radius}`] : []),
        ...(pattern === 'perimeter' && margin !== 1 ? [`margin ${margin}`] : []),
        ...(sight !== SIGHT ? [`sight ${sight}`] : []),
        ...(points ? [`points "${points.map(p => p.name).join(', ')}"`] : [])].join(', ');
}

// a bot walled in (by its own shelter, say) would otherwise be told of a route of one waypoint and not why
export const closedInNote = ({ size, pockets }) => size <= 2 && pockets.length && pockets[0].size > size
    ? ' I am closed in where I stand: something blocks every way out, so free me first.' : '';

const pocketNote = ({ pockets }) => {
    if (!pockets.length) return '';
    const [low, high] = pockets[0].box;
    const drops = pockets.filter(p => p.oneWay).length;
    return ` The largest such pocket is ${pockets[0].size} cells from (${low.join(', ')}) to (${high.join(', ')}).`
        + (drops ? ` ${drops} of the pockets I could drop into and not get out of.` : '');
};

const skippedNote = (route) => route.skipped.length ? ` Not on the route: ${route.skipped.slice(0, 3)
    .map(p => p.name ?? `(${p.x}, ${p.z})`).join(', ')}.` : '';

function plan(agent, request) {
    const understood = understand(agent, request);
    if (understood.error) return understood.error;
    const { area, options } = understood;
    const { pattern } = request;
    const { bot } = agent;
    const own = cellOf(bot.entity.position);
    const { ground, unloaded } = groundFor(bot, area);
    if (!ground.ok) return ground.error + unloadedNote(unloaded);
    const loaded = loadPatrol(agent.name);
    const resumes = unfinished(loaded, area, pattern, own);
    const record = { pattern, options: { ...options, seed: 1 },
        coverage: resumes ? loaded.record.coverage : createCoverage(ground) };
    const route = routeFor(ground, record, 0, own);
    if (!route.ok) return route.error + closedInNote(ground) + unloadedNote(unloaded);
    if (route.done) return route.summary + unloadedNote(unloaded);
    return clip(`Plan for ${area.label}: ${route.summary}. ${ground.summary}.${closedInNote(ground)}${pocketNote(ground)}`
        + `${skippedNote(route)}${unloadedNote(unloaded)}`
        + (resumes ? ' An unfinished patrol of it is on record, which patrol goes on with.' : '')
        + ` To walk it, use patrol with ${argumentsFor(area, pattern, options)}.`);
}

async function patrolNow(agent, { area, options, pattern, prior, limits }, { travel, now }) {
    const { bot } = agent;
    const go = travel ? (x, y, z) => travel(bot, x, y, z) : undefined;
    let { ground, unloaded } = groundFor(bot, area);
    // from far off the area is not loaded, so go there first and look again
    if (!isInside(area, cellOf(bot.entity.position)) && (!ground.ok || unloaded)) {
        const { x, y, z } = centreOf(area);
        const before = bot.output;
        await (go ?? ((...to) => skills.goToPosition(bot, ...to, 3)))(x + 0.5, y, z + 0.5);
        bot.output = before;
        if (bot.interrupt_code) return 'Stopped on the way to the area: interrupted.';
        ({ ground, unloaded } = groundFor(bot, area));
    }
    if (!ground.ok) return ground.error + unloadedNote(unloaded);

    const record = prior ?? newRecord({ area, pattern, options, ground, now: now() });
    const changed = ['margin', 'sight', 'points']
        .filter(key => prior && JSON.stringify(prior.options[key]) !== JSON.stringify(options[key]));
    const kept = prior?.route && changed.length === 0;
    record.options = { ...options, seed: prior?.options.seed ?? now() % 2147483647 };
    record.walkable = walkableOf(ground);
    record.unloaded = unloaded;
    record.pocketed = pocketed(ground);
    if (record.coverage.width !== ground.width || record.coverage.depth !== ground.depth
        || record.coverage.minX !== ground.minX || record.coverage.minZ !== ground.minZ)
        record.coverage = createCoverage(ground);

    let route = kept ? record.route : routeFor(ground, record, record.rounds, bot.entity.position);
    if (!route.ok) return route.error + closedInNote(ground) + unloadedNote(unloaded);
    const opening = [];
    if (kept) {
        record.passed = resumeIndex(route, bot.entity.position, { passed: record.passed }).index;
        opening.push(`Going on with the patrol from waypoint ${record.passed} of ${route.waypoints.length}.`);
    } else {
        record.passed = 0;
        if (prior) {
            const why = changed.length ? `, as ${changed.join(' and ')} changed` : '';
            opening.push(`Going on with the patrol on a new route${why}, keeping what was seen.`);
        }
        if (route.done) opening.push(route.summary);
        route = without(route, record.skipped);
        if (route.skipped.length) opening.push(skippedNote(route).trim());
    }

    const frontier = pattern === 'frontier';
    const result = await walkRoute(bot, route, {
        ground, record, now, ...(go && { travel: go }),
        save: (data) => savePatrol(agent.name, data),
        next: (round, from) => routeFor(ground, record, round, from),
        rounds: frontier ? Infinity : limits.rounds, untilSeen: frontier,
        minutes: limits.minutes, stopOnFind: limits.stopOnFind,
    });
    const head = `Patrol of ${record.area.label} (${pattern}).${closedInNote(ground)}${opening.length ? ` ${opening.join(' ')}` : ''}`;
    return clip(`${head}\n${result.text}${unloadedNote(unloaded)}`);
}

function status(agent, page = 1) {
    const loaded = loadPatrol(agent.name);
    if (!loaded.ok) return loaded.error;
    const { record } = loaded;
    const pages = Math.max(1, Math.ceil(record.sightings.length / PAGE));
    if (!whole(page, 1, pages))
        return `There ${pages === 1 ? 'is only 1 page' : `are only ${pages} pages`} of sightings, not a page ${page}.`;
    const minutes = Math.round((Date.now() - record.started) / 60000);
    const ago = minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} h ago`;
    const walking = agent.actions?.currentActionLabel === 'action:patrol';
    const state = walking ? 'walking now' : record.ended === null ? 'cut off before it ended'
        : record.ended === 'done' ? 'finished' : `stopped (${record.ended})`;
    const at = record.ended === 'done' ? `${record.rounds} round${record.rounds === 1 ? '' : 's'} walked`
        : `waypoint ${record.passed} of ${record.route?.waypoints.length ?? 0} in round ${record.rounds + 1}`;
    const head = [`Patrol of ${record.area.label} (${record.pattern}), begun ${ago}: ${state}, ${at}.`,
        describeUnseen(groundOf(record), record.coverage).summary];
    if (record.skipped.length) {
        const { x, y, z } = record.skipped.at(-1);
        head.push(`Waypoints I could not reach: ${record.skipped.length}, the last at (${x}, ${y}, ${z}).`);
    }
    if (record.pocketed) head.push(leftOut(record.pocketed));
    if (record.unloaded) head.push(unloadedNote(record.unloaded).trim());
    const seen = record.sightings.length === 0
        ? [record.options.watch.length ? `No ${record.options.watch.join(' or ')} seen.` : 'It was not watching for anything.']
        : [`Sightings, page ${page} of ${pages}, ${record.sightings.length} in all:`,
            ...record.sightings.slice((page - 1) * PAGE, page * PAGE).map(sightingLine)];
    return clip([...head, ...seen].join('\n'));
}

const areaParam = { type: 'string', description: 'a zone or place name from the base book, "here", or "x,z"' };
const patternParam = { type: 'string', description: 'perimeter, lawnmower (search every part), spiral, waypoints, random or frontier (explore what is unseen)' };
const radiusParam = { type: 'int', description: 'how many blocks around; needed for a place, "here" and "x,z"', optional: true, domain: [1, MOST_RADIUS, '[]'] };
const marginParam = { type: 'int', description: 'for perimeter, how many blocks in from the edge', optional: true, default: 1, domain: [0, 32, '[]'] };
const sightParam = { type: 'int', description: 'how far it watches, and how far apart lanes and turns are', optional: true, default: SIGHT, domain: [2, 32, '[]'] };
const pointsParam = { type: 'string', description: 'for waypoints, the place names with commas between', optional: true };

/** @param {Object} [deps] - travel (bot, x, y, z) and now, for tests. */
export function makePatrolCommands({ travel = null, now = Date.now } = {}) {
    return [
        {
            name: '!patrolPlan',
            description: 'Plan a patrol or search of an area without walking it: how long it takes, what cannot be reached, and what to give patrol. Use it first when asked to patrol, guard, search or explore.',
            params: {
                'area': areaParam, 'pattern': patternParam, 'radius': radiusParam,
                'margin': marginParam, 'sight': sightParam, 'points': pointsParam,
            },
            perform: safely('plan the patrol', function (agent, area, pattern, radius, margin, sight, points) {
                return plan(agent, { area, pattern, radius, margin, sight, points });
            })
        },
        {
            name: '!patrol',
            description: 'Walk a patrol or search of an area, watching for what you name, and report what was seen. Called again after a stop with the same area and pattern, it goes on where it was.',
            params: {
                'area': areaParam, 'pattern': patternParam, 'radius': radiusParam,
                'watch': { type: 'string', description: 'what to report, with commas between: hostiles, players, or block and mob names like diamond_ore or villager', optional: true },
                'rounds': { type: 'int', description: 'how many times round, 1 unless minutes is given', optional: true, domain: [1, 1000, '[]'] },
                'minutes': { type: 'int', description: 'keep at it this long at most', optional: true, domain: [1, 600, '[]'] },
                'stop_on_find': { type: 'boolean', description: 'true to stop at the first new thing watched for', optional: true, default: false },
                'margin': marginParam, 'sight': sightParam, 'points': pointsParam,
                'fresh': { type: 'boolean', description: 'true to start over instead of going on with an unfinished patrol', optional: true, default: false },
            },
            perform: async function (agent, area, pattern, radius, watch, rounds, minutes, stop_on_find = false,
                margin = 1, sight = SIGHT, points = undefined, fresh = false) {
                try {
                    const understood = understand(agent, { area, pattern, radius, margin, sight, points });
                    if (understood.error) return understood.error;
                    if (rounds !== undefined && !whole(rounds, 1, 1000)) return `rounds is a whole number from 1 to 1000, not ${rounds}.`;
                    if (minutes !== undefined && !whole(minutes, 1, 600)) return `minutes is a whole number from 1 to 600, not ${minutes}.`;
                    const { bot } = agent;
                    const watched = parseWatch(watch, bot.registry);
                    if (!watched.ok) return watched.error;

                    const loaded = loadPatrol(agent.name);
                    const resumes = fresh !== true
                        && unfinished(loaded, understood.area, pattern, cellOf(bot.entity.position));
                    const prior = resumes ? loaded.record : null;
                    const options = { ...understood.options,
                        watch: watch === undefined && prior ? prior.options.watch : watched.words };
                    if (stop_on_find === true && options.watch.length === 0)
                        return 'stop_on_find needs watch: name what to stop at.';

                    const request = {
                        area: prior?.area ?? understood.area, options, pattern, prior,
                        limits: { rounds: rounds ?? (minutes ? Infinity : 1), minutes: minutes ?? null, stopOnFind: stop_on_find === true },
                    };
                    let answer;
                    const done = await agent.actions.runAction('action:patrol', async () => {
                        try {
                            answer = await patrolNow(agent, request, { travel, now });
                        } catch (err) {
                            // thrown here it would reach the model as a stack trace
                            console.warn('Could not patrol:', err);
                            answer = `Could not patrol: ${err.message}`;
                        }
                        skills.log(bot, answer);
                    }, { timeout: -1 });
                    if (done.interrupted && !done.timedout) {
                        // an interrupted action answers nothing, but how far it got has to be known later
                        if (answer) await agent.history?.add('system', answer);
                        return;
                    }
                    return done.message;
                } catch (err) {
                    console.warn('Could not patrol:', err);
                    return `Could not patrol: ${err.message}`;
                }
            }
        },
        {
            name: '!patrolStatus',
            description: 'Tell what the last patrol or search found, where it got to and what is still unseen. It does not stop one.',
            params: {
                'page': { type: 'int', description: 'which page of the sightings', optional: true, default: 1 },
            },
            perform: safely('tell of the patrol', status)
        },
    ];
}

export const patrolCommands = makePatrolCommands();
