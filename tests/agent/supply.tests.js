// !materialsPlan against the game's own recipes, with what the test bot really carries, and !getMaterials doing the
// work: from a recorded chest, with a table or a furnace set down.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, getCommand } from '../../src/agent/commands/index.js';
import { openStorage } from '../../src/fork/storage/service.js';
import { waitFor } from './site.js';

// no records of chests or sources: the plan is from the inventory and the recipes alone
const plan = (world, items) => getCommand('!materialsPlan').perform({ name: 'skill_tester', bot: world.bot }, items);

// a chest with these items in front of the bot, on the record and counted, and the storage commands around the bot
async function withChest({ bot, at, command, teleport, expectBlock, gamemode }, contents, run) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-supply-'));
    const agent = { name: bot.username, bot, base: { zones: () => [] }, actions: {
        async runAction(label, fn) {
            bot.output = '';
            bot.interrupt_code = false;
            await fn();
            return { message: bot.output, interrupted: bot.interrupt_code };
        },
    } };
    const call = (name, params = {}) => executeCommand(agent, { name, params });
    try {
        await gamemode('survival');
        await teleport(3, 0, 6);
        const p = at(3, 0, 3);
        const slots = Object.entries(contents)
            .map(([name, count], slot) => `{Slot:${slot}b,id:"minecraft:${name}",count:${count}}`);
        await command(`/setblock ${p.x} ${p.y} ${p.z} chest[facing=south,type=single]{Items:[${slots}]}`);
        await expectBlock(3, 0, 3, 'chest');
        agent.storage = openStorage(agent, { settings: { world: 'gametest' }, dir });
        assert.match(await call('!scanStorage', { area: '8' }), /1 chest seen/);
        await call('!countChest', { chest: 'c1' });
        const text = await run(call, agent);
        console.log(text.replace(/^/gm, '        '));
    } finally {
        rmSync(dir, { recursive: true, force: true });
        await command('/fill ' + [at(-1, 0, -1), at(15, 3, 15)].map(c => `${c.x} ${c.y} ${c.z}`).join(' ') + ' air');
        await command('/kill @e[type=!player,distance=..40]');
    }
}

export const tests = [
    {
        name: 'get materials: a chest and a furnace are made from a recorded chest, with a table set down',
        run: async (world) => {
            await withChest(world, { oak_planks: 12, cobblestone: 8 }, async (call) => {
                const text = await call('!getMaterials', { items: { chest: 1, furnace: 1 } });
                assert.equal(world.count('chest'), 1, text);
                assert.equal(world.count('furnace'), 1, text);
                assert.match(text, /Took 12 oak_planks, 8 cobblestone from chest c1\./);
                assert.match(text, /Crafted 1 crafting_table\./);
                assert.match(text, /Set down the crafting_table at /);
                assert.match(text, /Crafted 1 chest\./);
                assert.match(text, /Crafted 1 furnace\./);
                assert.match(text, /Done\. I carry 1 of 1 chest, 1 of 1 furnace\./);
                assert.match(text, /Left standing: crafting_table at /);
                return text;
            });
        }
    },
    {
        name: 'get materials: too little in the chest ends with what is left to gather',
        run: async (world) => {
            await withChest(world, { oak_planks: 3, cobblestone: 2 }, async (call) => {
                const text = await call('!getMaterials', { items: { chest: 1, furnace: 1 } });
                assert.match(text, /Took 3 oak_planks, 2 cobblestone from chest c1\./);
                assert.match(text, /Not done\. I carry 0 of 1 chest, 0 of 1 furnace\./);
                assert.match(text, /Left to gather, which I do only with gather true: gather \d+ oak_log/);
                assert.equal(world.count('oak_planks'), 3, text);
                assert.equal(world.count('cobblestone'), 2, text);
                return text;
            });
        }
    },
    {
        name: 'get materials: iron is smelted with the fuel of the plan, and a wanted furnace is taken up again',
        run: async (world) => {
            await withChest(world, { raw_iron: 2, oak_planks: 2 }, async (call) => {
                await world.give('furnace', 1);
                await world.give('wooden_pickaxe', 1);
                await world.give('coal', 1);
                const text = await call('!getMaterials',
                    { items: { iron_ingot: 2, furnace: 1 }, prefer: 'oak_planks' });
                assert.equal(world.count('iron_ingot'), 2, text);
                assert.equal(world.count('furnace'), 1, text);
                // the coal is not what the plan chose
                assert.equal(world.count('coal'), 1, text);
                assert.match(text, /Set down the furnace at /);
                assert.match(text, /Smelted 2 raw_iron into 2 iron_ingot\./);
                assert.match(text, /Took the furnace up again, as it is wanted\./);
                assert.match(text, /Done\. /);
                return text;
            });
        }
    },
    {
        name: 'materials plan: a chest is crafted from carried planks at a table that stands near',
        run: async (world) => {
            await world.gamemode('survival');
            await world.give('oak_planks', 8);
            const { x, y, z } = world.at(2, 0, 2);
            await world.command(`/setblock ${x} ${y} ${z} crafting_table`);
            await waitFor(() => world.block(2, 0, 2)?.name === 'crafting_table', 3000, 'the crafting table');
            const text = await plan(world, { chest: 1 });
            console.log(text.replace(/^/gm, '        '));
            assert.match(text, /^Plan for 1 chest/);
            assert.match(text, /craft 1 chest/);
            assert.match(text, /crafting_table nearby/);
            assert.ok(!/Missing|gather/.test(text), text);
        }
    },
    {
        name: 'materials plan: a furnace from nothing needs cobblestone gathered',
        run: async (world) => {
            await world.gamemode('survival');
            const text = await plan(world, { furnace: 1 });
            console.log(text.replace(/^/gm, '        '));
            assert.match(text, /gather 8 cobblestone/);
        }
    },
];
