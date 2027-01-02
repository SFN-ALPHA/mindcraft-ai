// Placing a block in exactly its state, by hand in survival, read back from the server. The rules under test are in
// src/fork/build/placement.js; tests/unit/build_placement.test.js covers the choices without a game.

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { getCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { loadTemplate, templateDir } from '../../src/fork/templates/library.js';
import { placeExact } from '../../src/fork/build/place.js';
import { readRecord, scaffoldFile } from '../../src/fork/build/scaffold.js';
import { installGuard } from '../../src/fork/base/guard.js';
import { blockAt, parseEntry } from '../../src/fork/templates/template.js';
import { sleep, waitFor } from './site.js';

const SPOT = [6, 0, 6];
const HOUSE = 'gametest_house';
const FACINGS = ['north', 'south', 'east', 'west'];
const ALL_WAYS = [...FACINGS, 'up', 'down'];
const AROUND = [[5, 0, 6], [7, 0, 6], [6, 0, 5], [6, 0, 7]];

/** Survival, with the items, standing three blocks west of the spot. */
async function ready(world, items, stand = [3, 0, 6]) {
    await world.gamemode('survival');
    for (const [item, count] of Object.entries(items)) await world.give(item, count);
    await world.teleport(...stand);
}

async function set(world, cell, block) {
    const { x, y, z } = world.at(...cell);
    await world.command(`/setblock ${x} ${y} ${z} ${block}`);
    await waitFor(() => world.block(...cell)?.name === block.split('[')[0], 3000, `${block} at ${cell}`);
}

// retries the server forced on a test, by cell state; see each()
let strays = [];

/** Places a state and checks what the server says stands there. Returns what is wrong, or null. */
async function wrong(world, entry, cell = SPOT, { tries = 1 } = {}) {
    const result = await placeExact(world.bot, world.at(...cell), entry);
    const { name, properties } = parseEntry(entry);
    const found = world.block(...cell);
    const differs = found.name !== name ? [`it is ${found.name}`] : Object.entries(properties)
        .filter(([key, value]) => String(found.getProperties()[key]) !== String(value))
        .map(([key]) => `${key} is ${found.getProperties()[key]}`);
    if (!result.ok || differs.length > 0) return `${entry}: ${[result.sentence, ...differs].join('; ')}`;
    // a first way that is wrong must not hide behind the second
    if (result.tries === tries) return null;
    // Now and then the server judges a click by the look of the placement before, though the new one was sent first.
    // The read-back catches that and the next try is right, so one such retry is let pass and said
    if (tries === 1 && result.tries === 2) {
        console.log(`        note: ${entry} took a second try`);
        strays.push(entry);
        return null;
    }
    return `${entry}: took ${result.tries} tries`;
}

/** Places each state in turn on the same spot, and reports every one that failed. */
async function each(world, entries, { cell = SPOT, clear = [cell, cell], check } = {}) {
    const failed = [];
    strays = [];
    for (const entry of entries) {
        const problem = await wrong(world, entry, cell) ?? check?.(entry) ?? null;
        if (problem) failed.push(problem);
        await world.fill(...clear[0], ...clear[1], 'air');
        await waitFor(() => world.block(...cell)?.name === 'air', 3000, 'the spot to be empty');
    }
    assert.deepEqual(failed, []);
    // one is the server's doing, more would be a rule that is wrong at first and right by the second way
    assert.ok(strays.length <= 1, `retries: ${strays.join(', ')}`);
}

/** Places a state facing east with the first look turned round, so that the first try comes out facing west. */
async function backwards(world, entry) {
    const { bot } = world;
    const look = bot.look;
    // the server now and then goes by the look before, so that one is turned round as well
    await bot.look(Math.PI / 2, 0, true);
    await sleep(500);
    let turned = false;
    bot.look = (yaw, pitch, force) => {
        const by = turned ? 0 : Math.PI;
        turned = true;
        return look.call(bot, yaw + by, pitch, force);
    };
    try {
        return await placeExact(bot, world.at(...SPOT), entry);
    } finally {
        bot.look = look;
    }
}

const facings = (name, list = FACINGS) => list.map(facing => `${name}[facing=${facing}]`);

const exact = (name, run) => ({ name: `exact: ${name}`, run });

// a small house on ground of its own: the platform's smooth stone counts as built and would join it
async function damagedHouse(world, run) {
    const { at, command, fill, teleport, expectBlock } = world;
    const set = async (x, y, z, block) => {
        const pos = at(x, y, z);
        await command(`/setblock ${pos.x} ${pos.y} ${pos.z} ${block}`);
        await expectBlock(x, y, z, block.split('[')[0]);
    };
    await teleport(12, 2, 12);
    await fill(0, 0, 0, 14, 0, 14, 'dirt');
    await fill(0, 1, 0, 14, 1, 14, 'grass_block');
    await teleport(12, 2, 12);
    await fill(4, 1, 4, 9, 1, 8, 'cobblestone');
    await fill(4, 2, 4, 9, 3, 8, 'oak_planks');
    await fill(5, 2, 5, 8, 3, 7, 'air');
    for (const [x, z] of [[4, 4], [9, 4], [4, 8], [9, 8]]) await fill(x, 2, z, x, 3, z, 'oak_log');
    await set(6, 2, 8, 'oak_door[facing=north,half=lower]');
    await set(6, 3, 8, 'oak_door[facing=north,half=upper]');
    await fill(4, 4, 4, 9, 4, 8, 'spruce_planks');
    await set(5, 2, 5, 'crafting_table');
    const low = at(4, 1, 4), high = at(9, 4, 8);
    await expectBlock(9, 4, 8, 'spruce_planks');
    assert.match(run(`!captureTemplate("${HOUSE}", ${low.x}, ${low.y}, ${low.z}, ${high.x}, ${high.y}, ${high.z})`), /^Saved template/);

    // a blast at the south east corner: wall, corner post, roof, floor and the ground under it
    await fill(8, 2, 8, 9, 3, 8, 'air');
    await fill(9, 2, 7, 9, 3, 7, 'air');
    await fill(8, 4, 7, 9, 4, 8, 'air');
    await fill(9, 0, 8, 9, 1, 8, 'air');
    await expectBlock(9, 0, 8, 'air');
    // and what it threw into one of the holes
    await set(8, 2, 8, 'gravel');
    // the crater in front, two deep: natural stone takes the place of the platform under it, which counts as built
    await fill(5, -1, 10, 8, -1, 12, 'stone');
    await fill(5, 0, 10, 8, 1, 12, 'air');
    await expectBlock(8, 0, 12, 'air');
}

// runs a command as the model would give it, with the part of the action manager it uses
function commandRunner(bot) {
    const actions = { runAction: async (label, action) => {
        bot.output = '';
        await action();
        return { message: bot.output, interrupted: false, timedout: false };
    } };
    const agent = { name: bot.username, bot, actions };
    return (text) => {
        const parsed = parseLegacyCommand(text);
        assert.ok(!parsed.error, parsed.error);
        return getCommand(parsed.commandName).perform(agent, ...parsed.args);
    };
}

// blocks of one kind anywhere on the site
function standingOf(world, name) {
    const found = [];
    for (let x = -1; x <= 15; x++)
        for (let y = 0; y <= 7; y++)
            for (let z = -1; z <= 15; z++)
                if (world.block(x, y, z)?.name === name) found.push(`${x} ${y} ${z}`);
    return found;
}

const TOWER = 'gametest_tower';
const HUT = 'gametest_hut';
const DESIGN = 'gametest_design';

// a hut of 5 by 4 by 5 on grass of its own: plank walls, a door, a window, a slab roof, a torch and a bed inside.
// Captured as a template, its corner at (4, 1, 4) of the site
async function hut(world, run) {
    const { at, fill, teleport, expectBlock } = world;
    rmSync(path.join(templateDir(world.bot.username), `${HUT}.json`), { force: true });
    await teleport(12, 1, 12);
    await fill(0, 0, 0, 14, 0, 14, 'grass_block');
    await fill(4, 1, 4, 8, 3, 8, 'oak_planks');
    await fill(5, 1, 5, 7, 3, 7, 'air');
    await fill(4, 4, 4, 8, 4, 8, 'oak_slab');
    await set(world, [6, 1, 8], 'oak_door[facing=north,half=lower]');
    await set(world, [6, 2, 8], 'oak_door[facing=north,half=upper]');
    await set(world, [4, 2, 6], 'glass_pane[north=true,south=true]');
    await set(world, [5, 1, 5], 'red_bed[facing=east,part=foot]');
    await set(world, [6, 1, 5], 'red_bed[facing=east,part=head]');
    await set(world, [7, 2, 6], 'wall_torch[facing=west]');
    await expectBlock(8, 4, 8, 'oak_slab');
    const low = at(4, 1, 4), high = at(8, 4, 8);
    assert.match(run(`!captureTemplate("${HUT}", ${low.x}, ${low.y}, ${low.z}, ${high.x}, ${high.y}, ${high.z})`), /^Saved template/);
    return low;
}

export const tests = [
    {
        name: 'scaffold: a cell six above flat ground is placed by placeExact after scaffoldTo, and removeScaffold leaves nothing',
        run: async (world) => {
            const { bot, at } = world;
            const run = commandRunner(bot);
            rmSync(scaffoldFile(bot.username), { force: true });
            await world.fill(9, 0, 8, 9, 6, 8, 'stone');
            await world.expectBlock(9, 6, 8, 'stone');
            await ready(world, { dirt: 16, cobblestone: 1 }, [3, 0, 8]);
            const { x, y, z } = at(8, 6, 8);

            const without = await placeExact(bot, at(8, 6, 8), 'cobblestone');
            assert.equal(without.ok, false, without.sentence);
            const up = await run(`!scaffoldTo(${x}, ${y}, ${z})`);
            console.log(up);
            assert.match(up, /on \d+ dirt placed from /);
            assert.ok(standingOf(world, 'dirt').length > 0);
            assert.match(await run(`!placeExact("cobblestone", ${x}, ${y}, ${z})`), /^Placed cobblestone at /);
            const down = await run('!removeScaffold()');
            console.log(down);
            assert.match(down, /^Took down \d+ scaffold blocks?\.\n?$/);
            assert.deepEqual(standingOf(world, 'dirt'), []);
            assert.deepEqual(readRecord(bot.username), []);
            assert.equal(world.block(8, 6, 8).name, 'cobblestone');
            assert.equal(world.count('dirt'), 16);
        }
    },
    {
        name: 'scaffold: repairBuild sets the high cells of a tall room from pillars and takes them down',
        run: async (world) => {
            const { bot, at } = world;
            const run = commandRunner(bot);
            const remove = () => rmSync(path.join(templateDir(bot.username), `${TOWER}.json`), { force: true });
            remove();
            rmSync(scaffoldFile(bot.username), { force: true });
            try {
                // a room of 5 by 5 with walls seven high and a roof of slabs
                await world.fill(4, 0, 4, 10, 6, 10, 'oak_planks');
                await world.fill(5, 0, 5, 9, 6, 9, 'air');
                await world.fill(4, 7, 4, 10, 7, 10, 'stone_slab');
                await world.expectBlock(10, 7, 10, 'stone_slab');
                const low = at(4, 0, 4), high = at(10, 7, 10);
                assert.match(run(`!captureTemplate("${TOWER}", ${low.x}, ${low.y}, ${low.z}, ${high.x}, ${high.y}, ${high.z})`), /^Saved template/);
                const holes = [[4, 6, 6], [4, 6, 7], [4, 7, 5], [6, 7, 4]];
                for (const hole of holes) await set(world, hole, 'air');
                await ready(world, { oak_planks: 2, stone_slab: 2, dirt: 32 }, [1, 0, 6]);

                const done = await run(`!repairBuild("${TOWER}", 0, ${low.x}, ${low.y}, ${low.z})`);
                console.log(done);
                assert.match(done, /set 4 of 4 cells\.\nStood on .*dirt at .*, and took (it|them) down\.\nNothing needs repair\./);
                for (const hole of holes) assert.notEqual(world.block(...hole).name, 'air', `${hole}`);
                assert.deepEqual(standingOf(world, 'dirt'), []);
                assert.deepEqual(readRecord(bot.username), []);
            } finally {
                remove();
            }
        }
    },
    {
        name: 'from nothing: a hut is captured, cleared away and built again in survival until repairPlan finds nothing missing',
        run: async (world) => {
            const { bot } = world;
            const run = commandRunner(bot);
            rmSync(scaffoldFile(bot.username), { force: true });
            try {
                const low = await hut(world, run);
                const call = `"${HUT}", 0, ${low.x}, ${low.y}, ${low.z}`;
                await world.fill(4, 1, 4, 8, 4, 8, 'air');
                await world.command('/kill @e[type=item]');
                await ready(world, { oak_planks: 48, oak_slab: 26, oak_door: 1, glass_pane: 1, red_bed: 1, torch: 1, dirt: 16 }, [1, 1, 11]);

                const plan = run(`!repairPlan(${call})`);
                console.log(plan);
                assert.match(plan, /^Building gametest_hut, /);
                let done = '';
                for (let i = 0; i < 4 && !done.includes('The build is complete.'); i++) {
                    done = await run(`!repairBuild(${call})`);
                    console.log(done);
                }
                assert.match(done, /The build is complete\./);
                assert.match(run(`!repairPlan(${call})`), /^This is gametest_hut, .* 0 are missing\.\nNothing needs repair\.$/);
                // nothing of a pillar is left: no dirt above the ground
                assert.deepEqual(standingOf(world, 'dirt').filter(cell => cell.split(' ')[1] !== '0'), []);
                assert.deepEqual(readRecord(bot.username), []);
            } finally {
                rmSync(path.join(templateDir(bot.username), `${HUT}.json`), { force: true });
            }
        }
    },
    {
        name: 'design: a hut made with the template commands is built from nothing on a found site',
        run: async (world) => {
            const { bot, at } = world;
            const run = commandRunner(bot);
            const remove = () => rmSync(path.join(templateDir(bot.username), `${DESIGN}.json`), { force: true });
            remove();
            rmSync(scaffoldFile(bot.username), { force: true });
            try {
                const name = `"${DESIGN}"`;
                const walls = '"PPPPP/P...P/P...P/P...P/PPPPP"';
                const doorway = '"~~~~~/~~~~~/~~~~~/~~~~~/~~D~~"';
                run(`!newTemplate(${name}, 5, 4, 5)`);
                run(`!templateSet(${name}, 0, 0, 0, 4, 0, 4, "oak_planks")`);
                run(`!templateLayer(${name}, 1, ${walls}, "P=oak_planks", 2)`);
                const half = run(`!templateLayer(${name}, 1, ${doorway}, "D=oak_door[facing=north,half=lower]")`);
                console.log(half);
                assert.match(half, /1 problem:\n- \(2, 1, 4\): the upper half of this oak_door is missing above it\./);
                const whole = run(`!templateLayer(${name}, 2, ${doorway}, "D=oak_door[facing=north,half=upper]")`);
                assert.match(whole, /\nNo problems found\.$/);
                run(`!templateSet(${name}, 0, 2, 2, 0, 2, 2, "glass")`);
                run(`!templateSet(${name}, 0, 3, 0, 4, 3, 4, "oak_slab")`);
                const checked = run(`!checkTemplate(${name})`);
                console.log(checked);
                assert.match(checked, /5 x 4 x 5 \(x by y by z\), 82 blocks\.\nNo problems found\.$/);

                await world.fill(0, 0, 0, 14, 0, 14, 'grass_block');
                await world.teleport(7, 1, 7);
                const sites = run(`!findSite(${name}, 0, 10)`);
                console.log(sites);
                const site = sites.match(/turns 0 \([^)]*\), x (-?\d+), y (-?\d+), z (-?\d+)/);
                assert.ok(site, sites);
                const [x, y, z] = site.slice(1).map(Number);
                // the door is a layer up, so the floor goes into the ground
                assert.equal(y, at(0, 0, 0).y);

                const call = `${name}, 0, ${x}, ${y}, ${z}`;
                await world.command('/kill @e[type=item]');
                await ready(world, { oak_planks: 64, oak_slab: 32, oak_door: 1, glass: 1, dirt: 16 }, [1, 1, 13]);
                assert.match(run(`!repairPlan(${call})`), /^Building gametest_design, /);
                let done = '';
                for (let i = 0; i < 4 && !done.includes('The build is complete.'); i++) {
                    done = await run(`!repairBuild(${call})`);
                    console.log(done);
                }
                assert.match(done, /The build is complete\./);

                const design = loadTemplate(bot.username, DESIGN);
                const zero = at(0, 0, 0);
                const standing = (dx, dy, dz) => world.block(x - zero.x + dx, y - zero.y + dy, z - zero.z + dz);
                const differs = [];
                for (let dy = 0; dy < 4; dy++)
                    for (let dz = 0; dz < 5; dz++)
                        for (let dx = 0; dx < 5; dx++) {
                            const wanted = blockAt(design, dx, dy, dz).name;
                            const found = standing(dx, dy, dz).name;
                            if (found !== wanted) differs.push(`${dx} ${dy} ${dz}: ${found}, not ${wanted}`);
                        }
                assert.deepEqual(differs, []);
                for (const [dy, half_of_door] of [[1, 'lower'], [2, 'upper']]) {
                    const { facing, half: found } = standing(2, dy, 4).getProperties();
                    assert.deepEqual([facing, found], ['north', half_of_door]);
                }
                assert.deepEqual(readRecord(bot.username), []);
            } finally {
                remove();
            }
        }
    },
    {
        name: 'findSite: the places offered on the platform leave a wall that stands there alone',
        run: async (world) => {
            const { bot, at } = world;
            const run = commandRunner(bot);
            try {
                await hut(world, run);
                await world.fill(4, 1, 4, 8, 4, 8, 'air');
                await world.fill(9, 1, 7, 9, 3, 7, 'cobblestone');
                await world.expectBlock(9, 3, 7, 'cobblestone');
                await world.teleport(7, 1, 7);
                const answer = run(`!findSite("${HUT}", 0, 10)`);
                console.log(answer);
                const sites = [...answer.matchAll(/turns 0 \([^)]*\), x (-?\d+), y (-?\d+), z (-?\d+)/g)]
                    .map(found => found.slice(1).map(Number));
                assert.ok(sites.length > 0, answer);
                const wall = at(9, 1, 7);
                for (const [x, y, z] of sites) {
                    assert.equal(y, wall.y);
                    // the footprint and the ring the plan fills, on the grass and clear of the wall
                    assert.ok(wall.x < x - 1 || wall.x > x + 5 || wall.z < z - 1 || wall.z > z + 5, `${x} ${y} ${z}`);
                    assert.ok(x - 1 >= at(0, 0, 0).x && x + 5 <= at(14, 0, 0).x && z - 1 >= at(0, 0, 0).z && z + 5 <= at(0, 0, 14).z);
                }
            } finally {
                rmSync(path.join(templateDir(bot.username), `${HUT}.json`), { force: true });
            }
        }
    },
    {
        name: 'repair: a damaged house is identified from a wall block, planned, and repaired as far as the materials go',
        run: async (world) => {
            const { bot, at } = world;
            // the part of the action manager a command uses
            const actions = { runAction: async (label, action) => {
                bot.output = '';
                await action();
                return { message: bot.output, interrupted: false, timedout: false };
            } };
            const agent = { name: bot.username, bot, actions };
            const run = (text) => {
                const parsed = parseLegacyCommand(text);
                assert.ok(!parsed.error, parsed.error);
                return getCommand(parsed.commandName).perform(agent, ...parsed.args);
            };
            const remove = () => rmSync(path.join(templateDir(agent.name), `${HOUSE}.json`), { force: true });
            remove();
            try {
                await damagedHouse(world, run);
                const wall = at(4, 2, 6), low = at(4, 1, 4);
                const found = run(`!identifyBuild(${wall.x}, ${wall.y}, ${wall.z})`);
                console.log(found);
                assert.match(found, new RegExp(`^This is ${HOUSE} as it is stored`));
                const args = `name "${HOUSE}", turns 0, x ${low.x}, y ${low.y}, z ${low.z}`;
                assert.ok(found.includes(args), `${found} should say ${args}`);

                const call = `"${HOUSE}", 0, ${low.x}, ${low.y}, ${low.z}`;
                const plan = run(`!repairPlan(${call})`);
                console.log(plan);
                assert.match(plan, /First the ground, missing in 1 columns/);
                assert.match(plan, /To put back: .*oak planks/);
                assert.match(plan, /To put back: .*oak log/);
                assert.match(plan, /To put back: .*spruce planks/);
                assert.match(plan, /To put back: .*cobblestone/);
                assert.match(plan, /hollowed on the south side: 12 columns, up to 2 deep, 24 blocks to level \(24 dirt\)\./);
                assert.match(plan, /repairBuild around 4\.\n/);

                await world.gamemode('survival');
                assert.match(run(`!repairPlan(${call}, "ground")`), /\n-?\d+ -?\d+ -?\d+ dirt$/);

                // everything but the spruce planks of the roof
                await world.gamemode('survival');
                for (const [item, count] of Object.entries({ dirt: 4, cobblestone: 4, oak_planks: 8, oak_log: 4 }))
                    await world.give(item, count);
                await world.teleport(11, 2, 10);
                const first = await run(`!repairBuild(${call})`);
                console.log(first);
                assert.match(first, /set 8 of 12 cells\./);
                assert.match(first, /Still lacking: 4 spruce_planks\./);
                assert.equal(world.block(8, 2, 8).name, 'oak_planks');
                assert.equal(world.block(9, 0, 8).name, 'dirt');

                await world.give('spruce_planks', 4);
                const second = await run(`!repairBuild(${call})`);
                console.log(second);
                assert.match(second, /set 4 of 4 cells\.\nNothing needs repair\./);
                // the house is whole and the crater is asked about, not filled
                assert.match(run(`!repairPlan(${call})`), /Nothing needs repair\.\nBeside it the ground is hollowed/);
                assert.equal(world.block(6, 1, 11).name, 'air');

                // the owner says yes
                await world.give('dirt', 32);
                const third = await run(`!repairBuild(${call}, 40, false, 4)`);
                console.log(third);
                assert.match(third, /set 24 of 24 cells\.\nNothing needs repair\./);
                const after = run(`!repairPlan(${call})`);
                assert.match(after, /Nothing needs repair\.$/);
                for (let x = 5; x <= 8; x++)
                    for (let z = 10; z <= 12; z++)
                        // grass may have spread onto it already
                        for (const y of [0, 1]) assert.match(world.block(x, y, z).name, /^(dirt|grass_block)$/, `${x} ${y} ${z}`);
            } finally {
                remove();
            }
        }
    },

    exact('stairs in 4 facings and 2 halves, on a floor and under a ceiling', async (world) => {
        await ready(world, { oak_stairs: 24 });
        await each(world, FACINGS.map(f => `oak_stairs[facing=${f},half=bottom]`));
        await set(world, [6, 3, 6], 'stone');
        await each(world, FACINGS.map(f => `oak_stairs[facing=${f},half=top]`), { cell: [6, 2, 6] });
    }),

    // no floor and no ceiling: the first way is not there, and the height of the click on the wall gives the half
    exact('stairs, slabs and trapdoors against the side of a wall', async (world) => {
        await ready(world, { oak_stairs: 24, stone_slab: 16, oak_trapdoor: 16 });
        const cell = [6, 1, 6];
        for (const wall of [[7, 1, 6], [6, 1, 7]]) {
            await set(world, wall, 'stone');
            await each(world, [
                ...FACINGS.flatMap(f => [`oak_stairs[facing=${f},half=top]`, `oak_stairs[facing=${f},half=bottom]`]),
                'stone_slab[type=top]', 'stone_slab[type=bottom]',
                `oak_trapdoor[facing=${wall[0] === 7 ? 'west' : 'north'},half=top]`,
                `oak_trapdoor[facing=${wall[0] === 7 ? 'west' : 'north'},half=bottom]`,
            ], { cell });
            await set(world, wall, 'air');
        }
    }),

    exact('slabs, bottom, top and double', async (world) => {
        await ready(world, { stone_slab: 24 });
        await each(world, ['stone_slab[type=bottom]', 'stone_slab[type=double]']);
        assert.equal(world.count('stone_slab'), 21);
        await set(world, [7, 0, 6], 'stone');
        await each(world, ['stone_slab[type=top]']);
        for (const half of ['bottom', 'top']) {
            await set(world, SPOT, `stone_slab[type=${half}]`);
            await each(world, ['stone_slab[type=double]']);
        }
        // on a slab of its own kind, the click must not grow the one below
        await set(world, SPOT, 'stone_slab[type=bottom]');
        await set(world, [7, 1, 6], 'stone');
        assert.equal(await wrong(world, 'stone_slab[type=bottom]', [6, 1, 6]), null);
        assert.equal(world.block(...SPOT).getProperties().type, 'bottom');
    }),

    exact('trapdoors on a floor and under a ceiling', async (world) => {
        await ready(world, { oak_trapdoor: 16 });
        await each(world, FACINGS.map(f => `oak_trapdoor[facing=${f},half=bottom]`));
        await set(world, [6, 3, 6], 'stone');
        await each(world, FACINGS.map(f => `oak_trapdoor[facing=${f},half=top]`), { cell: [6, 2, 6] });
    }),

    exact('pillars in 3 axes', async (world) => {
        await ready(world, { oak_log: 16, hay_block: 16, basalt: 16, iron_chain: 16 });
        for (const cell of AROUND) await set(world, cell, 'stone');
        await each(world, ['oak_log', 'hay_block', 'basalt', 'iron_chain'].flatMap(n => ['x', 'y', 'z'].map(axis => `${n}[axis=${axis}]`)));
    }),

    exact('doors in 4 facings with each hinge', async (world) => {
        await ready(world, { oak_door: 16 });
        const upper = (entry) => {
            const found = world.block(6, 1, 6);
            const { hinge, facing } = parseEntry(entry).properties;
            const p = found.getProperties();
            return found.name === 'oak_door' && p.half === 'upper' && p.hinge === hinge && p.facing === facing
                ? null : `${entry}: the upper half is ${found.name} ${JSON.stringify(p)}`;
        };
        await each(world, FACINGS.flatMap(f => ['left', 'right'].map(h => `oak_door[facing=${f},half=lower,hinge=${h}]`)),
            { clear: [SPOT, [6, 1, 6]], check: upper });
    }),

    exact('a door hinge that the neighbours decide', async (world) => {
        await ready(world, { oak_door: 4 });
        // facing north, the east is on the right
        assert.equal(await wrong(world, 'oak_door[facing=north,hinge=left]'), null);
        assert.equal(await wrong(world, 'oak_door[facing=north,hinge=right]', [7, 0, 6]), null);
        await world.fill(6, 0, 6, 7, 1, 6, 'air');
        await set(world, [5, 0, 6], 'stone');
        const refused = await placeExact(world.bot, world.at(...SPOT), 'oak_door[facing=north,hinge=right]');
        assert.equal(refused.ok, false);
        assert.match(refused.sentence, /the hinge would come out left/);
        assert.equal(world.block(...SPOT).name, 'air');
        // and the prediction is the game's
        assert.equal(await wrong(world, 'oak_door[facing=north,hinge=left]'), null);
    }),

    exact('beds in 4 facings', async (world) => {
        await ready(world, { red_bed: 1 });
        const failed = [];
        for (const facing of FACINGS) {
            await world.command('/give @s red_bed 1');
            const problem = await wrong(world, `red_bed[facing=${facing},part=foot]`);
            if (problem) failed.push(problem);
            else {
                const [dx, dz] = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[facing];
                assert.equal(world.block(6 + dx, 0, 6 + dz).getProperties().part, 'head', facing);
            }
            await world.fill(5, 0, 5, 7, 0, 7, 'air');
            await sleep(300);
        }
        assert.deepEqual(failed, []);
    }),

    exact('torches, ladders and lanterns', async (world) => {
        await ready(world, { torch: 16, soul_torch: 4, ladder: 8, lantern: 8 });
        await each(world, ['torch', 'soul_torch']);
        for (const cell of AROUND) await set(world, cell, 'stone');
        await each(world, [...facings('wall_torch'), 'soul_wall_torch[facing=east]', ...facings('ladder'), 'lantern[hanging=false]']);
        await set(world, [6, 2, 6], 'stone');
        await each(world, ['lantern[hanging=true]'], { cell: [6, 1, 6] });
    }),

    exact('furnaces, chests and workplaces in 4 facings', async (world) => {
        const names = ['furnace', 'chest', 'blast_furnace', 'ender_chest', 'lectern', 'stonecutter', 'loom', 'white_glazed_terracotta',
            'carved_pumpkin', 'anvil'];
        await ready(world, { iron_pickaxe: 1, ...Object.fromEntries(names.map(name => [name, 4])) });
        await each(world, names.flatMap(name => facings(name)));
    }),

    exact('campfires, gates, repeaters and hoppers', async (world) => {
        await ready(world, { iron_pickaxe: 1, campfire: 8, oak_fence_gate: 8, repeater: 8, hopper: 8 });
        await each(world, [...facings('campfire'), ...facings('oak_fence_gate'), ...facings('repeater')]);
        for (const cell of AROUND) await set(world, cell, 'stone');
        await each(world, facings('hopper', [...FACINGS, 'down']));
    }),

    exact('barrels, dispensers, pistons and observers in 6 directions', async (world) => {
        const names = ['barrel', 'dispenser', 'dropper', 'piston', 'sticky_piston', 'observer'];
        await ready(world, { iron_pickaxe: 1, ...Object.fromEntries(names.map(name => [name, 8])) });
        // something below to click, so that only the look decides
        await set(world, [6, 0, 6], 'stone');
        await each(world, names.flatMap(name => facings(name, ALL_WAYS)), { cell: [6, 1, 6] });
    }),

    exact('end rods, lightning rods and shulker boxes out of each face', async (world) => {
        await ready(world, { end_rod: 8, lightning_rod: 8, shulker_box: 6 });
        const cell = [6, 1, 6];
        for (const side of [[5, 1, 6], [7, 1, 6], [6, 1, 5], [6, 1, 7], [6, 0, 6], [6, 2, 6]]) await set(world, side, 'stone');
        await each(world, ['end_rod', 'lightning_rod', 'shulker_box'].flatMap(name => facings(name, ALL_WAYS)), { cell });
    }),

    exact('levers and buttons on floor, wall and ceiling', async (world) => {
        await ready(world, { iron_pickaxe: 1, lever: 16, stone_button: 16, grindstone: 16 });
        const states = (name, face) => FACINGS.map(facing => `${name}[face=${face},facing=${facing}]`);
        const names = ['lever', 'stone_button', 'grindstone'];
        await each(world, names.flatMap(name => states(name, 'floor')));
        for (const cell of [[5, 1, 6], [7, 1, 6], [6, 1, 5], [6, 1, 7]]) await set(world, cell, 'stone');
        await each(world, names.flatMap(name => states(name, 'wall')), { cell: [6, 1, 6] });
        await set(world, [6, 2, 6], 'stone');
        await each(world, names.flatMap(name => states(name, 'ceiling')), { cell: [6, 1, 6] });
    }),

    exact('fences, panes and walls connect, carpets, plates and tall flowers sit', async (world) => {
        await ready(world, { oak_fence: 2, glass_pane: 2, cobblestone_wall: 2, glass: 1, white_carpet: 1, stone_pressure_plate: 1, sunflower: 1 });
        await set(world, [7, 0, 6], 'stone');
        await each(world, ['oak_fence', 'glass_pane', 'cobblestone_wall'], {
            check: (name) => {
                const east = String(world.block(...SPOT).getProperties().east);
                return ['true', 'low', 'tall'].includes(east) ? null : `${name}: not connected, east is ${east}`;
            },
        });
        await each(world, ['glass', 'white_carpet', 'stone_pressure_plate']);
        await set(world, [6, -1, 6], 'dirt');
        await each(world, ['sunflower[half=lower]'], { clear: [SPOT, [6, 1, 6]] });
    }),

    exact('a wrong result is broken, picked up and placed again', async (world) => {
        await ready(world, { oak_stairs: 2 });
        const result = await backwards(world, 'oak_stairs[facing=east,half=bottom]');
        assert.ok(result.ok, result.sentence);
        assert.ok(result.tries >= 2, result.sentence);
        assert.equal(world.block(...SPOT).getProperties().facing, 'east');
        await waitFor(() => world.count('oak_stairs') === 1, 3000, 'one stair to be used and no more');
    }),

    // a campfire drops charcoal, so the wrong one does not come back and the next takes another
    exact('a wrong result that drops something else is paid for and said', async (world) => {
        await ready(world, { campfire: 3 });
        const result = await backwards(world, 'campfire[facing=east]');
        assert.ok(result.ok, result.sentence);
        assert.match(result.sentence, /A wrong try cost \d campfire/);
        assert.equal(world.block(...SPOT).getProperties().facing, 'east');
    }),

    exact('a wrong stone block comes back with a pickaxe, and is left and said without one', async (world) => {
        await ready(world, { furnace: 2 });
        const left = await backwards(world, 'furnace[facing=east]');
        assert.equal(left.ok, false);
        assert.match(left.sentence, /came out as furnace\[facing=west\], and I have no tool that gets furnace back/);
        assert.equal(left.placed, 'furnace[facing=west]');
        await world.fill(...SPOT, ...SPOT, 'air');
        await world.give('iron_pickaxe');
        const redone = await backwards(world, 'furnace[facing=east]');
        assert.ok(redone.ok, redone.sentence);
        await waitFor(() => world.count('furnace') === 0, 3000, 'the wrong furnace to be used again');
    }),

    exact('what is there already is left, what is in the way only goes when asked', async (world) => {
        const { bot, at, block } = world;
        await ready(world, { oak_stairs: 2 });
        await set(world, SPOT, 'dirt');
        const kept = await placeExact(bot, at(...SPOT), 'oak_stairs[facing=east,half=bottom]');
        assert.equal(kept.ok, false);
        assert.match(kept.sentence, /dirt is there; say replace/);
        assert.equal(block(...SPOT).name, 'dirt');
        const replaced = await placeExact(bot, at(...SPOT), 'oak_stairs[facing=east,half=bottom]', { replace: true });
        assert.ok(replaced.ok, replaced.sentence);
        assert.match(replaced.sentence, /^Placed oak_stairs\[facing=east,half=bottom\] at \(-?\d+, \d+, -?\d+\)\.$/);
        const again = await placeExact(bot, at(...SPOT), 'oak_stairs[facing=east,half=bottom]');
        assert.ok(again.ok);
        assert.equal(again.tries, 0);
        assert.match(again.sentence, /is already there/);
    }),

    exact('nothing to click, no item and a block a click would open', async (world) => {
        const { bot, at, block } = world;
        await ready(world, { oak_planks: 1 });
        const air = await placeExact(bot, at(6, 3, 6), 'oak_planks');
        assert.equal(air.ok, false);
        assert.match(air.sentence, /nothing to place it against; it needs a block below/);
        const none = await placeExact(bot, at(...SPOT), 'oak_door[facing=north]');
        assert.match(none.sentence, /I have no oak_door/);
        await set(world, SPOT, 'chest');
        assert.equal(await wrong(world, 'oak_planks', [6, 1, 6]), null);
        assert.equal(bot.currentWindow, null);
        assert.equal(block(...SPOT).name, 'chest');
    }),

    exact('it walks to within reach, and out of the cell it is to fill', async (world) => {
        await ready(world, { oak_stairs: 2 }, [1, 0, 1]);
        assert.equal(await wrong(world, 'oak_stairs[facing=west,half=bottom]', [12, 0, 12]), null);
        await world.teleport(...SPOT);
        assert.equal(await wrong(world, 'oak_stairs[facing=south,half=bottom]'), null);
    }),

    exact('a protected zone is refused with the guard\'s sentence', async (world) => {
        const { bot, at, block } = world;
        let zones = [];
        installGuard(bot, () => zones);
        await ready(world, { oak_stairs: 2 });
        await set(world, [6, 0, 8], 'dirt');
        const corner = (p) => [p.x, p.y, p.z];
        zones = [{ name: 'home', kind: 'protected', dimension: bot.game.dimension, box: [corner(at(5, 0, 5)), corner(at(8, 3, 9))] }];
        try {
            for (const [cell, options] of [[SPOT, {}], [[6, 0, 8], { replace: true }]]) {
                const refused = await placeExact(bot, at(...cell), 'oak_stairs[facing=east,half=bottom]', options);
                assert.equal(refused.ok, false);
                assert.match(refused.sentence, /Refused: .* is inside the protected zone "home"/);
            }
            assert.equal(block(...SPOT).name, 'air');
            assert.equal(block(6, 0, 8).name, 'dirt');
        } finally {
            zones = [];
        }
    }),

    exact('in cheat mode the state is set and read back', async (world) => {
        const { bot, block } = world;
        bot.modes.setOn('cheat', true);
        try {
            assert.equal(await wrong(world, 'oak_door[facing=east,half=lower,hinge=right]', SPOT, { tries: 0 }), null);
            assert.equal(block(6, 1, 6).getProperties().half, 'upper');
            assert.equal(await wrong(world, 'red_bed[facing=east,part=foot]', [6, 0, 9], { tries: 0 }), null);
            assert.equal(block(7, 0, 9).getProperties().part, 'head');
        } finally {
            bot.modes.setOn('cheat', false);
        }
    }),
];
