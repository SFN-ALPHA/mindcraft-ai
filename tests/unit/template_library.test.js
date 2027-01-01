import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deleteTemplate, listTemplates, loadTemplate, normalizeName, saveTemplate, templateDir } from '../../src/fork/templates/library.js';
import { captureTemplate } from '../../src/fork/templates/template.js';
import { buildCommand, getCommand, getCommandDocs, isAction } from '../../src/agent/commands/index.js';

// templates are kept under ./bots, so the tests work in a directory of their own
const start_dir = path.resolve('.');
let dir;
before(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-templates-'));
    globalThis.process.chdir(dir);
});
after(() => {
    globalThis.process.chdir(start_dir);
    rmSync(dir, { recursive: true, force: true });
});

const make = (name, block = 'stone') => captureTemplate(() => ({ name: block, properties: {} }),
    { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { name });

test('names are lowercased, spaces become underscores, and anything that could leave the directory is refused', () => {
    assert.equal(normalizeName('Small Barn'), 'small_barn');
    assert.equal(normalizeName('a'.repeat(48)), 'a'.repeat(48));
    assert.equal(normalizeName('hut-2'), 'hut-2');
    const bad = ['../x', 'a/b', 'a\\b', '.hidden', '..', '', ' ', '_a', '-a', 'a'.repeat(49), 'a\0b', 'a\n', 'a.json', 'ä', undefined, 5];
    for (const name of bad) {
        assert.throws(() => normalizeName(name), /not a valid template name/, JSON.stringify(name));
        assert.throws(() => loadTemplate('bot', name), /not a valid template name/);
        assert.throws(() => deleteTemplate('bot', name), /not a valid template name/);
    }
    assert.throws(() => saveTemplate('bot', make('../x')), /not a valid template name/);
    assert.equal(existsSync('bots'), false);
});

test('bot names that could leave the directory are refused', () => {
    assert.equal(templateDir('andy'), path.join('bots', 'andy', 'templates'));
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'a..b', undefined])
        assert.throws(() => templateDir(name), /not a valid bot name/, JSON.stringify(name));
});

test('saves all at once, and only replaces when told to', () => {
    saveTemplate('saver', make('My Hut'));
    assert.deepEqual(readdirSync(templateDir('saver')), ['my_hut.json']);
    assert.equal(loadTemplate('saver', 'My Hut').name, 'my_hut');
    assert.throws(() => saveTemplate('saver', make('my_hut', 'dirt')), /already a template called my_hut/);
    assert.deepEqual(loadTemplate('saver', 'my_hut').palette, ['stone']);
    saveTemplate('saver', make('my_hut', 'dirt'), { replace: true });
    assert.deepEqual(loadTemplate('saver', 'my_hut').palette, ['dirt']);
    assert.deepEqual(readdirSync(templateDir('saver')), ['my_hut.json']);
    assert.throws(() => saveTemplate('saver', { ...make('bad'), blocks: [] }), /not valid/);
    assert.deepEqual(readdirSync(templateDir('saver')), ['my_hut.json']);
});

test('deleting moves a template to the trash', () => {
    saveTemplate('deleter', make('hut'));
    const content = readFileSync(path.join(templateDir('deleter'), 'hut.json'), 'utf8');
    const trashed = deleteTemplate('deleter', 'hut');
    assert.match(trashed, /\.trash[/\\]hut-\d+\.json$/);
    assert.equal(readFileSync(trashed, 'utf8'), content);
    assert.deepEqual(listTemplates('deleter'), []);
    assert.throws(() => deleteTemplate('deleter', 'hut'), /no template called hut/);
    assert.throws(() => loadTemplate('deleter', 'hut'), /no template called hut/);
});

test('a damaged file is listed as unreadable and loading it says why', () => {
    assert.deepEqual(listTemplates('reader'), []);
    saveTemplate('reader', make('good'));
    writeFileSync(path.join(templateDir('reader'), 'broken.json'), '{ "format": 1,');
    writeFileSync(path.join(templateDir('reader'), 'short.json'), JSON.stringify({ ...make('short'), blocks: [[1, 0]] }));
    const list = listTemplates('reader');
    assert.deepEqual(list.map(t => t.name), ['broken', 'good', 'short']);
    assert.match(list[0].error, /not valid JSON/);
    assert.deepEqual(list[1].size, { x: 2, y: 1, z: 1 });
    assert.equal(list[1].blocks, 2);
    assert.match(list[2].error, /add up to 1 blocks/);
    assert.throws(() => loadTemplate('reader', 'short'), /Template short can't be read: the runs add up/);
});

test('the template commands are queries, are documented, and answer with a sentence when they fail', () => {
    const names = ['captureTemplate', 'listTemplates', 'describeTemplate', 'compareTemplate', 'deleteTemplate'];
    const docs = getCommandDocs({});
    for (const name of names) {
        assert.equal(isAction(name), false);
        assert.ok(docs.includes(`\n${name}: `), name);
    }
    assert.deepEqual(buildCommand('describeTemplate', { name: 'hut' }).args, ['hut', -1]);

    const agent = { name: 'commander', bot: {
        game: { dimension: 'minecraft:overworld' },
        registry: { itemsByName: { stone: {} } },
        blockAt: () => ({ name: 'stone', getProperties: () => ({}) }),
    } };
    const run = (name, ...args) => getCommand(name).perform(agent, ...args);
    assert.match(run('listTemplates'), /no templates yet/);
    assert.match(run('captureTemplate', 'Hut', 0, 0, 0, 1, 0, 0, false), /Saved template "hut": 2 x 1 x 1 .*2 blocks\. Materials: 2 stone/);
    assert.match(run('captureTemplate', 'hut', 0, 0, 0, 1, 0, 0, false), /Could not capture the template: There is already/);
    assert.match(run('describeTemplate', 'hut', -1), /layer 0:\nAA/);
    assert.match(run('compareTemplate', 'hut'), /matches the template/);
    agent.bot.game.dimension = 'the_end';
    assert.match(run('compareTemplate', 'hut'), /captured in overworld and you are in the_end/);
    assert.match(run('describeTemplate', '../hut', -1), /Could not describe the template: .*not a valid template name/);
    assert.match(run('listTemplates'), /- hut: 2 x 1 x 1, 2 blocks/);
    assert.match(run('deleteTemplate', 'hut'), /Deleted/);
    assert.match(run('deleteTemplate', 'hut'), /Could not delete the template: There is no template called hut/);
});

test('many templates are listed by group, and a word picks the ones to list', async () => {
    const { listText } = await import('../../src/fork/commands/templates.js');
    const one = (name) => ({ name, size: { x: 5, y: 4, z: 5 }, blocks: 60, at: '2027-01-01' });
    const few = [one('hut'), one('barn')];
    assert.match(listText(few), /^TEMPLATES\n- hut: 5 x 4 x 5, 60 blocks.*\n- barn/);
    const many = [...few, ...Array.from({ length: 30 }, (_, i) => one(`vanilla_village_plains_house_${i}`)),
        ...Array.from({ length: 3 }, (_, i) => one(`vanilla_village_desert_pen_${i}`))];
    const listed = listText(many);
    assert.match(listed, /^TEMPLATES \(35, too many to list each\)/);
    assert.match(listed, /\n- hut: /);
    assert.match(listed, /\n- vanilla_village_plains\.\.\.: 30 templates/);
    assert.match(listed, /\n- vanilla_village_desert_pen_2: /);
    assert.ok(listed.length < 900, `${listed.length} characters`);
    assert.match(listText(many, 'Desert'), /^TEMPLATES\n- vanilla_village_desert_pen_0/);
    assert.equal(listText(many, 'castle'), 'No template has "castle" in its name.');
    assert.match(listText([]), /no templates yet/);
});
