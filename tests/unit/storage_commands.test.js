// The storage commands against a made-up world: what they answer, plans and when they are out of date, loads by what
// can be carried, being stopped, and what the registry learns from chests opened by others.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vec3 } from 'vec3';
import { isAction } from '../../src/agent/commands/index.js';
import { refusalFor } from '../../src/fork/access/policy.js';
import { createStorageCommands, storageCommands } from '../../src/fork/commands/storage.js';
import { openStorage, watchChests } from '../../src/fork/storage/service.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-commands-'));
after(() => rmSync(root, { recursive: true, force: true }));

const STACK = 64;
const ITEMS = ['wheat', 'cobblestone', 'oak_log', 'bone', 'string', 'dirt', 'bread', 'torch'];
const key = (positions) => positions[0].join(' ');
const stacks = (counts) => Object.entries(counts).flatMap(([name, count]) => {
    const list = [];
    for (let left = count; left > 0; left -= STACK) list.push({ name, count: Math.min(left, STACK), stackSize: STACK });
    return list;
});

// chests: [{ at, label, items, size }]; the bot carries `held` in `slots` slots
function setup({ chests = [], held = {}, slots = 36, world_name = 'family' } = {}) {
    const inside = new Map(chests.map(chest => [chest.at.join(' '), { ...chest.items }]));
    const inventory = { ...held };
    const opened = [];
    const sizeOf = (positions) => chests.find(chest => chest.at.join(' ') === key(positions))?.size ?? 27;
    const audit = (positions) => ({ size: sizeOf(positions), slots: stacks(inside.get(key(positions))) });
    const move = (positions, items, into) => {
        const chest = inside.get(key(positions));
        if (!chest) return { ok: false, error: 'There is no chest or barrel there any more.' };
        opened.push(`${into ? 'put' : 'take'} ${key(positions)}`);
        const moved = {};
        for (const [name, asked] of Object.entries(items)) {
            const [source, target] = into ? [inventory, chest] : [chest, inventory];
            const room = into ? (sizeOf(positions) - stacks(chest).length) * STACK
                + stacks(chest).filter(s => s.name === name).reduce((n, s) => n + STACK - s.count, 0)
                : (slots - stacks(inventory).length) * STACK
                + stacks(inventory).filter(s => s.name === name).reduce((n, s) => n + STACK - s.count, 0);
            const count = Math.min(asked, source[name] ?? 0, room);
            if (count <= 0) continue;
            source[name] -= count;
            if (source[name] === 0) delete source[name];
            target[name] = (target[name] ?? 0) + count;
            moved[name] = count;
        }
        const landed = Object.entries(moved).map(([name, count]) => ({ name, key: name, slot: 9, count }));
        return { ok: true, moved, stacks: landed, audit: audit(positions) };
    };
    const fake = {
        needsWalk: () => false,
        findContainers: () => ({ complete: true, containers: chests.filter(chest => inside.has(chest.at.join(' ')))
            .map(chest => ({ positions: chest.size === 54 ? [chest.at, [chest.at[0] + 1, 64, 2]] : [chest.at],
                dimension: 'overworld', kind: 'chest', label: chest.label ?? null,
                source: chest.label ? 'sign' : null })) }),
        countContainer: (bot, positions) => {
            if (!inside.has(key(positions)))
                return Promise.resolve({ ok: false, error: 'There is no chest or barrel there any more.' });
            opened.push(`count ${key(positions)}`);
            return Promise.resolve({ ok: true, ...audit(positions) });
        },
        depositInto: (bot, positions, items) => Promise.resolve(move(positions, items, true)),
        withdrawFrom: (bot, positions, items) => Promise.resolve(move(positions, items, false)),
    };
    const bot = {
        game: { dimension: 'minecraft:overworld' },
        entity: { position: new Vec3(0.5, 64, 0.5) },
        registry: { itemsByName: Object.fromEntries(ITEMS.map(name => [name, { name, stackSize: STACK }])) },
        inventory: { items: () => stacks(inventory), emptySlotCount: () => slots - stacks(inventory).length },
        interrupt_code: false,
    };
    const agent = { name: 'Helper', bot, base: { zones: () => [] }, actions: {
        async runAction(label, fn) {
            bot.interrupt_code = false;
            await fn();
            return { message: '', interrupted: bot.interrupt_code };
        },
    } };
    agent.storage = openStorage(agent, { settings: { world: world_name }, dir: mkdtempSync(path.join(root, 'w-')),
        log: { warn() {} } });
    const commands = new Map(createStorageCommands(fake).map(command => [command.name, command]));
    const run = (name, ...args) => {
        const command = commands.get(name);
        const defaults = Object.values(command.params ?? {}).map(param => param.default);
        return command.perform(agent, ...defaults.map((value, i) => args[i] ?? value), ...args.slice(defaults.length));
    };
    const stockOf = (id) => agent.storage.chests(id).chests[0].stock;
    return { agent, bot, run, fake, inside, inventory, opened, stockOf };
}

const at = (x) => [x, 64, 2];
const ROOM = [
    { at: at(1), label: 'Wheat', items: { wheat: 10 } },
    { at: at(3), label: 'wood', items: {} },
    { at: at(5), label: null, items: { bone: 5, dirt: 5, string: 5, bread: 5 } },
    { at: at(7), label: 'mob drops', items: { bone: 20 } },
];

async function counted(options) {
    const room = setup({ chests: ROOM.map(chest => ({ ...chest, items: { ...chest.items } })), ...options });
    await room.run('!scanStorage');
    await room.run('!auditStorage');
    return room;
}

const EXAMPLES = {
    string: 'c99', int: 1, boolean: false, ItemCounts: { wheat: 1 },
};
const argsOf = (command) => Object.values(command.params ?? {}).map(param => EXAMPLES[param.type]);

test('every command answers a sentence when the registry is closed', async () => {
    const { agent } = setup({ world_name: '../nope' });
    for (const command of storageCommands)
        assert.match(await command.perform(agent, ...argsOf(command)), /^Storage is unknown: .*world.*\.$/,
            command.name);
});

test('a chest that is not there is answered, and a label two chests share asks which', async () => {
    const { run } = await counted();
    for (const [name, ...rest] of [['!chestInfo'], ['!countChest'], ['!storeIn', { wheat: 1 }],
        ['!takeFrom', { wheat: 1 }], ['!labelChest', 'wheat'], ['!forgetChest']])
        assert.match(await run(name, 'c99', ...rest), /no chest (called )?c99 in the storage registry/, name);
    assert.match(await run('!chestInfo', '40 64 40'), /no chest at 40 64 40/);
    await run('!labelChest', 'c3', 'wheat');
    assert.match(await run('!countChest', 'wheat'), /2 chests called wheat: c1, c3\. Say which by its id/);
});

test('scanning and counting say what there is, and the queries read it', async () => {
    const { run } = setup({ chests: ROOM });
    assert.match(await run('!storageOverview'), /Scan the storage room first/);
    assert.match(await run('!auditStorage'), /Scan the storage room first/);
    const scanned = await run('!scanStorage');
    assert.match(scanned, /4 chests seen\.\nNew: c1-c4\.\nUnlabelled: c3\.\nAll of it was seen\./);
    assert.match(await run('!scanStorage'), /Nothing changed since the last scan/);
    assert.match(await run('!auditStorage'), /^Counted 4 of 4 chests that needed it: c1-c4\./);
    assert.match(await run('!auditStorage'), /None of 4 chests needs counting/);
    assert.match(await run('!storageOverview'), /4 chests/);
    assert.match(await run('!storageSection', 'row'), /c1 wheat: wheat 10/);
    assert.match(await run('!storageSection', 'attic'), /no section called "attic"/);
    assert.match(await run('!whereIs', 'bone'), /bone: 25 in 2 chests/);
    assert.match(await run('!chestInfo', '1 64 2'), /^c1: chest at 1 64 2, labelled wheat by sign/);
    assert.match(await run('!stockReport'), /wheat 10/);
    assert.match(await run('!suggestLabels'), /c3.*mixed, 4 kinds/);
    assert.match(await run('!setStockTarget', 'wheat', 64), /target for wheat is now 64/);
    assert.match(await run('!stockReport'), /wheat 10 of 64/);
    assert.match(await run('!setStockTarget', 'gold', 1), /don't know .*Nothing was changed/);
    assert.match(await run('!labelChest', 'c3', 'Bot'), /don't know .*Nothing was changed/);
    assert.equal(await run('!labelChest', 'c3', 'misc'), 'c3 is now for misc.');
    assert.match(await run('!countChest', 'c1'), /^c1: .*wheat 10/s);
    assert.match(await run('!forgetChest', 'c1'), /was there at the last scan/);
});

test('a chest that is gone is said so, and dropped only on request', async () => {
    const { run, inside } = await counted();
    inside.delete('5 64 2');
    assert.match(await run('!scanStorage'), /No longer there: c3\./);
    assert.match(await run('!countChest', 'c3'), /not there at the last scan/);
    assert.equal(await run('!forgetChest', 'c3'), 'Dropped c3 from the storage registry.');
});

test('a plan has an id, moves nothing, and runs the steps named', async () => {
    const { run, inventory, inside, opened } = await counted({ held: { wheat: 30, oak_log: 12, torch: 4 } });
    opened.length = 0;
    const plan = await run('!planStore');
    assert.match(plan, /^Plan p1, 2 steps:/);
    assert.match(plan, /wheat 30 into c1 \(wheat\)/);
    assert.match(plan, /No home for torch 4/);
    assert.match(plan, /runStoragePlan p1 carries it out/);
    assert.deepEqual(opened, []);
    const first = await run('!runStoragePlan', 'p1', '1');
    assert.match(first, /^Plan p1: 1 of 1 step done\./);
    // what the run itself changed does not spoil the rest of the plan
    assert.match(await run('!runStoragePlan', 'p1'), /^Plan p1: 1 of 1 step done\./);
    assert.deepEqual(inventory, { torch: 4 });
    assert.equal(inside.get('1 64 2').wheat, 40);
    assert.match(await run('!runStoragePlan', 'p1'), /no plan p1/);
    assert.match(await run('!runStoragePlan', 'p9'), /no plan p9/);
});

test('a plan is out of date once a chest it was made from has changed', async () => {
    const { run, inside, opened } = await counted({ held: { wheat: 30 } });
    await run('!planStore');
    // a count that finds the same does not spoil it, one that finds something else does
    await run('!countChest', 'c1');
    inside.get('1 64 2').wheat = 60;
    await run('!countChest', 'c1');
    opened.length = 0;
    assert.equal(await run('!runStoragePlan', 'p1'),
        'Plan p1 is out of date: c1 changed since it was made. Nothing was moved; plan again.');
    assert.deepEqual(opened, []);
    await run('!planStore');
    await run('!countChest', 'c1');
    assert.match(await run('!runStoragePlan', 'p2'), /1 of 1 step done/);
});

test('fetching and storing in one go report what moved and what fell short', async () => {
    const { run, inventory } = await counted();
    assert.match(await run('!fetchItems', 'bone 30, wheat 5'),
        /3 of 3 steps done\.[\s\S]*Moved: .*bone 25.*[\s\S]*Short in the counted chests: bone, only 25 of 30/);
    assert.deepEqual(inventory, { bone: 25, wheat: 5 });
    const stored = await run('!storeItems', 'bone 10, dirt');
    assert.match(stored, /1 of 1 step done/);
    assert.match(stored, /I carry no dirt/);
    assert.deepEqual(inventory, { bone: 15, wheat: 5 });
    assert.match(await run('!storeIn', 'c3', { bone: 20 }), /^Moved bone 15 into c3\. Not moved: bone 5/);
    assert.match(await run('!takeFrom', 'c3', { bone: 2 }), /^Moved bone 2 out of c3\.$/);
});

test('moves are carried in loads of what the inventory takes, each chest walked to once a load', async () => {
    const chests = [
        { at: at(1), label: 'stone', items: {}, size: 54 },
        { at: at(5), label: null, items: { cobblestone: 200 } },
    ];
    const room = setup({ chests, slots: 2 });
    await room.run('!scanStorage');
    await room.run('!auditStorage');
    assert.match(await room.run('!planMove', 'cobblestone from c2 to c1'), /1\. cobblestone 200 from c2 .* to c1/);
    room.opened.length = 0;
    assert.match(await room.run('!runStoragePlan', 'p1'), /1 of 1 step done\./);
    assert.deepEqual(room.opened, ['take 5 64 2', 'put 1 64 2', 'take 5 64 2', 'put 1 64 2']);
    assert.equal(room.inside.get('1 64 2').cobblestone, 200);
    assert.equal(room.stockOf('c1').items.cobblestone, 200);
    assert.deepEqual(room.stockOf('c2').items, {});
    assert.match(await room.run('!planMove', 'gold to c1'), /can't read the move/);
});

test('a run that is stopped says how far it got, leaves the counts right and can be finished', async () => {
    const room = await counted({ held: { wheat: 30, oak_log: 12 } });
    const deposit = room.fake.depositInto;
    room.fake.depositInto = async (...args) => {
        const result = await deposit(...args);
        room.bot.interrupt_code = true;
        return result;
    };
    await room.run('!planStore');
    const report = await room.run('!runStoragePlan', 'p1');
    assert.match(report, /I was stopped with 1 of 2 steps done\./);
    assert.match(report, /Not finished: 2; runStoragePlan p1 finishes them/);
    assert.equal(room.stockOf('c1').items.wheat, 40);
    assert.equal(room.stockOf('c1').stale, false);
    assert.deepEqual(room.inventory, { oak_log: 12 });
    room.fake.depositInto = deposit;
    assert.match(await room.run('!runStoragePlan', 'p1'), /1 of 1 step done/);
    assert.deepEqual(room.inventory, {});
});

test('an audit that is stopped says so, and what it counted is recorded', async () => {
    const room = setup({ chests: ROOM });
    await room.run('!scanStorage');
    const count = room.fake.countContainer;
    room.fake.countContainer = async (...args) => {
        const result = await count(...args);
        room.bot.interrupt_code = true;
        return result;
    };
    assert.match(await room.run('!auditStorage'), /Counted 1 of 4 chests[\s\S]*stopped with 3 left/);
    assert.ok(room.stockOf('c1'));
});

test('a chest closed by anything else is recorded, if it is registered', async () => {
    const room = await counted();
    const bot = Object.assign(new EventEmitter(), room.bot);
    const window = (items) => ({ inventoryStart: 27, containerItems: () => stacks(items) });
    bot.openContainer = (block) => Promise.resolve(block.window);
    // as mineflayer has it: one function under more than one name
    bot.openChest = bot.openContainer;
    bot.openBlock = bot.openContainer;
    watchChests(bot, room.agent.storage);
    for (const [x, items] of [[1, { wheat: 99 }], [40, { dirt: 1 }]]) {
        const opened = await bot.openContainer({ position: new Vec3(x, 64, 2), window: window(items) });
        bot.emit('windowClose', opened);
    }
    assert.deepEqual(room.stockOf('c1').items, { wheat: 99 });
    assert.equal(room.agent.storage.chests().chests.length, 4);
    bot.emit('windowClose', await bot.openChest({ position: new Vec3(1, 64, 2), window: window({ wheat: 7 }) }));
    assert.deepEqual(room.stockOf('c1').items, { wheat: 7 });
    // and as the skills open one
    bot.emit('windowClose', await bot.openBlock({ position: new Vec3(1, 64, 2), window: window({ wheat: 5 }) }));
    assert.deepEqual(room.stockOf('c1').items, { wheat: 5 });
});

test('the commands that walk are actions, and a guest only looks', () => {
    for (const name of ['!scanStorage', '!countChest', '!auditStorage', '!storeIn', '!takeFrom', '!runStoragePlan', '!storeItems',
        '!fetchItems'])
        assert.equal(isAction(name), true, name);
    const looks = ['!storageOverview', '!storageSection', '!whereIs', '!chestInfo', '!stockReport'];
    for (const { name } of storageCommands) {
        const refused = refusalFor(name, { role: 'guest', speaker: 'Alex', owners: ['Steve'] });
        assert.equal(refused === undefined, looks.includes(name), `${name}: ${refused}`);
        assert.equal(refusalFor(name, { role: 'owner', speaker: 'Steve', owners: ['Steve'] }), undefined, name);
    }
});

test('a scan that has to walk says so, and one that is stopped takes no chest to be gone', async () => {
    const room = await counted();
    let result = null;
    room.fake.needsWalk = () => true;
    room.fake.surveyContainers = () => Promise.resolve(result);
    const seen = room.fake.findContainers().containers.slice(0, 2);
    result = { containers: seen, complete: false, stopped: true, unreached: [] };
    assert.match(await room.run('!scanStorage'), /2 chests seen[\s\S]*stopped before I had seen it all/);
    assert.equal(room.agent.storage.chests().chests.filter(chest => chest.missing).length, 0);
    result = { containers: seen, complete: false, stopped: false, unreached: [[40, -8]] };
    assert.match(await room.run('!scanStorage'), /could not walk near x 40 z -8[\s\S]*Not all of it was seen/);
    assert.equal(room.agent.storage.chests().chests.filter(chest => chest.missing).length, 0);
    result = { containers: seen, complete: true, stopped: false, unreached: [] };
    assert.match(await room.run('!scanStorage'), /No longer there: c3, c4\.[\s\S]*I walked the area\. All of it/);
});

test('a plan says which counts and which room it can not be sure of', async () => {
    const room = await counted({ held: { wheat: 5 } });
    assert.doesNotMatch(await room.run('!planFetch', 'bone'), /relies on counts/);
    assert.doesNotMatch(await room.run('!planStore'), /not known for certain/);
    // changed since counted
    room.agent.storage.withdraw('c4', { bone: 1 });
    assert.match(await room.run('!planFetch', 'bone'), /relies on counts of c4 that changed since/);
    // over a day old
    room.agent.storage.now = () => Date.now() + 25 * 60 * 60_000;
    assert.match(await room.run('!planFetch', 'bone'), /relies on counts of c3, c4/);
    assert.match(await room.run('!planStore'), /free room in c1 is not known for certain/);
    // a run counts what it opens, so nothing is doubted there
    assert.doesNotMatch(await room.run('!storeItems'), /not known for certain/);
});

test('the keep list is shown, changed a rule at a time and reset', async () => {
    const room = await counted({ held: { wheat: 30, bread: 20 } });
    assert.match(await room.run('!keepList'), /the default list[\s\S]*- tools: all of \*_pickaxe/);
    assert.match(await room.run('!planStore'), /Keeping bread 16/);
    assert.match(await room.run('!setKeepList', 'flour', '10', 'wheat'), /your own list[\s\S]*- flour: 10 of each of wheat/);
    // the store plan made before is not to be run now
    assert.match(await room.run('!runStoragePlan', 'p1'), /no plan p1/);
    assert.match(await room.run('!planStore'), /wheat 20 into c1[\s\S]*Keeping bread 16, wheat 10/);
    // a new rule decides before an older one that fits the same item
    await room.run('!setKeepList', 'bread', '2', 'bread');
    assert.match(await room.run('!planStore'), /Keeping bread 2, wheat 10/);
    assert.match(await room.run('!setKeepList', 'flour', '0'), /^(?![\s\S]*flour)/);
    assert.match(await room.run('!setKeepList', 'gold', 'all', 'nonsense'), /don't know .*Nothing was changed/);
    assert.match(await room.run('!setKeepList', 'gold', 'some', 'wheat'), /count must be a number/);
    assert.match(await room.run('!setKeepList', 'gold'), /A new rule needs its items/);
    assert.match(await room.run('!setKeepList', 'reset'), /the default list/);
});

test('a tidy plan moves what is in the wrong chest and joins part stacks', async () => {
    const room = setup({ chests: [
        { at: at(1), label: 'wheat', items: { wheat: 20, bone: 3 } },
        { at: at(3), label: 'wheat', items: { wheat: 10 } },
        { at: at(5), label: 'mob drops', items: { bone: 4 } },
    ] });
    await room.run('!scanStorage');
    await room.run('!auditStorage');
    const plan = await room.run('!planTidy');
    assert.match(plan, /1\. bone 3 from c1 \(wheat\) to c3 \(mob drops\): does not belong in c1/);
    assert.match(plan, /2\. wheat 10 from c2 \(wheat\) to c1 \(wheat\): fills a part stack in c1/);
    assert.match(await room.run('!runStoragePlan', 'p1'), /2 of 2 steps done/);
    assert.deepEqual([...room.inside.values()], [{ wheat: 30 }, {}, { bone: 7 }]);
    assert.match(await room.run('!planTidy'), /^Nothing to move\./);
});

test('a sign that names nothing is quoted in a plan, not called unlabelled', async () => {
    const room = setup({ chests: [{ at: at(1), label: 'Anna PRIVATE', items: { bone: 12 } }] });
    await room.run('!scanStorage');
    await room.run('!auditStorage');
    for (const plan of [await room.run('!planFetch', 'bone 10'), await room.run('!fetchItems', 'bone 1')]) {
        assert.match(plan, /Signs I can't read as a label on chests taken from: c1 "Anna PRIVATE"/);
        assert.doesNotMatch(plan, /unlabelled/);
    }
    assert.match(await room.run('!planFetch', 'bone 5'), /bone 5 from c1 \("Anna PRIVATE"\)/);
});

test('a move of several items is a move of each', async () => {
    const room = setup({ chests: [
        { at: at(1), label: 'wheat', items: { wheat: 20, bone: 9, dirt: 2 } },
        { at: at(3), label: null, items: {} },
    ] });
    await room.run('!scanStorage');
    await room.run('!auditStorage');
    const plan = await room.run('!planMove', 'wheat 10, bone 5 from c1 to c2');
    assert.match(plan, /bone 5 from c1/);
    assert.match(plan, /wheat 10 from c1/);
    assert.doesNotMatch(plan, /dirt/);
    assert.match(await room.run('!planMove', '{} from c1 to c2'), /names nothing to move/);
});

test('taking things out does not narrow what a frame means, and a blank frame forgets nothing', () => {
    const room = setup({ chests: [{ at: at(1), items: { oak_log: 10, cobblestone: 0 } }] });
    const scan = (label) => room.agent.storage.recordScan(
        [{ positions: [at(1)], dimension: 'overworld', kind: 'chest', label, source: 'frame' }]);
    const count = (slots) => room.agent.storage.recordAudit('c1',
        { size: 27, slots: Object.entries(slots).map(([name, n]) => ({ name, count: n, stackSize: 64 })) });
    const meant = () => {
        const { item, category } = room.agent.storage.meaning('c1');
        return item ?? category;
    };
    scan('oak_log');
    count({ birch_log: 40, oak_log: 10 });
    assert.equal(meant(), 'wood');
    count({ oak_log: 10 });
    assert.equal(meant(), 'wood');
    scan(null);
    assert.equal(meant(), 'wood');
    // the owner's word can narrow it
    room.agent.storage.labelChest('c1', 'oak_log');
    assert.equal(meant(), 'oak_log');
});
