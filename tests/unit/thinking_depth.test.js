// How deep a call thinks: every rule of depthFor, and its guest cap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { depthFor, failed } from '../../src/fork/thinking/depth.js';

const purposes = { conversation: 'normal', coding: 'deep', memory: 'normal', summary: 'quick' };
const level = (call) => depthFor({ purpose: 'conversation', who: 'owner', words: 'hello', ...call }, purposes).level;

test('the purpose gives the usual level', () => {
    assert.equal(level(), 'normal');
    assert.equal(level({ purpose: 'coding' }), 'deep');
    assert.equal(level({ purpose: 'summary' }), 'quick');
    assert.equal(level({ purpose: 'memory', words: 'think hard about it' }), 'normal');
});

test('the owner asks in words', () => {
    for (const words of ['Think hard about this', 'take your time', 'I want you to really think about it'])
        assert.equal(level({ words }), 'deepest', words);
    assert.equal(level({ words: 'I really think we need more wood' }), 'normal');
    for (const words of ['a quick plan', 'plan it quickly', 'don’t overthink the layout', 'short answer: which is best?'])
        assert.equal(level({ words, after: '!planStore', asked: true, asks: 2 }), 'normal', words);
    for (const words of ['Plan a storage room', 'how  should we do this', 'what’s the best way', 'why did it fail?', 'Organise the chests',
        'I just want you to plan the storage room', 'think about the roof', 'think it over', 'work out how many logs we need',
        'what do you suggest?', 'help me decide', 'suggest a colour for the door'])
        assert.equal(level({ words }), 'deep', words);
    for (const words of ['water the plants', 'rethinking', 'come here', 'just come here', 'I think we need more wood',
        'that did not work out', 'I suggest we go home', 'oak or birch? you decide', 'why did you stop?', 'I decided to fish'])
        assert.equal(level({ words }), 'normal', words);
});

test('the turn gives the signals', () => {
    assert.equal(level({ after: '!materialsPlan' }), 'deep');
    assert.equal(level({ after: '!inventory' }), 'normal');
    assert.equal(level({ asked: true, asks: 1 }), 'deep');
    assert.equal(level({ asked: true, asks: 2 }), 'deepest');
    assert.equal(level({ failures: 1 }), 'normal');
    assert.equal(level({ failures: 2 }), 'deep');
});

test('a turn nobody asked for goes by the signals alone', () => {
    assert.equal(level({ who: 'nobody', words: 'think hard and plan' }), 'normal');
    assert.equal(level({ who: 'nobody', failures: 2 }), 'deep');
    assert.equal(level({ who: 'nobody', asked: true, asks: 2 }), 'deepest');
});

test('a guest is never above normal', () => {
    for (const call of [{ words: 'think hard' }, { words: 'plan it' }, { asked: true, asks: 2 }, { failures: 5 },
        { after: '!planStore' }, { purpose: 'coding' }])
        assert.equal(level({ who: 'guest', ...call }), 'normal', JSON.stringify(call));
    assert.equal(level({ who: 'guest', purpose: 'summary' }), 'quick');
});

test('a result that says it did not work counts as a failure', () => {
    for (const result of ['Refused: no.', 'Could not find it.', 'Action output:\nFailed to place stone.', 'x\nCHECK FAILED: wrong'])
        assert.ok(failed(result), result);
    for (const result of ['You have 3 logs.', 'Thinking it through: x.', '', undefined])
        assert.ok(!failed(result), String(result));
});
