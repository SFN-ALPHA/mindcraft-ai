import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AgentMemory } from '../../src/jarvis/memory/service.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-service-'));
after(() => rmSync(root, { recursive: true, force: true }));

const quiet = () => {
    const log = { warnings: [], errors: [], warn: (...args) => log.warnings.push(args.join(' ')), error: (...args) => log.errors.push(args.join(' ')) };
    return log;
};

const fakeAgent = (at = { x: 10.04, y: 64, z: -3.26 }, dimension = 'minecraft:overworld') =>
    ({ name: 'Jarvis', bot: { entity: { position: at }, game: { dimension } } });

// a vector for each text: texts with the same first word are alike
const fakeEmbedder = (more = {}) => ({
    model: 'fake',
    available: () => true,
    embed: texts => Promise.resolve(texts.map(vector)),
    embedOne: text => Promise.resolve(vector(text)),
    ...more,
});
const vector = text => Float32Array.from(/farm|crops/.test(text) ? [1, 0, 0] : /dog/.test(text) ? [0, 1, 0] : [0, 0, 1]);

async function open(t, options = {}) {
    const dir = options.dir ?? mkdtempSync(path.join(root, 'bot-'));
    const log = quiet();
    const agent = options.agent ?? fakeAgent();
    const memory = await AgentMemory.start(agent, {
        settings: { world: 'family', only_chat_with: ['Steve'] }, profile: {}, embedder: null, log, ...options, dir,
    });
    t.after(() => memory.close());
    await memory.maintaining;
    return { memory, dir, log, agent };
}

const said = text => [{ role: 'user', content: `Steve: ${text}` }];

// every method answers without throwing when there is no memory
async function assertHarmless(memory) {
    assert.equal(memory.enabled, false);
    assert.ok(memory.reason);
    memory.archiveTurn('user', 'Steve', 'hello');
    for (const answer of [memory.remember({ text: 'x' }), memory.forget(1), memory.pin(1), await memory.search({ query: 'x' }),
        memory.searchTurns({ query: 'x' })]) assert.deepEqual(answer, { ok: false, error: memory.reason });
    assert.equal(await memory.recallFor(said('hello')), '');
    assert.equal(memory.takeNotice(), null);
    memory.close();
    memory.close();
}

test('a missing or invalid world disables memory, and no file is made', async t => {
    for (const world of [undefined, '', 'My World', 'WORLD_NAME', null, 7]) {
        const { memory, dir, log } = await open(t, { settings: { world } });
        assert.match(memory.reason, /world/);
        assert.match(log.warnings.join(), /set "world"/);
        assert.deepEqual(readdirSync(dir), []);
        await assertHarmless(memory);
    }
});

test('long_term_memory false disables memory', async t => {
    const { memory, dir } = await open(t, { settings: { world: 'family', long_term_memory: false } });
    assert.match(memory.reason, /long_term_memory/);
    assert.deepEqual(readdirSync(dir), []);
    await assertHarmless(memory);
});

test('a file that cannot be opened disables memory and is logged', async t => {
    const dir = mkdtempSync(path.join(root, 'blocked-'));
    mkdirSync(path.join(dir, 'memory.db'));
    writeFileSync(path.join(dir, 'memory.db', 'in the way'), '');
    const { memory, log } = await open(t, { dir });
    assert.match(memory.reason, /could not be opened/);
    assert.equal(log.errors.length, 1);
    await assertHarmless(memory);
});

test('turns are archived with the world, the position and the run', async t => {
    const { memory } = await open(t);
    memory.archiveTurn('user', 'Steve', 'where is the dog');
    const [turn] = memory.searchTurns({ query: 'dog' }).turns;
    assert.equal(turn.world, 'family');
    assert.equal(turn.speaker, 'Steve');
    assert.equal(turn.content, 'where is the dog');
    assert.deepEqual(turn.position, { dimension: 'overworld', x: 10, y: 64, z: -3.3 });
    assert.equal(turn.session, memory.session);
});

test('there is no position before the bot has spawned', async t => {
    const { memory } = await open(t, { agent: { name: 'Jarvis' } });
    assert.equal(memory.position(), null);
    memory.archiveTurn('system', 'system', 'starting');
    assert.equal(memory.searchTurns().turns[0].position, null);
});

test('only the owner is the owner', async t => {
    const { memory } = await open(t);
    assert.equal(memory.sourceFor('Steve'), 'owner');
    assert.equal(memory.sourceFor('Alex'), 'self');
    assert.equal(memory.sourceFor(undefined), 'self');
    memory.settings = { only_chat_with: [] };
    assert.equal(memory.sourceFor('Steve'), 'self');
});

test('no kind is given a position unless where says one', async t => {
    const { memory } = await open(t);
    for (const kind of ['note', 'fact', 'preference', 'event', 'place']) {
        const { id, position } = memory.remember({ text: `a ${kind}`, kind, speaker: 'Steve' });
        const saved = memory.store.get(id);
        assert.deepEqual([saved.position, position], [null, null], kind);
        assert.equal(saved.source, 'owner');
        assert.equal(saved.speaker, 'Steve');
    }
});

test('where is here, coordinates, or nothing', async t => {
    const { memory } = await open(t);
    assert.deepEqual(memory.placeOf(' Here '), { position: { dimension: 'overworld', x: 10, y: 64, z: -3.3 } });
    for (const where of ['-1 64.5 7', '-1,64.5,7', ' -1 , 64.5 , 7 '])
        assert.deepEqual(memory.placeOf(where), { position: { dimension: 'overworld', x: -1, y: 64.5, z: 7 } }, where);
    assert.deepEqual(memory.placeOf(''), { position: null });
    assert.match(memory.remember({ text: 'x', where: 'over there' }).error, /^where must be/);
    memory.agent.bot.game.dimension = undefined;
    assert.match(memory.remember({ text: 'x', where: '1 2 3' }).error, /do not know where I am/);
    assert.deepEqual(memory.store.search({}), []);
});

test('the same words at another spot are another place, and with no position the same one', async t => {
    const { memory } = await open(t);
    const save = where => memory.remember({ text: 'a chest', kind: 'place', where }).id;
    const nowhere = save('');
    assert.equal(save(''), nowhere);
    const here = save('here');
    assert.notEqual(here, nowhere);
    assert.equal(save('12 64 -3'), here);
    assert.notEqual(save('500 64 -3'), here);
});

test('forget and pin say whether there was such a memory', async t => {
    const { memory } = await open(t);
    const { id } = memory.remember({ text: 'the dog is called Rex' });
    const by = { speaker: 'Steve' };
    for (const speaker of ['Alex', 'Jarvis', null]) {
        assert.match(memory.pin(id, true, { speaker }).error, /^Only Steve can pin/);
        assert.match(memory.pin(id, false, { speaker }).error, /^Only Steve can pin/);
    }
    assert.deepEqual(memory.pin(id, true, by), { ok: true, found: true });
    assert.equal(memory.store.get(id).pinned, true);
    assert.deepEqual(memory.pin(id, false, by), { ok: true, found: true });
    assert.equal(memory.store.get(id).pinned, false);
    assert.deepEqual(memory.forget(id, { by: 'Steve' }), { ok: true, forgotten: true });
    assert.deepEqual(memory.forget(id), { ok: true, forgotten: false });
    assert.deepEqual(memory.pin(id, true, by), { ok: true, found: false });
    assert.deepEqual(memory.pin(999, true, by), { ok: true, found: false });
});

test('recall without an embedder goes by words, pins and places, and leaves out the rest', async t => {
    const { memory, agent } = await open(t);
    memory.remember({ text: 'the dog is called Rex' });
    memory.remember({ text: 'spruce roofs', kind: 'preference', pinned: true });
    agent.bot.entity.position = { x: 40, y: 64, z: -3 };
    memory.remember({ text: 'a lava pit', kind: 'place', where: 'here' });
    agent.bot.entity.position = { x: 10, y: 64, z: -3 };

    const text = await memory.recallFor(said('what is the dog called'));
    assert.match(text, /spruce roofs/);
    assert.match(text, /the dog is called Rex/);
    assert.doesNotMatch(text, /lava/, 'a place 30 blocks off that was not asked about');

    agent.bot.entity.position = { x: 36, y: 64, z: -3 };
    assert.match(await memory.recallFor([]), /4 blocks away: a lava pit/);
});

test('recall by meaning shows related memories and no unrelated ones', async t => {
    const { memory } = await open(t, { embedder: fakeEmbedder() });
    memory.remember({ text: 'the farm is north' });
    memory.remember({ text: 'the dog is called Rex' });
    await memory.filling;
    assert.deepEqual(memory.store.missingEmbeddings('fake'), []);
    const text = await memory.recallFor(said('how are those crops'));
    assert.match(text, /farm is north/);
    assert.doesNotMatch(text, /Rex/);
});

test('a slow embedder is not waited for', async t => {
    const embedder = fakeEmbedder({ embedOne: () => new Promise(resolve => setTimeout(resolve, 5000).unref()) });
    const { memory, log } = await open(t, { embedder, budget_ms: 10 });
    memory.remember({ text: 'the dog is called Rex' });
    const started = Date.now();
    assert.match(await memory.recallFor(said('the dog')), /Rex/);
    await memory.recallFor(said('the dog'));
    assert.ok(Date.now() - started < 2000);
    assert.equal(log.warnings.length, 1, 'said once, not every turn');
});

test('a failing embedder leaves recall by words, and is logged once', async t => {
    const fail = () => Promise.reject(new Error('no server'));
    const { memory, log } = await open(t, { embedder: fakeEmbedder({ embed: fail, embedOne: fail }) });
    memory.remember({ text: 'the dog is called Rex' });
    await memory.filling;
    assert.match(await memory.recallFor(said('the dog')), /Rex/);
    memory.remember({ text: 'another' });
    await memory.filling;
    await memory.recallFor(said('the dog'));
    assert.equal(log.warnings.length, 2, 'once for filling, once for the query');
});

test('when the vectors change length they are made again', async t => {
    const { memory, dir } = await open(t, { embedder: fakeEmbedder() });
    memory.remember({ text: 'the farm is north' });
    await memory.filling;
    memory.close();

    const longer = () => Float32Array.from([1, 0, 0, 0]);
    const embedder = fakeEmbedder({ embed: texts => Promise.resolve(texts.map(longer)), embedOne: () => Promise.resolve(longer()) });
    const next = await open(t, { dir, embedder });
    assert.match(await next.memory.recallFor(said('farm')), /farm is north/, 'by words while the lengths differ');
    next.memory.remember({ text: 'the dog is called Rex' });
    await next.memory.filling;
    assert.deepEqual(next.memory.store.missingEmbeddings('fake'), []);
    const { why } = next.memory.store.search({ embedding: longer(), embedding_model: 'fake', limit: 1 })[0];
    assert.equal(why.similarity, 1);
});

test('the embedder comes from the profile, and a bad entry only loses the meaning', async t => {
    const good = await open(t, { embedder: undefined, hasKey: () => false,
        profile: { memory_embedding: { url: 'http://EMBED_HOST:8080', model: 'bge-m3:latest' } } });
    assert.equal(good.memory.embedder.model, 'bge-m3:latest');
    const keys = [];
    await open(t, { embedder: undefined, hasKey: name => keys.push(name) > 0, getKey: () => 'secret',
        profile: { memory_embedding: { url: 'http://EMBED_HOST:8080', model: 'm', key_name: 'OTHER_KEY' } } });
    assert.deepEqual(keys, ['OTHER_KEY']);
    const bad = await open(t, { embedder: undefined, hasKey: () => false, profile: { memory_embedding: {} } });
    assert.equal(bad.memory.embedder, null);
    assert.equal(bad.memory.enabled, true);
});

test('each memory shown by recall is counted', async t => {
    const { memory } = await open(t);
    const { id } = memory.remember({ text: 'the dog is called Rex' });
    await memory.recallFor(said('the dog'));
    await memory.recallFor(said('the dog'));
    assert.equal(memory.store.get(id).recall_count, 2);
});

test('a recovery is logged and told to the model once', async t => {
    const first = await open(t);
    first.memory.remember({ text: 'kept' });
    first.memory.close();
    const second = await open(t, { dir: first.dir });
    second.memory.close();
    writeFileSync(path.join(first.dir, 'memory.db'), 'this is not a database '.repeat(400));

    const { memory, log } = await open(t, { dir: first.dir });
    assert.match(log.errors.join(), /recovered at start:.*restored_from/s);
    assert.match(memory.takeNotice(), /^my long-term memory file was damaged: it was restored from the backup of \d{4}-/);
    assert.equal(memory.takeNotice(), null);
});

test('a backup is made at start, and a failed one is told to the model', async t => {
    const { memory, dir, log } = await open(t);
    assert.ok(existsSync(path.join(dir, 'backups')));
    assert.equal(readdirSync(path.join(dir, 'backups')).length, 1);
    assert.equal(memory.takeNotice(), null);
    memory.store.backup = () => Promise.reject(new Error('disk full'));
    await memory.maintain();
    assert.equal(memory.takeNotice(), 'my memory backup failed: disk full');
    assert.match(log.errors.join(), /backup failed/);
});

test('a store that throws never gets through', async t => {
    const { memory, log } = await open(t);
    for (const method of ['remember', 'update', 'get', 'forget', 'pinned', 'search', 'noteRecalled', 'addTurn',
        'searchTurns', 'verifyIndexes', 'close']) memory.store[method] = () => { throw new Error(`broken ${method}`); };
    memory.archiveTurn('user', 'Steve', 'one');
    memory.archiveTurn('user', 'Steve', 'two');
    assert.equal(memory.remember({ text: 'x' }).error, 'broken remember');
    assert.equal(memory.forget(1).ok, false);
    assert.equal(memory.pin(1, true, { speaker: 'Steve' }).error, 'broken get');
    assert.equal((await memory.search({ query: 'x' })).ok, false);
    assert.equal(memory.searchTurns().ok, false);
    assert.equal(await memory.recallFor(said('hello')), '');
    await memory.maintain();
    assert.equal(log.warnings.filter(line => line.includes('archive')).length, 1);
    memory.close();
    memory.close();
    assert.equal(memory.enabled, false);
});

test('closing at once, with the first backup still to run, is quiet', async () => {
    const log = quiet();
    const memory = await AgentMemory.start(fakeAgent(), {
        settings: { world: 'family' }, profile: {}, embedder: fakeEmbedder(), log, dir: mkdtempSync(path.join(root, 'bot-')),
    });
    memory.close();
    memory.close();
    await memory.maintaining;
    await memory.filling;
    assert.equal(memory.takeNotice(), null);
    assert.deepEqual([log.warnings, log.errors], [[], []]);
});
