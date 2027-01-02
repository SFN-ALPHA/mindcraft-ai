// How long smeltItem waits on a furnace, against a made-up one on a made-up clock.
import { test } from 'node:test';
import { setImmediate } from 'node:timers';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { smeltItem } from '../../src/agent/library/skills.js';
import { getItemId, useVersion } from '../../src/utils/mcdata.js';

useVersion('26.1');

// a furnace that takes `seconds` over each item. One that is `emptied` has its output taken by something else
function setup({ seconds, emptied = false }) {
    const raw = { type: getItemId('raw_iron'), name: 'raw_iron', count: 64 };
    const coal = { type: getItemId('coal'), name: 'coal', count: 8 };
    const ingot = { type: getItemId('iron_ingot'), name: 'iron_ingot', count: 1 };
    let since = null;
    let left = 0;
    // what the furnace shows is worked out from the clock when it is looked at
    const cooked = () => since === null ? 0 : (Date.now() - since) / (seconds * 1000);
    const furnace = {
        get progress() {
            if (left === 0) return 0;
            return emptied ? cooked() % 1 : Math.min(1, cooked());
        },
        outputItem: () => !emptied && left > 0 && cooked() >= 1 ? ingot : null,
        takeOutput: () => {
            left--;
            since = Date.now();
            return Promise.resolve(ingot);
        },
        inputItem: () => null,
        fuelItem: () => null,
        putFuel: async () => {},
        putInput: (type, metadata, count) => {
            left = count;
            since = Date.now();
            return Promise.resolve();
        },
    };
    const bot = { output: '', entity: { position: new Vec3(0.5, 64, 0.5) }, interrupt_code: false,
        modes: { pause() {} }, inventory: { items: () => [raw, coal], slots: [raw, coal] }, lookAt: async () => {},
        blockAt: () => null, openFurnace: () => Promise.resolve(furnace), closeWindow: async () => {} };
    return { bot, block: { name: 'furnace', position: new Vec3(1, 64, 0) } };
}

// runs the skill to its end, a second of the clock at a time
async function smelt(t, { bot, block }, num) {
    let result = null;
    const started = Date.now();
    smeltItem(bot, 'raw_iron', num, block).then(done => result = { done, seconds: (Date.now() - started) / 1000 });
    for (let i = 0; !result && i < 200; i++) {
        await new Promise(resolve => setImmediate(resolve));
        t.mock.timers.tick(1000);
    }
    assert.ok(result, 'it is still waiting');
    return { ...result, said: bot.output };
}

test('an item that takes longer than at full speed is waited for, while the furnace gets on with it', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { done, said } = await smelt(t, setup({ seconds: 16 }), 2);
    assert.match(said, /Successfully smelted raw_iron, got 2 iron_ingot/);
    assert.equal(done, true);
});

test('a furnace that does not get on is given up after 11 seconds, and one emptied by something else after a minute', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const cold = setup({ seconds: Infinity });
    const first = await smelt(t, cold, 1);
    assert.match(first.said, /Failed to smelt raw_iron/);
    assert.ok(first.seconds < 20, `${first.seconds} s`);
    const second = await smelt(t, setup({ seconds: 10, emptied: true }), 1);
    assert.match(second.said, /Failed to smelt raw_iron/);
    assert.ok(second.seconds > 55 && second.seconds < 75, `${second.seconds} s`);
});
