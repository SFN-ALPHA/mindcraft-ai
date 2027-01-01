// Commands for the base book: named places, zones, standing rules and sources. All but goToPlace only touch the bot's
// own file, so they are queries; goToPlace moves the bot and runs as an action.

import * as skills from '../../agent/library/skills.js';
import { resolveTarget, targetParam } from '../../agent/commands/target.js';
import { isWorkZone, leftBecause, overlaps, workOf, zonesAt } from '../base/zones.js';

const PLACE_TARGET = { accepts: ['player', 'block_loc'], bare: ['player'] };
const AT = targetParam({
    ...PLACE_TARGET, optional: true,
    description: 'A player or a block position. Leave out for the spot you stand on.',
});
const CENTER = targetParam({
    ...PLACE_TARGET,
    description: 'The middle of the area: a player, or a block position.',
});
const ASKED_AT = targetParam({
    ...PLACE_TARGET, optional: true,
    description: 'A place in the base book, a player or a block position. Leave out for the spot you stand on.',
});
// how far an allowed area reaches below and above its centre: a mine goes down, a tree stands tall, and building
// starts at the floor. A mine reaches no higher than a tunnel, since what is above the feet is often a room
const REACH = { lumber: () => [2, 30], mine: () => [16, 2], build: radius => [1, radius] };
// a build area opens almost everything, so a large one is marked by its corners, on purpose
const BUILD_RADIUS = 16;

// a command answers with a sentence whatever goes wrong
const safely = (what, run) => async (agent, ...args) => {
    try {
        if (!agent.base?.enabled) return `The base book is off: ${agent.base?.reason ?? 'it has not started'}.`;
        return await run(agent.base, agent, ...args);
    } catch (err) {
        console.warn(`Could not ${what}:`, err);
        return `Could not ${what}: ${err.message}`;
    }
};

const refused = ({ error }) => `${error} Nothing was changed.`;

const point = (x, y, z) => `(${x}, ${y}, ${z})`;
const corners = ({ box: [low, high] }) => `from ${point(...low)} to ${point(...high)}`;
const kindOf = ({ kind, crop, tree }) => crop ?? tree ? `${kind}: ${crop ?? tree}` : kind;
const quoted = (zones) => zones.map(zone => `"${zone.name}"`).join(' and ');
const sourceLine = ({ resource, place, kind }) =>
    `${resource}: from ${place}${kind === null ? ', which is no longer in the book' : kind === 'place' ? '' : ` (${kind})`}`;
const dropped = ({ sources }) => sources.length > 0 ? ` It was a source of ${sources.join(', ')}, which is removed too.` : '';

// the block a position is in. Farmland and paths are a little under a block high, hence the extra on y
const blockOf = (dimension, { x, y, z }) => ({ dimension, x: Math.floor(x), y: Math.floor(y + 0.2), z: Math.floor(z) });

/** The block the bot is on, in the book's form, or null before it has spawned. */
function here(agent) {
    const at = agent.bot?.entity?.position;
    const dimension = agent.bot?.game?.dimension;
    if (!at || !dimension || ![at.x, at.y, at.z].every(Number.isFinite)) return null;
    return blockOf(String(dimension).replace(/^minecraft:/, ''), at);
}

/** Where a target is, or the bot without one, as { spot } or { error }. */
function locate(agent, target, param) {
    const own = here(agent);
    if (!own) return { error: 'I do not know where I am yet.' };
    if (!target) return { spot: own };
    // a position is taken as it is: the block there may be too far away to see
    if (target.block_loc) {
        const [x, y, z] = target.block_loc;
        return { spot: { dimension: own.dimension, x, y, z } };
    }
    const found = resolveTarget(agent.bot, target, param);
    if (found.error) return found;
    return { spot: blockOf(own.dimension, found.entity.position) };
}

// the protected zones a new work area reaches into: which it opens, and which it leaves
function limitsOf(book, { name }) {
    const zones = book.zones();
    const work = zones.find(zone => zone.name === name);
    const kept = zones.filter(zone => zone.kind === 'protected' && zone.dimension === work.dimension
        && overlaps(work.box, zone.box));
    if (kept.length === 0) return ' No protected zone reaches into it, so there it changes nothing.';
    const left = kept.filter(zone => leftBecause(zones, work, zone));
    const opened = kept.filter(zone => !left.includes(zone));
    return (opened.length > 0 ? ` It opens part of ${quoted(opened)}.` : '')
        + (left.length > 0 ? ` It does not open ${quoted(left)}: a protected zone no wider than the area stays protected.` : '');
}

// the work areas that a new protected zone closes where the two lie on each other. A farm is not closed
function closedBy(book, kept) {
    const closed = book.zones().filter(zone => isWorkZone(zone) && zone.kind !== 'farm'
        && zone.dimension === kept.dimension && overlaps(zone.box, kept.box));
    if (closed.length === 0) return '';
    const names = closed.map(zone => `the ${zone.kind} zone "${zone.name}"`).join(' and ');
    const [verb, again] = closed.length > 1 ? ['open', 'them and mark them'] : ['opens', 'that zone and mark it'];
    return ` ${names[0].toUpperCase()}${names.slice(1)} no longer ${verb} it: to reopen it, unmark ${again} again.`;
}

function addZone(book, zone, about = () => '') {
    const done = book.addZone(zone);
    if (!done.ok) return refused(done);
    const { name, dimension, kind } = done.zone;
    const marked = `Marked "${name}" as a zone (${kindOf(done.zone)}), ${corners(done.zone)} in ${dimension}.`;
    // a farm says nothing more: its limits are the crop's own
    let limits = '';
    if (['lumber', 'mine', 'build'].includes(kind)) limits = limitsOf(book, done.zone);
    else if (kind === 'protected') limits = closedBy(book, done.zone);
    return marked + about(done.zone) + limits;
}

/** What may be done at a spot, as the block guard would have it. */
function permissions(book, { dimension, x, y, z }) {
    const zones = book.zones();
    const here = zonesAt(zones, dimension, { x, y, z });
    const kept = here.filter(zone => zone.kind === 'protected');
    const others = here.filter(zone => zone.kind !== 'protected');
    const named = (zone) => `The ${zone.kind} zone "${zone.name}"`;
    if (kept.length === 0) {
        return ['Nothing is protected here.', ...others.map(zone =>
            `${named(zone)} is here too, and changes nothing outside a protected zone.`)].join(' ');
    }
    const lines = others.map(zone => {
        if (!isWorkZone(zone)) return `${named(zone)} is here too, and changes no permission.`;
        const left = kept.flatMap(other => {
            const why = leftBecause(zones, zone, other);
            return why ? [`"${other.name}" ${why}`] : [];
        });
        if (left.length > 0) return `${named(zone)} opens nothing here, since ${left.join(' and ')}.`;
        const { dig, place } = workOf(zone);
        return `${named(zone)} allows ${dig} and ${place}.`;
    });
    if (!others.some(isWorkZone)) lines.push('Nothing may be dug or placed here.');
    return [`Protected by ${quoted(kept)}.`, ...lines].join(' ');
}

function listSources(book) {
    const sources = book.recordedSources();
    if (sources.length === 0) return 'No sources are recorded yet.';
    return ['Sources, best first:', ...sources.map((source, i) => `${i + 1}. ${sourceLine(source)}`)].join('\n');
}

function describeBook(book, agent) {
    const places = Object.entries(book.places());
    const zones = book.zones();
    const rules = book.rules();
    const sources = book.recordedSources();
    if (places.length + zones.length + rules.length + sources.length === 0)
        return 'The base book is empty: no places, zones or rules yet.';
    const own = here(agent);
    const distance = ({ dimension, x, y, z }) => {
        if (own?.dimension !== dimension) return '';
        const at = agent.bot.entity.position;
        return `, ${Math.round(Math.hypot(x + 0.5 - at.x, y - at.y, z + 0.5 - at.z))} blocks away`;
    };
    const lines = ['BASE BOOK'];
    if (places.length > 0) lines.push('Places:', ...places.map(([name, place]) =>
        `- ${name}: ${point(place.x, place.y, place.z)} in ${place.dimension}${distance(place)}`));
    if (zones.length > 0) lines.push('Zones:', ...zones.map(zone =>
        `- ${zone.name}: ${kindOf(zone)}, ${corners(zone)} in ${zone.dimension}`));
    if (sources.length > 0) lines.push('Sources, best first:', ...sources.map(source => `- ${sourceLine(source)}`));
    if (rules.length > 0) lines.push('Standing rules:', ...rules.map((rule, i) => `${i + 1}. ${rule}`));
    return lines.join('\n');
}

const nameParam = (description) => ({ type: 'string', description });

export const baseCommands = [
    {
        name: "!rememberPlace",
        description: "Save a named place in the base book. Use it when told where something is, like home or the mine.",
        params: { 'name': nameParam('a short name for the place'), 'at': AT },
        perform: safely('save that place', function (book, agent, name, at) {
            const { spot, error } = locate(agent, at, AT);
            if (error) return refused({ error });
            const done = book.setPlace(name, spot);
            if (!done.ok) return refused(done);
            const { x, y, z, dimension } = done.place;
            const where = `${point(x, y, z)} in ${dimension}`;
            return done.replaced ? `Replaced the place "${done.name}": it is now at ${where}.`
                : `Saved the place "${done.name}" at ${where}.`;
        })
    },
    {
        name: "!goToPlace",
        description: "Walk to a place saved in the base book. Use it when asked to go somewhere that has a name there.",
        params: { 'name': nameParam('the name of the place') },
        perform: safely('go there', async function (book, agent, name) {
            const place = book.findPlace(name);
            if (!place) return `There is no place called ${name} in the base book.`;
            const own = here(agent);
            if (!own) return 'I do not know where I am yet.';
            const { x, y, z, dimension } = place;
            if (own.dimension !== dimension)
                return `The place "${place.name}" is in ${dimension} and you are in ${own.dimension}, so you can't walk there.`;
            const done = await agent.actions.runAction('action:goToPlace', async () => {
                skills.log(agent.bot, `Going to "${place.name}" at ${point(x, y, z)}.`);
                await skills.goToPosition(agent.bot, x + 0.5, y, z + 0.5, 1);
            }, { timeout: -1 });
            if (done.interrupted && !done.timedout) return;
            return done.message;
        })
    },
    {
        name: "!forgetPlace",
        description: "Remove a place from the base book. Use it when asked to, or when the place is gone.",
        params: { 'name': nameParam('the name of the place') },
        perform: safely('forget that place', function (book, agent, name) {
            const done = book.removePlace(name);
            if (!done.ok) return refused(done);
            const { x, y, z } = done.place;
            return `Forgot the place "${done.name}", which was at ${point(x, y, z)}.${dropped(done)}`;
        })
    },
    {
        name: "!protectArea",
        description: "Protect the area around a player or block from being broken. Use it when told to leave something alone; if they are standing at it, give that player as center.",
        params: {
            'name': nameParam('a short name for the area'),
            'center': CENTER,
            'radius': { type: 'int', description: 'how many blocks to protect in each direction', domain: [1, 64, '[]'] }
        },
        perform: safely('protect that', function (book, agent, name, center, radius) {
            const { spot, error } = locate(agent, center, CENTER);
            if (error) return refused({ error });
            const { dimension, x, y, z } = spot;
            const box = [[x - radius, y - radius, z - radius], [x + radius, y + radius, z + radius]];
            return addZone(book, { name, kind: 'protected', dimension, box });
        })
    },
    {
        name: "!markZone",
        description: "Mark a protected, farm, lumber, mine, build or storage zone in the base book by two opposite corners. Farm, lumber, mine and build zones allow that work inside protected ground. Use it when you know the corners.",
        params: {
            'name': nameParam('a short name for the zone'),
            'kind': { type: 'string', description: 'protected, farm, lumber, mine, build or storage' },
            'x1': { type: 'int', description: 'x coordinate of the first corner' },
            'y1': { type: 'int', description: 'y coordinate of the first corner' },
            'z1': { type: 'int', description: 'z coordinate of the first corner' },
            'x2': { type: 'int', description: 'x coordinate of the opposite corner' },
            'y2': { type: 'int', description: 'y coordinate of the opposite corner' },
            'z2': { type: 'int', description: 'z coordinate of the opposite corner' },
            'crop': { type: 'string', description: 'for a farm, what grows there, like wheat; for a lumber zone, the one kind of tree, like oak', optional: true, default: '' }
        },
        perform: safely('mark that zone', function (book, agent, name, kind, x1, y1, z1, x2, y2, z2, crop) {
            const own = here(agent);
            if (!own) return refused({ error: 'I do not know where I am yet.' });
            const grows = kind === 'lumber' ? { tree: crop } : { crop };
            return addZone(book, { name, kind, ...grows, dimension: own.dimension, box: [[x1, y1, z1], [x2, y2, z2]] });
        })
    },
    {
        name: "!allowArea",
        description: "Allow work around a player or block inside protected ground: lumber (cut trees, plant saplings), mine (dig natural stone, dirt and ore; goes 16 blocks down) or build (dig and place, but no containers dug and no TNT, lava or fire; radius 16 at most). Use it only when told you may, like \"you can mine here\", never to get round a refusal.",
        params: {
            'kind': { type: 'string', description: 'lumber, mine or build' },
            'center': CENTER,
            'radius': { type: 'int', description: 'how many blocks the area reaches to each side', domain: [1, 64, '[]'] },
            'what': { type: 'string', description: 'for lumber, the one kind of tree, like oak. Empty for any', optional: true, default: '' },
            'name': { type: 'string', description: 'a short name for the area, made up if left out', optional: true, default: '' }
        },
        perform: safely('allow that', function (book, agent, kind, center, radius, what, name) {
            const wanted = String(kind).trim().toLowerCase();
            if (!Object.hasOwn(REACH, wanted))
                return refused({ error: `An allowed area is lumber, mine or build, not ${kind}.` });
            if (what && wanted !== 'lumber') return refused({ error: 'Only a lumber area takes a kind of tree.' });
            if (wanted === 'build' && radius > BUILD_RADIUS)
                return refused({ error: `A build area reaches at most ${BUILD_RADIUS} blocks to each side. For a larger one, give its corners with !markZone.` });
            const { spot, error } = locate(agent, center, CENTER);
            if (error) return refused({ error });
            const { dimension, x, y, z } = spot;
            const [down, up] = REACH[wanted](radius);
            const box = [[x - radius, y - down, z - radius], [x + radius, y + up, z + radius]];
            const taken = new Set(book.zones().map(zone => zone.name.toLowerCase()));
            let number = 1;
            while (taken.has(`${wanted} ${number}`)) number++;
            const zone = { name: name || `${wanted} ${number}`, kind: wanted, tree: what, dimension, box };
            return addZone(book, zone, done => {
                const work = workOf(done);
                const around = done.kind !== 'mine' ? ''
                    : ' That takes in natural stone in the floor, walls and ceiling around that spot: unmark it and mark it elsewhere if that is not wanted.';
                return ` It reaches ${radius} blocks to each side of ${point(x, y, z)}, ${down} down and ${up} up. Inside protected ground it allows ${work.dig} and ${work.place}.${around}`;
            });
        })
    },
    {
        name: "!unmarkZone",
        description: "Remove a zone from the base book, which ends its protection. Use it only when asked to.",
        params: { 'name': nameParam('the name of the zone') },
        perform: safely('unmark that zone', function (book, agent, name) {
            const done = book.removeZone(name);
            if (!done.ok) return refused(done);
            return `Removed the zone "${done.zone.name}" (${kindOf(done.zone)}), ${corners(done.zone)}.${dropped(done)}`;
        })
    },
    {
        name: "!addRule",
        description: "Add a standing rule to the base book. Use it when told how you must behave from now on.",
        params: { 'text': { type: 'string', description: 'the rule, in one sentence' } },
        perform: safely('add that rule', function (book, agent, text) {
            const done = book.addRule(text);
            return done.ok ? `Added rule ${done.number}: "${done.rule}"` : refused(done);
        })
    },
    {
        name: "!removeRule",
        description: "Remove a standing rule by its number. Use it only when asked to.",
        params: { 'number': { type: 'int', description: 'the number of the rule, as baseInfo shows it' } },
        perform: safely('remove that rule', function (book, agent, number) {
            const done = book.removeRule(number);
            if (!done.ok) return refused(done);
            return `Removed rule ${number}: "${done.rule}" Any rules after it have moved up one number.`;
        })
    },
    {
        name: "!setSource",
        description: "Record in the base book where a resource comes from. Use it when told, like \"wood comes from the east forest\". The first one recorded for a resource is preferred.",
        params: {
            'resource': { type: 'string', description: 'wood, logs, a wood species like spruce, stone, ore, crops or animals (the materials planner knows these), or an item name like iron_ore' },
            'place': nameParam('the name of a place or zone already in the base book')
        },
        perform: safely('record that source', function (book, agent, resource, place) {
            const done = book.addSource(resource, place);
            if (!done.ok) return refused(done);
            const choice = book.sources().filter(source => source.resource === done.resource).length;
            const rank = choice > 1 ? ` It is choice ${choice} for ${done.resource}.` : '';
            return `Recorded ${sourceLine(done)}.${rank}`;
        })
    },
    {
        name: "!removeSource",
        description: "Remove a recorded source. Use it only when asked to, or when told it no longer holds.",
        params: {
            'resource': { type: 'string', description: 'the resource, as sources shows it' },
            'place': nameParam('the place or zone it came from')
        },
        perform: safely('remove that source', function (book, agent, resource, place) {
            const done = book.removeSource(resource, place);
            return done.ok ? `Removed: ${done.resource} no longer comes from ${done.place}.` : refused(done);
        })
    },
    {
        name: "!sources",
        description: "List where resources come from, best first. Use it before gathering something, to know where to go.",
        perform: safely('read the sources', listSources)
    },
    {
        name: "!permissionsAt",
        description: "Say which zones hold a spot and what may be dug and placed there. Use it before digging or building near the base, and after a refusal.",
        params: { 'at': ASKED_AT },
        perform: safely('look that up', function (book, agent, at) {
            const place = at?.player ? book.findPlace(at.player) : null;
            const { spot, error } = place ? { spot: place } : locate(agent, at, ASKED_AT);
            if (error && at?.player)
                return `There is no place called ${at.player} in the base book, and no player of that name nearby.`;
            return error ?? permissions(book, spot);
        })
    },
    {
        name: "!baseInfo",
        description: "Show the base book: places, zones, sources and standing rules. Use it before saying where something is or what the rules are.",
        perform: safely('read the base book', describeBook)
    },
];
