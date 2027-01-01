// Commands for the base book: named places, zones and standing rules. All but goToPlace only touch the bot's own
// file, so they are queries; goToPlace moves the bot and runs as an action.

import * as skills from '../../agent/library/skills.js';
import { resolveTarget, targetParam } from '../../agent/commands/target.js';

const PLACE_TARGET = { accepts: ['player', 'block_loc'], bare: ['player'] };
const AT = targetParam({
    ...PLACE_TARGET, optional: true,
    description: 'A player or a block position. Leave out for the spot you stand on.',
});
const CENTER = targetParam({
    ...PLACE_TARGET,
    description: 'The middle of the area: a player, or a block position.',
});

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
const kindOf = ({ kind, crop }) => crop ? `${kind}: ${crop}` : kind;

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

function addZone(book, zone) {
    const done = book.addZone(zone);
    if (!done.ok) return refused(done);
    const { name, dimension } = done.zone;
    return `Marked "${name}" as a zone (${kindOf(done.zone)}), ${corners(done.zone)} in ${dimension}.`;
}

function describeBook(book, agent) {
    const places = Object.entries(book.places());
    const zones = book.zones();
    const rules = book.rules();
    if (places.length + zones.length + rules.length === 0)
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
            return `Forgot the place "${done.name}", which was at ${point(x, y, z)}.`;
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
        description: "Mark a protected, farm or storage zone in the base book by two opposite corners. Use it when you know the corners.",
        params: {
            'name': nameParam('a short name for the zone'),
            'kind': { type: 'string', description: 'protected, farm or storage' },
            'x1': { type: 'int', description: 'x coordinate of the first corner' },
            'y1': { type: 'int', description: 'y coordinate of the first corner' },
            'z1': { type: 'int', description: 'z coordinate of the first corner' },
            'x2': { type: 'int', description: 'x coordinate of the opposite corner' },
            'y2': { type: 'int', description: 'y coordinate of the opposite corner' },
            'z2': { type: 'int', description: 'z coordinate of the opposite corner' },
            'crop': { type: 'string', description: 'for a farm, what grows there, like wheat', optional: true, default: '' }
        },
        perform: safely('mark that zone', function (book, agent, name, kind, x1, y1, z1, x2, y2, z2, crop) {
            const own = here(agent);
            if (!own) return refused({ error: 'I do not know where I am yet.' });
            return addZone(book, { name, kind, crop, dimension: own.dimension, box: [[x1, y1, z1], [x2, y2, z2]] });
        })
    },
    {
        name: "!unmarkZone",
        description: "Remove a zone from the base book, which ends its protection. Use it only when asked to.",
        params: { 'name': nameParam('the name of the zone') },
        perform: safely('unmark that zone', function (book, agent, name) {
            const done = book.removeZone(name);
            if (!done.ok) return refused(done);
            return `Removed the zone "${done.zone.name}" (${kindOf(done.zone)}), ${corners(done.zone)}.`;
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
        name: "!baseInfo",
        description: "Show the base book: places, zones and standing rules. Use it before saying where something is or what the rules are.",
        perform: safely('read the base book', describeBook)
    },
];
