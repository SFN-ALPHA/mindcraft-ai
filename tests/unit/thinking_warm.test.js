// Keeping the model loaded while an owner is in the game.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers';
import { Thinking, currentCall } from '../../src/fork/thinking/service.js';

const MINUTES = 60_000;
const INTERVAL = 8 * MINUTES;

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

const settle = () => new Promise(resolve => setImmediate(resolve));

function setup({ players = ['Steve'], seconds = 480, answer = () => '.', profile = {} } = {}) {
    const asked = [];
    const lines = [];
    const said = [];
    const saved = [];
    const timers = clock();
    const bot = Object.assign(new EventEmitter(), {
        entity: {}, players: Object.fromEntries(players.map(name => [name, {}])),
    });
    const prompter = {
        profile: { thinking: { keep_warm_seconds: seconds }, conversing: 'You are a butler.',
            conversing_context: '$STATS', ...profile },
        agent: {
            name: 'Helper',
            access: { enabled: true, isOwner: name => name === 'Steve' },
            routeResponse: (to, line) => said.push(line),
            history: { add: () => saved.push('history') },
        },
        most_recent_msg_time: 7,
        last_prompt_time: 7,
        checkCooldown: () => Promise.resolve(saved.push('cooldown')),
        _saveLog: () => Promise.resolve(saved.push('log')),
        replaceStrings: prompt => Promise.resolve(prompt),
        chat_model: {
            sendRequest: (turns, prompt) => {
                asked.push({ turns, prompt, call: currentCall() });
                return new Promise(resolve => resolve(answer(asked.length)));
            },
        },
    };
    const log = { log: line => lines.push(line), warn: line => lines.push(line) };
    const thinking = new Thinking(prompter, { timers, now: timers.now, log });
    prompter.thinking = thinking;
    const join = async name => {
        bot.players[name] = {};
        bot.emit('playerJoined', { username: name });
        await settle();
    };
    const leave = async name => {
        bot.emit('playerLeft', { username: name });
        delete bot.players[name];
        await settle();
    };
    const watch = async () => {
        thinking.warm.watch(bot);
        await settle();
    };
    return { thinking, prompter, bot, timers, asked, lines, said, saved, join, leave, watch };
}

// a call that is under way until ended
function start(thinking, purpose, sent) {
    const call = thinking.call(purpose, null);
    let end;
    const done = call.run(() => new Promise(resolve => { end = resolve; }), sent);
    return { call, end: async () => { end('ok'); await done; } };
}

test('an owner already there is pinged for at once, then after every quiet interval', async () => {
    const { watch, asked, timers, lines } = setup();
    await watch();
    assert.equal(asked.length, 1);
    await timers.advance(INTERVAL - 1);
    assert.equal(asked.length, 1);
    await timers.advance(1);
    await timers.advance(INTERVAL);
    assert.equal(asked.length, 3);
    assert.equal(lines.filter(line => line.startsWith('Keep-warm: pinged')).length, 3);
});

test('no ping with nobody, or only a guest, in the game, and none once the owner left', async () => {
    for (const players of [[], ['Alex']]) {
        const { watch, asked, timers, join } = setup({ players });
        await watch();
        await join('Alex');
        await timers.advance(INTERVAL * 3);
        assert.equal(asked.length, 0);
    }
    const { watch, asked, timers, leave, lines } = setup();
    await watch();
    await leave('Steve');
    await timers.advance(INTERVAL * 3);
    assert.equal(asked.length, 1);
    assert.equal(lines.filter(line => line.includes('no owner is online')).length, 1);
});

test('no ping while a call is in flight, and the interval counts from its end', async () => {
    const { thinking, watch, asked, timers } = setup();
    await watch();
    const { end } = start(thinking, 'memory');
    await timers.advance(INTERVAL * 3);
    assert.equal(asked.length, 1);
    await end();
    await timers.advance(INTERVAL - 1);
    assert.equal(asked.length, 1);
    await timers.advance(1);
    assert.equal(asked.length, 2);
});

test('an owner who joins is pinged for at once after a quiet spell, not right after a request', async () => {
    const { thinking, watch, asked, timers, join, leave } = setup({ players: [] });
    await watch();
    await timers.advance(INTERVAL * 2 + 1000);
    await join('Steve');
    assert.equal(asked.length, 1);
    await leave('Steve');
    await start(thinking, 'conversation').end();
    await timers.advance(MINUTES);
    await join('Steve');
    assert.equal(asked.length, 1);
});

test('the ping carries the last conversation and asks for a dot, at quick with two tokens', async () => {
    const { thinking, watch, asked, timers } = setup({ players: [] });
    const turns = [{ role: 'user', content: 'Steve: hello' }];
    const { end } = start(thinking, 'conversation', { prompt: 'as sent', turns });
    await end();
    await watch();
    thinking.warm.bot.players.Steve = {};
    await timers.advance(INTERVAL);
    const [ping] = asked;
    assert.equal(ping.prompt, 'as sent');
    assert.deepEqual(ping.turns, [...turns, { role: 'user', content: 'Keep-alive: answer with a single dot.' }]);
    assert.equal(turns.length, 1);
    assert.equal(ping.call.purpose, 'warm');

    const packs = [];
    const openai = { chat: { completions: { create: pack => {
        packs.push(pack);
        return Promise.resolve([{ choices: [{ delta: { content: '' }, finish_reason: 'length' }] }]);
    } } } };
    await ping.call.complete(openai, { model: 'm' });
    assert.equal(packs.length, 1);
    // the effort of an ordinary turn, or the ping would make the server read the prompt again, and keep the wrong reading
    assert.equal(packs[0].reasoning_effort, 'low');
    assert.equal(packs[0].thinking_budget_tokens, 0);
    assert.equal(packs[0].max_tokens, 2);
});

test('before any conversation the system prompt alone is sent, and nothing without conversing_context', async () => {
    const ready = setup();
    await ready.watch();
    assert.equal(ready.asked[0].prompt, 'You are a butler.');
    assert.equal(ready.asked[0].turns.length, 1);
    const unready = setup({ profile: { conversing_context: undefined } });
    await unready.watch();
    await unready.timers.advance(INTERVAL * 2);
    assert.equal(unready.asked.length, 0);
    assert.equal(unready.lines.filter(line => line.includes('nothing to ping with')).length, 1);
});

test('a conversation or a program started during a ping aborts it', async () => {
    for (const purpose of ['conversation', 'coding']) {
        let release;
        const { thinking, watch, asked, lines } = setup({ answer: () => new Promise(resolve => { release = resolve; }) });
        await watch();
        const { call } = asked[0];
        assert.equal(call.aborted, false);
        thinking.call(purpose, null);
        assert.equal(call.aborted, true);
        release('');
        await settle();
        assert.ok(lines.some(line => line.includes('ping dropped')));
    }
});

test('a failed ping is logged, and the next comes a full interval later', async () => {
    const answers = [() => 'My brain disconnected, try again.', () => { throw new Error('refused'); }];
    const { watch, asked, timers, lines, join } = setup({ answer: count => answers[count - 1]?.() ?? '.' });
    await watch();
    await join('Steve');
    await timers.advance(INTERVAL - 1);
    assert.equal(asked.length, 1);
    await timers.advance(1);
    await timers.advance(INTERVAL - 1);
    assert.equal(asked.length, 2);
    await timers.advance(1);
    assert.equal(asked.length, 3);
    assert.equal(lines.filter(line => line.startsWith('Keep-warm: ping failed')).length, 2);
});

test('a ping leaves nothing in the history, the chat, the logs or the prompter', async () => {
    const { prompter, watch, timers, said, saved } = setup();
    await watch();
    await timers.advance(INTERVAL * 2);
    assert.deepEqual(said, []);
    assert.deepEqual(saved, []);
    assert.equal(prompter.most_recent_msg_time, 7);
    assert.equal(prompter.last_prompt_time, 7);
});

test('keep_warm_seconds 0, the default, does nothing', async () => {
    const { thinking, bot, watch, asked, timers, join } = setup({ seconds: 0 });
    await watch();
    await join('Steve');
    await timers.advance(INTERVAL * 3);
    assert.equal(asked.length, 0);
    assert.equal(bot.listenerCount('playerJoined'), 0);
    assert.equal(new Thinking({ profile: { thinking: {} } }).config.keep_warm_seconds, 0);
    assert.equal(thinking.warm.bot, null);
});
