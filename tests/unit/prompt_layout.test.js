import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Prompter } from '../../src/models/prompter.js';
import settings, { setSettings } from '../../src/agent/settings.js';
import { describeSent, warnPerTurnPlaceholders, withContext } from '../../src/fork/prompt_layout.js';
import { strictFormat } from '../../src/utils/text.js';

const CONTEXT = 'Stats: health 20/20.';
const user = content => ({ role: 'user', content });
const assistant = content => ({ role: 'assistant', content });
const occurrences = (turns, text) => turns.map(turn => turn.content).join('\n').split(text).length - 1;

test('the context ends up last and once after strictFormat, and the turns are untouched', () => {
    const cases = {
        'ends in a user turn': [user('hi'), assistant('Sir.'), user('come here')],
        'ends in an assistant turn': [user('hi'), assistant('Sir.')],
        'empty history': [],
    };
    for (const [name, turns] of Object.entries(cases)) {
        const before = structuredClone(turns);
        // twice, as a retry does: nothing carries over
        for (let attempt = 0; attempt < 2; attempt++) {
            const sent = strictFormat(withContext(turns, CONTEXT));
            assert.equal(sent.at(-1).role, 'user', name);
            assert.ok(sent.at(-1).content.endsWith(`SYSTEM: ${CONTEXT}`), name);
            assert.equal(occurrences(sent, CONTEXT), 1, name);
            assert.deepEqual(turns, before, name);
        }
    }
});

test('the context is shown after the system prompt, and only when there is one', () => {
    assert.equal(describeSent('system', null), 'system');
    assert.match(describeSent('system', CONTEXT), /^system\n\n--- sent after the conversation ---\nStats/);
});

test('per-turn placeholders left in conversing are warned about', () => {
    const warnings = [];
    const warn = message => warnings.push(message);
    warnPerTurnPlaceholders({ name: 'a', conversing: 'x $STATS' }, warn);
    warnPerTurnPlaceholders({ name: 'b', conversing: 'x $MEMORY', conversing_context: '$STATS' }, warn);
    assert.equal(warnings.length, 0);
    warnPerTurnPlaceholders({ name: 'c', conversing: '$STATS $SELF_PROMPT', conversing_context: '$INVENTORY' }, warn);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /\$STATS, \$SELF_PROMPT/);
});

// promptConvo on a stand-in Prompter whose model edits its turns as lmstudio does, and fails the first time
async function prompt(t, profile, turns) {
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    const requests = [];
    const logged = [];
    const prompter = {
        agent: { name: 'bot' },
        profile,
        checkCooldown: () => Promise.resolve(),
        replaceStrings: template => Promise.resolve(template),
        chat_model: {
            sendRequest(sentTurns, system) {
                requests.push({ system, turns: sentTurns, sent: structuredClone(strictFormat(sentTurns)) });
                if (requests.length === 1) throw new Error('first try fails');
                return Promise.resolve('Sir.');
            },
        },
        _saveLog: (...args) => logged.push(args),
    };
    assert.equal(await Prompter.prototype.promptConvo.call(prompter, turns), 'Sir.');
    return { requests, logged, prompter };
}

test('promptConvo appends the context afresh on every try and keeps it out of the turns', async t => {
    const turns = [user('come here')];
    const { requests, logged, prompter } = await prompt(t, { conversing: 'persona', conversing_context: CONTEXT }, turns);
    assert.equal(requests.length, 2);
    for (const request of requests) {
        assert.equal(request.system, 'persona');
        assert.deepEqual(request.sent, [user(`come here\nSYSTEM: ${CONTEXT}`)]);
    }
    assert.deepEqual(turns, [user('come here')]);
    assert.equal(prompter.last_system_prompt, describeSent('persona', CONTEXT));
    assert.equal(logged[0][0], prompter.last_system_prompt);
    assert.deepEqual(logged[0][1], [user('come here')]);
});

test('without conversing_context promptConvo sends the caller\'s turns as before', async t => {
    const turns = [user('come here')];
    const { requests, prompter } = await prompt(t, { conversing: 'persona' }, turns);
    assert.equal(requests[1].turns, turns);
    assert.equal(prompter.last_system_prompt, 'persona');
});

test('the example profile keeps its system prompt the same from turn to turn', () => {
    const profile = JSON.parse(readFileSync(new URL('../../profiles/jarvis.json', import.meta.url), 'utf8'));
    const warnings = [];
    warnPerTurnPlaceholders(profile, message => warnings.push(message));
    assert.deepEqual(warnings, []);

    // the placeholders replaceStrings replaces, read from its source
    const source = readFileSync(new URL('../../src/models/prompter.js', import.meta.url), 'utf8');
    const known = new Set([...source.matchAll(/replaceAll\(\s*'(\$[A-Z_]+)'/g)].map(match => match[1]));
    const used = (profile.conversing + profile.conversing_context).match(/\$[A-Z_]+/g);
    assert.deepEqual(used.filter(placeholder => !known.has(placeholder)), []);
    for (const placeholder of ['$COMMAND_DOCS', '$MEMORY'])
        assert.ok(profile.conversing.includes(placeholder), placeholder);
    for (const placeholder of ['$SELF_PROMPT', '$EXAMPLES', '$RECALL', '$STATS', '$INVENTORY'])
        assert.ok(profile.conversing_context.includes(placeholder), placeholder);

    for (const paragraph of [/^You are Jarvis, the AI butler/, /\n\nManner: composed/, /\nIn your manner: "Right away, sir\."/, /\n\nConduct: You serve/])
        assert.match(profile.conversing, paragraph);
    assert.equal(profile.name, 'BOT_ACCOUNT_NAME'); // filled in at deploy
    assert.ok(profile.conversing.includes('$OWNER'));
    assert.equal(profile.thinking.levels.normal.reasoning_effort, 'low');
    // one effort for both: a change of it makes the model server read the whole prompt again
    assert.equal(profile.thinking.levels.quick.reasoning_effort, profile.thinking.levels.normal.reasoning_effort);
    assert.equal(profile.thinking.levels.quick.thinking_budget_tokens, 0);
});

test('$RECALL changes every turn, so it is warned about in conversing', () => {
    const warnings = [];
    warnPerTurnPlaceholders({ name: 'a', conversing: 'x $RECALL', conversing_context: 'y' }, message => warnings.push(message));
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /\$RECALL/);
});

test('$OWNER is the first player listened to, or a description without one, and may stay in conversing', async t => {
    const before = { ...settings };
    t.after(() => setSettings(before));
    const fill = () => Prompter.prototype.replaceStrings.call({ agent: { name: 'Bot' } }, 'For $OWNER.', []);
    setSettings({ only_chat_with: ['Steve', 'Alex'] });
    assert.equal(await fill(), 'For Steve.');
    setSettings({ only_chat_with: [] });
    assert.equal(await fill(), 'For the player you answer to.');

    const warnings = [];
    warnPerTurnPlaceholders({ name: 'a', conversing: '$OWNER', conversing_context: 'y' }, message => warnings.push(message));
    assert.deepEqual(warnings, []);
});

test('$RECALL is filled from long-term memory as it is written, and with nothing without one', async () => {
    const fill = agent => Prompter.prototype.replaceStrings.call({ agent }, '[$RECALL]', []);
    assert.equal(await fill({ name: 'Bot', memory: { recallFor: () => Promise.resolve('costs $5 $& $STATS') } }), '[costs $5 $& $STATS]');
    assert.equal(await fill({ name: 'Bot' }), '[]');
});
