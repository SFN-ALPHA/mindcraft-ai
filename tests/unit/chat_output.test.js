// What of the model's reply reaches the chat, on the agent's own command loop with a stand-in bot and a scripted model.
import { test as nodeTest, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '../../src/agent/agent.js';
import { ActionManager } from '../../src/agent/action_manager.js';
import { SelfPrompter } from '../../src/agent/self_prompter.js';
import { History } from '../../src/agent/history.js';
import { setSettings } from '../../src/agent/settings.js';
import { serverProxy } from '../../src/agent/mindserver_proxy.js';
import { commandBlock, parseCommandBlock } from '../../src/agent/commands/index.js';
import { Access } from '../../src/fork/access/service.js';
import { splitWhisper, hasToolMarkup, holdsTextBack, resultSentence, TOOL_MARKUP_NOTICE,
    Pacer, setPacer } from '../../src/fork/chat.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-chat-output-'));
after(() => rmSync(root, { recursive: true, force: true }));

serverProxy.socket = { emit() {} };
for (const method of ['log', 'warn', 'error']) console[method] = () => {};
const test = (name, fn) => nodeTest(name, { timeout: 20_000 }, fn);

const who = commandBlock('whoCanTalk');
const end = commandBlock('endGoal');
const TOOL_CALL = '<tool_call> <function=command> {"name": "whoCanTalk"}';
const ANSWER = 'Owner: Steve. Guests: none.';

function makeAgent({ show_command_syntax = 'none', max_commands = -1 } = {}) {
    setSettings({ only_chat_with: ['Steve'], language: 'en', max_commands, show_command_syntax, listen_cooldown: 0 });
    const bot = new EventEmitter();
    Object.assign(bot, { players: {}, output: '', interrupt_code: false, whispers: [] });
    bot.modes = { behavior_log: '', flushBehaviorLog: () => '', unPauseAll() {}, isOn: () => false };
    bot.whisper = (to, message) => bot.whispers.push([to, message]);
    setPacer(bot, new Pacer({ burst: Infinity })); // what is said is looked at as soon as it is said
    const agent = new Agent();
    Object.assign(agent, { name: 'Helper', bot, shut_up: false, bot_messages: [], player_messages: [], timers: [],
        prompting: 0, prompts_started: 0, prompts_finished: 0 });
    agent.turns = [];
    const kept = Object.assign(Object.create(History.prototype), { agent, name: 'Helper', turns: [], max_messages: Infinity });
    agent.history = { add: (name, content, turn) => { agent.turns.push([name, content]); return kept.add(name, content, turn); },
        save() {}, memory: '', getHistory: () => kept.getHistory() };
    agent.actions = new ActionManager(agent);
    agent.self_prompter = new SelfPrompter(agent);
    agent.access = Access.start(agent, { dir: mkdtempSync(path.join(root, 'bot-')) });
    agent.script = [];
    agent.asked = 0;
    agent.prompter = { promptConvo: () => { agent.asked++; return Promise.resolve(agent.script.shift() ?? 'done'); } };
    return agent;
}

const heard = (agent) => agent.bot.whispers.map(([, message]) => message);
const own = (agent) => agent.turns.filter(([name]) => name === 'Helper').map(([, content]) => content);
const results = (agent) => agent.turns.filter(([name]) => name === 'system').map(([, content]) => content);

test('a whisper that fits is one part, up to the exact limit', () => {
    const room = 256 - '/tell Steve '.length;
    assert.deepEqual(splitWhisper('hello there', 'Steve'), ['hello there']);
    assert.deepEqual(splitWhisper('a'.repeat(room), 'Steve'), ['a'.repeat(room)]);
    assert.deepEqual(splitWhisper('a'.repeat(room + 1), 'Steve'), ['a'.repeat(room), 'a']);
    assert.deepEqual(splitWhisper('', 'Steve'), []);
});

test('a long whisper is cut at spaces, and a word that does not fit is cut hard', () => {
    // '/tell Alex ' leaves 10 of 21
    assert.deepEqual(splitWhisper('test it with teeth', 'Alex', 21), ['test it', 'with teeth']);
    assert.deepEqual(splitWhisper('aaaaaaaaaa bb', 'Alex', 21), ['aaaaaaaaaa', 'bb']);
    assert.deepEqual(splitWhisper('go abcdefghijklmnopqrstuvwxy now', 'Alex', 21),
        ['go', 'abcdefghij', 'klmnopqrst', 'uvwxy now']);
    assert.deepEqual(splitWhisper('abcdefghi\u{1F600}z', 'Alex', 21), ['abcdefghi', '\u{1F600}z']);
});

test('each recipient\'s name takes its own room', async () => {
    const message = Array(100).fill('word').join(' ');
    const names = ['Al', 'A_much_longer_name'];
    for (const name of names) {
        const parts = splitWhisper(message, name);
        assert.ok(parts.every(part => `/tell ${name} ${part}`.length <= 256));
        assert.equal(parts.join(' '), message);
    }
    const agent = makeAgent();
    setSettings({ only_chat_with: names, language: 'en' });
    agent.access = undefined;
    await agent.openChat(message);
    assert.deepEqual(agent.bot.whispers, names.flatMap(name => splitWhisper(message, name).map(part => [name, part])));
});

test('tool-call markup is found, and prose and a command block are not taken for it', () => {
    for (const reply of [TOOL_CALL, 'Right.\n<tool_call>\n{"name": "stats"}\n</tool_call>', '<function=stats>', 'x </tool_call>',
        '<function_call>{}</function_call>']) assert.equal(hasToolMarkup(reply), true, reply);
    for (const reply of ['I have 3 < 5 logs and > 2 planks.', 'The function of a hopper is to move items, sir.',
        'Say <name> and I will call a tool.', `Here.\n${who}`]) assert.equal(hasToolMarkup(reply), false, reply);
});

test('which commands leave the text before them unsaid', () => {
    const named = (commandName) => ({ commandName });
    assert.equal(holdsTextBack(named('!whoCanTalk'), false, true), true);
    assert.equal(holdsTextBack(named('!whoCanTalk'), false, false), false);
    assert.equal(holdsTextBack(named('!endGoal'), true, true), false);
    for (const slow of ['!goToPlace', '!placeExact', '!repairBuild'])
        assert.equal(holdsTextBack(named(slow), false, true), false, slow);
    assert.equal(holdsTextBack(parseCommandBlock('```command\nnot json\n```'), false, true), false);
});

test('a command written as a tool call is not said, and the model is asked again', async () => {
    const agent = makeAgent();
    agent.script = [`Let me see. ${TOOL_CALL}`, who, 'Only you, sir.'];
    assert.equal(await agent.handleMessage('Steve', 'who can talk to you?'), true);
    assert.deepEqual(heard(agent), ['Only you, sir.']);
    assert.deepEqual(own(agent), [`Let me see. ${TOOL_CALL}`, who, 'Only you, sir.']);
    assert.deepEqual(results(agent), [TOOL_MARKUP_NOTICE, ANSWER]);
});

test('a model that keeps writing tool calls stops at the limit of responses', async () => {
    const agent = makeAgent({ max_commands: 3 });
    agent.script = Array(8).fill(TOOL_CALL);
    await agent.handleMessage('Steve', 'who?');
    assert.deepEqual([agent.asked, heard(agent)], [3, []]);
});

test('text before a command that answers at once is neither said nor kept', async () => {
    const agent = makeAgent();
    agent.script = [`Only you, sir. ${who}`, 'Just you.'];
    await agent.handleMessage('Steve', 'who can talk to you?');
    assert.deepEqual(heard(agent), ['Just you.']);
    assert.deepEqual(own(agent), [who, 'Just you.']);
    assert.deepEqual(results(agent), [ANSWER]);
});

test('an empty reply after a command leaves its result to be said, once', async () => {
    const agent = makeAgent();
    agent.script = [`Only you, sir. ${who}`, ''];
    await agent.handleMessage('Steve', 'who?');
    assert.deepEqual(heard(agent), [ANSWER]);
    assert.deepEqual(results(agent), [ANSWER]);
    // the test above has the other case: a reply that is not empty is all that is said
    agent.script = [''];
    await agent.handleMessage('Steve', 'and now?');
    assert.deepEqual(heard(agent), [ANSWER]);
});

test('a long result is said as its first line, cut at a space', () => {
    assert.equal(resultSentence('\nINVENTORY\n- oak_log: 3\n'), 'INVENTORY');
    assert.equal(resultSentence('x'.repeat(200)), 'x'.repeat(200));
    const said = resultSentence(`${Array(60).fill('word').join(' ')}\nmore`);
    assert.ok(said.length <= 200);
    assert.match(said, /^(word )+word\.\.\.$/);
    assert.equal(resultSentence('y'.repeat(300)), 'y'.repeat(197) + '...');
});

test('an empty reply that a newer question caused says nothing', async () => {
    const agent = makeAgent();
    const replies = [who, ''];
    agent.prompter = { promptConvo: () => {
        const reply = replies.shift();
        if (reply === '') agent.prompts_started++; // as a newer question does
        return Promise.resolve(reply);
    } };
    await agent.handleMessage('Steve', 'who?');
    assert.deepEqual(heard(agent), []);
});

test('the note of the command used is still shown', async () => {
    const agent = makeAgent({ show_command_syntax: 'shortened' });
    agent.script = [`Only you, sir. ${who}`, 'Just you.'];
    await agent.handleMessage('Steve', 'who?');
    assert.deepEqual(heard(agent), ['*used whoCanTalk*', 'Just you.']);
});

test('text before an action is said', async () => {
    const agent = makeAgent();
    agent.script = [`Stopping the goal. ${end}`, 'Stopped.'];
    await agent.handleMessage('Steve', 'stop that');
    assert.deepEqual(heard(agent), ['Stopping the goal.', 'Stopped.']);
    assert.equal(own(agent)[0], `Stopping the goal. ${end}`);
});

test('with a goal running a player\'s turn has one response, whose text is said', async () => {
    const agent = makeAgent();
    agent.self_prompter.isActive = () => true;
    agent.script = [`Let me check. ${who}`];
    await agent.handleMessage('Steve', 'who?');
    assert.deepEqual([agent.asked, heard(agent), own(agent)], [1, ['Let me check.'], [`Let me check. ${who}`]]);
});

test('a refused command is not shown as used, nor is what was said ahead of it', async () => {
    const agent = makeAgent({ show_command_syntax: 'shortened' });
    agent.access.allow('Alex');
    agent.access.said('Alex');
    agent.script = [`Done, Alex. ${commandBlock('remember', { text: 'a thing' })}`, 'I can\'t do that for you.'];
    await agent.handleMessage('Alex', 'remember a thing');
    assert.deepEqual(agent.bot.whispers.filter(([to]) => to === 'Steve'), [['Steve', 'I can\'t do that for you.']]);
    assert.match(results(agent)[0], /^Refused: Alex is a guest/);
    assert.equal(own(agent)[0], commandBlock('remember', { text: 'a thing' }));
});

test('a refusal that the model says nothing of is said', async () => {
    const agent = makeAgent();
    agent.access.allow('Alex');
    agent.access.said('Alex');
    agent.script = [`Done, Alex. ${commandBlock('remember', { text: 'a thing' })}`, ''];
    await agent.handleMessage('Alex', 'remember a thing');
    const toSteve = agent.bot.whispers.filter(([to]) => to === 'Steve').map(([, message]) => message);
    assert.deepEqual(toSteve, [resultSentence(results(agent)[0])]);
    assert.match(toSteve[0], /^Refused: Alex is a guest/);
});
