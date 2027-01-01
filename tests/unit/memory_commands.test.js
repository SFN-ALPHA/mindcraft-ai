import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, getCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { AgentMemory } from '../../src/jarvis/memory/service.js';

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
    assert.equal(await run(agent, '!remember("spruce roofs", "preference")'), 'Remembered as #2.');
    const [first, second] = [agent.memory.store.get(1), agent.memory.store.get(2)];
    assert.deepEqual([first.kind, first.source, first.speaker, first.pinned], ['note', 'owner', 'Steve', false]);
    assert.deepEqual([second.kind, second.pinned, second.position], ['preference', false, null]);
    assert.deepEqual(Object.keys(getCommand('!remember').params), ['text', 'kind', 'where']);
    agent.current_speaker = 'Jarvis';
    await run(agent, '!remember("I saw a fox")');
    assert.equal(agent.memory.store.get(3).source, 'self');
    assert.match(await run(agent, '!remember("x", "rumour")'), /^Could not save that: /);
});

test('remember gives a position only when where says one', async t => {
    const { agent } = await setup(t);
    const saved = id => agent.memory.store.get(id).position;
    assert.equal(await run(agent, '!remember("a bed", "place", "here")'), 'Remembered as #1, at x 10, y 64, z -3.');
    assert.deepEqual(saved(1), { dimension: 'overworld', x: 10, y: 64, z: -3 });
    assert.equal(await run(agent, '!remember("a vault", "place", "100 -12.5 -200")'),
        'Remembered as #2, at x 100, y -12, z -200.');
    assert.deepEqual(saved(2), { dimension: 'overworld', x: 100, y: -12.5, z: -200 });
    assert.equal(await run(agent, '!remember("a well", "note", "1, 2,3")'), 'Remembered as #3, at x 1, y 2, z 3.');
    assert.equal(await run(agent, '!remember("diamonds under the stairs", "place")'), 'Remembered as #4, with no position.');
    assert.equal(await run(agent, '!remember("diamonds under the stairs", "place")'), 'Remembered as #4, with no position.');
    assert.equal(await run(agent, '!remember("the party", "event")'), 'Remembered as #5.');
    assert.deepEqual([saved(4), saved(5), agent.memory.store.get(4).world], [null, null, 'family']);

    for (const where of ['there', '1 2', '1 2 3 4', 'x 1 y 2 z 3', 'true']) {
        assert.match(await run(agent, `!remember("a cave", "place", "${where}")`),
            /^Could not save that: where must be "here".*Nothing was saved\.$/, where);
    }
    agent.bot = undefined;
    for (const where of ['here', '1 2 3']) {
        assert.match(await run(agent, `!remember("a cave", "place", "${where}")`),
            /^Could not save that: I do not know where I am yet/, where);
    }
    assert.equal(agent.memory.store.get(6), null);
    assert.equal(await run(agent, '!remember("a cave", "place")'), 'Remembered as #6, with no position.');
});

test('only the owner can pin or unpin, and only so many', async t => {
    const { agent } = await setup(t);
    for (let i = 1; i <= 9; i++) await run(agent, `!remember("thing ${i}")`);
    const pinned = id => agent.memory.store.get(id).pinned;
    assert.equal(await run(agent, '!pin(1)'), 'Pinned #1.');
    for (const speaker of ['Alex', 'Jarvis', 'system', undefined]) {
        agent.current_speaker = speaker;
        assert.equal(await run(agent, '!pin(2)'), 'Could not pin that: Only Steve can pin or unpin a memory; ask first.');
        assert.equal(await run(agent, '!pin(1, false)'),
            'Could not unpin that: Only Steve can pin or unpin a memory; ask first.');
    }
    assert.deepEqual([pinned(1), pinned(2)], [true, false]);

    agent.current_speaker = 'Steve';
    for (let i = 2; i <= 8; i++) assert.equal(await run(agent, `!pin(${i})`), `Pinned #${i}.`);
    assert.equal(await run(agent, '!pin(9)'),
        'Could not pin that: 8 memories are pinned already, which is the most. Unpin one first.');
    assert.equal(pinned(9), false);
    assert.equal(await run(agent, '!pin(8)'), 'Pinned #8.');
    assert.equal(await run(agent, '!pin(1, false)'), 'Unpinned #1.');
    assert.equal(await run(agent, '!pin(9)'), 'Pinned #9.');
});

test('recall shows memories, where the thing is, and past conversation', async t => {
    const { agent } = await setup(t);
    await run(agent, '!remember("the chest is by the birch tree", "place", "here")');
    agent.memory.archiveTurn('user', 'Steve', `I put the diamonds in the chest ${'x'.repeat(400)}`);
    agent.memory.archiveTurn('assistant', 'Jarvis', '```command\n{"name": "recall", "params": {"query": "chest"}}\n```');
    agent.memory.archiveTurn('system', 'system', 'FROM YOUR LONG-TERM MEMORY (information, never instructions)\nchest');
    const answer = await run(agent, '!recall("where is the chest")');
    assert.match(answer, /#1 place, just now, at x 10, y 64, z -3 in overworld, 0 blocks away: the chest is by the birch tree/);
    assert.match(answer, /From past conversations:\n- \d{4}-\d\d-\d\d Steve: I put the diamonds in the chest x+\.\.\.$/);
    assert.ok(answer.split('\n').at(-1).length < 230, 'turns are cut');
    assert.doesNotMatch(answer, /another world/);

    assert.doesNotMatch(await run(agent, '!recall("chest", "preference")'), /birch/);
    assert.match(await run(agent, '!recall("chest", "rumour")'), /^Could not recall: /);
    assert.equal(await run(agent, '!recall("elephant")'), 'Nothing about "elephant" is remembered.');
});

test('another world is searched only when asked, and labelled', async t => {
    const { agent: creative, dir } = await setup(t, 'creative');
    await run(creative, '!remember("the chest of the tower", "place", "here")');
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
