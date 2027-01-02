// The materials plan as commands. Both gather what the running bot knows (inventory, chest records, sources, what
// stands near) and hand it to the planner in ../supply/. !materialsPlan only reads, so it is a query. !getMaterials
// carries the plan out as one job, with the storage engine and upstream's skills.

import minecraftData from 'minecraft-data';
import * as skills from '../../agent/library/skills.js';
import * as world from '../../agent/library/world.js';
import { noteChest } from '../storage/carry.js';
import { doubtLines } from '../storage/report.js';
import { withdrawFrom } from '../storage/world.js';
import { loadTemplate } from '../templates/library.js';
import { materialsFor } from '../templates/template.js';
import { materialsPlan } from '../supply/materials.js';
import { TEXT_CHARS } from '../supply/plan_text.js';
import { fuelRate, gameData, WOODS } from '../supply/recipes.js';
import { runPlan } from '../supply/run.js';
import { dimensionOf, itemCheck, safely } from './templates.js';

const STATION_BLOCKS = ['crafting_table', 'furnace'];
const STATION_RADIUS = 32;
// how far upstream's crafting looks for a table; one further off is walked to first
const TABLE_REACH = 16;
// what a furnace takes in at once
const FURNACE_LOAD = 64;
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

const stationAt = (bot, name) => {
    const id = bot.registry.blocksByName[name]?.id;
    return id === undefined ? null : bot.findBlock({ matching: id, maxDistance: STATION_RADIUS });
};

const stationsNear = (bot) => STATION_BLOCKS.filter(name => !!stationAt(bot, name));

const listed = (wants) => wants.map(want => `${want.count} ${want.name}`).join(', ');

// what is asked for, as the planner takes it: { wants, prefer, notes }, or { text } to answer with instead
function request(agent, items, template, prefer) {
    const { bot } = agent;
    const data = dataFor(bot.version);
    const named = String(template ?? '').trim();
    const given = Object.entries(items ?? {});
    if ((given.length > 0) === (named !== ''))
        return { text: 'Give exactly one of items, like {"chest": 10}, or template, the name of a saved template.' };

    const notes = [];
    let wants;
    if (named) {
        const loaded = loadTemplate(agent.name, named);
        const materials = materialsFor(loaded, itemCheck(bot));
        wants = Object.entries(materials.items).map(([name, count]) => ({ name, count }));
        const others = Object.entries(materials.not_items).filter(([name]) => name !== 'air');
        if (others.length > 0)
            notes.push(`Not items, so not planned: ${others.map(([name, count]) => `${count} ${name}`).join(', ')}.`);
        if (wants.length === 0) return { text: `Template "${loaded.name}" needs no items.` };
    } else {
        wants = given.map(([name, count]) => ({ name: word(name), count }));
        const unknown = wants.filter(want => !data.has(want.name)).map(want => want.name);
        if (unknown.length > 0) return { text: `There is no item called ${unknown.join(', ')}.` };
    }

    const liked = parsePrefer(prefer, name => data.has(name));
    if (liked.error) return { text: liked.error };
    return { wants, prefer: liked.prefer, notes };
}

// the plan for what was asked, from what is known at this moment, and what has to be said with it
function planNow(agent, asked, inventory, room = TEXT_CHARS) {
    const { bot } = agent;
    const { uncounted, ...storage } = storageOf(agent);
    const notes = [...asked.notes];
    if (uncounted > 0)
        notes.push(`${uncounted} chest${uncounted === 1 ? ' is' : 's are'} not counted yet and left out.`);
    const tail = notes.map(note => `\n${note}`).join('');
    const plan = materialsPlan(asked.wants, {
        data: dataFor(bot.version),
        inventory,
        tools: Object.fromEntries(Object.entries(inventory).filter(([name]) => TOOL.test(name))),
        ...storage,
        sources: agent.base?.plannerSources?.() ?? [],
        prefer: asked.prefer,
        stations: stationsNear(bot),
        limit: room - tail.length,
    });
    return { plan, notes, tail };
}

const carriedAlready = (plan) => plan.complete && plan.steps.every(step => step.skip);

function answer(agent, items, template, prefer) {
    const asked = request(agent, items, template, prefer);
    if (asked.text) return asked.text;
    const { plan, tail } = planNow(agent, asked, world.getInventoryCounts(agent.bot));
    if (!plan.ok) return plan.error;
    if (carriedAlready(plan)) return `All of it is carried already: ${listed(plan.wants)}.${tail}`;
    return `${plan.text}${tail}`;
}

// what a skill said last while it ran, which is where it says why it fell short
async function lastSaid(bot, run) {
    const mark = bot.output.length;
    await run();
    return bot.output.slice(mark).trim().split('\n').slice(-2).join(' ').replace(/\.$/, '');
}

// takes a step's items out of the very chest it names, by the storage engine, and notes what the chest then holds
async function take(agent, step) {
    const { bot } = agent;
    const found = step.chest ? agent.storage.chests(step.chest) : null;
    const chest = found?.ok ? found.chests[0] : null;
    if (!chest || chest.missing) return { note: `${step.chest ?? 'that chest'} is not on the record any more` };
    if (chest.dimension !== dimensionOf(bot)) return { note: `${chest.id} is in the ${chest.dimension}` };
    const result = await withdrawFrom(bot, chest.positions,
        Object.fromEntries(step.items.map(item => [item.name, item.count])));
    const recorded = noteChest(agent.storage, chest.id, result);
    // a chest that is gone is now on the record as gone, so the next plan is made without it
    if (!result.ok) return { ok: result.code === 'gone' && recorded.ok, note: result.error };
    const why = [
        ...Object.entries(result.why ?? {}).map(([item, reason]) => `${item}: ${String(reason).replace(/\.$/, '')}`),
        ...doubtLines(result, chest.id),
        ...(recorded.ok ? [] : [recorded.error]),
    ].join('. ');
    return { ok: true, stop: !!result.broken || !recorded.ok, note: why || 'it is not there, or I have no room' };
}

// the steps of a plan as the bot does them. What came of one is read from the inventory by the caller, so of the
// skills only their words are taken
function actionsOf(agent) {
    const { bot } = agent;
    return {
        take: (step) => take(agent, step),
        craft: async (step) => {
            const table = step.table ? stationAt(bot, 'crafting_table') : null;
            const note = await lastSaid(bot, async () => {
                if (table && bot.entity.position.distanceTo(table.position) > TABLE_REACH)
                    await skills.goToPosition(bot, table.position.x, table.position.y, table.position.z, 3);
                if (!bot.interrupt_code) await skills.craftRecipe(bot, step.item, step.times);
            });
            return { ok: true, note };
        },
        smelt: async (step) => {
            const furnace = stationAt(bot, 'furnace');
            const note = await lastSaid(bot, async () => {
                // the skill burns one kind of fuel in a call, and a furnace takes one stack
                const fuels = step.fuel.length > 0 ? step.fuel : [{ name: null }];
                let left = step.count;
                for (const [i, fuel] of fuels.entries()) {
                    let share = i === fuels.length - 1 ? left
                        : Math.min(left, Math.floor(fuel.count * fuelRate(fuel.name)));
                    while (share > 0 && !bot.interrupt_code) {
                        const load = Math.min(share, FURNACE_LOAD);
                        if (!await skills.smeltItem(bot, step.input, load, furnace, fuel.name)) return;
                        share -= load;
                        left -= load;
                    }
                }
            });
            return { ok: true, note };
        },
        gather: async (step) => {
            const block = step.blocks?.includes(step.item) ? step.item : step.blocks?.[0];
            if (!block) {
                return { note: `it can't be dug up${step.mobs?.length ? `: it comes from ${step.mobs.join(', ')}` : ''}` };
            }
            const note = await lastSaid(bot, () => skills.collectBlock(bot, block, step.count));
            return { ok: true, note };
        },
        placeStation: async (name) => {
            const spot = world.getNearestFreeSpace(bot, 1, 6);
            if (!spot) return { note: 'there is no free spot near me' };
            const note = await lastSaid(bot, () => skills.placeBlock(bot, name, spot.x, spot.y, spot.z));
            return bot.blockAt(spot)?.name === name ? { ok: true, at: spot } : { note };
        },
        takeUp: async (name, spot) => {
            if (bot.blockAt(spot)?.name !== name) return { note: 'it no longer stands there' };
            const note = await lastSaid(bot, async () => {
                if (!await skills.breakBlockAt(bot, spot.x, spot.y, spot.z)) return;
                // the drop appears a moment after the block is gone
                await bot.waitForTicks(10);
                await skills.pickupNearbyItems(bot);
            });
            return { ok: true, note };
        },
    };
}

// what moves the bot runs as an action, so that it can be stopped, and reports even when it was
async function asAction(agent, label, run) {
    let text = null;
    const done = await agent.actions.runAction(`action:${label}`, async () => {
        // crafting and smelting in one spot is not being stuck
        agent.bot.modes?.pause?.('unstuck');
        try {
            text = await run();
        } catch (err) {
            console.warn(`Could not finish ${label}:`, err);
            text = `Could not finish ${label}: ${err.message}`;
        }
    }, { timeout: -1 });
    return text ?? (done?.message || `${label} was stopped before it began.`);
}

async function getMaterials(agent, items, template, prefer, gather) {
    const { bot } = agent;
    const asked = request(agent, items, template, prefer);
    if (asked.text) return asked.text;
    const inventory = () => world.getInventoryCounts(bot);
    const first = planNow(agent, asked, inventory());
    if (!first.plan.ok) return first.plan.error;
    if (carriedAlready(first.plan)) return `All of it is carried already: ${listed(first.plan.wants)}.${first.tail}`;
    return await asAction(agent, 'getMaterials', () => runPlan({
        plan: first.plan,
        replan: (carried) => planNow(agent, asked, carried).plan,
        inventory,
        actions: actionsOf(agent),
        standing: (name) => !!stationAt(bot, name),
        gather: gather === true,
        interrupted: () => !!bot.interrupt_code,
        notes: first.notes,
    }));
}

const askedParams = {
    'items': { type: 'ItemCounts', optional: true,
        description: 'what to end up with and how many of each, like {"chest": 10, "furnace": 1}' },
    'template': { type: 'string', optional: true,
        description: 'instead of items: a saved template, to plan its materials' },
    'prefer': { type: 'string', optional: true,
        description: 'what the owner would rather use or not, like "spruce, avoid coal"' },
};

export const supplyCommands = [
    {
        name: '!materialsPlan',
        description: 'Work out what it takes to end up with some items: what to take from which chest, what to '
            + 'gather and where, and what to smelt and craft, in order. It only plans. Use it before making or '
            + 'building something, and again after a stage or a failure. Give items, or template, not both.',
        params: askedParams,
        perform: safely('plan the materials', answer),
    },
    {
        name: '!getMaterials',
        description: 'Get some items as one job: it does the steps materialsPlan lists, taking from chests, '
            + 'setting down a carried crafting table or furnace, crafting and smelting, and says what came of each. '
            + 'It gathers from the world only with gather true. When the owner should agree to the plan first, show '
            + 'materialsPlan, then use this. Give items, or template, not both.',
        params: {
            ...askedParams,
            'gather': { type: 'boolean', optional: true, default: false,
                description: 'true to also dig and chop what the plan says to gather, which can take the bot far' },
        },
        perform: async function (agent, items, template, prefer, gather = false) {
            try {
                return await getMaterials(agent, items, template, prefer, gather);
            } catch (err) {
                console.warn('Could not get the materials:', err);
                return `Could not get the materials: ${err.message}`;
            }
        },
    },
];
