import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ageText, formatRecall, recallQuery, RECALL_HEADING } from '../../src/jarvis/memory/recall.js';

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const NOW = 1000 * DAY;
const here = { dimension: 'overworld', x: 0, y: 64, z: 0 };
const memory = (id, more = {}) => ({ id, kind: 'note', text: `memory ${id}`, position: null, updated_at: NOW, ...more });

test('the query is what the latest player said, without the name', () => {
    const turns = [
        { role: 'user', content: 'Steve: where is the farm' },
        { role: 'user', content: 'Alex: and the chest: the big one' },
        { role: 'assistant', content: 'Sir.' },
        { role: 'system', content: 'You died.' },
    ];
    assert.equal(recallQuery(turns), 'and the chest: the big one');
    assert.equal(turns[0].role, 'user', 'the turns are left in their order');
});

test('there is no query without a player turn, and a long one is cut', () => {
    assert.equal(recallQuery([]), '');
    assert.equal(recallQuery([{ role: 'system', content: 'hello' }]), '');
    assert.equal(recallQuery([{ role: 'user', content: `Steve: ${'a'.repeat(900)}` }]), 'a'.repeat(500));
});

test('nothing remembered gives nothing', () => {
    assert.equal(formatRecall({}), '');
    assert.equal(formatRecall({ pinned: [], hits: [], now: NOW, here }), '');
});

test('pinned and relevant memories are listed under their headings', () => {
    const text = formatRecall({
        pinned: [memory(3, { kind: 'preference', text: 'Spruce roofs, stone brick walls' })],
        hits: [memory(12, { kind: 'place', text: 'The iron farm is north of the base', updated_at: NOW - 3 * DAY,
            position: { dimension: 'overworld', x: 0, y: 64, z: -40 } })],
        now: NOW, here,
    });
    assert.equal(text, [
        RECALL_HEADING,
        'Pinned:',
        '- #3 preference: Spruce roofs, stone brick walls',
        'Possibly relevant now:',
        '- #12 place, 3 days ago, 40 blocks away: The iron farm is north of the base',
    ].join('\n'));
});

test('an empty list leaves its heading out, and a memory in both is shown once, pinned', () => {
    assert.doesNotMatch(formatRecall({ pinned: [memory(1)], now: NOW }), /Possibly relevant/);
    assert.doesNotMatch(formatRecall({ hits: [memory(1)], now: NOW }), /Pinned/);
    const both = formatRecall({ pinned: [memory(1)], hits: [memory(1)], now: NOW });
    assert.equal(both.match(/memory 1/g).length, 1);
    assert.doesNotMatch(both, /Possibly relevant/);
});

test('each memory is one line of at most 300 characters', () => {
    const text = formatRecall({ hits: [memory(1, { text: 'first\nsecond\r\n\n  third ' }), memory(2, { text: 'b'.repeat(900) })], now: NOW });
    const lines = text.split('\n');
    assert.equal(lines.length, 4);
    assert.match(lines[2], /: first second third$/);
    assert.equal(lines[3].split(': ')[1], `${'b'.repeat(297)}...`);
});

test('ages are written out', () => {
    const cases = [
        [-5000, 'just now'], [59000, 'just now'], [MINUTE, '1 minute ago'], [59 * MINUTE, '59 minutes ago'],
        [HOUR, '1 hour ago'], [23 * HOUR, '23 hours ago'], [DAY, '1 day ago'], [29 * DAY, '29 days ago'],
        [30 * DAY, '1 month ago'], [400 * DAY, '13 months ago'],
    ];
    for (const [ms, expected] of cases) assert.equal(ageText(ms), expected);
});

test('a distance is given only for a position in the dimension the bot is in', () => {
    const at = dimension => memory(1, { kind: 'place', position: { dimension, x: 1, y: 64, z: 0 } });
    const line = (hit, where) => formatRecall({ hits: [hit], now: NOW, here: where }).split('\n').at(-1);
    assert.equal(line(at('overworld'), here), '- #1 place, just now, 1 block away: memory 1');
    assert.equal(line(at('the_nether'), here), '- #1 place, just now: memory 1');
    assert.equal(line(at('overworld'), null), '- #1 place, just now: memory 1');
    assert.equal(line(memory(1), here), '- #1 note, just now: memory 1');
});
