import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Coder } from '../../src/agent/coder.js';
import { summarizeOutput } from '../../src/agent/action_manager.js';
import { findCheck, afterRun, finalSummary, newCheck, UNCHECKED, MAX_SUMMARY_CHARS } from '../../src/fork/code_check.js';

test('the CHECK lines are found anywhere in the output', () => {
    assert.deepEqual(findCheck('Placed 1 dirt.\n  CHECK PASSED: one\nthen CHECK FAILED: two\n'),
        { failed: 'then CHECK FAILED: two', passed: 'CHECK PASSED: one' });
    assert.deepEqual(findCheck('check passed: no\nCHECK PASSED without a colon'), { failed: null, passed: null });
});

test('a long summary keeps its ends and stays within the cap', () => {
    const { check } = afterRun(newCheck(), 'START' + 'x'.repeat(2 * MAX_SUMMARY_CHARS) + 'END', '', '');
    const summary = finalSummary(check);
    assert.equal(summary.length, MAX_SUMMARY_CHARS);
    assert.ok(summary.startsWith('START'));
    assert.ok(summary.endsWith(`END\n${UNCHECKED}`));
});

/**
 * Runs generateCode with a scripted model: each reply is what a program logs, or an Error it throws, or a function.
 * A string reply that starts with 'say:' is an answer with no code in it.
 */
async function generate(replies) {
    const bot = { output: '', interrupt_code: false, modes: { pause: () => {} } };
    const prompts = [];
    let asked = 0;
    const coder = Object.create(Coder.prototype);
    coder.abandoned_answer = null;
    coder.agent = {
        bot,
        history: { getHistory: () => [] },
        prompter: { promptCoding: (messages) => {
            prompts.push(messages);
            const i = asked++;
            const reply = replies[Math.min(i, replies.length - 1)];
            if (typeof reply === 'function') return Promise.resolve(reply(bot) ?? '```0```');
            if (typeof reply === 'string' && reply.startsWith('say:')) return Promise.resolve(reply);
            return Promise.resolve('```' + i + '```');
        } },
        actions: { getBotOutputSummary: () => {
            if (bot.interrupt_code) return '';
            const output = summarizeOutput(bot.output);
            bot.output = '';
            return output;
        } },
    };
    coder._stageCode = (code) => ({ src: code, src_lint_copy: code });
    coder._lintCode = () => null;
    coder._compileCode = (src) => ({
        main: () => {
            const reply = replies[Math.min(Number(src), replies.length - 1)];
            if (reply instanceof Error) throw reply;
            bot.output += reply + '\n';
        },
        unwrap: e => e,
    });
    const summary = await coder.generateCode({ getHistory: () => [] });
    return { summary, prompts, asked };
}

const lastMessage = (prompt) => prompt[prompt.length - 1].content;

test('a passed check ends it, with the summary as before', async () => {
    const { summary, asked } = await generate(['CHECK PASSED: 3 of 3']);
    assert.equal(asked, 1);
    assert.equal(summary, 'Agent wrote this code: \n```0```\nCode Output:\nAction output:\nCHECK PASSED: 3 of 3\n');
});

test('a failed check is fed back, and the fix is reported with what came before it', async () => {
    const { summary, prompts, asked } = await generate(['CHECK FAILED: 2 of 3', 'CHECK PASSED: 3 of 3']);
    assert.equal(asked, 2);
    assert.match(lastMessage(prompts[1]), /CHECK FAILED: 2 of 3/);
    assert.match(lastMessage(prompts[1]), /puts right what differs, not the whole task again/);
    assert.equal(prompts[1][prompts[1].length - 2].role, 'assistant');
    assert.match(summary, /2 of 3[\s\S]*3 of 3/);
    assert.doesNotMatch(summary, /task is not done/);
});

test('a check that fails until the attempts run out is said plainly', async () => {
    const { summary, asked } = await generate(['CHECK FAILED: 2 of 3']);
    assert.equal(asked, 5);
    assert.ok(summary.endsWith('\nThe check failed, so the task is not done: CHECK FAILED: 2 of 3'));
});

test('a failed check wins over a passed one', async () => {
    const { asked } = await generate(['CHECK PASSED: walls\nCHECK FAILED: roof', 'CHECK PASSED: roof']);
    assert.equal(asked, 2);
});

test('a program without a check is followed by one that verifies', async () => {
    const { summary, prompts, asked } = await generate(['Placed 3 dirt.', 'CHECK PASSED: 3 of 3']);
    assert.equal(asked, 2);
    assert.match(lastMessage(prompts[1]), /SHORT program that only reads the result back/);
    assert.match(summary, /Placed 3 dirt[\s\S]*3 of 3/);
    assert.ok(!summary.includes(UNCHECKED));
});

test('the verification is asked for once', async () => {
    const { summary, asked } = await generate(['Placed 3 dirt.', 'Looked around.']);
    assert.equal(asked, 2);
    assert.match(summary, /Placed 3 dirt[\s\S]*Looked around/);
    assert.ok(summary.endsWith(`\n${UNCHECKED}`));
});

test('a verification answered without code does not lose what ran', async () => {
    const { summary } = await generate(['Placed 3 dirt.', 'say: it is done']);
    assert.match(summary, /Placed 3 dirt/);
    assert.ok(summary.endsWith(`\n${UNCHECKED}`));
});

test('an interrupt during the verification request ends it at once', async () => {
    const { summary, asked } = await generate(['Placed 3 dirt.', (bot) => { bot.interrupt_code = true; }]);
    assert.equal(asked, 2);
    assert.equal(summary, null);
});

test('a thrown error is fed back as before, and that run is reported too', async () => {
    const { summary, prompts } = await generate([new Error('no dirt'), 'CHECK PASSED: 3 of 3']);
    assert.match(lastMessage(prompts[1]), /CODE EXECUTION THREW ERROR: Error: no dirt\n Please try again:/);
    assert.match(summary, /no dirt[\s\S]*3 of 3/);
});

test('programs that only throw end with the attempts running out', async () => {
    const { summary, asked } = await generate([new Error('no dirt')]);
    assert.equal(asked, 5);
    assert.ok(summary.endsWith('\nCode generation failed after 5 attempts.'));
});
