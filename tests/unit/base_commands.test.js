import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { executeCommand, getCommand, getCommandDocs, parseLegacyCommand } from '../../src/agent/commands/index.js';
import { BaseBook } from '../../src/jarvis/base/book.js';
import { warnPerTurnPlaceholders } from '../../src/jarvis/prompt_layout.js';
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
        name: 'Jarvis',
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
    assert.match(await run(agent, '!markZone("x", "pen", 0, 0, 0, 1, 1, 1)'), /protected, farm or storage.*Nothing was changed/);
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
        '!markZone("a", "farm", 0, 0, 0, 1, 1, 1)', '!unmarkZone("a")', '!addRule("a")', '!removeRule(1)', '!baseInfo'];
    for (const command of commands)
        assert.equal(await run(agent, command), 'The base book is off: the world setting is missing or invalid.', command);
    assert.equal(await run({ name: 'Jarvis' }, '!baseInfo'), 'The base book is off: it has not started.');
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
