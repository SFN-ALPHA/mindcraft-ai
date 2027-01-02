// !materialsPlan with a made-up bot and real recipes: what it is asked, what reaches the planner, and what it answers.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import path from 'node:path';
import minecraftData from 'minecraft-data';
import { buildCommand, isAction, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { useVersion } from '../../src/utils/mcdata.js';
import { refusalFor } from '../../src/fork/access/policy.js';
import { parsePrefer, supplyCommands } from '../../src/fork/commands/supply.js';
import { saveTemplate } from '../../src/fork/templates/library.js';
import { captureTemplate } from '../../src/fork/templates/template.js';

const VERSION = '26.1';
useVersion(VERSION);
const registry = minecraftData(VERSION);

const start = process.cwd();
const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-supply-commands-'));
process.chdir(dir);
saveTemplate('Jarvis', captureTemplate((x) => ({ name: x === 0 ? 'oak_planks' : 'water', properties: {} }),
    { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { name: 'plank', itemExists: name => name !== 'water' }));
after(() => {
    process.chdir(start);
    rmSync(dir, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const NOW = 100 * HOUR;
const chest = (id, items, extra = {}) => ({ id, dimension: 'overworld', missing: false,
    stock: items && { items, at: NOW, stale: false }, ...extra });

function agentWith({ held = {}, chests, sources, near = [] } = {}) {
    const bot = {
        version: VERSION,
        registry,
        game: { dimension: 'overworld' },
        inventory: { slots: [null, ...Object.entries(held).map(([name, count]) => ({ name, count }))] },
        findBlock: ({ matching }) => near.some(name => registry.blocksByName[name].id === matching) ? {} : null,
    };
    return {
        name: 'Jarvis',
        bot,
        storage: chests && { enabled: true, now: () => NOW, chests: () => ({ ok: true, chests }) },
        base: sources && { plannerSources: () => sources },
    };
}

const [command, get] = supplyCommands;
const ask = (agent, items, template, prefer) => command.perform(agent, items, template, prefer);

test('the list is written as for the other commands, and a bad one is answered with a sentence', () => {
    for (const items of ['chest 10, furnace 1, oak_door 2', { chest: 10, furnace: 1, oak_door: 2 }]) {
        assert.deepEqual(buildCommand('!materialsPlan', { items }).args,
            [{ chest: 10, furnace: 1, oak_door: 2 }, undefined, undefined]);
    }
    assert.deepEqual(parseLegacyCommand('!materialsPlan("chest", 10)').args[0], { chest: 10 });
    assert.match(buildCommand('!materialsPlan', { items: 'chest none' }).error, /must be an object/);
    assert.match(buildCommand('!materialsPlan', { items: 'chest 0' }).error, /1 or more/);
    assert.match(buildCommand('!materialsPlan', { items: 'unobtainium 2' }).error, /Invalid item type: unobtainium/);
    assert.match(buildCommand('!materialsPlan', { items: {} }).error, /empty/);
    assert.equal(ask(agentWith(), { unobtainium: 2 }), 'There is no item called unobtainium.');
    assert.match(ask(agentWith(), { chest: 1.5 }), /^No plan could be made: /);
});

test('exactly one of items and template', () => {
    for (const [items, template] of [[undefined, undefined], [{}, ''], [{ chest: 1 }, 'plank']])
        assert.match(ask(agentWith(), items, template), /^Give exactly one of items/);
});

test('a template gives its materials, and says what is not an item', () => {
    const text = ask(agentWith(), undefined, 'plank');
    assert.match(text, /^Plan for 1 oak_planks/);
    assert.match(text, /Not items, so not planned: 1 water\./);
    assert.match(ask(agentWith(), undefined, 'no_such'), /^Could not plan the materials: /);
});

test('the chests, the sources and what is carried reach the planner', () => {
    const chests = [chest('c1', { oak_planks: 40 }),
        chest('c2', { spruce_planks: 64 }, { dimension: 'the_nether' }),
        chest('c3', { spruce_planks: 64 }, { missing: true }),
        chest('c4', null)];
    const text = ask(agentWith({ chests }), { chest: 1 });
    assert.match(text, /take 12 oak_planks from c1/);
    assert.ok(!/c2|c3/.test(text), text);
    assert.match(text, /1 chest is not counted yet/);
    assert.ok(!/Storage is not known/.test(text), text);

    const bare = ask(agentWith({ sources: [{ resource: 'wood', where: 'the east forest', kind: 'lumber' }] }),
        { chest: 1 });
    assert.match(bare, /from the east forest \(lumber\)/);
    assert.match(bare, /Storage is not known/);

    assert.equal(ask(agentWith({ held: { chest: 2 } }), { chest: 2 }), 'All of it is carried already: 2 chest.');
    const carried = ask(agentWith({ held: { cobblestone: 8 }, near: ['crafting_table'] }), { furnace: 1 });
    assert.ok(!/gather|set down/.test(carried), carried);
    const tooled = ask(agentWith({ held: { wooden_pickaxe: 1 } }), { cobblestone: 3 });
    assert.match(tooled, /Already have: wooden_pickaxe/);
});

test('an old or changed count is pointed out', () => {
    const chests = [chest('c7', null)];
    chests[0].stock = { items: { oak_planks: 8 }, at: NOW - 30 * HOUR, stale: true };
    const text = ask(agentWith({ chests }), { chest: 1 });
    assert.match(text, /Changed since counted: c7/);
    assert.match(text, /30 hours old/);
});

test('a preference is read from plain words', () => {
    const isItem = name => !!registry.itemsByName[name];
    assert.deepEqual(parsePrefer('use spruce wood, avoid oak and no coal', isItem).prefer,
        { like: ['spruce'], avoid: ['oak', 'coal'] });
    assert.deepEqual(parsePrefer('dark oak; charcoal', isItem).prefer,
        { like: ['dark_oak', 'charcoal'], avoid: [], fuel: 'charcoal' });
    assert.match(parsePrefer('avoid glitter', isItem).error, /no wood or item called "glitter"/);
    assert.match(ask(agentWith(), { chest: 1 }, undefined, 'spruce'), /spruce_log/);
    assert.ok(!/oak_log/.test(ask(agentWith(), { chest: 1 }, undefined, 'avoid oak')));
    assert.match(ask(agentWith(), { chest: 1 }, undefined, 'glitter'), /^I know no wood or item/);
});

test('it is a query, guests may ask, and what goes wrong is a sentence', () => {
    assert.ok(!isAction('!materialsPlan'));
    assert.equal(refusalFor('!materialsPlan', { role: 'guest', speaker: 'Alex', owners: ['Steve'] }), undefined);
    const broken = agentWith();
    broken.bot.version = 'nonsense';
    assert.match(ask(broken, { chest: 1 }), /^Could not plan the materials: /);
});

// an action manager that runs what it is given, as the agent's does
const acting = (agent) => {
    agent.bot.output = '';
    agent.actions = { labels: [], async runAction(label, run) {
        this.labels.push(label);
        await run();
        return { message: agent.bot.output };
    } };
    return agent;
};

test('getMaterials takes the arguments of the plan and whether to gather', async () => {
    assert.deepEqual(buildCommand('!getMaterials', { items: 'chest 2', gather: true }).args,
        [{ chest: 2 }, undefined, undefined, true]);
    assert.match(buildCommand('!getMaterials', { items: 'chest 0' }).error, /1 or more/);
    const agent = acting(agentWith());
    for (const [items, template] of [[undefined, undefined], [{ chest: 1 }, 'plank']])
        assert.match(await get.perform(agent, items, template), /^Give exactly one of items/);
    assert.equal(await get.perform(agent, { unobtainium: 2 }), 'There is no item called unobtainium.');
    assert.match(await get.perform(agent, { chest: 1.5 }), /^No plan could be made: /);
    assert.match(await get.perform(agent, { chest: 1 }, undefined, 'glitter'), /^I know no wood or item/);
    assert.match(await get.perform(agent, undefined, 'no_such'), /^Could not get the materials: /);
    assert.equal(await get.perform(acting(agentWith({ held: { chest: 2 } })), { chest: 2 }),
        'All of it is carried already: 2 chest.');
    assert.deepEqual(agent.actions.labels, []);
});

test('getMaterials runs as an action, and gathers nothing unasked', async () => {
    const agent = acting(agentWith());
    const text = await get.perform(agent, { chest: 1 });
    assert.deepEqual(agent.actions.labels, ['action:getMaterials']);
    assert.match(text, /Not done\. I carry 0 of 1 chest\./);
    assert.match(text, /Left to gather, which I do only with gather true: gather \d+ oak_log/);
});

test('getMaterials moves the bot and is the owner\'s alone', async () => {
    assert.ok(isAction('!getMaterials'));
    assert.match(refusalFor('!getMaterials', { role: 'guest', speaker: 'Alex', owners: ['Steve'] }),
        /^Refused: Alex is a guest/);
    // what goes wrong outside the action is a sentence too
    assert.match(await get.perform(agentWith(), { chest: 1 }), /^Could not get the materials: /);
});
