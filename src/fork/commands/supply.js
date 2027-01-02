// The materials plan as a command: it gathers what the running bot knows (inventory, chest records, sources, what
// stands near) and hands it to the planner in ../supply/. It only reads, so it is a query.

import minecraftData from 'minecraft-data';
import * as world from '../../agent/library/world.js';
import { loadTemplate } from '../templates/library.js';
import { materialsFor } from '../templates/template.js';
import { materialsPlan } from '../supply/materials.js';
import { TEXT_CHARS } from '../supply/plan_text.js';
import { fuelRate, gameData, WOODS } from '../supply/recipes.js';
import { dimensionOf, itemCheck, safely } from './templates.js';

const STATION_BLOCKS = ['crafting_table', 'furnace'];
const STATION_RADIUS = 32;
const TOOL = /_(pickaxe|axe|shovel|hoe|sword)$|^shears$/;

// reading the game data over again takes a while, and it does not change with the version
const versions = new Map();
const dataFor = (version) => {
    if (!versions.has(version)) versions.set(version, gameData(minecraftData(version)));
    return versions.get(version);
};

const word = (text) => text.trim().toLowerCase().replace(/^minecraft:/, '').replace(/[\s-]+/g, '_');

/** "spruce, avoid oak, no coal" as the planner takes it, or { error }. */
export function parsePrefer(text, isItem) {
    const like = [];
    const avoid = [];
    let fuel;
    for (const part of String(text ?? '').split(/[,;]|\band\b/i)) {
        const found = /^\s*(?:(avoid|not|no|without)\s+|(?:use|prefer)\s+)?(.*?)\s*$/i.exec(part);
        if (!found[2]) continue;
        const name = word(found[2]).replace(/_wood$/, '');
        const known = [name, `${name}s`].find(one => WOODS.includes(one) || isItem(one));
        if (!known) return { error: `I know no wood or item called "${found[2]}". Say prefer like "spruce, avoid oak".` };
        if (found[1]) {
            avoid.push(known);
        } else {
            like.push(known);
            if (known === 'charcoal' || fuelRate(known) > 0) fuel = known;
        }
    }
    return { prefer: { like, avoid, ...(fuel && { fuel }) } };
}

// what the chests of this dimension were last counted to hold, as the planner asks for it
function storageOf(agent) {
    const registry = agent.storage;
    const listed = registry?.enabled ? registry.chests() : null;
    if (!listed?.ok || listed.chests.length === 0) return {};
    const here = dimensionOf(agent.bot);
    const lots = new Map();
    let uncounted = 0;
    for (const chest of listed.chests) {
        if (chest.missing || chest.dimension !== here) continue;
        if (!chest.stock) {
            uncounted++;
            continue;
        }
        const age = Math.max(0, registry.now() - chest.stock.at);
        for (const [item, count] of Object.entries(chest.stock.items)) {
            if (!lots.has(item)) lots.set(item, []);
            lots.get(item).push({ chest: chest.id, count, age, stale: chest.stock.stale === true });
        }
    }
    // fewest trips first, and a count that can be relied on before one that may have changed
    for (const list of lots.values()) list.sort((a, b) => a.stale - b.stale || b.count - a.count);
    const where = (item) => lots.get(item) ?? [];
    return {
        where,
        stock: (item) => where(item).reduce((sum, lot) => sum + lot.count, 0),
        uncounted,
    };
}

const stationsNear = (bot) => STATION_BLOCKS.filter(name => {
    const id = bot.registry.blocksByName[name]?.id;
    return id !== undefined && !!bot.findBlock({ matching: id, maxDistance: STATION_RADIUS });
});

const listed = (wants) => wants.map(want => `${want.count} ${want.name}`).join(', ');

function answer(agent, items, template, prefer) {
    const { bot } = agent;
    const data = dataFor(bot.version);
    const named = String(template ?? '').trim();
    const given = Object.entries(items ?? {});
    if ((given.length > 0) === (named !== ''))
        return 'Give exactly one of items, like {"chest": 10}, or template, the name of a saved template.';

    const notes = [];
    let wants;
    if (named) {
        const loaded = loadTemplate(agent.name, named);
        const materials = materialsFor(loaded, itemCheck(bot));
        wants = Object.entries(materials.items).map(([name, count]) => ({ name, count }));
        const others = Object.entries(materials.not_items).filter(([name]) => name !== 'air');
        if (others.length > 0)
            notes.push(`Not items, so not planned: ${others.map(([name, count]) => `${count} ${name}`).join(', ')}.`);
        if (wants.length === 0) return `Template "${loaded.name}" needs no items.`;
    } else {
        wants = given.map(([name, count]) => ({ name: word(name), count }));
        const unknown = wants.filter(want => !data.has(want.name)).map(want => want.name);
        if (unknown.length > 0) return `There is no item called ${unknown.join(', ')}.`;
    }

    const liked = parsePrefer(prefer, name => data.has(name));
    if (liked.error) return liked.error;

    const { uncounted, ...storage } = storageOf(agent);
    if (uncounted > 0)
        notes.push(`${uncounted} chest${uncounted === 1 ? ' is' : 's are'} not counted yet and left out.`);
    const inventory = world.getInventoryCounts(bot);
    const tail = notes.map(note => `\n${note}`).join('');
    const plan = materialsPlan(wants, {
        data,
        inventory,
        tools: Object.fromEntries(Object.entries(inventory).filter(([name]) => TOOL.test(name))),
        ...storage,
        sources: agent.base?.plannerSources?.() ?? [],
        prefer: liked.prefer,
        stations: stationsNear(bot),
        limit: TEXT_CHARS - tail.length,
    });
    if (!plan.ok) return plan.error;
    if (plan.complete && plan.steps.every(step => step.skip))
        return `All of it is carried already: ${listed(plan.wants)}.${tail}`;
    return `${plan.text}${tail}`;
}

export const supplyCommands = [
    {
        name: '!materialsPlan',
        description: 'Work out what it takes to end up with some items: what to take from which chest, what to '
            + 'gather and where, and what to smelt and craft, in order. It only plans. Use it before making or '
            + 'building something, and again after a stage or a failure. Give items, or template, not both.',
        params: {
            'items': { type: 'ItemCounts', optional: true,
                description: 'what to end up with and how many of each, like {"chest": 10, "furnace": 1}' },
            'template': { type: 'string', optional: true,
                description: 'instead of items: a saved template, to plan its materials' },
            'prefer': { type: 'string', optional: true,
                description: 'what the owner would rather use or not, like "spruce, avoid coal"' },
        },
        perform: safely('plan the materials', answer),
    },
];
