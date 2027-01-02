// The template editing commands with a made-up bot: read from a model's or a player's message, and answered.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import path from 'node:path';
import minecraftData from 'minecraft-data';
import { commandBlock, executeCommand, isAction, parseCommandBlock, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { refusalFor } from '../../src/fork/access/policy.js';
import { templateEditCommands } from '../../src/fork/commands/template_edit.js';
import { loadTemplate, saveTemplate } from '../../src/fork/templates/library.js';
import { blockAt, captureTemplate } from '../../src/fork/templates/template.js';

const start = process.cwd();
const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-template-edit-'));
process.chdir(dir);
after(() => {
    process.chdir(start);
    rmSync(dir, { recursive: true, force: true });
});

const agent = { name: 'Jarvis', bot: { registry: minecraftData('26.1') } };
const run = (name, params) => executeCommand(agent, parseCommandBlock(commandBlock(name, params)));
const typed = (message) => executeCommand(agent, parseLegacyCommand(message));

test('a design is started, drawn, set and swapped, and every answer says what changed and what is wrong', async () => {
    assert.equal(await run('newTemplate', { name: 'hut', size_x: 3, size_y: 3, size_z: 3 }),
        'Made an empty template.\nTemplate "hut": 3 x 3 x 3 (x by y by z), 0 blocks.\nNo problems found.');
    assert.equal(await run('templateSet', { name: 'hut', x1: 0, y1: 0, z1: 0, x2: 2, y2: 0, z2: 2, block: 'cobblestone' }),
        'Set 9 cells to cobblestone: 9 were air.\nTemplate "hut": 3 x 3 x 3 (x by y by z), 9 blocks.\nNo problems found.');
    const drawn = await run('templateLayer', {
        name: 'hut', y: 1, rows: 'AAA/A.A/ADA', legend: 'A=oak_planks D=oak_door[facing=north]',
    });
    assert.equal(drawn, 'Set 8 cells: 8 were air. 1 cell already held it.\n' +
        'Legend read as A=oak_planks D=oak_door[facing=north,half=lower,hinge=left,open=false,powered=false]\n' +
        'Template "hut": 3 x 3 x 3 (x by y by z), 17 blocks.\n' +
        '1 problem:\n- (1, 1, 2): the upper half of this oak_door is missing above it.');
    assert.match(await run('templateReplace', { name: 'hut', from: 'oak_planks', to: 'spruce_planks' }),
        /^Replaced 7 cells of oak_planks with spruce_planks\./);
    assert.equal(await run('templateReplace', { name: 'hut', from: 'cobblestone', to: 'cobblestone' }),
        'Nothing changed. All 9 cells of cobblestone are cobblestone already.\n' +
        'Template "hut": 3 x 3 x 3 (x by y by z), 17 blocks.\n' +
        '1 problem:\n- (1, 1, 2): the upper half of this oak_door is missing above it.');
    assert.match(await run('templateResize', { name: 'hut', west: 1, up: 1 }),
        /^Added 21 cells of air and cut off 0 cells\. What was there has moved: x by 1\.\nTemplate "hut": 4 x 4 x 3/);
    assert.match(await run('templateTurn', { name: 'hut', quarter_turns: 1 }), /^Turned 1 quarter turn clockwise\.\nTemplate "hut": 3 x 4 x 4/);
    assert.match(await run('checkTemplate', { name: 'hut' }), /^Template "hut": .*\n1 problem:/);
    assert.equal(loadTemplate('Jarvis', 'hut').captured.dimension, 'overworld');
});

test('a layer typed by a player carries commas, brackets, slashes and spaces through the parser', async () => {
    const message = '!templateLayer("parsed", 0, "AB~/._A", "A=oak_stairs[facing=east, half=top], B=glass_pane[east=true,west=true]", 1)';
    assert.deepEqual(parseLegacyCommand(message).args,
        ['parsed', 0, 'AB~/._A', 'A=oak_stairs[facing=east, half=top], B=glass_pane[east=true,west=true]', 1]);
    await typed('!newTemplate("parsed", 3, 2, 2)');
    assert.match(await typed(message), /^Set 8 cells: 8 were air\./);
    const template = loadTemplate('Jarvis', 'parsed');
    assert.equal(blockAt(template, 2, 1, 1).properties.half, 'top');
    assert.equal(blockAt(template, 1, 1, 0).properties.west, true);
    assert.equal(blockAt(template, 1, 1, 1).name, 'structure_void');
    const model = parseCommandBlock(commandBlock('templateLayer', { name: 'parsed', y: 0, rows: 'AAA\nAAA', legend: 'A=stone' }));
    assert.deepEqual(model.args, ['parsed', 0, 'AAA\nAAA', 'A=stone', -1]);
    assert.match(await executeCommand(agent, model), /^Set 6 cells: /);
});

test('mistakes are answered with a sentence, and a structure of the game is only changed as a copy', async () => {
    const structure = captureTemplate(() => ({ name: 'stone', properties: {} }), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 },
        { name: 'vanilla_stone' });
    structure.notes = 'Imported from the game\'s own structure files, so it has no place in the world.';
    saveTemplate('Jarvis', structure);
    const refused = /structure of the game.*copyTemplate/;
    assert.match(await run('templateReplace', { name: 'vanilla_stone', from: 'stone', to: 'dirt' }), refused);
    assert.match(await run('templateTurn', { name: 'vanilla_stone', quarter_turns: 1 }), refused);
    assert.match(await run('copyTemplate', { from: 'vanilla_stone', to: 'My Stone' }), /^Copied "vanilla_stone"\.\nTemplate "my_stone"/);
    assert.match(await run('templateReplace', { name: 'my_stone', from: 'stone', to: 'dirt' }), /^Replaced 1 cell of stone with dirt/);

    assert.match(await run('copyTemplate', { from: 'vanilla_stone', to: 'my_stone' }), /already a template called my_stone/);
    assert.match(await run('newTemplate', { name: 'my_stone', size_x: 1, size_y: 1, size_z: 1 }), /already a template called my_stone/);
    assert.match(await run('newTemplate', { name: '../x', size_x: 1, size_y: 1, size_z: 1 }), /not a valid template name/);
    assert.match(await run('templateSet', { name: 'nothing', x1: 0, y1: 0, z1: 0, x2: 0, y2: 0, z2: 0, block: 'stone' }),
        /no template called nothing/);
    assert.match(await run('templateSet', { name: 'my_stone', x1: 5, y1: 0, z1: 0, x2: 0, y2: 0, z2: 0, block: 'stone' }), /reaches outside/);
});

test('a design has no place to compare with, and says what of it will be left out', async () => {
    await typed('!newTemplate("signed", 2, 1, 1)');
    assert.equal(await run('templateSet', { name: 'signed', x1: 0, y1: 0, z1: 0, x2: 0, y2: 0, z2: 0, block: 'oak_sign' }),
        'Set 1 cell to oak_sign[rotation=8,waterlogged=false]: 1 was air.\n' +
        'Template "signed": 2 x 1 x 1 (x by y by z), 1 block.\n' +
        'No problems found.\nThe builder cannot place yet: 1 oak_sign. It is left out when this is built.');
    assert.match(await run('checkTemplate', { name: 'signed' }), /No problems found\.\nThe builder cannot place yet: 1 oak_sign\./);
    assert.match(await run('compareTemplate', { name: 'signed' }),
        /^Template "signed" was designed, so it has no place of its own to compare with\. findSite .*identifyBuild/);
    // one saved before there was a mark for it
    assert.match(await run('compareTemplate', { name: 'vanilla_stone' }), /was imported from the game, so it has no place/);
    assert.match(await run('listTemplates', { word: 'signed' }), /- signed: 2 x 1 x 1, 1 blocks, designed /);
    assert.match(await run('listTemplates', { word: 'vanilla' }), /1 blocks, imported /);
});

test('guests may check a template but not change one, and none of these moves the bot', () => {
    for (const { name } of templateEditCommands) {
        const refused = refusalFor(name, { role: 'guest', speaker: 'Alex', owners: ['Steve'] });
        if (name === '!checkTemplate') assert.equal(refused, undefined);
        else assert.match(refused, /cannot change the saved templates/, name);
        assert.equal(isAction(name), false, name);
    }
});
