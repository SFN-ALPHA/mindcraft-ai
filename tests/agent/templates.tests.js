// Tests of structure templates in a real world. The commands run as typed by a player, on the test bot.

import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { getCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { templateDir } from '../../src/jarvis/templates/library.js';

const NAME = 'gametest_hut';

// removes what the test saves, including what deleting moved to the trash
function removeFiles(botName) {
    const dir = templateDir(botName);
    rmSync(path.join(dir, `${NAME}.json`), { force: true });
    const trash = path.join(dir, '.trash');
    let trashed = [];
    try {
        trashed = readdirSync(trash);
    } catch {
        return;
    }
    for (const file of trashed.filter(file => file.startsWith(`${NAME}-`))) rmSync(path.join(trash, file));
}

export const tests = [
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
