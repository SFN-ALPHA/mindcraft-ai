// Doors of every kind: iron ones and their controls, and those a hand opens, shut behind the bot. A wall runs across
// the whole platform at x=7 with the door in it, and the bot walks in survival with nothing, so it can dig no stone
// and build no way over.
// Coordinates are relative to the corner of the test site, as in the skill tests.

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import { SITE_SIZE, sleep, waitFor } from './site.js';

const DOOR = [7, 0, 7];
// the door faces east: shut, its panel is on the west side of its cell
const WEST_BUTTON = [[6, 1, 8], 'stone_button[face=wall,facing=west]'];
const EAST_BUTTON = [[8, 1, 6], 'stone_button[face=wall,facing=east]'];
const WALL_BLOCKS = (SITE_SIZE + 2) * 4;

async function setBlock({ at, command }, position, block) {
    const p = at(...position);
    await command(`/setblock ${p.x} ${p.y} ${p.z} ${block}`);
}

async function build(world, kind, ...controls) {
    await world.fill(7, 0, -1, 7, 3, SITE_SIZE, 'stone');
    await setBlock(world, DOOR, `${kind}[facing=east,half=lower]`);
    await setBlock(world, [7, 1, 7], `${kind}[facing=east,half=upper]`);
    for (const [position, block] of controls) await setBlock(world, position, block);
    await world.expectBlock(...DOOR, kind);
    await sleep(200);
}

/** The wall as it was: only the doorway's own cells hold no stone. */
function assertIntact({ block }, kind, cells = 2) {
    let stone = 0;
    for (let z = -1; z <= SITE_SIZE; z++)
        for (let y = 0; y <= 3; y++)
            if (block(7, y, z)?.name === 'stone') stone++;
    assert.equal(stone, WALL_BLOCKS - cells, 'the wall was dug');
    assert.equal(block(...DOOR)?.name, kind, 'the door was broken');
}

/** Sends the bot to a column of the door's row, and says whether it got there. */
async function walkTo({ bot, at }, x) {
    const goal = at(x, 0, 7);
    await skills.goToPosition(bot, goal.x, goal.y, goal.z, 1);
    // the height too: a bot that fell off the platform can walk to the same x on the ground far below
    return Math.abs(bot.entity.position.x - goal.x - 0.5) < 2 && Math.abs(bot.entity.position.y - goal.y) < 2;
}

const start = async (world, x = 3) => {
    await world.gamemode('survival');
    await world.teleport(x, 0, 7);
};

const untilShut = ({ block }) => waitFor(() => block(...DOOR).getProperties().open === false, 4000, 'the iron door to shut');

export const tests = [
    {
        name: 'goes through an iron door by its stone button, there and back',
        run: async (world) => {
            await start(world);
            await build(world, 'iron_door', WEST_BUTTON, EAST_BUTTON);
            assert.equal(await walkTo(world, 11), true, world.bot.output);
            assertIntact(world, 'iron_door');
            await untilShut(world);
            assert.equal(await walkTo(world, 3), true, world.bot.output);
            assertIntact(world, 'iron_door');
        }
    },
    {
        name: 'gets out of an iron door cell it was shut in',
        run: async (world) => {
            await world.gamemode('survival');
            await build(world, 'iron_door', WEST_BUTTON);
            // turned round, the panel is on the far side of the cell
            await setBlock(world, DOOR, 'iron_door[facing=west,half=lower]');
            await setBlock(world, [7, 1, 7], 'iron_door[facing=west,half=upper]');
            await world.teleport(...DOOR);
            assert.equal(await walkTo(world, 11), true, world.bot.output);
            assertIntact(world, 'iron_door');
        }
    },
    {
        name: 'goes through an iron door by its lever, and says it left it',
        run: async (world) => {
            await start(world);
            await build(world, 'iron_door', [[6, 1, 8], 'lever[face=wall,facing=west]']);
            assert.equal(await walkTo(world, 11), true, world.bot.output);
            assert.match(world.bot.output, /lever/);
            assert.equal(world.block(6, 1, 8).getProperties().powered, true);
            assertIntact(world, 'iron_door');
        }
    },
    {
        name: 'goes through an iron door by its pressure plate',
        run: async (world) => {
            await start(world);
            await build(world, 'iron_door', [[6, 0, 7], 'stone_pressure_plate'], [[8, 0, 7], 'stone_pressure_plate']);
            assert.equal(await walkTo(world, 11), true, world.bot.output);
            assertIntact(world, 'iron_door');
        }
    },
    {
        name: 'leaves an iron door with no control on its side shut and whole',
        run: async (world) => {
            await start(world);
            await build(world, 'iron_door', EAST_BUTTON);
            assert.equal(await walkTo(world, 11), false);
            assert.ok(world.bot.entity.position.x < world.at(...DOOR).x, 'it got through');
            assert.equal(world.block(...DOOR).getProperties().open, false);
            assertIntact(world, 'iron_door');
        }
    },
    {
        name: 'leaves a door that was open as it found it',
        run: async (world) => {
            await start(world);
            await build(world, 'cherry_door');
            await setBlock(world, DOOR, 'cherry_door[facing=east,half=lower,open=true]');
            await setBlock(world, [7, 1, 7], 'cherry_door[facing=east,half=upper,open=true]');
            assert.equal(await walkTo(world, 11), true, world.bot.output);
            assert.equal(world.block(...DOOR).getProperties().open, true);
            assertIntact(world, 'cherry_door');
        }
    },
    {
        name: 'useDoor goes through an iron door by its button, and not without one',
        run: async (world) => {
            await start(world);
            await build(world, 'iron_door', WEST_BUTTON);
            assert.equal(await skills.useDoor(world.bot, world.at(...DOOR)), true, world.bot.output);
            assert.ok(world.bot.entity.position.x > world.at(8, 0, 7).x, world.bot.output);
            await untilShut(world);
            assert.equal(await skills.useDoor(world.bot, world.at(...DOOR)), false);
            assert.match(world.bot.output, /no button, lever or pressure plate/);
            assertIntact(world, 'iron_door');
        }
    },
];

/** Sends the agent to a site position and waits until it is there. */
async function send({ agent, at }, x, y, z) {
    const goal = at(x, y, z);
    agent.command(`!goTo("${goal.x}, ${goal.y}, ${goal.z}", 1)`);
    await waitFor(() => {
        const p = agent.state?.gameplay?.position;
        return p && Math.abs(p.x - goal.x - 0.5) < 2 && Math.abs(p.z - goal.z - 0.5) < 2 && Math.abs(p.y - goal.y) < 0.8;
    }, 30000, `the agent to get to site position (${x}, ${y}, ${z})`);
}

const untilClosed = ({ block }, ...cells) =>
    waitFor(() => cells.every(cell => block(...cell).getProperties().open === false), 8000, 'the door to be shut behind it');

/** In through a doorway and back out, with the doorway shut behind the agent both times. */
const inAndOut = (name, kind, build_doorway, cells, doors = [DOOR]) => ({
    name: `goes in and out through ${name} and shuts it behind itself`,
    gamemode: 'survival',
    modes: ['door_closing'],
    run: async (world) => {
        await build_doorway(world);
        for (const x of [11, 3]) {
            await send(world, x, 0, 7);
            await untilClosed(world, ...doors);
        }
        assertIntact(world, kind, cells);
    }
});

const wallWith = (kind) => (world) => build(world, kind);

export const agent_tests = [
    inAndOut('an oak door', 'oak_door', wallWith('oak_door'), 2),
    inAndOut('a copper door', 'copper_door', wallWith('copper_door'), 2),
    inAndOut('a cherry door', 'cherry_door', wallWith('cherry_door'), 2),
    inAndOut('a double door', 'copper_door', async (world) => {
        await build(world, 'copper_door');
        await setBlock(world, [7, 0, 8], 'copper_door[facing=east,half=lower,hinge=right]');
        await setBlock(world, [7, 1, 8], 'copper_door[facing=east,half=upper,hinge=right]');
    }, 4, [DOOR, [7, 0, 8]]),
    inAndOut('a fence gate (a door one block high)', 'cherry_fence_gate', async (world) => {
        await world.fill(7, 0, -1, 7, 3, SITE_SIZE, 'stone');
        await setBlock(world, DOOR, 'cherry_fence_gate[facing=east]');
        await setBlock(world, [7, 1, 7], 'air');
    }, 2),
    {
        name: 'goes up and down through a trapdoor in a floor (a door laid flat) and shuts it behind itself',
        gamemode: 'survival',
        modes: ['door_closing'],
        run: async (world) => {
            await world.fill(-1, 3, -1, SITE_SIZE, 3, SITE_SIZE, 'stone');
            await world.fill(8, 0, 7, 8, 2, 7, 'stone');
            await world.fill(7, 0, 7, 7, 2, 7, 'ladder[facing=west]');
            await setBlock(world, [7, 3, 7], 'copper_trapdoor[facing=west,half=top]');
            await send(world, 11, 4, 7);
            await untilClosed(world, [7, 3, 7]);
            await send(world, 3, 0, 7);
            await untilClosed(world, [7, 3, 7]);
            assert.equal(world.block(7, 3, 7).name, 'copper_trapdoor');
        }
    },
];
