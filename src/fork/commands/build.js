// Commands for building by hand and for repair. Telling which template a build is and what its repair takes only reads
// the world, so those two are queries. Placing and repairing are actions: the bot may have to walk to within reach.

import { Vec3 } from 'vec3';
import * as skills from '../../agent/library/skills.js';
import { verdict } from '../base/zones.js';
import { placeExact } from '../build/place.js';
import { isReplaceable } from '../build/placement.js';
import { carried, comesWith, exact, runRepair } from '../build/repair_run.js';
import { raiseTo, takeDown } from '../build/scaffold.js';
import { findSites, MAX_RADIUS, RADIUS, siteText } from '../build/site.js';
import { growBox } from '../templates/analyse.js';
import { identify } from '../templates/fit.js';
import { listTemplates, loadTemplate } from '../templates/library.js';
import { natureOf } from '../templates/natural.js';
import { AROUND, LEVEL_REACH, repairPlan } from '../templates/repair.js';
import { parseEntry } from '../templates/template.js';
import { blockReader, dimensionOf, itemCheck, safely } from './templates.js';

const coordinate = (axis) => ({ type: 'int', description: `${axis} coordinate of the cell` });

export const MAX_IDENTIFY = 700;
export const PAGE = 12;
const NEAR_BUILT = 4; // how far from the spot given a block of the building is looked for
const HELP = "Import the game's structures with tools/import-structures.js, or learn this build from an undamaged one with studyBuild.";

const clip = (text, room) => text.length > room ? `${text.slice(0, room - 3)}...` : text;

// a spot in a room, or on the ground beside a wall, stands for the nearest block someone built
function builtNear(readBlock, spot) {
    const built = (p) => {
        const block = readBlock(p.x, p.y, p.z);
        return !!block && natureOf(block.name) === 'built';
    };
    if (built(spot)) return spot;
    const steps = [];
    for (let x = -NEAR_BUILT; x <= NEAR_BUILT; x++)
        for (let y = -NEAR_BUILT; y <= NEAR_BUILT; y++)
            for (let z = -NEAR_BUILT; z <= NEAR_BUILT; z++) steps.push([x, y, z]);
    steps.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
    for (const [x, y, z] of steps) {
        const p = { x: spot.x + x, y: spot.y + y, z: spot.z + z };
        if (built(p)) return p;
    }
    return spot;
}

const covers = (box, { size }) => ['x', 'z'].every(a => box.max[a] - box.min[a] + 1 >= size[a]);
const holds = ({ origin, size }, p) => ['x', 'y', 'z'].every(a => p[a] >= origin[a] - 1 && p[a] <= origin[a] + size[a]);

// what learning a build would take in from that spot is tried first. Damage splits a building and shrinks that box,
// so the wider look is tried as well, and counts only when what it finds still holds the spot
function identifyAt(templates, readBlock, spot) {
    const seed = builtNear(readBlock, spot);
    const grown = growBox(readBlock, seed);
    if (!grown.ok) return grown;
    const first = identify(templates, readBlock, grown.box);
    if (first.ok && covers(grown.box, first.matches[0])) return first;
    const wide = identify(templates, readBlock, grown.look);
    return wide.ok && holds(wide.matches[0], seed) ? wide : first;
}

const planArgs = ({ name, turns, origin }) => `name "${name}", turns ${turns}, x ${origin.x}, y ${origin.y}, z ${origin.z}`;

function identification(result) {
    const [best] = result.matches;
    let tail = `For what a repair takes, use repairPlan with ${planArgs(best)}.`;
    if (result.close) {
        const rival = result.rivals.find(r => r.name !== best.name) ?? result.rivals[0];
        tail = `${Math.round(best.share * 100)}% of the first stands. Once that is settled, use repairPlan with ` +
            `${planArgs(best)} for the first, or ${planArgs(rival)} for the second.`;
    }
    return `${clip(result.text, MAX_IDENTIFY - tail.length - 1)} ${tail}`;
}

const at = (cell) => `${cell.x} ${cell.y} ${cell.z}`;

const PARTS = {
    ground: {
        title: 'Ground to fill, before anything else',
        lines: (plan) => plan.ground.cells.map(c => `${at(c)} ${carried(c.entry)}`),
    },
    place: {
        title: 'Blocks to put back, in this order, after the ground',
        building: 'Blocks to set, in this order, after the ground',
        lines: (plan) => plan.place.filter(c => !comesWith(c, plan.place)).map(c => `${at(c)} ${exact(c.entry)}` +
            (c.clear && !isReplaceable(c.clear) ? ` (${c.clear} is there: replace true)` : '')),
    },
    replace: {
        title: "Blocks that differ, change them only with the owner's word (replace true)",
        lines: (plan) => plan.replace.map(c => `${at(c)} ${exact(c.entry)} (now ${c.found})`),
    },
};

// the plan is made anew at every call, so placed cells drop out and the pages move up
function cellPage(plan, part, page) {
    const { lines } = PARTS[part];
    const title = (plan.building && PARTS[part].building) || PARTS[part].title;
    const all = lines(plan);
    if (all.length === 0) return `The plan has no cells under ${part}.`;
    const pages = Math.ceil(all.length / PAGE);
    if (page > pages) return `There ${pages === 1 ? 'is only 1 page' : `are only ${pages} pages`} of ${part}.`;
    const text = [`${title}. Page ${page} of ${pages}, ${all.length} cells, each for placeExact:`,
        ...all.slice((page - 1) * PAGE, page * PAGE)];
    const more = all.length - page * PAGE;
    if (more > 0) text.push(`${more} more, ask for page ${page + 1} to read on; once you have placed these, ask for page 1 again.`);
    return text.join('\n');
}

const zonesOf = (agent) => agent.base?.enabled ? agent.base.zones() : [];

// said up front: otherwise the refusals come one cell at a time while building. A differing block is set only on the
// owner's word, but where nothing may be placed that does not help either
function zoneWarning(agent, plan) {
    const zones = zonesOf(agent);
    if (zones.length === 0) return '';
    const cells = [...plan.ground.cells, ...plan.place, ...plan.replace];
    const dimension = dimensionOf(agent.bot);
    const refused = new Map();
    for (const cell of cells) {
        const said = verdict(zones, dimension, cell, { action: 'place', block: parseEntry(cell.entry).name });
        if (!said.allowed) refused.set(said.zone.name, (refused.get(said.zone.name) ?? 0) + 1);
    }
    if (refused.size === 0) return '';
    const count = [...refused.values()].reduce((sum, n) => sum + n, 0);
    const names = [...refused.keys()].map(name => `"${name}"`).join(' and ');
    return `Building is refused for ${count} of the ${cells.length} cells, inside the protected zone ${names}. ` +
        'Only if the owner says so, allowArea with kind build opens it; or build elsewhere (findSite).\n';
}

const corner = (axis) => ({ type: 'int', description: `${axis} coordinate of the opposite corner, only for a box`, optional: true });
const lowest = (axis) => ({ type: 'int', description: `${axis} coordinate of the lowest corner, as identifyBuild said` });

const around = {
    type: 'int', optional: true, default: AROUND, domain: [1, LEVEL_REACH, '[]'],
    description: 'how far around the building the ground is levelled; more than 1 only when the owner said yes, with the number the plan gave',
};
const badAround = (value) => Number.isInteger(value) && value >= 1 && value <= LEVEL_REACH
    ? null : `around is a whole number from 1 to ${LEVEL_REACH}, not ${value}.`;

export const buildCommands = [
    {
        name: '!identifyBuild',
        description: 'Find out which of your templates a building is, even a damaged one: how it is turned, where it stands and how much of it is left. Use it before repairing or rebuilding, with a block of the building (pointedAt gives it), or with two corners of a box around it.',
        params: {
            'x': { type: 'int', description: 'x coordinate of a block on or in the building, or of one corner of a box' },
            'y': { type: 'int', description: 'y coordinate of it' },
            'z': { type: 'int', description: 'z coordinate of it' },
            'x2': corner('x'), 'y2': corner('y'), 'z2': corner('z'),
        },
        perform: safely('identify the build', function (agent, x, y, z, x2, y2, z2) {
            const given = [x2, y2, z2].filter(v => v !== undefined).length;
            if (![x, y, z].every(Number.isInteger) || (given > 0 && ![x2, y2, z2].every(Number.isInteger)))
                return 'Give a block of the building as whole numbers x, y and z, and for a box x2, y2 and z2 as well.';
            // a damaged file must not hide the others
            const templates = listTemplates(agent.name).filter(t => !t.error).map(t => loadTemplate(agent.name, t.name));
            if (templates.length === 0) return `There are no templates to compare with. ${HELP}`;

            const readBlock = blockReader(agent.bot);
            const result = given === 0
                ? identifyAt(templates, readBlock, { x, y, z })
                : identify(templates, readBlock, {
                    min: { x: Math.min(x, x2), y: Math.min(y, y2), z: Math.min(z, z2) },
                    max: { x: Math.max(x, x2), y: Math.max(y, y2), z: Math.max(z, z2) },
                });
            if (result.ok) return identification(result);
            // another template only helps when these were compared and none fitted, not when the spot or box was no good
            if (!result.error.startsWith('None of')) return result.error;
            return `${clip(result.error, MAX_IDENTIFY - HELP.length - 1)} ${HELP}`;
        })
    },
    {
        name: '!findSite',
        description: 'Find ground near you where a template would fit, to build a copy of it: clear, nearly level, dry and not protected. Gives the best three spots with turns and lowest corner for repairPlan. It changes nothing.',
        params: {
            'name': { type: 'string', description: 'the name of the template' },
            'turns': { type: 'int', description: 'quarter turns, 0 to 3; -1 or left out for any', optional: true, default: -1, domain: [-1, 3, '[]'] },
            'radius': { type: 'int', description: 'how far from you to look', optional: true, default: RADIUS, domain: [1, MAX_RADIUS, '[]'] },
        },
        perform: safely('look for a site', function (agent, name, turns = -1, radius = RADIUS) {
            if (![-1, 0, 1, 2, 3].includes(turns)) return `turns is 0, 1, 2 or 3, or -1 for any, not ${turns}.`;
            if (!Number.isInteger(radius) || radius < 1 || radius > MAX_RADIUS)
                return `radius is a whole number from 1 to ${MAX_RADIUS}, not ${radius}.`;
            const template = loadTemplate(agent.name, name);
            const found = findSites(template, blockReader(agent.bot), {
                around: agent.bot.entity.position.floored(), radius, turns: turns === -1 ? undefined : [turns],
                zones: zonesOf(agent), dimension: dimensionOf(agent.bot),
            });
            return siteText(template.name, found, radius);
        })
    },
    {
        name: '!repairPlan',
        description: 'List what it takes to make a building match a template again, which also builds the template from nothing on a clear site: the ground to fill, the blocks to set, the materials and what differs. Give it what identifyBuild or findSite said. It changes nothing.',
        params: {
            'name': { type: 'string', description: 'the name of the template' },
            'turns': { type: 'int', description: 'quarter turns, 0 to 3, as identifyBuild or findSite said', domain: [0, 3, '[]'] },
            'x': lowest('x'), 'y': lowest('y'), 'z': lowest('z'),
            'part': { type: 'string', description: 'ground, place or replace to list its cells; leave out for the summary', optional: true },
            'page': { type: 'int', description: 'which page of the cells', optional: true, default: 1 },
            'around': around,
        },
        perform: safely('plan the repair', function (agent, name, turns, x, y, z, part, page = 1, around = AROUND) {
            if (![0, 1, 2, 3].includes(turns)) return `turns is 0, 1, 2 or 3, not ${turns}.`;
            if (![x, y, z].every(Number.isInteger)) return 'The lowest corner needs whole numbers x, y and z.';
            const listed = part === undefined ? undefined : String(part).trim().toLowerCase();
            if (listed !== undefined && !Object.hasOwn(PARTS, listed)) return `part is ground, place or replace, not "${part}".`;
            if (!Number.isInteger(page) || page < 1) return `page is a whole number from 1, not ${page}.`;
            if (badAround(around)) return badAround(around);

            const template = loadTemplate(agent.name, name);
            const plan = repairPlan(template, { turns, origin: { x, y, z } }, blockReader(agent.bot),
                { itemExists: itemCheck(agent.bot), around });
            if (!plan.ok) return plan.error;
            if (listed !== undefined) return cellPage(plan, listed, page);
            const warning = zoneWarning(agent, plan);
            if (plan.ground.cells.length === 0 && plan.place.length === 0) return warning + plan.text;
            const next = plan.building ? 'repairBuild builds it' : 'repairBuild carries out the repair';
            return `${warning}${plan.text}\n${next}. repairPlan with part "ground", "place" or "replace" lists the cells.`;
        })
    },
    {
        name: '!repairBuild',
        description: 'Repair a building to match a template, which also builds the template from nothing on a clear site, once the owner agreed to the repairPlan: fills the ground and sets the missing blocks with what you carry, and says what is still lacking. Call it again to go on.',
        params: {
            'name': { type: 'string', description: 'the name of the template' },
            'turns': { type: 'int', description: 'quarter turns, 0 to 3, as identifyBuild or findSite said', domain: [0, 3, '[]'] },
            'x': lowest('x'), 'y': lowest('y'), 'z': lowest('z'),
            'limit': { type: 'int', description: 'the most cells to try, to go in small steps; left out it is 40 for a repair, and for a build as many as ten minutes allow', optional: true },
            'replace': { type: 'boolean', description: "true to also change blocks that differ from the template, only on the owner's word", optional: true, default: false },
            'around': around,
            'scaffold': { type: 'boolean', description: 'false to build no temporary pillar for what is out of reach', optional: true, default: true },
        },
        perform: async function (agent, name, turns, x, y, z, limit, replace = false, around = AROUND, scaffold = true) {
            try {
                if (![0, 1, 2, 3].includes(turns)) return `turns is 0, 1, 2 or 3, not ${turns}.`;
                if (![x, y, z].every(Number.isInteger)) return 'The lowest corner needs whole numbers x, y and z.';
                if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) return `limit is a whole number from 1, not ${limit}.`;
                if (badAround(around)) return badAround(around);
                const template = loadTemplate(agent.name, name);
                const { bot } = agent;
                let answer;
                const done = await agent.actions.runAction('action:repairBuild', async () => {
                    // a repair stands in one spot for long, which is not being stuck
                    bot.modes?.pause('unstuck');
                    const result = await runRepair(bot, template, { turns, origin: { x, y, z } }, {
                        readBlock: blockReader(bot), itemExists: itemCheck(bot), replace: replace === true, limit, around,
                        scaffold: scaffold !== false, name: agent.name,
                        log: (line) => skills.log(bot, line),
                    });
                    answer = result.text;
                    skills.log(bot, answer);
                }, { timeout: -1 });
                if (done.interrupted && !done.timedout) {
                    // an interrupted action answers nothing, but how far it got has to be known later
                    if (answer) await agent.history?.add('system', answer);
                    return;
                }
                return done.message;
            } catch (err) {
                console.warn('Could not repair the build:', err);
                return `Could not repair the build: ${err.message}`;
            }
        }
    },
    {
        name: '!placeExact',
        description: 'Place one block turned exactly as wanted and check it, like a stair facing east or a door with its hinge on the left. Use it to place one block when the way it is turned matters; for plain blocks placeHere is enough.',
        params: {
            'block': { type: 'string', description: 'the block with its state, like oak_stairs[facing=east,half=bottom]' },
            'x': coordinate('x'), 'y': coordinate('y'), 'z': coordinate('z'),
            'replace': { type: 'boolean', description: 'true to dig out another block that stands there', optional: true, default: false },
        },
        perform: async function (agent, block, x, y, z, replace) {
            const done = await agent.actions.runAction('action:placeExact', async () => {
                const result = await placeExact(agent.bot, { x, y, z }, block, { replace });
                skills.log(agent.bot, result.sentence);
            }, { timeout: -1 });
            if (done.interrupted && !done.timedout) return;
            return done.message;
        }
    },
    {
        name: '!scaffoldTo',
        description: 'Stand within reach of a cell that is too high: pillar up beside it on temporary blocks you carry, like dirt. Afterwards use placeExact, and removeScaffold when done.',
        params: { 'x': coordinate('x'), 'y': coordinate('y'), 'z': coordinate('z') },
        perform: async function (agent, x, y, z) {
            if (![x, y, z].every(Number.isFinite)) return 'The cell needs numbers x, y and z.';
            const cell = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
            const done = await agent.actions.runAction('action:scaffoldTo', async () => {
                agent.bot.modes?.pause('unstuck');
                const result = await raiseTo(agent.bot, cell.offset(0.5, 0.5, 0.5), [cell], { name: agent.name });
                skills.log(agent.bot, result.sentence);
            }, { timeout: -1 });
            if (done.interrupted && !done.timedout) return;
            return done.message;
        }
    },
    {
        name: '!removeScaffold',
        description: 'Take down every temporary block you put up, to stand on or as a shelter, also from before a restart, and say what is left.',
        perform: async function (agent) {
            let answer;
            const done = await agent.actions.runAction('action:removeScaffold', async () => {
                agent.bot.modes?.pause('unstuck');
                answer = (await takeDown(agent.bot, { name: agent.name })).sentence;
                skills.log(agent.bot, answer);
            }, { timeout: -1 });
            if (done.interrupted && !done.timedout) {
                // what still stands has to be known later
                if (answer) await agent.history?.add('system', answer);
                return;
            }
            return done.message;
        }
    },
];
