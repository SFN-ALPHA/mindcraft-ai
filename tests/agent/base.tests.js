// Tests of the base book in a real world. The commands run as typed by a player, on the test bot.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActionManager } from '../../src/agent/action_manager.js';
import { executeCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { BaseBook } from '../../src/jarvis/base/book.js';

export const tests = [
    {
        name: 'base book keeps a place and a rule, walks to the place and protects an area',
        run: async ({ bot, at, teleport }) => {
            // a folder of its own, so that nothing of the bot's is read or left behind
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-base-'));
            const open = () => BaseBook.open({ name: bot.username }, { settings: { world: 'gametest' }, dir });
            // as much of the agent as an action needs
            const agent = {
                name: bot.username, bot, base: open(),
                requestInterrupt: () => { bot.interrupt_code = true; bot.pathfinder.stop(); },
                clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; },
            };
            agent.actions = new ActionManager(agent);
            const unPauseAll = bot.modes.unPauseAll;
            bot.modes.unPauseAll = () => {};
            const run = (text) => {
                const parsed = parseLegacyCommand(text);
                assert.ok(!parsed.error, parsed.error);
                return executeCommand(agent, parsed);
            };
            const xyz = ({ x, y, z }) => `(${x}, ${y}, ${z})`;
            try {
                await teleport(11, 0, 11);
                const home = at(11, 0, 11);
                assert.equal(await run('!rememberPlace("home")'), `Saved the place "home" at ${xyz(home)} in overworld.`);
                assert.equal(await run('!addRule("Leave the test oak alone.")'), 'Added rule 1: "Leave the test oak alone."');

                agent.base = open();
                assert.deepEqual(agent.base.places(), { home: { dimension: 'overworld', x: home.x, y: home.y, z: home.z } });
                assert.deepEqual(agent.base.rules(), ['Leave the test oak alone.']);

                await teleport(2, 0, 2);
                const walked = await run('!goToPlace("home")');
                assert.match(walked, /Going to "home"/);
                assert.ok(bot.entity.position.distanceTo(home.offset(0.5, 0, 0.5)) <= 2.5,
                    `ended at ${bot.entity.position}: ${walked}`);

                const oak = at(5, 0, 5);
                await run(`!protectArea("test oak", "${oak.x}, ${oak.y}, ${oak.z}", 3)`);
                assert.deepEqual(open().zones(), [{
                    name: 'test oak', kind: 'protected', dimension: 'overworld',
                    box: [[oak.x - 3, oak.y - 3, oak.z - 3], [oak.x + 3, oak.y + 3, oak.z + 3]],
                }]);
            } finally {
                bot.modes.unPauseAll = unPauseAll;
                rmSync(dir, { recursive: true, force: true });
            }
        }
    },
];
