// Tests of reading the chest room from a real world: finding and counting containers, moving items in and out.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import settings from '../../src/agent/settings.js';
import { executeCommand } from '../../src/agent/commands/index.js';
import { StorageRegistry } from '../../src/fork/storage/registry.js';
import { openStorage, watchChests } from '../../src/fork/storage/service.js';
import { countContainer, depositInto, findContainers, withdrawFrom } from '../../src/fork/storage/world.js';
import { startAgent } from './harness.js';
import { waitFor } from './site.js';

const STACKS = 27;

// the items of a chest as a block's data: [[slot, name, count]]
const items = (...slots) => `{Items:[${slots.map(([slot, name, count]) =>
    `{Slot:${slot}b,id:"minecraft:${name}",count:${count}}`).join(',')}]}`;
const total = ({ slots }) => slots.reduce((sum, { name, count }) => ({ ...sum, [name]: (sum[name] ?? 0) + count }), {});

// a row of containers facing south, and the bot in front of it
async function buildRoom({ bot, at, command, fill, teleport, expectBlock }) {
    const put = async (x, y, z, block, data = '') => {
        const p = at(x, y, z);
        await command(`/setblock ${p.x} ${p.y} ${p.z} ${block}${data}`);
        await expectBlock(x, y, z, block.split('[')[0]);
    };
    const sign = (text) => `{front_text:{messages:["${text}","","",""]}}`;
    const chest = (type = 'single', name = 'chest') => `${name}[facing=south,type=${type}]`;

    await teleport(7, 0, 9);
    await put(1, 0, 3, chest(), items([0, 'wheat', 64], [5, 'wheat', 10]));
    await put(1, 0, 4, 'oak_wall_sign[facing=south]', sign('Wheat'));
    // seen from the front, the left half is the one to the east here
    await put(4, 0, 3, chest('right'), items([0, 'bone', 30]));
    await put(5, 0, 3, chest('left'), items([3, 'string', 12]));
    await put(5, 0, 4, 'oak_wall_sign[facing=south]', sign('Mob Drops'));
    await put(7, 0, 3, 'barrel[facing=up]', items([0, 'wheat_seeds', 20]));
    await put(7, 1, 3, 'oak_sign', sign('seeds'));
    await put(9, 0, 3, chest());
    // slot by slot: a command longer than a chat line does not arrive
    const full = at(9, 0, 3);
    for (let slot = 0; slot < STACKS; slot++)
        await command(`/item replace block ${full.x} ${full.y} ${full.z} container.${slot} with cobblestone 64`);
    await put(11, 0, 3, chest());
    const frame = at(11, 0, 4);
    await command(`/summon item_frame ${frame.x} ${frame.y} ${frame.z} {Facing:3b,Item:{id:"minecraft:cobblestone",count:1}}`);
    // two single chests that touch, a chest kept shut and a barrel under a block
    await put(1, 0, 7, chest());
    await put(2, 0, 7, chest(), items([0, 'dirt', 3]));
    await put(5, 0, 7, chest());
    await put(5, 1, 7, 'stone');
    await put(8, 0, 7, 'barrel[facing=up]', items([0, 'bread', 5]));
    await put(8, 1, 7, 'stone');
    await put(13, 0, 7, chest('single', 'trapped_chest'));
    await waitFor(() => Object.values(bot.entities).some(e => e.name === 'item_frame'
        && e.position.distanceTo(frame) < 1.5), 3000, 'the item frame');
    // its item comes a moment after the frame
    await new Promise(resolve => setTimeout(resolve, 500));
}

async function clearRoom({ command, fill }) {
    await fill(0, 0, 0, 14, 3, 14, 'air');
    await command('/kill @e[type=!player,distance=..40]');
}

const inSite = (site, [x, y, z]) => [x - site.x, y - site.y, z - site.z];

// the storage commands as an agent has them, around the test bot
function commandsFor(bot, dir, zones = []) {
    const agent = { name: bot.username, bot, base: { zones: () => zones }, actions: {
        async runAction(label, fn) {
            bot.output = '';
            bot.interrupt_code = false;
            await fn();
            return { message: bot.output, interrupted: bot.interrupt_code };
        },
    } };
    agent.storage = openStorage(agent, { settings: { world: 'gametest' }, dir });
    return { agent, run: (name, params = {}) => executeCommand(agent, { name, params }) };
}

const signData = (text) => `{front_text:{messages:["${text}","","",""]}}`;

const clearSite = async ({ command, fill }) => {
    await fill(-1, 0, -1, 15, 3, 15, 'air');
    await command('/kill @e[type=!player,distance=..40]');
};

// one chest and the bot in front of it, for upstream's chest commands with a plain and an enchanted pickaxe about
async function pickaxeChest({ bot, at, command, teleport, expectBlock, gamemode }) {
    await gamemode('survival');
    await teleport(1, 0, 6);
    const p = at(1, 0, 3);
    await command(`/setblock ${p.x} ${p.y} ${p.z} chest[facing=south,type=single]`);
    await expectBlock(1, 0, 3, 'chest');
    const enchantments = (stack) => (stack.components ?? []).map(component => component.type);
    return {
        put: (slot, stack) => command(`/item replace block ${p.x} ${p.y} ${p.z} container.${slot} with ${stack}`),
        carried: () => bot.inventory.items().filter(stack => stack.name === 'diamond_pickaxe').map(enchantments),
        inside: async () => {
            const window = await bot.openContainer(bot.blockAt(p));
            const stacks = window.containerItems().map(stack => [stack.name, stack.count, enchantments(stack)]);
            window.close();
            await bot.waitForTicks(4);
            return stacks;
        },
    };
}

export const tests = [
    {
        name: 'chest commands: putInChest leaves the enchanted pickaxe when a plain one is asked for',
        run: async (world) => {
            const { bot, command, count } = world;
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
            try {
                const { carried, inside } = await pickaxeChest(world);
                // the enchanted one first, where a move by type would take it
                await command('/give @s diamond_pickaxe[enchantments={fortune:3}]');
                await command('/give @s diamond_pickaxe');
                await waitFor(() => count('diamond_pickaxe') === 2, 3000, 'the pickaxes');
                const { run } = commandsFor(bot, dir);
                // the name alone does not choose between them: it says how to
                const refused = await run('!putInChest', { items: { diamond_pickaxe: 1 } });
                assert.match(refused, /diamond_pickaxe differs: #000 plain \(1\), #[0-9a-f]{3} fortune 3 \(1\)/, refused);
                assert.equal(count('diamond_pickaxe'), 2);
                const put = await run('!putInChest', { items: { 'diamond_pickaxe#000': 1 } });
                assert.match(put, /Successfully put 1 diamond_pickaxe#000 in the chest\./, put);
                assert.deepEqual(carried(), [['enchantments']]);
                assert.deepEqual(await inside(), [['diamond_pickaxe', 1, []]]);
            } finally {
                rmSync(dir, { recursive: true, force: true });
                await clearSite(world);
            }
        },
    },
    {
        name: 'chest commands: takeFromChest takes the plain one of two kinds and says which',
        run: async (world) => {
            const { bot } = world;
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
            const opens = ['openContainer', 'openChest', 'openDispenser', 'openBlock'].map(name => [name, bot[name]]);
            const listeners = bot.listeners('windowClose');
            try {
                const { put, carried, inside } = await pickaxeChest(world);
                await put(0, 'diamond_pickaxe[enchantments={fortune:3}]');
                await put(1, 'diamond_pickaxe');
                // a chest on the record: walked to as the storage commands walk, and noted as theirs are
                const { agent, run } = commandsFor(bot, dir);
                watchChests(bot, agent.storage);
                assert.match(await run('!scanStorage', { area: '8' }), /1 chest seen/);
                const refused = await run('!takeFromChest', { items: { diamond_pickaxe: 1 } });
                assert.match(refused, /Could not take any diamond_pickaxe from the chest[^:]*: diamond_pickaxe differs/,
                    refused);
                assert.deepEqual(carried(), []);
                const taken = await run('!takeFromChest', { items: { 'diamond_pickaxe#000': 1 } });
                assert.match(taken, /Successfully took 1 diamond_pickaxe#000 from the chest/, taken);
                assert.deepEqual(carried(), [[]]);
                assert.deepEqual(agent.storage.chests('c1').chests[0].stock.items, { diamond_pickaxe: 1 });
                assert.deepEqual(await inside(), [['diamond_pickaxe', 1, ['enchantments']]]);
            } finally {
                for (const [name, open] of opens) bot[name] = open;
                for (const listener of bot.listeners('windowClose'))
                    if (!listeners.includes(listener)) bot.off('windowClose', listener);
                rmSync(dir, { recursive: true, force: true });
                await clearSite(world);
            }
        },
    },
    {
        name: 'storage commands scan, count, store, fetch and move in a labelled room, and leave a mixed chest alone',
        run: async (world) => {
            const { bot, at, command, teleport, expectBlock, gamemode, give, count } = world;
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
            const pos = (x) => at(x, 0, 3);
            const put = async (x, block, data = '', z = 3) => {
                const p = at(x, 0, z);
                await command(`/setblock ${p.x} ${p.y} ${p.z} ${block}${data}`);
                await expectBlock(x, 0, z, block.split('[')[0]);
            };
            const holds = async (x) => {
                const result = await countContainer(bot, [pos(x).toArray()]);
                assert.ok(result.ok, result.error);
                return total(result);
            };
            const chest = 'chest[facing=south,type=single]';
            try {
                await gamemode('survival');
                await teleport(6, 0, 7);
                await put(1, chest, items([0, 'wheat', 10]));
                await put(3, chest);
                await put(5, chest);
                // framed as oak logs, holding mostly other wood: the frame means wood
                await put(7, chest, items([0, 'birch_log', 40], [1, 'oak_log', 10]));
                await put(9, chest, items([0, 'dirt', 3], [1, 'bread', 3], [2, 'torch', 3], [3, 'leather', 3]));
                for (const [x, text] of [[1, 'wheat'], [3, 'stone'], [5, 'mob drops']])
                    await put(x, 'oak_wall_sign[facing=south]', signData(text), 4);
                const frame = at(7, 0, 4);
                await command(`/summon item_frame ${frame.x} ${frame.y} ${frame.z} {Facing:3b,Item:{id:"minecraft:oak_log",count:1}}`);
                await waitFor(() => Object.values(bot.entities).some(e => e.name === 'item_frame'
                    && e.position.distanceTo(frame) < 1.5), 3000, 'the item frame');
                await new Promise(resolve => setTimeout(resolve, 500));
                for (const [item, n] of [['wheat', 40], ['cobblestone', 70], ['bone', 10], ['oak_planks', 20], ['glass', 5]])
                    await give(item, n);

                const { agent, run } = commandsFor(bot, dir);
                assert.match(await run('!scanStorage', { area: '8' }), /5 chests seen\.\nNew: c1-c5\.\nUnlabelled: c5\./);
                assert.match(await run('!auditStorage'), /^Counted 5 of 5 chests that needed it: c1-c5\./);
                assert.match(await run('!chestInfo', { chest: 'c4' }), /labelled wood by frame \(oak_log\)/);
                assert.match(await run('!suggestLabels'), /c5.*mixed, 4 kinds/);
                const plan = await run('!planStore');
                for (const step of [/wheat 40 into c1/, /cobblestone 70 into c2/, /bone 10 into c3/,
                    /oak_planks 20 into c4/, /No home for glass 5/])
                    assert.match(plan, step);
                assert.equal(count('wheat'), 40);

                const stored = await run('!runStoragePlan', { id: 'p1' });
                assert.match(stored, /^Plan p1: 4 of 4 steps done\./, stored);
                assert.deepEqual(await holds(1), { wheat: 50 });
                assert.deepEqual(await holds(3), { cobblestone: 70 });
                assert.deepEqual(await holds(5), { bone: 10 });
                assert.deepEqual(await holds(7), { birch_log: 40, oak_log: 10, oak_planks: 20 });
                assert.deepEqual(await holds(9), { dirt: 3, bread: 3, torch: 3, leather: 3 });
                assert.equal(count('glass'), 5);
                const report = await run('!stockReport');
                for (const line of ['wheat 50', 'cobblestone 70', 'bone 10', 'birch_log 40', 'oak_planks 20', 'leather 3'])
                    assert.match(report, new RegExp(`^${line}$`, 'm'), report);

                const fetched = await run('!fetchItems', { items: 'wheat 30, cobblestone 5' });
                assert.match(fetched, /2 of 2 steps done/, fetched);
                assert.equal(count('wheat'), 30);
                assert.equal(count('cobblestone'), 5);

                assert.match(await run('!planMove', { moves: 'bone from c3 to c5' }), /bone 10 from c3/);
                assert.match(await run('!runStoragePlan', { id: 'p3' }), /1 of 1 step done/);
                assert.equal((await holds(9)).bone, 10);
                assert.deepEqual(agent.storage.chests('c3').chests[0].stock.items, {});

                // what is opened by other means is learnt from too
                const opener = bot.openContainer;
                const listeners = bot.listeners('windowClose');
                watchChests(bot, agent.storage);
                try {
                    const p = pos(1);
                    await command(`/item replace block ${p.x} ${p.y} ${p.z} container.5 with wheat 7`);
                    const window = await bot.openContainer(bot.blockAt(p));
                    window.close();
                    await waitFor(() => agent.storage.chests('c1').chests[0].stock.items.wheat === 27, 3000,
                        'the registry to learn from a closed chest');
                } finally {
                    bot.openContainer = opener;
                    for (const listener of bot.listeners('windowClose'))
                        if (!listeners.includes(listener)) bot.off('windowClose', listener);
                }
            } finally {
                rmSync(dir, { recursive: true, force: true });
                await clearSite(world);
            }
        },
    },
    {
        name: 'storage walks a long room of a hundred chests, finds the far ones, names the sections and counts one',
        run: async (world) => {
            const { bot, at, command, teleport, expectBlock } = world;
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
            const fill = async (x1, x2, z, block, data = '') => {
                const a = at(x1, 0, z);
                const b = at(x2, 2, z);
                await command(`/fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} ${block}${data}`);
            };
            const started = Date.now();
            // a floor from the platform to well past what can be read from its near end
            const extension = async (block) => {
                const a = at(16, -1, -1);
                const b = at(62, -1, 11);
                await command(`/fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} ${block}`);
            };
            try {
                await extension('smooth_stone');
                await teleport(0, 0, 5);
                // three rows of seventeen on each of two walls, signs on their fronts
                for (const [z, front, facing, labels] of [[1, 2, 'south', ['wood', 'stone', 'ores']],
                    [9, 8, 'north', ['food', 'mob drops', 'redstone']]]) {
                    await fill(-1, 15, z, `chest[facing=${facing},type=single]`);
                    for (const [i, [from, to]] of [[-1, 3], [4, 8], [9, 15]].entries())
                        await fill(from, to, front, `oak_wall_sign[facing=${facing}]`, signData(labels[i]));
                }
                await expectBlock(15, 2, 9, 'chest');
                await expectBlock(15, 2, 8, 'oak_wall_sign');
                const seeded = [[0, 0, 1, 'oak_log', 32], [5, 0, 1, 'cobblestone', 64], [11, 0, 1, 'coal', 20],
                    [15, 0, 1, 'raw_iron', 9], [2, 2, 1, 'spruce_log', 5], [6, 1, 9, 'bone', 12]];
                for (const [x, y, z, item, n] of seeded) {
                    const p = at(x, y, z);
                    await command(`/item replace block ${p.x} ${p.y} ${p.z} container.0 with ${item} ${n}`);
                }

                // the far end wall, without a sign: two chests with frames and two with nothing
                const end = [3, 4, 6, 7];
                for (const z of end) {
                    const p = at(60, 0, z);
                    await command(`/setblock ${p.x} ${p.y} ${p.z} chest[facing=west,type=single]`);
                }
                await expectBlock(60, 0, 7, 'chest');
                for (const [z, item] of [[3, 'oak_log'], [4, 'cobblestone']]) {
                    const frame = at(59, 0, z);
                    await command(`/summon item_frame ${frame.x} ${frame.y} ${frame.z} {Facing:4b,Item:{id:"minecraft:${item}",count:1}}`);
                }
                const log = at(60, 0, 3);
                await command(`/item replace block ${log.x} ${log.y} ${log.z} container.0 with birch_log 30`);

                const box = [at(-1, 0, 0).toArray(), at(62, 3, 10).toArray()];
                // from here the far end is out of sight
                assert.equal(findContainers(bot, box).complete, false);
                const { agent, run } = commandsFor(bot, dir,
                    [{ name: 'hall', kind: 'storage', dimension: 'overworld', box }]);
                const walk_from = Date.now();
                const scanned = await run('!scanStorage');
                console.log(`    the walking scan took ${((Date.now() - walk_from) / 1000).toFixed(1)} s`);
                assert.match(scanned, /106 chests seen\.\nNew: c1-c106\./, scanned);
                assert.match(scanned, /I walked the area\. All of it was seen\./, scanned);
                const far = agent.storage.chests().chests.filter(chest => chest.positions[0][0] === at(60, 0, 0).x)
                    .sort((a, b) => a.positions[0][2] - b.positions[0][2]);
                assert.deepEqual(far.map(chest => `${chest.source} ${chest.label}`),
                    ['frame oak_log', 'frame cobblestone', 'null null', 'null null']);
                const overview = await run('!storageOverview');
                for (const wall of ['north wall', 'south wall'])
                    for (const row of ['lower', 'middle', 'upper'])
                        assert.match(overview, new RegExp(`^hall, ${wall}, ${row} row: 17 chests`, 'm'), overview);
                assert.match(overview, /^hall, east wall.*: 4 chests/m, overview);

                const audited = await run('!auditStorage', { section: 'north wall, lower row' });
                assert.match(audited, /^Counted 17 of 17 chests/, audited);
                const counted = agent.storage.chests().chests.filter(chest => chest.stock);
                assert.equal(counted.length, 17);
                assert.ok(counted.every(chest => chest.positions[0][1] === at(0, 0, 1).y
                    && chest.positions[0][2] === at(0, 0, 1).z));
                const report = await run('!stockReport');
                for (const line of ['oak_log 32', 'cobblestone 64', 'coal 20', 'raw_iron 9'])
                    assert.match(report, new RegExp(`^${line}$`, 'm'), report);
                assert.match(await run('!whereIs', { item: 'coal' }), /coal: 20 in 1 chest/);
                // the top row is within reach from the floor
                const top = at(2, 2, 1);
                assert.match(await run('!countChest', { chest: `${top.x} ${top.y} ${top.z}` }), /spruce_log 5/);
                console.log(`    the large room took ${Math.round((Date.now() - started) / 1000)} s`);
                assert.ok(Date.now() - started < 180_000, 'it took more than three minutes');
            } finally {
                rmSync(dir, { recursive: true, force: true });
                const a = at(16, 0, -1);
                await command(`/kill @e[type=!player,x=${a.x},y=${a.y},z=${a.z},dx=47,dy=4,dz=13]`);
                await clearSite(world);
                const b = at(62, 3, 11);
                await command(`/fill ${a.x} ${a.y} ${a.z} ${b.x} ${b.y} ${b.z} air`);
                await extension('air');
            }
        },
    },
    {
        name: 'storage is wired into an agent: it scans, and learns what is in a chest it opens with putInChest',
        run: async (world) => {
            const { bot, at, command, teleport, expectBlock } = world;
            const name = 'storage_agent';
            // its registry is its own, and one left by an earlier run would not be empty
            const files = path.join(import.meta.dirname, '../../bots', name);
            let session = null;
            try {
                rmSync(files, { recursive: true, force: true });
                await teleport(11, 0, 11);
                const p = at(3, 0, 3);
                await command(`/setblock ${p.x} ${p.y} ${p.z} chest[facing=south]`);
                await command(`/setblock ${p.x} ${p.y} ${p.z + 1} oak_wall_sign[facing=south]${signData('wheat')}`);
                await expectBlock(3, 0, 3, 'chest');
                session = await startAgent({ name, port: 8097, host: settings.host, mc_port: settings.port,
                    version: settings.minecraft_version });
                const { agent } = session;
                const stand = at(3, 0, 6);
                await command(`/tp ${name} ${stand.x + 0.5} ${stand.y} ${stand.z + 0.5}`);
                await command(`/clear ${name}`);
                await command(`/give ${name} wheat 12`);
                await waitFor(() => agent.inventory.wheat === 12, 10000, 'the agent to have the wheat');
                agent.command('!scanStorage("5")');
                await agent.expectOutput(/1 chest seen/);
                agent.command(`!putInChest("wheat", 12)`);
                await waitFor(() => !agent.inventory.wheat, 20000, 'the wheat to be put away');
                await agent.untilIdle();
                agent.command('!stockReport');
                await agent.expectOutput(/wheat 12/);
            } finally {
                await session?.stop();
                rmSync(files, { recursive: true, force: true });
                await clearSite(world);
            }
        },
    },
    {
        name: 'storage finds the containers of a chest room, counts them and fills a registry',
        run: async (world) => {
            const { bot, at, site } = world;
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
            try {
                await buildRoom(world);
                const box = [at(0, 0, 0).toArray(), at(14, 3, 14).toArray()];
                const found = findContainers(bot, box);
                assert.equal(found.complete, true, found.error);
                assert.deepEqual(found.containers.filter(c => c.label).map(c => `${c.source} ${c.label}`),
                    ['sign Wheat', 'sign Mob Drops', 'sign seeds', 'frame cobblestone']);
                assert.deepEqual(found.containers.map(c => ({ at: c.positions.map(p => inSite(site, p).join(' ')),
                    kind: c.kind, label: c.label })), [
                    { at: ['1 0 3'], kind: 'chest', label: 'Wheat' },
                    { at: ['1 0 7'], kind: 'chest', label: null },
                    { at: ['2 0 7'], kind: 'chest', label: null },
                    { at: ['4 0 3', '5 0 3'], kind: 'chest', label: 'Mob Drops' },
                    { at: ['5 0 7'], kind: 'chest', label: null },
                    { at: ['7 0 3'], kind: 'barrel', label: 'seeds' },
                    { at: ['8 0 7'], kind: 'barrel', label: null },
                    { at: ['9 0 3'], kind: 'chest', label: null },
                    { at: ['11 0 3'], kind: 'chest', label: 'cobblestone' },
                    { at: ['13 0 7'], kind: 'trapped_chest', label: null },
                ]);

                const registry = StorageRegistry.open({ name: bot.username }, { settings: { world: 'gametest' }, dir,
                    items: () => Object.keys(bot.registry.itemsByName),
                    stackSize: (name) => bot.registry.itemsByName[name]?.stackSize ?? 64 });
                const scan = registry.recordScan(found.containers,
                    { zone: { box, dimension: found.containers[0].dimension } });
                assert.ok(scan.ok, scan.error);
                assert.equal(scan.added.length, 10);

                const counts = {};
                for (const { positions } of found.containers) {
                    const name = inSite(site, positions[0]).join(' ');
                    const count = await countContainer(bot, positions);
                    if (name === '5 0 7') {
                        assert.equal(count.ok, false);
                        assert.match(count.error, /cannot be opened: the stone on top/);
                        continue;
                    }
                    assert.ok(count.ok, `${name}: ${count.error}`);
                    assert.equal(bot.currentWindow, null);
                    counts[name] = { size: count.size, filled: count.slots.length, total: total(count) };
                    const audit = registry.recordAudit(positions[0], count);
                    assert.ok(audit.ok, audit.error);
                }
                assert.deepEqual(counts['1 0 3'], { size: 27, filled: 2, total: { wheat: 74 } });
                assert.deepEqual(counts['4 0 3'], { size: 54, filled: 2, total: { bone: 30, string: 12 } });
                assert.deepEqual(counts['7 0 3'], { size: 27, filled: 1, total: { wheat_seeds: 20 } });
                assert.deepEqual(counts['9 0 3'], { size: 27, filled: STACKS, total: { cobblestone: 64 * STACKS } });
                assert.deepEqual(counts['11 0 3'], { size: 27, filled: 0, total: {} });
                assert.deepEqual(counts['8 0 7'], { size: 27, filled: 1, total: { bread: 5 } });

                const report = registry.report();
                for (const line of ['wheat 74', 'bone 30', 'string 12', 'wheat_seeds 20', `cobblestone ${64 * STACKS}`, 'dirt 3'])
                    assert.match(report, new RegExp(`^${line.replace('_', '[_ ]')}\\b`, 'm'), report);
            } finally {
                rmSync(dir, { recursive: true, force: true });
                await clearRoom(world);
            }
        },
    },
    {
        name: 'storage puts items into containers and takes them out, and digs no way to one it cannot reach',
        run: async (world) => {
            const { bot, at, fill, gamemode, give, count, expectBlock, command } = world;
            const pos = (x, y, z) => at(x, y, z).toArray();
            try {
                await gamemode('survival');
                await buildRoom(world);
                await give('wheat', 40);
                await give('cobblestone', 10);

                const put = await depositInto(bot, [pos(1, 0, 3)], { wheat: 40, carrot: 5 });
                assert.ok(put.ok, put.error);
                assert.deepEqual(put.moved, { wheat: 40 });
                assert.deepEqual(total(put.audit), { wheat: 114 });
                const again = await countContainer(bot, [pos(1, 0, 3)]);
                assert.deepEqual(put.audit, { size: again.size, slots: again.slots });
                assert.equal(count('wheat'), 0);

                const full = await depositInto(bot, [pos(9, 0, 3)], { cobblestone: 10 });
                assert.ok(full.ok, full.error);
                assert.deepEqual(full.moved, {});
                assert.equal(count('cobblestone'), 10);

                const double = [pos(4, 0, 3), pos(5, 0, 3)];
                const taken = await withdrawFrom(bot, double, { bone: 10, string: 99, wheat: 1 });
                assert.ok(taken.ok, taken.error);
                assert.deepEqual(taken.moved, { bone: 10, string: 12 });
                assert.deepEqual(total(taken.audit), { bone: 20 });
                const after = await countContainer(bot, double);
                assert.deepEqual(taken.audit, { size: after.size, slots: after.slots });
                assert.equal(count('bone'), 10);
                assert.equal(count('string'), 12);

                for (const result of [await depositInto(bot, [pos(5, 0, 7)], { cobblestone: 1 }),
                    await withdrawFrom(bot, [pos(5, 0, 7)], { dirt: 1 })]) {
                    assert.equal(result.ok, false);
                    assert.match(result.error, /cannot be opened/);
                }
                assert.match((await countContainer(bot, [pos(13, 0, 12)])).error, /no chest or barrel/);

                // walled in on every side: it stays so
                await fill(11, 0, 11, 13, 2, 13, 'stone');
                const inside = at(12, 0, 12);
                await command(`/setblock ${inside.x} ${inside.y} ${inside.z} chest`);
                await command(`/setblock ${inside.x} ${inside.y + 1} ${inside.z} air`);
                await expectBlock(12, 0, 12, 'chest');
                const walled = await countContainer(bot, [pos(12, 0, 12)]);
                assert.equal(walled.ok, false);
                assert.match(walled.error, /could not get to/);
                await expectBlock(11, 0, 12, 'stone');
                await expectBlock(12, 0, 11, 'stone');
                await expectBlock(12, 2, 12, 'stone');
                assert.equal(count('cobblestone'), 10);
            } finally {
                await clearRoom(world);
            }
        },
    },
    {
        name: 'storage tells apart items of one name: the enchanted tool arrives, rockets and named bread stay themselves',
        run: async (world) => {
            const { bot, at, command, teleport, expectBlock, gamemode, count } = world;
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
            const pos = (x) => at(x, 0, 3);
            const kinds = (stack) => (stack.components ?? []).map(component => component.type);
            const inside = async (x) => {
                const window = await bot.openContainer(bot.blockAt(pos(x)));
                const stacks = window.containerItems().map(stack => [stack.name, stack.count, kinds(stack)]);
                window.close();
                await bot.waitForTicks(4);
                return stacks.sort();
            };
            const carried = (name) => bot.inventory.items().filter(stack => stack.name === name);
            const put = async (x, slot, stack) => {
                const p = pos(x);
                await command(`/item replace block ${p.x} ${p.y} ${p.z} container.${slot} with ${stack}`);
            };
            try {
                await gamemode('survival');
                await teleport(4, 0, 6);
                for (const x of [1, 3, 5]) {
                    const p = pos(x);
                    await command(`/setblock ${p.x} ${p.y} ${p.z} chest[facing=south,type=single]`);
                    await expectBlock(x, 0, 3, 'chest');
                }
                await put(1, 0, 'diamond_pickaxe[enchantments={fortune:3}]');
                await put(3, 0, 'firework_rocket[fireworks={flight_duration:3}] 20');
                await put(5, 0, 'bread[custom_name="Bob"] 10');
                // the bot's own, in an earlier slot than anything it takes
                await command('/give @s diamond_pickaxe');
                await command('/give @s firework_rocket[fireworks={flight_duration:1}] 10');
                await waitFor(() => count('diamond_pickaxe') === 1 && count('firework_rocket') === 10, 3000, 'the items');

                // a plain one beside the enchanted one: named by what sets them apart, and had by the tag
                await put(1, 1, 'diamond_pickaxe');
                const { run } = commandsFor(bot, dir);
                assert.match(await run('!scanStorage', { area: '8' }), /3 chests seen/);
                assert.match(await run('!auditStorage'), /^Counted 3 of 3/);
                const listed = await run('!chestInfo', { chest: 'c1' });
                assert.match(listed, /diamond_pickaxe kinds: #000 plain \(1\), #[0-9a-f]{3} fortune 3 \(1\)\./, listed);
                const [, fortune] = /#([0-9a-f]{3}) fortune 3/.exec(listed);
                const refused = await run('!planMove', { moves: 'diamond_pickaxe 1 from c1 to c2' });
                assert.match(refused, /diamond_pickaxe differs[\s\S]*Nothing was planned/, refused);
                await run('!planMove', { moves: `diamond_pickaxe#${fortune} from c1 to c2` });
                const moved = await run('!runStoragePlan', { id: 'p1' });
                assert.match(moved, /1 of 1 step done/, moved);
                assert.equal(carried('diamond_pickaxe').length, 1);
                assert.deepEqual(kinds(carried('diamond_pickaxe')[0]), []);
                assert.deepEqual((await inside(3)).find(([name]) => name === 'diamond_pickaxe'),
                    ['diamond_pickaxe', 1, ['enchantments']]);
                assert.deepEqual((await inside(1)), [['diamond_pickaxe', 1, []]]);

                const stored = await run('!storeIn', { chest: 'c2', items: { firework_rocket: 10 } });
                assert.match(stored, /^Moved firework_rocket 10 into c2\./, stored);
                assert.deepEqual((await inside(3)).filter(([name]) => name === 'firework_rocket').map(([, n]) => n),
                    [10, 20]);
                const unsure = await run('!takeFrom', { chest: 'c2', items: { firework_rocket: 5 } });
                assert.match(unsure, /Nothing went out of c2.*differ/, unsure);

                const taken = await run('!takeFrom', { chest: 'c3', items: { bread: 4 } });
                assert.match(taken, /^Moved bread 4 out of c3\./, taken);
                assert.deepEqual(await inside(5), [['bread', 6, ['custom_name']]]);
                assert.deepEqual(carried('bread').map(stack => [stack.count, kinds(stack)]), [[4, ['custom_name']]]);
            } finally {
                rmSync(dir, { recursive: true, force: true });
                await clearSite(world);
            }
        },
    },
    {
        name: 'storage delivers what it picked up before it was stopped, and says so until it has',
        run: async (world) => {
            const { bot, at, command, teleport, expectBlock, gamemode, count } = world;
            const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-'));
            const pos = (x) => at(x, 0, 3);
            try {
                await gamemode('survival');
                await teleport(4, 0, 6);
                for (const x of [1, 5]) {
                    const p = pos(x);
                    await command(`/setblock ${p.x} ${p.y} ${p.z} chest[facing=south,type=single]`);
                    await expectBlock(x, 0, 3, 'chest');
                }
                const source = pos(1);
                for (const [slot, n] of [[0, 64], [1, 36]])
                    await command(`/item replace block ${source.x} ${source.y} ${source.z} container.${slot} with cobblestone ${n}`);
                const { run } = commandsFor(bot, dir);
                assert.match(await run('!scanStorage', { area: '8' }), /2 chests seen/);
                assert.match(await run('!auditStorage'), /^Counted 2 of 2/);
                await run('!planMove', { moves: 'cobblestone from c1 to c2' });
                // stopped as the first chest closes, with the load on the bot
                bot.once('windowClose', () => bot.interrupt_code = true);
                const cut = await run('!runStoragePlan', { id: 'p1' });
                assert.match(cut, /I was stopped[\s\S]*Still carrying: cobblestone 100 \(from c1, for c2\)/, cut);
                assert.equal(count('cobblestone'), 100);
                const done = await run('!runStoragePlan', { id: 'p1' });
                assert.match(done, /1 of 1 step done[\s\S]*Moved: cobblestone 100/, done);
                assert.equal(count('cobblestone'), 0);
                const held = await countContainer(bot, [pos(5).toArray()]);
                assert.deepEqual(total(held), { cobblestone: 100 });
            } finally {
                rmSync(dir, { recursive: true, force: true });
                await clearSite(world);
            }
        },
    },
];
