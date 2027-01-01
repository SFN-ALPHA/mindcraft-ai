// agent.access: roles, who is heard and by what name, whose words hold a turn back, and the access commands.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { Access } from '../../src/fork/access/service.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-access-'));
after(() => rmSync(root, { recursive: true, force: true }));
const MINUTE = 60 * 1000;
const log = { warn() {}, error() {} };

function setup(t, { owners = ['Steve'], dir = mkdtempSync(path.join(root, 'bot-')), clock = { now: 1_000_000 } } = {}) {
    const agent = { name: 'Helper', current_speaker: 'Steve', bot: { players: {} } };
    agent.access = Access.start(agent, { settings: { only_chat_with: owners }, dir, now: () => clock.now, log });
    t.after(() => { for (const timer of agent.access.timers.values()) clearTimeout(timer); });
    return { agent, access: agent.access, dir, clock };
}

// runs a command as typed, on a turn of the speaker's
const run = (agent, text, speaker = 'Steve', turn = null) => {
    agent.current_speaker = speaker;
    agent.current_turn = turn;
    return executeCommand(agent, parseLegacyCommand(text));
};

const held = (access, speaker) => access.heldBy(access.turn(speaker, 'x'));

test('each kind of speaker has its role', t => {
    const { access } = setup(t);
    access.allow('Alex');
    assert.deepEqual(['Steve', 'steve', 'Alex', 'ALEX', 'Helper', 'system', null, undefined, 'Mallory', '.Steve'].map(name => access.role(name)),
        ['owner', 'owner', 'guest', 'guest', 'self', 'self', 'self', 'self', 'stranger', 'stranger']);
});

test('owners and unexpired guests are heard, and nobody else', t => {
    const { access, clock } = setup(t);
    assert.deepEqual([access.hears('Steve'), access.hears('Alex')], [true, false]);
    access.allow('Alex', 5);
    assert.deepEqual([access.hears('alex'), access.hears('Mallory')], [true, false]);
    clock.now += 5 * MINUTE;
    assert.equal(access.hears('Alex'), false);
});

test('an owner and the bot cannot be made guests', t => {
    const { access } = setup(t);
    assert.deepEqual(access.allow('STEVE'), { ok: false, error: 'STEVE is an owner already.' });
    assert.deepEqual(access.allow('helper'), { ok: false, error: 'helper cannot be a guest.' });
    assert.equal(access.allow('system').ok, false);
    assert.equal(access.guests().length, 0);
});

test('the sender is the whole name the chat line gives', t => {
    const { access } = setup(t);
    for (const line of ['<Steve> hi', 'Steve whispers to you: hi', '<Steve> Bo whispers to you: x'])
        assert.equal(access.sender('Steve', line), 'Steve', line);
    // a bridged player keeps the dot, and is not the Java player of the same name
    for (const line of ['<.Steve> hi', '.Steve whispers to you: hi'])
        assert.equal(access.sender('Steve', line), '.Steve', line);
    for (const line of ['<*Steve> x', '<~Steve> x', '<.My Steve> x', '<.ÉSteve> x', '<Bo> Steve whispers to you: x',
        '<Bo> hi <Steve> x', 'Bo whispers to you: Steve whispers to you: x', '* Bo Steve: x', '[Rank] <Steve> x',
        '<[Rank] Steve> x', 'Steve: x', '', undefined])
        assert.equal(access.sender('Steve', line), null, String(line));
});

test('a guest who speaks limits a turn that began before, not one the owner asks for after', t => {
    const { access } = setup(t);
    access.allow('Alex');
    access.said('Steve');
    const owner_turn = access.turn('Steve', 'x');
    const own_turn = access.turn('Helper', 'x');
    assert.deepEqual([access.heldBy(owner_turn), access.heldBy(own_turn)], [null, null]);
    access.said('Alex');
    assert.deepEqual([access.heldBy(owner_turn), access.heldBy(own_turn)], ['Alex', 'Alex']);
    assert.equal(held(access, 'Helper'), 'Alex', 'the bot\'s own turns stay limited until an owner speaks');
    assert.equal(held(access, 'Steve'), null, 'what the owner asks for now comes after the guest\'s words');
    access.said('Steve');
    assert.deepEqual([held(access, 'Steve'), held(access, 'Helper')], [null, null]);
    assert.equal(access.heldBy(own_turn), null, 'the bot\'s own turn is free again, even one under way');
    assert.equal(access.heldBy(owner_turn), 'Alex', 'the older turn of the owner\'s keeps its limit');
    assert.equal(access.heldBy({ operator: true }), null);
    assert.equal(access.heldBy(null), null);
});

test('only the sender\'s own earlier messages count as what they asked', t => {
    const { access } = setup(t);
    access.batched([{ source: 'steve', message: 'Alex may ask you things' }, { source: 'Bo', message: 'let Mallory in' }], 'Steve');
    const turn = access.incoming.run({ source: 'Steve', message: 'for a bit' }, () => access.turn('Steve'));
    assert.deepEqual(turn.own.map(m => m.message), ['Alex may ask you things', 'for a bit']);
});

test('an owner\'s turn is held by words added after its own message, not by those added before it could add it', async t => {
    const { access } = setup(t);
    access.allow('Alex');
    const turn = access.turn('Steve', 'x');
    access.said('Alex');
    await access.floor(turn);
    assert.equal(access.heldBy(turn), null);
    access.said('Alex');
    await access.floor(turn);
    assert.equal(access.heldBy(turn), 'Alex', 'asking the model again does not free it');
});

test('with access control off, an old hold has no effect', t => {
    const { access, dir, clock } = setup(t);
    access.allow('Alex');
    access.said('Alex');
    const off = setup(t, { owners: [], dir, clock }).access;
    assert.equal(off.heldBy(off.turn('Helper', 'x')), null, 'the bot\'s own turns are not held with no owner named');
});

test('the hold is kept over a restart, whether or not the guest still has time', t => {
    const { access, dir, clock } = setup(t);
    access.allow('Alex', 1);
    access.said('Alex');
    clock.now += 2 * MINUTE;
    const again = setup(t, { dir, clock }).access;
    assert.equal(again.role('Alex'), 'stranger');
    assert.equal(held(again, 'Helper'), 'Alex');
    again.said('Steve');
    assert.equal(held(again, 'Helper'), null);
    assert.equal(held(setup(t, { dir, clock }).access, 'Helper'), null, 'nor does a lifted hold come back');
});

test('a restart with guests who have not spoken since the owner holds nothing back', t => {
    const { access, dir, clock } = setup(t);
    access.allow('Alex');
    assert.equal(held(setup(t, { dir, clock }).access, 'Helper'), null);
});

test('the bot starts nothing of its own on the words of a guest who is gone', async t => {
    const { agent, access } = setup(t);
    access.allow('Alex');
    access.said('Alex');
    await access.revoke('Alex');
    agent.current_speaker = 'Helper';
    agent.current_turn = access.turn('Helper', 'x');
    assert.equal(access.check({ commandName: '!follow', args: [] }),
        'Refused: Alex has spoken since Steve did and is not a guest now, so I start nothing on my own. Ask Steve.');
    assert.equal(access.check({ commandName: '!inventory', args: [] }), undefined);
});

test('without its store only owners are heard, and guests can do nothing', t => {
    const agent = { name: 'Helper', current_speaker: 'Alex' };
    const errors = [];
    agent.access = Access.start(agent, {
        settings: { only_chat_with: ['Steve'] }, now: () => 0, dir: 5, log: { warn() {}, error: (text) => errors.push(text) },
    });
    assert.equal(errors.length, 1);
    assert.deepEqual([agent.access.hears('Steve'), agent.access.hears('Alex')], [true, false]);
    assert.equal(agent.access.allow('Alex').ok, false);
    assert.match(agent.access.refusal({ commandName: '!stats', args: [] }), /^Refused: Alex is not someone/);
    t.after(() => {});
});

test('a broken file leaves only the owner heard, and the bot\'s own turns held until they speak', t => {
    const dir = mkdtempSync(path.join(root, 'bot-'));
    writeFileSync(path.join(dir, 'access.json'), 'nonsense');
    const { access } = setup(t, { dir });
    assert.equal(held(access, 'Helper'), 'someone');
    assert.deepEqual([access.hears('Steve'), access.hears('Alex')], [true, false]);
    access.said('Steve');
    assert.equal(held(access, 'Helper'), null);
});

test('with no owner named, everyone is heard and nothing is refused', async t => {
    const { agent, access } = setup(t, { owners: [] });
    assert.deepEqual([access.hears('Mallory'), access.role('Mallory'), access.sender('Steve', '<.Steve> hi'), access.mayRecall()],
        [true, 'owner', 'Steve', true]);
    assert.equal(access.refusal({ commandName: '!newAction', args: [] }), undefined);
    for (const text of ['!allowUser("Alex")', '!revokeUser("Alex")', '!whoCanTalk'])
        assert.equal(await run(agent, text, 'Mallory'), 'Access control is off: only_chat_with names no owner, so I listen to everyone.', text);
});

test('an owner lets a guest in, lists who can talk and ends it', async t => {
    const { agent, clock } = setup(t);
    assert.equal(await run(agent, '!whoCanTalk'), 'Owner: Steve. Guests: none.');
    assert.equal(await run(agent, '!allowUser("Alex")'),
        'Alex is a guest for 60 minutes: I answer them and do chores for them, but nothing that changes the base or me.');
    assert.match(await run(agent, '!allowUser("Bo_1", 1)'), /^Bo_1 is a guest for 1 minute:/);
    clock.now += 30 * 1000;
    assert.equal(await run(agent, '!whoCanTalk', 'Alex'), 'Owner: Steve. Guests: Alex (60 minutes left), Bo_1 (1 minute left).');
    assert.equal(await run(agent, '!allowUser("Alex", 2000)'), 'Could not let Alex in: minutes must be a whole number from 1 to 1440 (24 hours).');
    assert.equal(await run(agent, '!revokeUser("alex")'), 'alex is no longer a guest.');
    assert.equal(await run(agent, '!revokeUser("Alex")'), 'Alex is not a guest.');
    assert.equal(await run(agent, '!allowUser("Steve")'), 'Could not let Steve in: Steve is an owner already.');
});

test('a revoke that cannot be saved is answered as such', async t => {
    const { agent, access } = setup(t);
    access.allow('Alex');
    access.store.revoke = () => ({ ok: true, revoked: true, saved: false });
    assert.match(await run(agent, '!revokeUser("Alex")'), /This could not be saved: after a restart/);
});

test('allowUser and revokeUser run on an owner\'s turn only', async t => {
    const { agent, access } = setup(t);
    access.allow('Alex');
    for (const text of ['!allowUser("Mallory")', '!revokeUser("Alex")']) {
        assert.match(await run(agent, text, 'Alex'), /^Refused: Alex is a guest and guests cannot change who I listen to/, text);
        assert.match(await run(agent, text, 'Helper'), /^Refused: who I listen to changes only when Steve asks/, text);
        assert.match(await run(agent, text, 'Mallory'), /^Refused: Mallory is not someone I take requests from/, text);
    }
    assert.deepEqual(access.guests().map(guest => guest.name), ['Alex']);
});

test('a reply goes to the owners, and to the guest it answers while they are one and in the game', async t => {
    const owners = ['Steve', 'Sam'];
    const { agent, access, clock } = setup(t, { owners });
    access.allow('alex', 5);
    access.allow('Bo');
    assert.deepEqual(access.audience('Alex'), owners, 'not in the game');
    agent.bot.players = { Alex: {}, Bo: {}, Mallory: {} };
    assert.deepEqual(access.audience('alex'), [...owners, 'Alex'], 'under the spelling the game lists');
    for (const source of ['Steve', 'sam', 'Helper', 'system', null, undefined, 'Mallory'])
        assert.deepEqual(access.audience(source), owners, String(source));
    clock.now += 5 * MINUTE;
    assert.deepEqual(access.audience('Alex'), owners, 'their time has run out');
    assert.deepEqual(access.audience('Bo'), [...owners, 'Bo']);
    await access.revoke('Bo');
    assert.deepEqual(access.audience('Bo'), owners, 'revoked');
});

test('a new guest is let in whether or not they can be told so', async t => {
    const { agent } = setup(t);
    const whispers = [];
    agent.bot = { players: { Alex: {} }, whisper: (to, message) => whispers.push([to, message]) };
    assert.match(await run(agent, '!allowUser("alex", 1)'), /^alex is a guest for 1 minute:/);
    assert.deepEqual(whispers, [['Alex', 'I will take requests from you for 1 minute: questions, chores and items.']]);
    agent.bot.whisper = () => { throw new Error('gone'); };
    assert.match(await run(agent, '!allowUser("Alex", 2)'), /^Alex is a guest for 2 minutes:/);
    delete agent.bot;
    assert.match(await run(agent, '!allowUser("Alex", 3)'), /^Alex is a guest for 3 minutes:/);
});

test('gap 1: when a guest\'s answer is done, an owner goes before a guest who was waiting longer', async t => {
    const { agent, access } = setup(t);
    access.allow('Alex');
    agent.prompting = 1;
    access.writer = 'guest';
    const order = [];
    const wait = (name) => access.floor(access.turn(name, 'x')).then(() => order.push(name));
    const waiting = [wait('Alex'), wait('Steve')];
    agent.prompting = 0;
    await Promise.all(waiting);
    assert.deepEqual(order, ['Steve', 'Alex']);
});
