// The memory summary is written when the model is not needed, and no turn is ever in neither it nor the conversation.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { setImmediate } from 'node:timers';
import { setSettings } from '../../src/agent/settings.js';
import { History } from '../../src/agent/history.js';
import { Compaction } from '../../src/fork/history_compaction.js';
import { Thinking, thinkingCall } from '../../src/fork/thinking/service.js';

const name = 'unit_test_history_compaction';
const folder = `./bots/${name}`;
after(() => rmSync(folder, { recursive: true, force: true }));

const console_log = console.log, console_warn = console.warn, console_error = console.error;
console.log = console.warn = console.error = () => {};
after(() => { console.log = console_log; console.warn = console_warn; console.error = console_error; });

const QUIET = 3000;
const RETRY = 60_000;
const OWNER = { kind: 'owner', speaker: 'Steve' };
const settle = () => new Promise(resolve => setImmediate(resolve));

// timers that run only when the clock is moved
function clock() {
    let now = 0;
    let id = 0;
    const waiting = new Map();
    return {
        now: () => now,
        setTimeout(run, ms) { waiting.set(++id, { at: now + ms, run }); return id; },
        clearTimeout(timer) { waiting.delete(timer); },
        async advance(ms) {
            const end = now + ms;
            await settle();
            for (;;) {
                const [timer, next] = [...waiting].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
                if (!next || next.at > end) break;
                waiting.delete(timer);
                now = next.at;
                next.run();
                await settle();
            }
            now = end;
        },
    };
}

// a history of 8 messages, of which 6 are summarised at a time, whose model answers a summary when the test says so
function setup(t, { thinking: on = true, access } = {}) {
    setSettings({ max_messages: 8 });
    rmSync(folder, { recursive: true, force: true });
    const timers = clock();
    const asked = [];
    const said = [];
    const quiet = { log() {}, warn() {} };
    const prompter = { profile: on ? { thinking: {} } : {}, last_prompt_time: 5 };
    const agent = {
        name, prompter, access, prompting: 0,
        self_prompter: { state: 0, isStopped: () => true },
        routeResponse: (to, line) => said.push([to, line]),
    };
    prompter.agent = agent;
    const thinking = prompter.thinking = new Thinking(prompter, { timers, now: timers.now, log: quiet });
    // as promptMemSaving sends it: a call of its own purpose, which the backend ends when it is aborted
    prompter.promptMemSaving = turns => {
        prompter.last_prompt_time = 99;
        const request = { turns };
        asked.push(request);
        const call = thinkingCall(prompter, 'memory');
        return call.run(() => new Promise((resolve, reject) => {
            Object.assign(request, { call, resolve, reject });
        }));
    };
    const history = new History(agent);
    history.compaction = new Compaction(history, { timers });
    const add = async (count) => {
        for (let i = 0; i < count; i++) await history.add('Steve', `turn ${i}`);
    };
    const words = async (...texts) => {
        for (const text of texts) await history.add('Steve', text);
    };
    const held = () => history.turns.map(turn => turn.content.replace('Steve: ', ''));
    const answer = async (summary) => {
        asked.at(-1).resolve(summary);
        await settle();
    };
    // a request somebody waits for, under way until ended
    const request = (purpose = 'conversation') => {
        let end;
        const done = thinking.call(purpose, null).run(() => new Promise(resolve => { end = resolve; }));
        return async () => { end('ok'); await done; };
    };
    const file = () => JSON.parse(readFileSync(history.memory_fp, 'utf8'));
    return { history, agent, prompter, thinking, timers, asked, said, add, words, held, answer, request, file };
}

const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

test('add returns before the summary does, and the prompt holds the old turns until it lands', async t => {
    const { history, timers, asked, words, held, answer } = setup(t);
    history.memory = 'old';
    await words(...eight);
    assert.equal(asked.length, 0, 'nothing is asked while the turn that filled it up may still ask the model');
    await timers.advance(QUIET);
    assert.equal(asked.length, 1);
    await words('i');
    assert.deepEqual(held(), [...eight, 'i']);
    assert.equal(history.getHistory().length, 9);
    assert.equal(history.memory, 'old');
    await answer('new');
    assert.deepEqual(held(), ['g', 'h', 'i']);
    assert.equal(history.memory, 'new');
});

test('when it lands exactly the summarised turns are gone, and the file holds the new summary with the rest', async t => {
    const { history, timers, asked, words, held, answer, file } = setup(t);
    await words(...eight);
    await timers.advance(QUIET);
    assert.deepEqual(asked[0].turns, eight.slice(0, 6).map(text => ({ role: 'user', content: `Steve: ${text}` })));
    await history.add(name, 'Sir.');
    await words('i');
    await answer('a to f');
    assert.deepEqual(held(), ['g', 'h', 'Sir.', 'i']);
    assert.equal(file().memory, 'a to f');
    assert.deepEqual(file().turns, history.turns);
    const full = JSON.parse(readFileSync(history.full_history_fp, 'utf8'));
    assert.deepEqual(full.map(turn => turn.content), eight.slice(0, 6).map(text => `Steve: ${text}`));
});

test('what remains starts with a user or system message', async t => {
    const { history, timers, words, held, answer } = setup(t);
    await words(...eight.slice(0, 6));
    await history.add(name, 'Sir.');
    await words('g');
    await timers.advance(QUIET);
    await answer('summary');
    assert.deepEqual(held(), ['g']);
});

test('a failed or empty summary changes nothing and is tried again', async t => {
    const { history, timers, asked, words, held, answer } = setup(t);
    history.memory = 'old';
    await words(...eight);
    await timers.advance(QUIET);
    const unchanged = () => {
        assert.deepEqual(held(), eight);
        assert.equal(history.memory, 'old');
    };
    await answer('  ');
    unchanged();
    await timers.advance(RETRY);
    asked.at(-1).reject(new Error('no model'));
    await settle();
    unchanged();
    await timers.advance(RETRY);
    await answer('My brain disconnected, try again.');
    unchanged();
    await timers.advance(RETRY);
    assert.equal(asked.length, 4);
    await answer('new');
    assert.equal(history.memory, 'new');
    assert.deepEqual(held(), ['g', 'h']);
});

for (const purpose of ['conversation', 'coding']) {
    test(`a ${purpose} request aborts it, and it is written once the request has ended`, async t => {
        const { history, prompter, timers, asked, words, held, answer, request } = setup(t);
        history.memory = 'old';
        await words(...eight);
        await timers.advance(QUIET);
        const end = request(purpose);
        assert.equal(asked[0].call.aborted, true);
        assert.equal(prompter.last_prompt_time, 5, 'the request does not wait out the dropped one\'s cooldown');
        // the backend ends an aborted request with nothing
        await answer('');
        assert.deepEqual(held(), eight);
        assert.equal(history.memory, 'old');
        await timers.advance(RETRY);
        assert.equal(asked.length, 1, 'none starts while the request runs');
        await end();
        await timers.advance(QUIET);
        assert.equal(asked.length, 2);
        await answer('new');
        assert.equal(history.memory, 'new');
    });
}

test('one that gave way before its request was sent is never sent', async t => {
    const { prompter, timers, words, held, request } = setup(t);
    let sent = 0;
    let cooled;
    // as with a cooldown to wait out before the call is made
    prompter.promptMemSaving = async () => {
        await new Promise(resolve => { cooled = resolve; });
        return thinkingCall(prompter, 'memory').run(() => Promise.resolve(`new ${++sent}`));
    };
    await words(...eight);
    await timers.advance(QUIET);
    const end = request();
    cooled();
    await settle();
    assert.equal(sent, 0);
    assert.deepEqual(held(), eight);
    await end();
});

for (const thinking of [true, false]) {
    test(`it does not start while the model is asked, ${thinking ? 'with' : 'without'} a thinking block`, async t => {
        const { agent, timers, asked, words } = setup(t, { thinking });
        agent.prompting = 1;
        await words(...eight);
        await timers.advance(RETRY);
        assert.equal(asked.length, 0);
        agent.prompting = 0;
        await timers.advance(QUIET);
        assert.equal(asked.length, 1);
    });
}

test('only one summary is written at a time', async t => {
    const { timers, asked, words, answer } = setup(t);
    await words(...eight);
    await timers.advance(QUIET);
    await words('i', 'j');
    await timers.advance(RETRY);
    assert.equal(asked.length, 1);
    // under the limit again, none is started
    await answer('new');
    await timers.advance(RETRY);
    assert.equal(asked.length, 1);
});

test('a conversation cleared while the summary is written keeps nothing of it', async t => {
    const { history, timers, words, answer } = setup(t);
    await words(...eight);
    await timers.advance(QUIET);
    history.clear();
    await answer('of what was cleared');
    assert.equal(history.memory, '');
    assert.deepEqual(history.turns, []);
});

test('a restart while it is written finds the old summary with the old turns, and writes it again', async t => {
    const { history, agent, timers, asked, words, answer, file } = setup(t);
    history.memory = 'old';
    await words(...eight);
    await timers.advance(QUIET);
    await history.save();
    assert.deepEqual([file().memory, file().turns.length], ['old', 8]);
    const restarted = new History(agent);
    restarted.load();
    restarted.compaction = new Compaction(restarted, { timers });
    await restarted.add('system', 'You are back.');
    await timers.advance(QUIET);
    assert.deepEqual(asked.at(-1).turns, asked[0].turns);
    await answer('new');
    assert.deepEqual([file().memory, file().turns.length], ['new', 3]);
});

// max_messages + 15
const BOUND = 23;

test('at the bound it is waited for, and an owner is told why once', async t => {
    const { history, thinking, asked, said, add, answer, request } = setup(t);
    thinking.turn('Steve', 'owner', 'hello');
    await add(BOUND - 1);
    assert.equal(history.turns.length, BOUND - 1);
    let done = 0;
    const first = history.add('Steve', 'one more', OWNER).then(() => done++);
    const second = history.add('Steve', 'and another', OWNER).then(() => done++);
    await settle();
    assert.equal(done, 0);
    assert.deepEqual(said, [['Steve', 'One moment, I am putting my notes in order.']]);
    const end = request();
    assert.equal(asked[0].call.aborted, false, 'it gives way to nothing now');
    assert.equal(asked.length, 1);
    await answer('new');
    await Promise.all([first, second]);
    assert.equal(history.memory, 'new');
    assert.ok(history.turns.length < BOUND);
    await end();
});

test('neither the bot\'s own words nor a turn of its own is told anything', async t => {
    const { history, said, add, answer } = setup(t);
    await add(BOUND);
    await history.add(name, 'Sir.', OWNER);
    let done = false;
    const event = history.add('system', 'You died.', { kind: 'own', speaker: name }).then(() => { done = true; });
    await settle();
    assert.equal(done, false);
    await answer('new');
    await event;
    assert.deepEqual(said, []);
});

test('one that had given way is written again for the turn at the bound', async t => {
    const { history, timers, asked, add, answer, request } = setup(t);
    await add(BOUND - 1);
    await timers.advance(QUIET);
    const end = request();
    const waited = history.add('Steve', 'one more', OWNER);
    await answer('');
    assert.equal(asked.length, 2);
    await answer('new');
    await waited;
    assert.equal(history.memory, 'new');
    await end();
});

test('a summary that fails at the bound keeps every turn, and is not waited for on each message after it', async t => {
    const { history, asked, add, answer } = setup(t);
    await add(BOUND - 1);
    const waited = history.add('Steve', 'one more', OWNER);
    await settle();
    await answer('');
    await waited;
    assert.equal(history.turns.length, BOUND);
    await history.add('Steve', 'and another', OWNER);
    assert.equal(asked.length, 1);
});

test('a guest\'s turns keep their marks, and the guest is shown what they were shown before', async t => {
    let reader = null;
    const access = {
        mark: (entry, by) => { if (by === 'Alex') entry.guest = by; },
        said() {},
        visible: turns => reader ? turns.filter(turn => turn.guest === reader) : turns,
    };
    const { history, timers, asked, words, answer, file } = setup(t, { access });
    await history.add('Alex', 'first');
    await words('b', 'c', 'd', 'e', 'f', 'g');
    await history.add('Alex', 'last');
    reader = 'Alex';
    const before = history.getHistory();
    assert.deepEqual(before.map(turn => turn.content), ['Alex: first', 'Alex: last']);
    await timers.advance(QUIET);
    assert.deepEqual(history.getHistory(), before);
    assert.ok(asked[0].turns.every(turn => Object.keys(turn).join() === 'role,content'));
    await answer('new');
    assert.deepEqual(history.getHistory(), [{ role: 'user', content: 'Alex: last' }]);
    assert.deepEqual(file().turns.map(turn => turn.guest), [undefined, 'Alex']);
});
