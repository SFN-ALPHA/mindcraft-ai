// Tests of reading the chest room from a real world: finding and counting containers, moving items in and out.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageRegistry } from '../../src/fork/storage/registry.js';
import { countContainer, depositInto, findContainers, withdrawFrom } from '../../src/fork/storage/world.js';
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

export const tests = [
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
];
