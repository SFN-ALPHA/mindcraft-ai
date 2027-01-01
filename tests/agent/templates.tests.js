// Tests of structure templates in a real world. The commands run as typed by a player, on the test bot.

import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { getCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { loadTemplate, templateDir } from '../../src/fork/templates/library.js';
import { analyseBox, analyseSeed } from '../../src/fork/templates/analyse.js';
import { blockReader } from '../../src/fork/commands/templates.js';
import { initBot } from '../../src/utils/mcdata.js';
import { sleep, waitFor } from './site.js';

const NAME = 'gametest_hut';
const STUDIED = 'gametest_studied';

// removes what the test saves, including what deleting moved to the trash
function removeFiles(botName, name = NAME) {
    const dir = templateDir(botName);
    rmSync(path.join(dir, `${name}.json`), { force: true });
    const trash = path.join(dir, '.trash');
    let trashed = [];
    try {
        trashed = readdirSync(trash);
    } catch {
        return;
    }
    for (const file of trashed.filter(file => file.startsWith(`${name}-`))) rmSync(path.join(trash, file));
}

// runs a command as typed, on the test bot
const runner = (agent) => (text) => {
    const parsed = parseLegacyCommand(text);
    assert.ok(!parsed.error, parsed.error);
    return getCommand(parsed.commandName).perform(agent, ...parsed.args);
};

async function joinAs(name) {
    const bot = initBot(name);
    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`${name} could not join within 30 seconds`)), 30000);
        bot.once('spawn', () => { clearTimeout(timeout); resolve(); });
        bot.once('kicked', (reason) => reject(new Error(`Kicked while joining: ${JSON.stringify(reason)}`)));
        bot.once('error', reject);
    });
    await sleep(1000);
    return bot;
}

export const tests = [
    {
        name: 'study: a house with a tree beside it is studied from one block and saved without the tree',
        run: async ({ bot, at, command, fill, teleport, expectBlock }) => {
            const agent = { name: bot.username, bot };
            const run = runner(agent);
            const set = async (x, y, z, block) => {
                const pos = at(x, y, z);
                await command(`/setblock ${pos.x} ${pos.y} ${pos.z} ${block}`);
                await expectBlock(x, y, z, block.split('[')[0]);
            };

            await teleport(7, 2, 13);
            removeFiles(agent.name, STUDIED);
            try {
                // soil of its own: the platform's smooth stone counts as built and would join the house
                await fill(0, 0, 0, 14, 0, 14, 'dirt');
                await fill(0, 1, 0, 14, 1, 14, 'grass_block');
                await teleport(7, 2, 13);
                await fill(3, 1, 3, 8, 1, 7, 'oak_planks');
                await fill(3, 2, 3, 8, 4, 7, 'oak_planks');
                await fill(4, 2, 4, 7, 4, 6, 'air');
                await fill(3, 5, 3, 8, 5, 7, 'oak_planks');
                await set(5, 2, 7, 'oak_door[facing=north,half=lower]');
                await set(5, 3, 7, 'oak_door[facing=north,half=upper]');
                await set(4, 2, 4, 'chest');
                await fill(10, 4, 4, 12, 5, 6, 'oak_leaves[persistent=false]');
                await fill(11, 2, 5, 11, 5, 5, 'oak_log');
                await set(11, 6, 5, 'oak_leaves[persistent=false]');

                const seed = at(3, 3, 3);
                const studied = run(`!studyBuild(${seed.x}, ${seed.y}, ${seed.z})`);
                console.log(studied);
                assert.match(studied, /the build is 6 by 5 and 5 high/);
                assert.match(studied, /Front: south/);
                assert.match(studied, /tree: There is an oak tree/);

                const back = run('!studyAnswer("tree=no")');
                console.log(back);
                assert.match(back, /Shall I save it like this\?/);
                assert.match(run(`!studySave("${STUDIED}")`), /^Saved template/);
                const saved = loadTemplate(agent.name, STUDIED);
                assert.ok(saved.palette.some(entry => entry.startsWith('oak_door')), saved.palette.join(' '));
                assert.ok(!saved.palette.some(entry => /_log|leaves/.test(entry)), saved.palette.join(' '));
                assert.equal(saved.learned.front, 'south');

                // how long a large build takes, which holds the bot still meanwhile: a hollow 30 x 20 x 30 of planks
                const low = at(-7, 12, -7);
                const high = low.offset(29, 19, 29);
                const xyz = (pos) => `${pos.x} ${pos.y} ${pos.z}`;
                try {
                    await command(`/fill ${xyz(low)} ${xyz(high)} oak_planks hollow`);
                    await waitFor(() => bot.blockAt(high)?.name === 'oak_planks', 10000, 'the large box');
                    for (const [what, analyse] of [
                        ['box', () => analyseBox(blockReader(bot), low, high)],
                        ['seed', () => analyseSeed(blockReader(bot), low)],
                    ]) {
                        const started = Date.now();
                        const analysis = analyse();
                        console.log(`        analysing a 30x20x30 build by ${what} took ${Date.now() - started} ms` +
                            (analysis.ok ? `, ${analysis.cells.size} blocks` : `: ${analysis.error}`));
                    }
                } finally {
                    await command(`/fill ${xyz(low)} ${xyz(high)} air`);
                }
            } finally {
                removeFiles(agent.name, STUDIED);
            }
        }
    },
    {
        name: 'study: pointedAt names the block another player is looking at',
        run: async ({ bot, at, command, fill, teleport, expectBlock }) => {
            const run = runner({ name: bot.username, bot });
            await teleport(2, 0, 2);
            await fill(7, 0, 10, 7, 2, 10, 'oak_planks');
            await expectBlock(7, 2, 10, 'oak_planks');
            const alex = await joinAs('Alex');
            try {
                const stand = at(7, 0, 5);
                await command(`/tp Alex ${stand.x + 0.5} ${stand.y} ${stand.z + 0.5}`);
                await waitFor(() => alex.entity.position.distanceTo(stand.offset(0.5, 0, 0.5)) < 1, 10000, 'Alex to arrive');
                await sleep(500);
                const target = at(7, 1, 10);
                await alex.lookAt(target.offset(0.5, 0.5, 0.5), true);
                const expected = `Alex is looking at oak_planks at ${target.x}, ${target.y}, ${target.z}`;
                let said;
                await waitFor(() => (said = run('!pointedAt("Alex")')).startsWith(expected), 5000, expected)
                    .catch((err) => { throw new Error(`${err.message}, got ${said}`); });
                console.log(said);
            } finally {
                alex.quit();
                await sleep(500);
            }
        }
    },
    {
        name: 'templates capture a build, describe it, compare it and delete it',
        run: async ({ bot, at, command, fill, teleport, expectBlock }) => {
            const agent = { name: bot.username, bot };
            const run = (text) => {
                const parsed = parseLegacyCommand(text);
                assert.ok(!parsed.error, parsed.error);
                return getCommand(parsed.commandName).perform(agent, ...parsed.args);
            };
            const set = async (x, y, z, block) => {
                const pos = at(x, y, z);
                await command(`/setblock ${pos.x} ${pos.y} ${pos.z} ${block}`);
                await expectBlock(x, y, z, block.split('[')[0]);
            };
            const xyz = (pos) => `${pos.x}, ${pos.y}, ${pos.z}`;

            await teleport(10, 0, 10);
            removeFiles(agent.name);
            try {
                // a wall two high, with two stairs, a slab and a torch in front of it
                await fill(2, 0, 2, 4, 1, 2, 'oak_planks');
                await expectBlock(4, 1, 2, 'oak_planks');
                await set(2, 0, 3, 'oak_stairs[facing=north]');
                await set(3, 0, 3, 'oak_stairs[facing=east]');
                await set(4, 0, 3, 'oak_slab[type=bottom]');
                await set(3, 1, 3, 'wall_torch[facing=south]');

                const captured = run(`!captureTemplate("${NAME}", ${xyz(at(1, 0, 1))}, ${xyz(at(6, 3, 5))})`);
                assert.match(captured, /3 x 2 x 2 \(x by y by z\), 10 blocks/);
                assert.match(captured, /6 oak_planks, 2 oak_stairs/);
                assert.match(captured, /1 torch/);

                const description = run(`!describeTemplate("${NAME}")`);
                assert.match(description, /=oak_stairs\[facing=north,half=bottom\]/);
                assert.match(description, /=oak_stairs\[facing=east,half=bottom\]/);
                assert.match(description, /=wall_torch\[facing=south\]/);
                assert.match(description, /layer 1:/);

                assert.match(run(`!compareTemplate("${NAME}")`), /matches the template at all 12 positions/);

                await set(4, 0, 3, 'stone');
                await set(3, 1, 3, 'air');
                const compared = run(`!compareTemplate("${NAME}")`);
                assert.match(compared, /Found 2 differences/);
                assert.match(compared, /missing: 1 wall_torch/);
                assert.match(compared, /wrong: 1 oak_slab/);
                assert.match(compared, /expected oak_slab, found stone/);

                assert.match(run(`!deleteTemplate("${NAME}")`), /Deleted/);
                assert.doesNotMatch(run('!listTemplates'), new RegExp(NAME));
            } finally {
                removeFiles(agent.name);
            }
        }
    },
];
