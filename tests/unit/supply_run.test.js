// The materials job against a made-up world and the real planner: what it does, in what order, and what it says when
// it has to stop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { materialsPlan } from '../../src/fork/supply/materials.js';
import { gameData } from '../../src/fork/supply/recipes.js';
import { runPlan } from '../../src/fork/supply/run.js';

const data = gameData(minecraftData('26.1'));
const SPOT = { x: 1, y: 64, z: 2 };

const add = (counts, name, n) => {
    counts[name] = (counts[name] ?? 0) + n;
    if (counts[name] === 0) delete counts[name];
};

// chests is what is in them, record what they were last counted to hold
function world(wants, { carried = {}, chests = {}, record = chests, near = [], avoid = [] } = {}) {
    const held = { ...carried };
    const inside = structuredClone(chests);
    const counted = structuredClone(record);
    const standing = new Set(near);
    const calls = [];
    const plan = (inventory) => {
        const where = (item) => Object.entries(counted).filter(([, items]) => items[item] > 0)
            .map(([chest, items]) => ({ chest, count: items[item] }));
        return materialsPlan(wants, { data, inventory, where, stations: [...standing], prefer: { avoid },
            tools: Object.fromEntries(Object.entries(inventory).filter(([name]) => name.endsWith('_pickaxe'))),
            stock: (item) => where(item).reduce((sum, lot) => sum + lot.count, 0) });
    };
    const uses = (items) => {
        if (Object.entries(items).some(([name, n]) => (held[name] ?? 0) < n)) return false;
        for (const [name, n] of Object.entries(items)) add(held, name, -n);
        return true;
    };
    const actions = {
        take: (step) => {
            calls.push(`take ${step.chest}`);
            for (const { name, count } of step.items) {
                const n = Math.min(count, inside[step.chest]?.[name] ?? 0);
                if (n === 0) continue;
                add(inside[step.chest], name, -n);
                add(held, name, n);
            }
            counted[step.chest] = { ...inside[step.chest] };
            return { ok: true, note: 'it is not there' };
        },
        craft: (step) => {
            calls.push(`craft ${step.item}`);
            if (step.table && !standing.has('crafting_table')) return { ok: true, note: 'no table' };
            if (!uses(step.ingredients)) return { ok: true, note: 'not enough for it' };
            add(held, step.item, step.count);
            return { ok: true };
        },
        smelt: (step) => {
            calls.push(`smelt ${step.input}`);
            uses({ [step.input]: step.count, ...Object.fromEntries(step.fuel.map(f => [f.name, f.count])) });
            add(held, step.item, step.count);
            return { ok: true };
        },
        gather: (step) => {
            calls.push(`gather ${step.item}`);
            add(held, step.item, step.count);
            return { ok: true };
        },
        placeStation: (name) => {
            calls.push(`place ${name}`);
            add(held, name, -1);
            standing.add(name);
            return { ok: true, at: SPOT };
        },
        takeUp: (name) => {
            calls.push(`take up ${name}`);
            standing.delete(name);
            add(held, name, 1);
            return { ok: true };
        },
    };
    const run = (more = {}) => runPlan({ plan: plan({ ...held }), replan: plan, inventory: () => ({ ...held }),
        actions, standing: (name) => standing.has(name), ...more });
    return { held, calls, actions, run };
}

const stocked = { c1: { oak_planks: 12, cobblestone: 8 } };
const chestAndFurnace = [{ name: 'chest', count: 1 }, { name: 'furnace', count: 1 }];

test('every step is done in order, with the table set down where it is needed', async () => {
    const made = world(chestAndFurnace, { chests: stocked });
    const text = await made.run({ notes: ['1 chest is not counted yet and left out.'] });
    assert.deepEqual(made.calls,
        ['take c1', 'craft crafting_table', 'place crafting_table', 'craft furnace', 'craft chest']);
    assert.deepEqual(made.held, { chest: 1, furnace: 1 });
    assert.equal(text, ['Took 12 oak_planks, 8 cobblestone from chest c1.', 'Crafted 1 crafting_table.',
        'Set down the crafting_table at 1 64 2.', 'Crafted 1 furnace.', 'Crafted 1 chest.',
        'Done. I carry 1 of 1 chest, 1 of 1 furnace.', 'Left standing: crafting_table at 1 64 2.',
        '1 chest is not counted yet and left out.'].join('\n'));
});

test('a carried furnace is set down and smelted in', async () => {
    const made = world([{ name: 'iron_ingot', count: 2 }], { carried: { furnace: 1, raw_iron: 2, coal: 1 } });
    const text = await made.run();
    assert.deepEqual(made.calls, ['place furnace', 'smelt raw_iron']);
    assert.match(text, /Smelted 2 raw_iron into 2 iron_ingot\./);
    assert.match(text, /Done\. I carry 2 of 2 iron_ingot\./);
});

test('a wanted station set down for the work is taken up again', async () => {
    const wants = [{ name: 'crafting_table', count: 1 }, { name: 'chest', count: 1 }];
    const made = world(wants, { carried: { oak_planks: 12 } });
    const text = await made.run();
    assert.deepEqual(made.calls,
        ['craft crafting_table', 'place crafting_table', 'craft chest', 'take up crafting_table']);
    assert.deepEqual(made.held, { chest: 1, crafting_table: 1 });
    assert.match(text, /Took the crafting_table up again, as it is wanted\./);
    assert.match(text, /Done\. /);
    assert.ok(!/Left standing/.test(text), text);

    const stuck = world(wants, { carried: { oak_planks: 12 } });
    stuck.actions.takeUp = () => ({ ok: true, note: 'I have no room.' });
    const left = await stuck.run();
    assert.match(left, /Could not take the crafting_table up again: I have no room\./);
    assert.match(left, /Not done\. I carry 0 of 1 crafting_table, 1 of 1 chest\./);
    assert.match(left, /Left standing: crafting_table at 1 64 2\./);
});

test('a step that fails stops the job and says what is left', async () => {
    const made = world(chestAndFurnace, { chests: stocked });
    made.actions.craft = () => ({ ok: true, note: 'The window did not open.' });
    const text = await made.run();
    assert.deepEqual(made.calls, ['take c1']);
    assert.match(text, /Crafted 0 of 1 crafting_table: The window did not open\./);
    assert.match(text, /Not done\. I carry 0 of 1 chest, 0 of 1 furnace\./);
    assert.match(text, /Stopped: I could not go on after "craft 1 crafting_table"\./);
    assert.match(text, /Still to do: craft 1 crafting_table; set down|Still to do: craft 1 crafting_table; /);

    const thrown = world(chestAndFurnace, { chests: stocked });
    thrown.actions.take = () => {
        throw new Error('the window closed');
    };
    assert.match(await thrown.run(), /Took 0 of 12 oak_planks.*: the window closed\./);
});

test('a chest that holds less than was counted is made up from another', async () => {
    const made = world([{ name: 'chest', count: 1 }], { carried: { crafting_table: 1 }, near: ['crafting_table'],
        chests: { c1: {}, c2: { oak_planks: 8 } }, record: { c1: { oak_planks: 40 }, c2: { oak_planks: 8 } } });
    const text = await made.run();
    assert.deepEqual(made.calls, ['take c1', 'take c2', 'craft chest']);
    assert.match(text, /Took 0 of 8 oak_planks from chest c1: it is not there\./);
    assert.match(text, /Done\./);
});

test('a job that gets nowhere stops and does not go round', async () => {
    const made = world([{ name: 'chest', count: 1 }], { near: ['crafting_table'], chests: { c1: { oak_planks: 8 } } });
    let tries = 0;
    made.actions.take = () => {
        tries++;
        return { ok: true };
    };
    const text = await made.run();
    assert.equal(tries, 1);
    assert.match(text, /Stopped: no progress: "take 8 oak_planks from c1"/);
});

test('gathering waits for the word to gather', async () => {
    const wants = [{ name: 'cobblestone', count: 3 }];
    const refused = world(wants, { carried: { wooden_pickaxe: 1 } });
    const text = await refused.run();
    assert.deepEqual(refused.calls, []);
    assert.match(text, /Not done\. I carry 0 of 3 cobblestone\./);
    assert.match(text, /Left to gather, which I do only with gather true: gather 3 cobblestone with wooden_pickaxe/);

    const allowed = world(wants, { carried: { wooden_pickaxe: 1 } });
    assert.match(await allowed.run({ gather: true }), /^Gathered 3 cobblestone\.\nDone\./);
    assert.deepEqual(allowed.calls, ['gather cobblestone']);
});

test('what can\'t be got is named', async () => {
    const made = world([{ name: 'furnace', count: 1 }], { avoid: ['cobblestone', 'cobbled_deepslate', 'blackstone'] });
    const text = await made.run({ gather: true });
    assert.match(text, /Not done\./);
    assert.match(text, /Missing: 1 furnace \(what it is made from can't be got\)\./);
});

test('an interrupted job says how far it got', async () => {
    const made = world(chestAndFurnace, { chests: stocked });
    const text = await made.run({ interrupted: () => made.calls.length > 0 });
    assert.deepEqual(made.calls, ['take c1']);
    assert.match(text, /^Took 12 oak_planks, 8 cobblestone from chest c1\./);
    assert.match(text, /Stopped: I was interrupted\./);
    assert.match(text, /Still to do: craft 1 crafting_table/);
});

test('there is a most number of steps in one job', async () => {
    const made = world(chestAndFurnace, { chests: stocked });
    const text = await made.run({ maxSteps: 2 });
    assert.equal(made.calls.length, 2);
    assert.match(text, /Stopped: that was 2 steps, the most in one job/);
});

test('a long report loses its oldest steps and says how many', async () => {
    const made = world(chestAndFurnace, { chests: stocked });
    const text = await made.run({ limit: 180 });
    assert.ok(text.length <= 180, `${text.length}`);
    assert.match(text, /^\d earlier step lines? not shown\./);
    assert.match(text, /Done\. I carry 1 of 1 chest, 1 of 1 furnace\./);
    const tiny = await world(chestAndFurnace, { chests: stocked }).run({ limit: 40 });
    assert.ok(tiny.length <= 40 && tiny.endsWith('...'), tiny);
});
