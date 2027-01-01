// What history.js does for long-term memory: every turn is archived, and memory.json is replaced whole.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { setSettings } from '../../src/agent/settings.js';
import { History } from '../../src/agent/history.js';

const name = 'unit_test_memory_history';
const folder = `./bots/${name}`;
after(() => rmSync(folder, { recursive: true, force: true }));

const console_log = console.log, console_error = console.error;
console.log = console.error = () => {};
after(() => { console.log = console_log; console.error = console_error; });

function history(memory) {
    setSettings({ max_messages: 15 });
    return new History({ name, memory, self_prompter: { state: 0, isStopped: () => true } });
}

test('a turn is archived with the speaker apart from the words', async () => {
    const archived = [];
    const h = history({ archiveTurn: (...turn) => archived.push(turn) });
    await h.add('Steve', 'hello');
    await h.add(name, 'Sir.');
    await h.add('system', 'You died.');
    assert.deepEqual(archived, [['user', 'Steve', 'hello'], ['assistant', name, 'Sir.'], ['system', 'system', 'You died.']]);
    assert.equal(h.turns[0].content, 'Steve: hello');
});

test('a save replaces the file whole and leaves no temporary file', async () => {
    const h = history();
    h.memory = 'first, which is longer than what replaces it';
    await h.save();
    h.memory = 'second';
    await h.save();
    assert.equal(JSON.parse(readFileSync(h.memory_fp, 'utf8')).memory, 'second');
    assert.deepEqual(readdirSync(folder).sort(), ['histories', 'memory.json']);
});

test('a save that fails leaves the old file whole', async () => {
    const h = history();
    h.memory = 'kept';
    await h.save();
    // a folder where the temporary file goes: it cannot be written, even by root
    mkdirSync(`${h.memory_fp}.tmp`);
    h.memory = 'lost';
    await assert.rejects(h.save());
    assert.equal(JSON.parse(readFileSync(h.memory_fp, 'utf8')).memory, 'kept');
});
