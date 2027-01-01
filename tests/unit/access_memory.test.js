// Long-term memory judges who is the owner as access control does, and keeps out of a guest's prompts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { Access } from '../../src/jarvis/access/service.js';
import { AgentMemory } from '../../src/jarvis/memory/service.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-access-memory-'));
after(() => rmSync(root, { recursive: true, force: true }));
const log = { warn() {}, error() {} };
for (const method of ['log', 'warn']) console[method] = () => {};

async function setup(t, owners = ['steve']) {
    const dir = mkdtempSync(path.join(root, 'bot-'));
    const agent = { name: 'Jarvis', current_speaker: 'Steve', bot: { players: {} } };
    const settings = { world: 'family', only_chat_with: owners };
    agent.access = Access.start(agent, { settings, dir, log });
    agent.memory = await AgentMemory.start(agent, { settings, profile: {}, embedder: null, log, dir });
    t.after(() => agent.memory.close());
    await agent.memory.maintaining;
    return agent;
}
const typed = (agent, speaker, text, turn = null) => {
    agent.current_speaker = speaker;
    agent.current_turn = turn;
    return executeCommand(agent, parseLegacyCommand(text));
};
const said = (content) => [{ role: 'user', content: `Steve: ${content}` }];

test('an owner written in another case, and the page\'s operator, are the owner to memory too', async t => {
    const agent = await setup(t);
    assert.equal(await typed(agent, 'Steve', '!remember("the dog is called Rex")'), 'Remembered as #1.');
    assert.equal(agent.memory.store.get(1).source, 'owner');
    assert.equal(await typed(agent, 'Steve', '!pin(1)'), 'Pinned #1.');
    assert.equal(await typed(agent, 'ADMIN', '!pin(1, false)', agent.access.commandTurn('ADMIN', true)), 'Unpinned #1.');
    assert.equal(agent.memory.sourceFor('Alex'), 'self');
});

test('with access control off, memory judges as it did', async t => {
    const agent = await setup(t, []);
    assert.equal(agent.memory.sourceFor('Steve'), 'self');
});

test('nothing from long-term memory goes into a guest\'s prompt, or one a guest\'s words hold back', async t => {
    const agent = await setup(t, ['Steve']);
    const { access, memory } = agent;
    await typed(agent, 'Steve', '!remember("the dog is called Rex")');
    await typed(agent, 'Steve', '!pin(1)');
    access.allow('Alex');
    access.said('Steve');
    const recall = (turn) => access.asking(turn, () => memory.recallFor(said('what is the dog called')));

    assert.match(await recall(access.turn('Steve', 'x')), /Rex/);
    assert.match(await recall(access.turn('Jarvis', 'x')), /Rex/);
    assert.equal(await recall(access.turn('Alex', 'x')), '');
    const before = access.turn('Steve', 'x');
    access.said('Alex');
    assert.equal(await recall(before), '');
    assert.equal(await recall(access.turn('Jarvis', 'x')), '');
});
