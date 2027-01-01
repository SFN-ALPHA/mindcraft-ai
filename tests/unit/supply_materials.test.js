import { test } from 'node:test';
import assert from 'node:assert/strict';
import minecraftData from 'minecraft-data';
import { materialsPlan, progress } from '../../src/fork/supply/materials.js';
import { gameData } from '../../src/fork/supply/recipes.js';

const data = gameData(minecraftData('26.1'));
const EAST = { resource: 'wood', where: 'the east forest', kind: 'lumber' };
const MINE = { resource: 'stone', where: 'the base mine', kind: 'mine' };

const plan = (wants, context = {}) => {
    const done = materialsPlan(Object.entries(wants).map(([name, count]) => ({ name, count })), { data, ...context });
    assert.ok(done.ok, done.error);
    return done;
};
// storage as a list of chests: { c1: { oak_planks: 40 } }
const storage = (chests) => ({
    stock: (item) => Object.values(chests).reduce((n, items) => n + (items[item] ?? 0), 0),
    where: (item) => Object.entries(chests).filter(([, items]) => items[item] > 0)
        .map(([chest, items]) => ({ chest, count: items[item] })),
});
const gathered = (done) => Object.fromEntries(done.raw.map(one => [one.item, one.count]));
const steps = (done, kind) => done.steps.filter(step => step.kind === kind);
const made = (done, item) => steps(done, 'craft').concat(steps(done, 'smelt'))
    .filter(step => step.item === item).reduce((n, step) => n + step.count, 0);
// every step comes after what it needs
const inOrder = (done) => done.steps.every((step, i) => step.n === i + 1 && step.after.every(n => n < step.n));

test('ten chests from nothing: planks from logs, from the named source, and the wood is said', () => {
    const done = plan({ chest: 10 }, { sources: [EAST] });
    assert.deepEqual(gathered(done), { oak_log: 21 }, '20 logs for the chests and one for the crafting table');
    assert.equal(made(done, 'oak_planks'), 84);
    assert.equal(made(done, 'chest'), 10);
    assert.equal(done.raw[0].source.where, 'the east forest');
    assert.ok(done.choices.some(choice => choice.chose === 'oak' && choice.for.includes('chest')));
    assert.ok(done.complete && inOrder(done));
    assert.match(done.text, /gather 21 oak_log; from the east forest \(lumber\)/);
    console.log(done.text);

    const table = plan({ chest: 10 }, { sources: [EAST], stations: ['crafting_table'] });
    assert.deepEqual(gathered(table), { oak_log: 20 });
    assert.equal(made(table, 'oak_planks'), 80);
});

test('what is in a chest and carried is used first, and only the rest is planned', () => {
    const done = plan({ chest: 10 }, { ...storage({ c14: { oak_planks: 40 } }), inventory: { oak_log: 6 },
        stations: ['crafting_table'] });
    assert.deepEqual(gathered(done), { oak_log: 4 }, '40 planks, 24 from the carried logs, 16 to gather');
    assert.deepEqual(done.from_storage, [{ name: 'oak_planks', count: 40, chests: [{ chest: 'c14', count: 40 }] }]);
    assert.equal(made(done, 'oak_planks'), 40);
    assert.equal(made(done, 'chest'), 10);
    assert.match(done.text, /take 40 oak_planks from c14/);
    assert.ok(inOrder(done));

    const spruce = plan({ chest: 10 }, { ...storage({ c2: { spruce_planks: 40 }, c3: { oak_planks: 40 } }),
        stations: ['crafting_table'] });
    assert.deepEqual(gathered(spruce), {}, 'two woods in two chests cover it');
    assert.equal(made(spruce, 'chest'), 10);
    assert.equal(spruce.from_storage.length, 2);
});

test('an iron pickaxe from nothing: ore, fuel, sticks, a table, a furnace and a stone pickaxe first', () => {
    const done = plan({ iron_pickaxe: 1 }, { sources: [EAST, MINE] });
    console.log(done.text);
    assert.equal(gathered(done).raw_iron, 3);
    assert.equal(made(done, 'iron_ingot'), 3);
    assert.equal(made(done, 'stone_pickaxe'), 1);
    assert.equal(made(done, 'wooden_pickaxe'), 1);
    assert.equal(made(done, 'furnace'), 1);
    assert.equal(made(done, 'crafting_table'), 1);
    assert.ok(made(done, 'stick') >= 4);
    const [smelt] = steps(done, 'smelt');
    assert.ok(smelt.fuel.length === 1 && smelt.fuel[0].count >= 1);
    const iron = steps(done, 'gather').find(step => step.item === 'raw_iron');
    assert.equal(iron.tool, 'stone_pickaxe');
    assert.deepEqual(steps(done, 'need_tool').map(step => step.tool), ['wooden_pickaxe', 'stone_pickaxe']);
    assert.ok(inOrder(done));
    assert.ok(done.complete);

    const carried = plan({ iron_pickaxe: 1 }, { inventory: { stone_pickaxe: 1, furnace: 1, crafting_table: 1,
        coal: 1 }, tools: ['stone_pickaxe'] });
    assert.deepEqual(Object.keys(gathered(carried)).sort(), ['oak_log', 'raw_iron']);
    assert.equal(made(carried, 'furnace'), 0);
    assert.deepEqual(steps(carried, 'smelt')[0].fuel, [{ name: 'coal', count: 1 }]);
    assert.match(carried.text, /Already have: .*stone_pickaxe/);
});

test('torches: coal when there is none, charcoal when there are logs for it', () => {
    const fresh = plan({ torch: 64 }, { inventory: { wooden_pickaxe: 1 } });
    assert.equal(gathered(fresh).coal, 16);
    assert.equal(gathered(fresh).charcoal, undefined);

    const logs = plan({ torch: 8 }, { inventory: { oak_log: 5, furnace: 1 } });
    assert.equal(made(logs, 'charcoal'), 2);
    assert.deepEqual(gathered(logs), {});
    assert.ok(steps(logs, 'smelt')[0].fuel.length > 0 && inOrder(logs));

    const stored = plan({ torch: 8 }, { ...storage({ c1: { coal: 10, stick: 2 } }) });
    assert.deepEqual(gathered(stored), {});
    assert.equal(steps(stored, 'take').length, 1, 'one visit to one chest');
});

test('raw wants, wants with no source, and wants that cannot be made', () => {
    const stone = plan({ cobblestone: 128 }, { sources: [MINE] });
    assert.equal(stone.raw.find(one => one.item === 'cobblestone').source.where, 'the base mine');
    assert.equal(stone.raw.find(one => one.item === 'cobblestone').stacks, 2);
    assert.match(stone.text, /gather 128 cobblestone \(2 stacks\)/);
    assert.match(stone.text, /lasts about 59 blocks/);

    const sand = plan({ sand: 4 });
    assert.equal(sand.raw[0].source, null);
    assert.match(sand.text, /no source known: nearest natural supply, or ask/);

    const none = plan({ unicorn_horn: 1, bedrock: 2, grass_block: 1, nether_star: 1, sand: 1 });
    assert.equal(none.complete, false);
    assert.deepEqual(none.missing.map(one => one.name).sort(),
        ['bedrock', 'grass_block', 'nether_star', 'unicorn_horn']);
    assert.match(none.text, /Missing: 1 unicorn_horn \(there is no item by that name\)/);
    assert.match(none.text, /silk touch/);
    assert.deepEqual(gathered(none), { sand: 1 }, 'the rest is still planned');

    const beacon = plan({ beacon: 1 });
    assert.ok(beacon.missing.some(one => one.name === 'nether_star'));
    assert.deepEqual(steps(beacon, 'craft').find(step => step.item === 'beacon').blocked, ['nether_star']);
});

test('what a raw material takes is right however deep the plan goes', () => {
    // redstone wire breaks by hand, but redstone is dug from ore
    const piston = plan({ piston: 1 });
    assert.equal(steps(piston, 'gather').find(step => step.item === 'redstone').tool, 'iron_pickaxe');
    // the wheat crop shares its name with an item that a hay block unpacks into
    assert.deepEqual(gathered(plan({ bread: 1 }, { inventory: { crafting_table: 1 } })), { wheat: 3 });
    for (const item of ['diamond_pickaxe', 'enchanting_table', 'lantern', 'cake'])
        assert.deepEqual(plan({ [item]: 1 }).missing, [], item);
});

test('wants that share an ingredient count stock once, and leftovers are used', () => {
    const done = plan({ chest: 1, crafting_table: 1, stick: 2 }, storage({ c1: { oak_planks: 8 } }));
    assert.equal(done.from_storage.find(one => one.name === 'oak_planks').count, 8);
    assert.deepEqual(gathered(done), { oak_log: 2 }, '12 planks for the table and chest leave 6 logs worth of 2');
    assert.equal(made(done, 'stick'), 4, 'a craft of four, two spare');

    const twice = plan({ stick: 2, ladder: 3 }, { inventory: { crafting_table: 1 } });
    assert.equal(made(twice, 'stick'), 12, 'seven for the ladders take the two spare from the first craft');
});

test('the owner\'s preference decides, and what is to be avoided is left alone', () => {
    const spruce = plan({ chest: 2 }, { prefer: { wood: 'spruce' } });
    assert.deepEqual(gathered(spruce), { spruce_log: 5 });
    assert.ok(spruce.choices.some(choice => choice.chose === 'spruce' && choice.why === 'you prefer it'));

    const avoid = plan({ chest: 2 }, { prefer: ['oak'], ...storage({ c1: { oak_planks: 64 } }) });
    assert.equal(avoid.from_storage.length, 0);
    assert.deepEqual(Object.keys(gathered(avoid)), ['spruce_log']);

    // stock comes before preference, when it covers whole crafts
    const stocked = plan({ chest: 2 }, { prefer: { wood: 'spruce' }, ...storage({ c1: { birch_planks: 20 } }) });
    assert.deepEqual(gathered(stocked), {});

    const charcoal = plan({ torch: 4 }, { prefer: ['coal'] });
    assert.equal(made(charcoal, 'charcoal'), 1);
    assert.equal(gathered(charcoal).coal, undefined);
});

test('a long list stays within the cap and reads the same every time', () => {
    const wants = { iron_helmet: 1, iron_chestplate: 1, iron_leggings: 1, iron_boots: 1, iron_pickaxe: 1,
        iron_axe: 1, iron_shovel: 1, iron_hoe: 1, iron_sword: 1, shield: 1, bucket: 2, torch: 64 };
    const context = { sources: [EAST, MINE], ...storage({ c1: { oak_log: 3 }, c2: { coal: 4 } }) };
    const done = plan(wants, context);
    assert.ok(done.text.length <= 1500, `${done.text.length}`);
    assert.equal(done.text, plan(wants, context).text);
    assert.deepEqual(done.steps, plan(wants, context).steps);
    assert.ok(done.complete && inOrder(done));

    const tiny = plan(wants, { ...context, limit: 400 });
    assert.ok(tiny.text.length <= 400);
    assert.match(tiny.text, /smaller steps not shown/);
});

test('planning again after part is done gives the rest, and progress says what is met', () => {
    const first = plan({ chest: 2, torch: 4 });
    assert.deepEqual(progress(first, {}).wants.map(want => want.met), [false, false]);
    const part = progress(first, { chest: 2 });
    assert.equal(part.done, false);
    assert.deepEqual(part.wants.map(want => [want.name, want.met]), [['chest', true], ['torch', false]]);
    assert.equal(progress(first, { chest: 3, torch: 4 }).done, true);

    const rest = plan({ chest: 2, torch: 4 }, { inventory: { chest: 2 } });
    assert.deepEqual(rest.met, [{ name: 'chest', count: 2 }]);
    assert.equal(made(rest, 'chest'), 0);
    const over = plan({ chest: 2 }, { inventory: { chest: 2 } });
    assert.equal(over.steps.length, 0);
    assert.match(over.text, /Nothing to do/);
});

test('bad calls are answered, not thrown, and old counts are said to be old', () => {
    for (const wants of [null, [], [{ name: 'chest', count: 0 }], [{ count: 1 }]])
        assert.equal(materialsPlan(wants, { data }).ok, false);
    assert.equal(materialsPlan([{ name: 'chest' }]).ok, false);
    assert.equal(materialsPlan([{ name: 'chest' }], { data, stock: () => { throw new Error('broken'); } }).ok, false);
    assert.equal(progress(null).ok, false);

    const old = plan({ oak_planks: 4 }, { stock: () => 10, stockAge: 7_200_000 });
    assert.match(old.text, /2 hours old/);
    assert.match(old.text, /take 4 oak_planks from storage/);
});
