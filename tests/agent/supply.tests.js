// !materialsPlan against the game's own recipes, with what the test bot really carries.

import assert from 'node:assert/strict';
import { getCommand } from '../../src/agent/commands/index.js';
import { waitFor } from './site.js';

// no records of chests or sources: the plan is from the inventory and the recipes alone
const plan = (world, items) => getCommand('!materialsPlan').perform({ name: 'skill_tester', bot: world.bot }, items);

export const tests = [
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
