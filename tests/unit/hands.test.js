// Who may use the bot's hands, where no made-up server is needed: the plugins that use them on their own, a blow, and
// what the guard leaves alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import process from 'node:process';
import armorManager from 'mineflayer-armor-manager';
import { strike } from '../../src/agent/combat.js';
import { acceptingRefusal, guardHands, guardMeals } from '../../src/fork/hands.js';

const helmet = { type: 1, name: 'diamond_helmet', count: 1 };
const sword = { type: 2, name: 'iron_sword', count: 1 };

// a window as mineflayer has it once its contents are there
const window = (bot) => ({ close: () => bot.currentWindow = null, inventoryStart: 27, inventoryEnd: 63, slots: [] });

function fakeBot() {
    const bot = Object.assign(new EventEmitter(), { username: 'Helper', currentWindow: null, food: 20,
        supportFeature: () => false, waitForTicks: () => Promise.resolve(),
        inventory: { slots: Object.assign(Array(46).fill(null), { 9: helmet, 10: sword }), items: () => [helmet, sword] },
        used: [] });
    for (const name of ['equip', 'consume']) bot[name] = () => Promise.resolve(void bot.used.push(name));
    return bot;
}

test('the armor manager takes no for an answer', async () => {
    const bot = fakeBot();
    guardHands(bot);
    acceptingRefusal(armorManager)(bot);
    bot.chest_held = true;
    // it answers a pick-up from a timer, and nothing waits for that
    bot.emit('playerCollect', { username: 'Helper' }, { getDroppedItem: () => helmet });
    await bot.armorManager.equipAll();
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.deepEqual(bot.used, []);
    bot.chest_held = false;
    await bot.armorManager.equipAll();
    assert.deepEqual(bot.used, ['equip']);
});

test('the guard changes nothing about a rejection nobody handles, with SES locked down or without', () => {
    const url = (file) => JSON.stringify(new URL(`../../src/${file}`, import.meta.url).href);
    const run = (locked) => spawnSync(process.execPath, ['--input-type=module', '-e', `
        import { guardHands } from ${url('fork/hands.js')};
        import { lockdown } from ${url('agent/library/lockdown.js')};
        guardHands({ equip: async () => {} });
        console.log(process.listenerCount('unhandledRejection'));
        ${locked ? 'lockdown();' : ''}
        setTimeout(() => Promise.reject(new Error('something else')));
        setTimeout(() => { console.log('alive'); process.exit(0); }, 200);
    `], { encoding: 'utf8' });
    const open = run(false);
    assert.equal(open.stdout, '0\n');
    assert.equal(open.status, 1);
    // as after the first program the bot wrote: SES only logs it
    const locked = run(true);
    assert.equal(locked.stdout, '0\nalive\n');
    assert.equal(locked.status, 0);
});

test('a meal waits for a window in use, and closes one left open', async () => {
    const bot = fakeBot();
    let running = null;
    // an arrow function, as in the plugin
    bot.autoEat = { isEating: false, eat: async () => {
        bot.autoEat.isEating = true;
        await bot.equip();
        await bot.consume();
        bot.autoEat.isEating = false;
        return true;
    } };
    guardHands(bot, () => running);
    guardMeals(bot);
    for (const food of [5, 10]) {
        bot.food = food;
        bot.currentWindow = window(bot);
        assert.equal(await bot.autoEat.eat(), true, `${food}`);
        assert.equal(bot.currentWindow, null);
    }
    assert.deepEqual(bot.used, ['equip', 'consume', 'equip', 'consume']);
    bot.used.length = 0;
    // the storage engine's chest, and then a window of an action still running
    bot.chest_held = true;
    assert.equal(await bot.autoEat.eat(), false);
    bot.chest_held = false;
    running = 'smelting';
    bot.currentWindow = window(bot);
    bot.emit('windowOpen', bot.currentWindow);
    assert.equal(await bot.autoEat.eat(), false);
    assert.ok(bot.currentWindow);
    assert.deepEqual(bot.used, []);
});

test('a window goes to the action that clicked for it, though another runs when it lands', async () => {
    const bot = fakeBot();
    let running;
    for (const name of ['activateBlock', 'activateEntity']) bot[name] = () => Promise.resolve();
    guardHands(bot, () => running);
    const lands = () => bot.emit('windowOpen', bot.currentWindow = window(bot));
    for (const click of ['activateBlock', 'activateEntity']) {
        running = 'useOn';
        await bot[click]();
        // a fight takes over before the server has answered
        running = 'fight';
        lands();
        await bot.equip();
        assert.equal(bot.currentWindow, null, click);
        // one the fight asks for itself is the fight's
        await bot[click]();
        lands();
        await assert.rejects(bot.equip(), { handsBusy: true });
        bot.currentWindow = null;
    }
    assert.deepEqual(bot.used, ['equip', 'equip']);
});

test('a meal that fails leaves the plugin fit to try again', async () => {
    const bot = fakeBot();
    bot.consume = () => Promise.reject(new Error('interrupted'));
    bot.autoEat = { isEating: false, eat: async () => {
        bot.autoEat.isEating = true;
        await bot.consume();
    } };
    guardMeals(bot);
    await assert.rejects(bot.autoEat.eat(), /interrupted/);
    assert.equal(bot.autoEat.isEating, false);
});

test('a passing blow draws no weapon into a window, there or on its way, and lands all the same', async () => {
    const bot = fakeBot();
    guardHands(bot);
    Object.assign(bot, { targetDigBlock: null, pathfinder: { isBuilding: () => false }, heldItem: null,
        attack: () => bot.used.push('attack') });
    bot.currentWindow = window(bot);
    await strike(bot, {});
    assert.deepEqual(bot.used, ['attack']);
    assert.ok(bot.currentWindow);
    bot.currentWindow = null;
    // the engine has asked for a chest, which is not open yet
    bot.chest_held = true;
    await strike(bot, {});
    assert.deepEqual(bot.used, ['attack', 'attack']);
    bot.chest_held = false;
    await strike(bot, {});
    assert.deepEqual(bot.used, ['attack', 'attack', 'equip', 'attack']);
});
