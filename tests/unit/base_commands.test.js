import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, getCommand, getCommandDocs, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { BaseBook } from '../../src/fork/base/book.js';
import { warnPerTurnPlaceholders } from '../../src/fork/prompt_layout.js';
import { Prompter } from '../../src/models/prompter.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-base-commands-'));
after(() => rmSync(root, { recursive: true, force: true }));
const log = { warn() {} };

// runs a command as a player would type it
const run = (agent, text) => executeCommand(agent, parseLegacyCommand(text));

function setup(world = 'family') {
    const chat = [];
    const actions = [];
    const agent = {
        name: 'Helper',
        bot: {
            entity: { position: { x: 10.7, y: 63.9375, z: -2.5 } },
            game: { dimension: 'minecraft:overworld' },
            players: { Steve: { entity: { position: { x: 20.5, y: 70, z: 5.5 } } } },
            // cheat mode makes goToPosition a teleport, which shows where it was sent
            modes: { isOn: () => true },
            chat: message => chat.push(message),
            output: '',
        },
        actions: {
            async runAction(label, fn) {
                actions.push(label);
                await fn();
                return { message: agent.bot.output, interrupted: false, timedout: false };
            },
        },
    };
    agent.base = BaseBook.open(agent, { settings: { world }, dir: mkdtempSync(path.join(root, 'bot-')), log });
    return { agent, chat, actions };
}

test('rememberPlace saves where the bot, a player or a block is', async () => {
    const { agent } = setup();
    assert.equal(await run(agent, '!rememberPlace("home")'), 'Saved the place "home" at (10, 64, -3) in overworld.');
    assert.equal(await run(agent, '!rememberPlace("Home", "Steve")'),
        'Replaced the place "Home": it is now at (20, 70, 5) in overworld.');
    assert.equal(await run(agent, '!rememberPlace("mine", "100, 12, -40")'), 'Saved the place "mine" at (100, 12, -40) in overworld.');
    assert.equal(await executeCommand(agent, { name: '!rememberPlace', params: { name: 'well', at: { block_loc: [1, 2, 3] } } }),
        'Saved the place "well" at (1, 2, 3) in overworld.');
    assert.equal(await run(agent, '!rememberPlace("x", "Alex")'), 'Could not find player Alex nearby. Nothing was changed.');
    assert.equal(await run(agent, '!rememberPlace("")'), 'A name can\'t be empty. Nothing was changed.');
    assert.match(await executeCommand(agent, { name: '!rememberPlace', params: { name: 'x', at: { block_type: 'chest' } } }),
        /does not take "block_type"/);
    assert.deepEqual(Object.keys(agent.base.places()), ['Home', 'mine', 'well']);
    agent.bot.entity = undefined;
    assert.equal(await run(agent, '!rememberPlace("y")'), 'I do not know where I am yet. Nothing was changed.');
});

test('goToPlace walks there as an action, and not to another dimension', async t => {
    const { agent, chat, actions } = setup();
    agent.base.setPlace('mine', { dimension: 'overworld', x: 100, y: 12, z: -40 });
    agent.base.setPlace('portal', { dimension: 'the_nether', x: 1, y: 2, z: 3 });
    const done = await run(agent, '!goToPlace("Mine")');
    assert.match(done, /Going to "mine" at \(100, 12, -40\)\./);
    assert.deepEqual(chat, ['/tp @s 100.5 12 -39.5']);
    assert.deepEqual(actions, ['action:goToPlace']);
    assert.equal(await run(agent, '!goToPlace("portal")'),
        'The place "portal" is in the_nether and you are in overworld, so you can\'t walk there.');
    assert.equal(await run(agent, '!goToPlace("nowhere")'), 'There is no place called nowhere in the base book.');
    assert.equal(actions.length, 1);
    agent.actions.runAction = () => Promise.resolve({ interrupted: true, timedout: false, message: '' });
    assert.equal(await run(agent, '!goToPlace("mine")'), undefined);
    t.mock.method(console, 'warn', () => {});
    agent.actions.runAction = () => Promise.reject(new Error('boom'));
    assert.equal(await run(agent, '!goToPlace("mine")'), 'Could not go there: boom');
});

test('forgetPlace removes a place', async () => {
    const { agent } = setup();
    await run(agent, '!rememberPlace("home")');
    assert.equal(await run(agent, '!forgetPlace("HOME")'), 'Forgot the place "home", which was at (10, 64, -3).');
    assert.equal(await run(agent, '!forgetPlace("home")'), 'There is no place called home. Nothing was changed.');
});

test('protectArea makes a cube around a player or a block', async () => {
    const { agent } = setup();
    assert.equal(await run(agent, '!protectArea("the oak", "Steve", 3)'),
        'Marked "the oak" as a zone (protected), from (17, 67, 2) to (23, 73, 8) in overworld.');
    assert.equal(await run(agent, '!protectArea("pond", "0, 0, 0", 1)'),
        'Marked "pond" as a zone (protected), from (-1, -1, -1) to (1, 1, 1) in overworld.');
    for (const radius of [0, 65, 1.5]) assert.match(await run(agent, `!protectArea("x", "Steve", ${radius})`), /radius/);
    assert.match(await run(agent, '!protectArea("x", "Alex", 3)'), /Could not find player Alex/);
    assert.match(await run(agent, '!protectArea("pond", "5, 5, 5", 1)'), /already a zone called pond.*Nothing was changed\.$/);
    assert.equal(agent.base.zones().length, 2);
});

test('markZone and unmarkZone edit zones by their corners', async () => {
    const { agent } = setup();
    assert.equal(await run(agent, '!markZone("wheat field", "farm", 112, 64, -40, 104, 63, -48, "wheat")'),
        'Marked "wheat field" as a zone (farm: wheat), from (104, 63, -48) to (112, 64, -40) in overworld.');
    assert.equal(await run(agent, '!markZone("chests", "storage", 0, 0, 0, 2, 2, 2)'),
        'Marked "chests" as a zone (storage), from (0, 0, 0) to (2, 2, 2) in overworld.');
    assert.match(await run(agent, '!markZone("x", "pen", 0, 0, 0, 1, 1, 1)'), /protected, farm, lumber, mine, build or storage.*Nothing was changed/);
    assert.match(await run(agent, '!markZone("x", "protected", 0, 0, 0, 600, 1, 1)'), /512 blocks/);
    assert.match(await run(agent, '!markZone("x", "protected", 0, 0, 0, 1, 1)'), /requires 8 to 9 args/);
    assert.equal(await run(agent, '!unmarkZone("Chests")'), 'Removed the zone "chests" (storage), from (0, 0, 0) to (2, 2, 2).');
    assert.equal(await run(agent, '!unmarkZone("chests")'), 'There is no zone called chests. Nothing was changed.');
});

test('rules are added and removed by number, and baseInfo shows the whole book', async () => {
    const { agent } = setup();
    assert.equal(await run(agent, '!baseInfo'), 'The base book is empty: no places, zones or rules yet.');
    assert.equal(await run(agent, '!addRule("Ask before felling trees.")'), 'Added rule 1: "Ask before felling trees."');
    assert.equal(await run(agent, '!addRule("Close doors.")'), 'Added rule 2: "Close doors."');
    await run(agent, '!rememberPlace("home")');
    agent.base.setPlace('portal', { dimension: 'the_nether', x: 1, y: 2, z: 3 });
    await run(agent, '!protectArea("yard", "0, 64, 0", 2)');
    assert.equal(await run(agent, '!baseInfo'), [
        'BASE BOOK',
        'Places:',
        '- home: (10, 64, -3) in overworld, 0 blocks away',
        '- portal: (1, 2, 3) in the_nether',
        'Zones:',
        '- yard: protected, from (-2, 62, -2) to (2, 66, 2) in overworld',
        'Standing rules:',
        '1. Ask before felling trees.',
        '2. Close doors.',
    ].join('\n'));
    assert.equal(await run(agent, '!removeRule(1)'),
        'Removed rule 1: "Ask before felling trees." Any rules after it have moved up one number.');
    assert.equal(await run(agent, '!removeRule(5)'), 'There is no rule 5. Nothing was changed.');
    assert.deepEqual(agent.base.rules(), ['Close doors.']);
});

test('every command says why when the book is off, and they are documented', async () => {
    const { agent } = setup('No Good');
    const commands = ['!rememberPlace("a")', '!goToPlace("a")', '!forgetPlace("a")', '!protectArea("a", "Steve", 2)',
        '!markZone("a", "farm", 0, 0, 0, 1, 1, 1)', '!unmarkZone("a")', '!addRule("a")', '!removeRule(1)', '!baseInfo',
        '!allowArea("mine", "Steve", 2)', '!setSource("wood", "a")', '!removeSource("wood", "a")', '!sources', '!permissionsAt'];
    for (const command of commands)
        assert.equal(await run(agent, command), 'The base book is off: the world setting is missing or invalid.', command);
    assert.equal(await run({ name: 'Helper' }, '!baseInfo'), 'The base book is off: it has not started.');
    const docs = getCommandDocs(agent);
    for (const command of commands) {
        const name = command.match(/!(\w+)/)[1];
        assert.ok(getCommand(name).description.length > 0);
        assert.ok(docs.includes(name), name);
    }
});

test('$BASE is filled from the book, may stay in conversing, and is empty without one', async () => {
    const { agent } = setup();
    agent.base.addRule('Costs $5 $& $STATS');
    const fill = owner => Prompter.prototype.replaceStrings.call({ agent: owner }, '[$BASE]', []);
    assert.equal(await fill(agent), '[YOUR BASE BOOK (exact)\nStanding rules:\n1. Costs $5 $& $STATS]');
    assert.equal(await fill({ name: 'Bot' }), '[]');

    const warnings = [];
    warnPerTurnPlaceholders({ name: 'a', conversing: '$BASE', conversing_context: 'y' }, message => warnings.push(message));
    assert.deepEqual(warnings, []);
});

test('allowArea reaches down for a mine and up for trees, names the area and says what it allows', async () => {
    const { agent } = setup();
    assert.match(await run(agent, '!allowArea("mine", "500, 60, 500", 2, "", "far pit")'),
        /No protected zone reaches into it, so there it changes nothing\.$/);
    assert.equal(await run(agent, '!protectArea("base", "0, 64, 0", 40)'),
        'Marked "base" as a zone (protected), from (-40, 24, -40) to (40, 104, 40) in overworld.');
    assert.equal(await run(agent, '!allowArea("mine", "0, 60, 0", 8)'),
        'Marked "mine 1" as a zone (mine), from (-8, 44, -8) to (8, 62, 8) in overworld. It reaches 8 blocks to each side of (0, 60, 0), 16 down and 2 up. Inside protected ground it allows digging natural stone, dirt and ore and placing torches, ladders, cobblestone and natural stone or dirt. That takes in natural stone in the floor, walls and ceiling around that spot: unmark it and mark it elsewhere if that is not wanted. It opens part of "base".');
    assert.match(await run(agent, '!allowArea("Mine", "10, 60, 10", 2)'), /^Marked "mine 2" as a zone \(mine\)/);
    assert.equal(await run(agent, '!allowArea("lumber", "0, 64, 0", 5, "oak", "wood lot")'),
        'Marked "wood lot" as a zone (lumber: oak), from (-5, 62, -5) to (5, 94, 5) in overworld. It reaches 5 blocks to each side of (0, 64, 0), 2 down and 30 up. Inside protected ground it allows digging the logs and leaves of oak trees and planting oak saplings. It opens part of "base".');
    await run(agent, '!protectArea("the old oak", "0, 64, 0", 5)');
    assert.match(await run(agent, '!allowArea("lumber", "3, 64, 3", 5)'),
        /It opens part of "base"\. It does not open "the old oak": a protected zone no wider than the area stays protected\.$/);
    assert.match(await run(agent, '!allowArea("lumber", "0, 64, 0", 4)'), /It opens part of "base" and "the old oak"\.$/);
    assert.match(await run(agent, '!allowArea("build", "Steve", 3)'),
        /^Marked "build 1" as a zone \(build\), from \(17, 69, 2\) to \(23, 73, 8\).*1 down and 3 up\..*placing anything but TNT, lava and fire\. It opens part of "base"\.$/);
    assert.equal(await run(agent, '!allowArea("build", "0, 64, 0", 17)'),
        'A build area reaches at most 16 blocks to each side. For a larger one, give its corners with !markZone. Nothing was changed.');
    assert.equal(await run(agent, '!allowArea("farm", "Steve", 3)'), 'An allowed area is lumber, mine or build, not farm. Nothing was changed.');
    assert.equal(await run(agent, '!allowArea("mine", "Steve", 3, "oak")'), 'Only a lumber area takes a kind of tree. Nothing was changed.');
    assert.match(await run(agent, '!allowArea("lumber", "Steve", 3, "pine")'), /^pine is no kind of tree I know\..*Nothing was changed\.$/);
    assert.match(await run(agent, '!allowArea("mine", "Steve", 3, "", "mine 1")'), /already a zone called mine 1.*Nothing was changed\.$/);
    assert.equal(await run(agent, '!allowArea("mine", "Alex", 3)'), 'Could not find player Alex nearby. Nothing was changed.');
    assert.match(await run(agent, '!markZone("logs", "lumber", 0, 60, 0, 1, 61, 1, "spruce")'), /^Marked "logs" as a zone \(lumber: spruce\)/);
});

test('protecting after a work area was marked says which areas it closes', async () => {
    const { agent } = setup();
    await run(agent, '!protectArea("base", "0, 64, 0", 40)');
    await run(agent, '!allowArea("build", "0, 64, 0", 3)');
    assert.match(await run(agent, '!protectArea("shed", "0, 64, 0", 6)'),
        /in overworld\. The build zone "build 1" no longer opens it: to reopen it, unmark that zone and mark it again\.$/);
    await run(agent, '!allowArea("mine", "0, 64, 0", 3)');
    await run(agent, '!markZone("wheat field", "farm", 0, 64, 0, 1, 64, 1)');
    assert.match(await run(agent, '!markZone("house", "protected", -2, 60, -2, 2, 70, 2)'),
        / The build zone "build 1" and the mine zone "mine 1" no longer open it: to reopen it, unmark them and mark them again\.$/);
    assert.equal(await run(agent, '!permissionsAt("0, 64, 0")'),
        'Protected by "base" and "shed" and "house". The build zone "build 1" opens nothing here, since "shed" was protected after it was marked and "house" was protected after it was marked. The mine zone "mine 1" opens nothing here, since "house" was protected after it was marked. The farm zone "wheat field" allows digging crops and sowing crops and tilling farmland.');
    // far from the work areas there is nothing to say
    assert.match(await run(agent, '!protectArea("far", "200, 64, 200", 3)'), /in overworld\.$/);
});

test('sources are set, listed in order, shown in baseInfo and removed with their place', async () => {
    const { agent } = setup();
    assert.equal(await run(agent, '!sources'), 'No sources are recorded yet.');
    assert.match(await run(agent, '!setSource("wood", "the east forest")'), /^There is no place or zone called the east forest\..*Nothing was changed\.$/);
    await run(agent, '!rememberPlace("the east forest", "500, 70, 0")');
    await run(agent, '!allowArea("mine", "0, 60, 0", 4, "", "the mine")');
    assert.equal(await run(agent, '!setSource("wood", "the east forest")'), 'Recorded wood: from the east forest.');
    assert.equal(await run(agent, '!setSource("stone", "the mine")'), 'Recorded stone: from the mine (mine).');
    assert.equal(await run(agent, '!setSource("wood", "the mine")'), 'Recorded wood: from the mine (mine). It is choice 2 for wood.');
    assert.equal(await run(agent, '!setSource("wood", "the mine")'),
        'It is already recorded that wood comes from the mine. Nothing was changed.');
    assert.equal(await run(agent, '!sources'), ['Sources, best first:', '1. wood: from the east forest',
        '2. stone: from the mine (mine)', '3. wood: from the mine (mine)'].join('\n'));
    assert.match(await run(agent, '!baseInfo'), /\nSources, best first:\n- wood: from the east forest\n- stone: from the mine \(mine\)\n/);
    assert.equal(await run(agent, '!removeSource("wood", "the mine")'), 'Removed: wood no longer comes from the mine.');
    assert.equal(await run(agent, '!removeSource("wood", "the mine")'),
        'No source of wood at the mine is recorded. Nothing was changed.');
    assert.equal(await run(agent, '!forgetPlace("the east forest")'),
        'Forgot the place "the east forest", which was at (500, 70, 0). It was a source of wood, which is removed too.');
    assert.match(await run(agent, '!unmarkZone("the mine")'), /\. It was a source of stone, which is removed too\.$/);
    assert.equal(await run(agent, '!sources'), 'No sources are recorded yet.');

    // one whose place was taken out of the file by hand is still listed, and can be removed
    const book = JSON.parse(readFileSync(agent.base.file, 'utf8'));
    writeFileSync(agent.base.file, JSON.stringify({ ...book, sources: [{ resource: 'wheat', place: 'old field' }] }));
    agent.base = BaseBook.open(agent, { settings: { world: 'family' }, dir: path.dirname(agent.base.file), log });
    assert.equal(await run(agent, '!sources'), 'Sources, best first:\n1. wheat: from old field, which is no longer in the book');
    assert.match(await run(agent, '!baseInfo'), /- wheat: from old field, which is no longer in the book/);
    assert.equal(await run(agent, '!removeSource("wheat", "old field")'), 'Removed: wheat no longer comes from old field.');
    assert.equal(await run(agent, '!sources'), 'No sources are recorded yet.');
});

test('permissionsAt says what may be done where the bot stands, at a place or at a block', async () => {
    const { agent } = setup();
    assert.equal(await run(agent, '!permissionsAt'), 'Nothing is protected here.');
    await run(agent, '!markZone("the mine", "mine", 0, 0, 0, 20, 80, 20)');
    assert.equal(await run(agent, '!permissionsAt("5, 5, 5")'),
        'Nothing is protected here. The mine zone "the mine" is here too, and changes nothing outside a protected zone.');
    await run(agent, '!markZone("base", "protected", -50, 0, -50, 50, 100, 50)');
    assert.equal(await run(agent, '!permissionsAt'), 'Protected by "base". Nothing may be dug or placed here.');
    // marked after the base, the mine opens it
    await run(agent, '!unmarkZone("the mine")');
    await run(agent, '!markZone("the mine", "mine", 0, 0, 0, 20, 80, 20)');
    await run(agent, '!rememberPlace("shaft", "5, 5, 5")');
    assert.equal(await run(agent, '!permissionsAt("Shaft")'),
        'Protected by "base". The mine zone "the mine" allows digging natural stone, dirt and ore and placing torches, ladders, cobblestone and natural stone or dirt.');
    await run(agent, '!markZone("pillar", "protected", 5, 5, 5, 5, 5, 5)');
    await run(agent, '!markZone("chests", "storage", 5, 5, 5, 6, 6, 6)');
    assert.equal(await run(agent, '!permissionsAt("shaft")'),
        'Protected by "base" and "pillar". The mine zone "the mine" opens nothing here, since "pillar" was protected after it was marked. The storage zone "chests" is here too, and changes no permission.');
    assert.equal(await run(agent, '!permissionsAt("nowhere")'),
        'There is no place called nowhere in the base book, and no player of that name nearby.');
});
