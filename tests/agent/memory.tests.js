// Tests of long-term memory in a real world. The commands run as typed by a player, on the test bot.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { AgentMemory } from '../../src/agent/memory/service.js';

export const tests = [
    {
        name: 'memory saves a place, recalls it with where it was saved, and forgets it',
        run: async ({ bot, at, teleport }) => {
            // a folder of its own, so that nothing of the bot's is read or left behind
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-memory-'));
            const agent = { name: bot.username, bot, current_speaker: 'tester' };
            const run = (text) => {
                const parsed = parseLegacyCommand(text);
                assert.ok(!parsed.error, parsed.error);
                return executeCommand(agent, parsed);
            };
            try {
                agent.memory = await AgentMemory.start(agent,
                    { settings: { world: 'gametest', only_chat_with: ['tester'] }, profile: {}, embedder: null, dir });
                assert.ok(agent.memory.enabled, agent.memory.reason);
                await teleport(10, 0, 10);
                const spot = at(10, 0, 10);

                assert.equal(await run('!remember("the test chest is by the birch tree", "place")'), 'Remembered as #1.');
                const found = await run('!recall("where is the chest")');
                assert.match(found, /the test chest is by the birch tree/);
                assert.match(found, /in overworld/);
                const [{ position, source, world }] = (await agent.memory.search({ query: 'chest' })).memories;
                assert.ok(Math.abs(position.x - spot.x) < 2 && Math.abs(position.z - spot.z) < 2, JSON.stringify(position));
                assert.deepEqual([source, world], ['owner', 'gametest']);

                // back where it was saved, it is in the prompt without being asked for
                assert.match(await agent.memory.recallFor([]), /place, just now, \d blocks? away: the test chest/);

                assert.equal(await run('!forget(1)'), 'Forgot #1.');
                assert.doesNotMatch(await run('!recall("where is the chest")'), /birch/);
                assert.equal(await agent.memory.recallFor([]), '');
            } finally {
                await agent.memory?.maintaining;
                agent.memory?.close();
                rmSync(dir, { recursive: true, force: true });
            }
        }
    },
];
