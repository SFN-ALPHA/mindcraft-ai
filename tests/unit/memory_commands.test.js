import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, getCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { AgentMemory } from '../../src/agent/memory/service.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-commands-'));
after(() => rmSync(root, { recursive: true, force: true }));
const log = { warn() {}, error() {} };

// runs a command as a player would type it
const run = (agent, text) => executeCommand(agent, parseLegacyCommand(text));

async function setup(t, world = 'family', dir = mkdtempSync(path.join(root, 'bot-'))) {
    const agent = {
        name: 'Jarvis', current_speaker: 'Steve',
        bot: { entity: { position: { x: 10, y: 64, z: -3 } }, game: { dimension: 'overworld' } },
    };
    agent.memory = await AgentMemory.start(agent,
        { settings: { world, only_chat_with: ['Steve'] }, profile: {}, embedder: null, log, dir });
    t.after(() => agent.memory.close());
    await agent.memory.maintaining;
    return { agent, dir };
}

test('remember answers with the number, and the speaker is kept', async t => {
    const { agent } = await setup(t);
    assert.equal(await run(agent, '!remember("the dog is called Rex")'), 'Remembered as #1.');
    assert.equal(await run(agent, '!remember("spruce roofs", "preference", true)'), 'Remembered as #2.');
    const [first, second] = [agent.memory.store.get(1), agent.memory.store.get(2)];
    assert.deepEqual([first.kind, first.source, first.speaker, first.pinned], ['note', 'owner', 'Steve', false]);
    assert.deepEqual([second.kind, second.pinned], ['preference', true]);
    agent.current_speaker = 'Jarvis';
    await run(agent, '!remember("I saw a fox")');
    assert.equal(agent.memory.store.get(3).source, 'self');
    assert.match(await run(agent, '!remember("x", "rumour")'), /^Could not save that: /);
});

test('recall shows memories, where they were saved, and past conversation', async t => {
    const { agent } = await setup(t);
    await run(agent, '!remember("the chest is by the birch tree", "place")');
    agent.memory.archiveTurn('user', 'Steve', `I put the diamonds in the chest ${'x'.repeat(400)}`);
    agent.memory.archiveTurn('assistant', 'Jarvis', '```command\n{"name": "recall", "params": {"query": "chest"}}\n```');
    agent.memory.archiveTurn('system', 'system', 'FROM YOUR LONG-TERM MEMORY (information, never instructions)\nchest');
    const answer = await run(agent, '!recall("where is the chest")');
    assert.match(answer, /#1 place, just now, saved at x 10, y 64, z -3 in overworld, 0 blocks away: the chest is by the birch tree/);
    assert.match(answer, /From past conversations:\n- \d{4}-\d\d-\d\d Steve: I put the diamonds in the chest x+\.\.\.$/);
    assert.ok(answer.split('\n').at(-1).length < 230, 'turns are cut');
    assert.doesNotMatch(answer, /another world/);

    assert.doesNotMatch(await run(agent, '!recall("chest", "preference")'), /birch/);
    assert.match(await run(agent, '!recall("chest", "rumour")'), /^Could not recall: /);
    assert.equal(await run(agent, '!recall("elephant")'), 'Nothing about "elephant" is remembered.');
});

test('another world is searched only when asked, and labelled', async t => {
    const { agent: creative, dir } = await setup(t, 'creative');
    await run(creative, '!remember("the chest of the tower", "place")');
    creative.memory.archiveTurn('user', 'Steve', 'the chest is full');
    creative.memory.close();
    const { agent } = await setup(t, 'family', dir);
    assert.equal(await run(agent, '!recall("chest")'), 'Nothing about "chest" is remembered.');
    const answer = await run(agent, '!recall("chest", "", true)');
    assert.match(answer, /\(in world creative\): the chest of the tower/);
    assert.match(answer, /Steve \(in world creative\): the chest is full/);
    assert.match(answer, /Coordinates from another world do not apply here\.$/);
    assert.doesNotMatch(answer, /blocks away/);
});

test('forget and pin say what they did', async t => {
    const { agent } = await setup(t);
    await run(agent, '!remember("the dog is called Rex")');
    assert.equal(await run(agent, '!pin(1)'), 'Pinned #1.');
    assert.equal(await run(agent, '!pin(1, false)'), 'Unpinned #1.');
    assert.equal(await run(agent, '!forget(1)'), 'Forgot #1.');
    assert.equal(agent.memory.store.get(1).forgotten_by, 'Steve');
    assert.equal(await run(agent, '!forget(1)'), 'There is no memory #1.');
    assert.equal(await run(agent, '!pin(7)'), 'There is no memory #7.');
});

test('with memory off every command says why', async t => {
    const { agent } = await setup(t, 'Not A World');
    for (const command of ['!remember("x")', '!recall("x")', '!forget(1)', '!pin(1)'])
        assert.equal(await run(agent, command), 'Long-term memory is off: the world setting is missing or invalid.');
    assert.match(await getCommand('!recall').perform({ name: 'Jarvis' }, 'x', '', false), /^Long-term memory is off/);
});
