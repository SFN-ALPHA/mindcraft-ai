// Moves of real items: stacks that share a name and differ, runs cut short, windows that close, answers that are late
// and other hands in the chest. The made-up server keeps its own slots and a state id and answers as the game does,
// some ticks later; the bot's copy of a window is wrong in the ways mineflayer's is. Time passes only as the bot waits.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vec3 } from 'vec3';
import { buildCommand, executeCommand } from '../../src/agent/commands/index.js';
import { discard, eatToHeal, putInChest, takeFromChest } from '../../src/agent/library/skills.js';
import { createStorageCommands } from '../../src/fork/commands/storage.js';
import { openStorage, watchChests } from '../../src/fork/storage/service.js';
import { guardHands } from '../../src/fork/hands.js';
import { describe, identity, tagOf } from '../../src/fork/storage/stacks.js';
import { countContainer, depositInto, withdrawFrom } from '../../src/fork/storage/world.js';
import { useVersion } from '../../src/utils/mcdata.js';

const root = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-storage-items-'));
after(() => rmSync(root, { recursive: true, force: true }));

const SIZES = { diamond_pickaxe: 1, iron_pickaxe: 1, netherite_sword: 1, diamond_helmet: 1, firework_rocket: 64,
    cobblestone: 64, bread: 64, wheat: 64, iron_ingot: 64, gold_ingot: 64, dirt: 64 };
// a tool the server sends comes out of mineflayer with an NBT of its own making
const item = (name, count = 1, components = []) => ({ type: Object.keys(SIZES).indexOf(name) + 1, name, count,
    stackSize: SIZES[name], metadata: 0, components, removedComponents: [],
    nbt: SIZES[name] === 1 ? { type: 'compound', name: '', value: { Damage: { type: 'int', value: 0 } } } : null,
    ...(name.endsWith('pickaxe') && { maxDurability: 250 }) });
const FORTUNE = [{ type: 'enchantments', data: { enchantments: [{ id: 13, level: 3 }] } }];
const flight = (n) => [{ type: 'fireworks', data: { flightDuration: n } }];
const NAMED = [{ type: 'custom_name', data: { type: 'string', value: 'Bob' } }];
const worn = (n) => [{ type: 'damage', data: n }];
const tag = (components, name = 'diamond_pickaxe') => tagOf(item(name, 1, components));
const copy = (stack) => stack ? structuredClone(stack) : null;
const alike = (a, b) => identity(a) === identity(b);

// chests: [{ label, slots: { slot: item }, size }], standing at x 1, 3, 5...; inventory: { slot 9-44: item }; delay:
// ticks each way; spread: ticks between one answer and the next
function setup({ chests, inventory = {}, delay = 0, spread = 0 }) {
    const room = chests.map((chest, i) => ({ ...chest, at: [2 * i + 1, 64, 2], size: chest.size ?? 27 }));
    for (const chest of room) chest.items = Array.from({ length: chest.size }, (_, i) => copy(chest.slots?.[i]));
    const own = Array.from({ length: 36 }, (_, i) => copy(inventory[i + 9]));
    const server = { open: null, cursor: null, state: 1, window: 0, clicks: 0, now: 0, reject: false, silent: false,
        closeAt: null, closeAfter: null, hooks: {} };
    const bot = new EventEmitter();
    bot.setMaxListeners(0);
    const toServer = [];
    const toClient = [];
    let last = 0;
    let known = 1;

    const send = (apply) => {
        last = Math.max(last + spread, server.now + delay);
        toClient.push({ due: last, apply });
    };
    const slotAt = (i) => i < server.open.size ? [server.open.items, i] : [own, i - server.open.size];
    const full = () => {
        const id = server.open.id;
        const state = ++server.state;
        const slots = [...server.open.items, ...own].map(copy);
        const cursor = copy(server.cursor);
        send(() => {
            const window = bot.currentWindow;
            if (window?.id !== id) return;
            slots.forEach((stack, i) => window.slots[i] = copy(stack));
            window.selectedItem = copy(cursor);
            known = state;
            bot.emit(`setWindowItems:${id}`);
        });
    };
    // a whole window the server sends unasked
    server.full = () => server.open && full();
    // a slot somebody else changed, or the server puts right
    server.changed = (slot) => {
        const id = server.open.id;
        const state = ++server.state;
        const [list, i] = slotAt(slot);
        const stack = copy(list[i]);
        send(() => {
            if (bot.currentWindow?.id !== id) return;
            bot.currentWindow.slots[slot] = copy(stack);
            known = state;
        });
    };
    const apply = (slot, button) => {
        const [list, i] = slotAt(slot);
        const there = list[i];
        const cursor = server.cursor;
        if (!cursor) {
            if (!there) return;
            const n = button === 0 ? there.count : Math.ceil(there.count / 2);
            server.cursor = { ...copy(there), count: n };
            there.count -= n;
            if (there.count === 0) list[i] = null;
        } else if (!there || alike(there, cursor)) {
            const n = Math.min(button === 0 ? cursor.count : 1, cursor.stackSize - (there?.count ?? 0));
            if (n <= 0) return;
            list[i] = { ...copy(cursor), count: (there?.count ?? 0) + n };
            cursor.count -= n;
            if (cursor.count === 0) server.cursor = null;
        } else {
            [list[i], server.cursor] = [cursor, there];
        }
    };
    // as the game does on a close: what is on the cursor goes back into the inventory, or on the ground
    const drop = () => {
        const free = own.findIndex(stack => !stack);
        if (server.cursor && free >= 0) own[free] = server.cursor;
        server.cursor = null;
        server.open = null;
    };
    server.close = () => {
        drop();
        send(() => bot.currentWindow = null);
    };
    const serve = (message) => {
        if (server.silent) return;
        if (message.inventory) {
            const slots = own.map(copy);
            send(() => {
                slots.forEach((stack, i) => bot.inventory.slots[i + 9] = stack);
                bot.emit('setWindowItems:0');
            });
            return;
        }
        if (message.close) return void (message.close === server.open?.id && drop());
        if (!server.open || message.window !== server.open.id) return;
        if (message.slot === undefined) return full();
        server.clicks++;
        server.hooks.click?.(server.clicks);
        if (server.clicks === server.closeAt) server.close();
        if (!server.open) return;
        const stale = message.state !== server.state;
        if (!server.reject) apply(message.slot, message.button);
        if (server.clicks === server.closeAfter) return server.close();
        if (stale) full();
        else server.changed(message.slot);
    };
    const step = () => {
        server.now++;
        server.hooks.tick?.(server.now);
        while (toServer.length > 0 && toServer[0].due <= server.now) serve(toServer.shift());
        while (toClient.length > 0 && toClient[0].due <= server.now) toClient.shift().apply();
    };
    const post = (message) => toServer.push({ due: server.now + delay, ...message });

    const openWindow = (chest) => {
        server.open = chest;
        chest.id = server.window = server.window % 100 + 1;
        known = ++server.state;
        const window = { id: chest.id, inventoryStart: chest.size, inventoryEnd: chest.size + 36, selectedItem: null,
            slots: [...chest.items, ...own].map(copy),
            containerItems: () => window.slots.slice(0, chest.size).filter(Boolean),
            close() {
                while (toServer.length > 0) serve(toServer.shift());
                // as mineflayer: only a slot whose type or count changed is taken over
                for (let i = 0; i < 36; i++) {
                    const now = window.slots[chest.size + i];
                    const had = bot.inventory.slots[i + 9];
                    if (now?.type !== had?.type || now?.count !== had?.count) bot.inventory.updateSlot(i + 9, now);
                }
                drop();
                bot.currentWindow = null;
            } };
        return window;
    };

    const slots = Array(46).fill(null);
    own.forEach((stack, i) => slots[i + 9] = copy(stack));
    Object.assign(bot, {
        game: { dimension: 'minecraft:overworld' },
        entity: { position: new Vec3(0.5, 64, 0.5) },
        interrupt_code: false,
        currentWindow: null,
        registry: { enchantments: { 13: { name: 'fortune' } },
            itemsByName: Object.fromEntries(Object.entries(SIZES).map(([name, stackSize]) =>
                [name, { name, stackSize }])) },
        inventory: { id: 0, inventoryStart: 9, slots, updateSlot: (i, stack) => slots[i] = copy(stack),
            items: () => slots.slice(9, 45).filter(Boolean).map(copy),
            emptySlotCount: () => slots.slice(9, 45).filter(stack => !stack).length },
        waitForTicks: (n) => {
            for (let i = 0; i < n; i++) step();
            return Promise.resolve();
        },
        // what mineflayer shows meanwhile: the move done, whatever the server makes of it
        clickWindow: (slot, button) => {
            const window = bot.currentWindow;
            post({ window: window.id, slot, button, state: known });
            const there = window.slots[slot];
            if (!window.selectedItem) {
                if (there) [window.selectedItem, window.slots[slot]] = [there, null];
            } else if (!there && button === 0) {
                [window.selectedItem, window.slots[slot]] = [null, window.selectedItem];
            }
            return Promise.resolve();
        },
        _client: { write: (name, packet) => name === 'close_window' && post({ close: packet.windowId }) },
        _syncWindow: (window) => {
            post(window.id === 0 ? { inventory: true } : { window: window.id });
            return new Promise(resolve => bot.once(`setWindowItems:${window.id}`, resolve));
        },
        unequip: (place) => {
            const at = { head: 5, torso: 6, legs: 7, feet: 8, 'off-hand': 45 }[place];
            const free = own.findIndex(stack => !stack);
            own[free] = slots[at];
            slots[free + 9] = copy(slots[at]);
            slots[at] = null;
            return Promise.resolve();
        },
    });

    const chestAt = (x) => room.find(chest => chest.at[0] === x);
    Object.assign(bot, {
        output: '',
        chat() {},
        modes: { isOn: (mode) => mode === 'cheat' },
        blockAt: (position) => {
            const chest = position.y === 64 && position.z === 2 ? chestAt(position.x) : null;
            return chest && !chest.gone
                ? { name: 'chest', position, getProperties: () => ({ facing: 'north', type: 'single' }) }
                : { name: 'air', position, boundingBox: 'empty', shapes: [], getProperties: () => ({}) };
        },
        openBlock: (block) => {
            const window = bot.currentWindow = openWindow(chestAt(block.position.x));
            bot.emit('windowOpen', window);
            return Promise.resolve(window);
        },
    });
    const world = {
        needsWalk: () => false,
        findContainers: () => ({ complete: true, containers: room.map(chest => ({ positions: [chest.at],
            dimension: 'overworld', kind: 'chest', label: chest.label ?? null, source: chest.label ? 'sign' : null })) }),
        countContainer, depositInto, withdrawFrom,
    };

    const agent = { name: 'Helper', bot, base: { zones: () => [] }, actions: {
        async runAction(label, fn) {
            bot.interrupt_code = false;
            await fn();
            return { message: '', interrupted: bot.interrupt_code };
        },
    } };
    const dir = mkdtempSync(path.join(root, 'w-'));
    agent.storage = openStorage(agent, { settings: { world: 'family' }, dir, log: { warn() {} } });
    const commands = new Map(createStorageCommands(world).map(command => [command.name, command]));
    const run = (name, ...args) => {
        const command = commands.get(name);
        const defaults = Object.values(command.params ?? {}).map(param => param.default);
        return command.perform(agent, ...defaults.map((value, i) => args[i] ?? value), ...args.slice(defaults.length));
    };
    const stacksIn = (list) => list.filter(Boolean).map(({ name, count, components }) => ({ name, count, components }));
    // one that something else opened and left, as useOn with a hand does
    const leftOpen = (i = 0) => bot.openBlock(bot.blockAt(new Vec3(...room[i].at)));
    return { agent, bot, server, own, slots, room, world, run, leftOpen, file: path.join(dir, 'family.json'),
        inChest: (i) => stacksIn(room[i].items), carried: () => stacksIn(own),
        stock: (id) => agent.storage.chests(id).chests[0].stock };
}

async function counted(options) {
    const game = setup(options);
    await game.run('!scanStorage');
    await game.run('!auditStorage');
    return game;
}

// stops the bot as soon as it has taken something out of a chest
function stopAfterPickup(game) {
    const withdraw = game.world.withdrawFrom;
    game.world.withdrawFrom = async (...args) => {
        const result = await withdraw(...args);
        game.bot.interrupt_code = true;
        return result;
    };
    return () => game.world.withdrawFrom = withdraw;
}

// a plan of one move from c1 to c2, stopped with the load on the bot
async function pickedUp(options, moves) {
    const game = await counted(options);
    await game.run('!planMove', moves);
    const restore = stopAfterPickup(game);
    const report = await game.run('!runStoragePlan', 'p1');
    restore();
    return { ...game, report };
}

const stack = (name, count, components = []) => ({ name, count, components });
const sum = (stacks, name) => stacks.filter(one => one.name === name).reduce((total, one) => total + one.count, 0);
const COBBLE = [{ slots: { 0: item('cobblestone', 64), 1: item('cobblestone', 36) } }, { label: 'cobblestone' }];

test('what is withdrawn is what is delivered, and the bot keeps its own pickaxe', async () => {
    // the bot's plain one sits in an earlier slot than the owner's will land in
    const game = await counted({ chests: [{ slots: { 4: item('diamond_pickaxe', 1, FORTUNE) } }, { label: 'diamond_pickaxe' }],
        inventory: { 9: item('diamond_pickaxe') } });
    await game.run('!planMove', 'diamond_pickaxe from c1 to c2');
    assert.match(await game.run('!runStoragePlan', 'p1'), /1 of 1 step done/);
    assert.deepEqual(game.inChest(1), [stack('diamond_pickaxe', 1, FORTUNE)]);
    assert.deepEqual(game.carried(), [stack('diamond_pickaxe', 1)]);
    // and the bot's own copy knows which it has
    assert.equal(identity(game.slots[9]), identity(item('diamond_pickaxe')));
});

test('unlike items are listed by tag instead of chosen, and one is had by its tag', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('diamond_pickaxe'), 1: item('diamond_pickaxe', 1, FORTUNE) } },
        { label: 'diamond_pickaxe' }] });
    const listing = new RegExp(`diamond_pickaxe differs: #000 plain \\(1\\), #${tag(FORTUNE)} fortune 3 \\(1\\)`);
    assert.match(await game.run('!chestInfo', 'c1'), new RegExp(`diamond_pickaxe kinds: #000 plain \\(1\\), #${tag(FORTUNE)}`));
    const refused = await game.run('!takeFrom', 'c1', { diamond_pickaxe: 1 });
    assert.match(refused, /^Nothing went out of c1\./);
    assert.match(refused, listing);
    assert.deepEqual(game.carried(), []);
    assert.match(await game.run('!planFetch', 'diamond_pickaxe 1'), listing);
    assert.match(await game.run('!takeFrom', 'c1', { [`diamond_pickaxe#${tag(FORTUNE)}`]: 1 }), /^Moved diamond_pickaxe#/);
    assert.deepEqual(game.carried(), [stack('diamond_pickaxe', 1, FORTUNE)]);
    assert.match(await game.run('!takeFrom', 'c1', { 'diamond_pickaxe#000': 1 }), /^Moved diamond_pickaxe#000 1 out/);
    // storing one of them by name is a choice too
    assert.match(await game.run('!storeIn', 'c1', { diamond_pickaxe: 1 }), /Nothing went into c1[\s\S]*differs/);
    assert.match(await game.run('!storeItems', 'diamond_pickaxe 1'), /differs[\s\S]*Nothing was planned/);
    assert.match(await game.run('!storeIn', 'c1', { diamond_pickaxe: 2 }), /^Moved diamond_pickaxe 2 into c1/);
});

test('two unlike items are not shared out between two places by slot order', async () => {
    const chests = [{ slots: { 0: item('diamond_pickaxe'), 1: item('diamond_pickaxe', 1, FORTUNE) } },
        { label: 'diamond_pickaxe' }, {}];
    const tagged = `diamond_pickaxe#${tag(FORTUNE)} 1 from c1 to c2`;
    // whatever order they are asked in
    for (const asked of [`${tagged}; diamond_pickaxe#000 1 from c1 to c3`, `diamond_pickaxe#000 1 from c1 to c3; ${tagged}`]) {
        const game = await counted({ chests });
        const moves = 'diamond_pickaxe 1 from c1 to c2; diamond_pickaxe 1 from c1 to c3';
        assert.match(await game.run('!planMove', moves), /differs[\s\S]*Nothing was planned/);
        // one tag and one without is still a choice
        assert.match(await game.run('!planMove', `${tagged}; diamond_pickaxe 1 from c1 to c3`), /Nothing was planned/);
        await game.run('!planMove', asked);
        assert.match(await game.run('!runStoragePlan', 'p1'), /2 of 2 steps done/);
        assert.deepEqual(game.inChest(1), [stack('diamond_pickaxe', 1, FORTUNE)]);
        assert.deepEqual(game.inChest(2), [stack('diamond_pickaxe', 1)]);
    }
});

test('a kind is fetched from the chest that holds it', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('diamond_pickaxe') } },
        { slots: { 0: item('diamond_pickaxe', 1, FORTUNE) } }] });
    const fetched = await game.run('!fetchItems', `diamond_pickaxe#${tag(FORTUNE)}`);
    assert.match(fetched, /1 of 1 step done/);
    assert.doesNotMatch(fetched, /Short|at all/);
    assert.deepEqual(game.carried(), [stack('diamond_pickaxe', 1, FORTUNE)]);
    // and moved by its tag without a count
    assert.match(await game.run('!planMove', 'diamond_pickaxe#000 from c1 to c2'), /diamond_pickaxe#000 1 from c1/);
    assert.match(await game.run('!planFetch', 'diamond_pickaxe#fff 1'), /Short in the counted chests: no diamond_pickaxe#fff/);
});

test('tools that differ only in wear are one kind: the least worn goes first, and that is said', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('iron_pickaxe', 1, worn(100)), 1: item('iron_pickaxe', 1, worn(49)) } }] });
    assert.doesNotMatch(await game.run('!chestInfo', 'c1'), /kinds/);
    const report = await game.run('!takeFrom', 'c1', { iron_pickaxe: 1 });
    assert.match(report, /^Moved iron_pickaxe 1 out of c1\. Took the iron_pickaxe with 201 of 250 uses left; 1 more there/);
    assert.deepEqual(game.carried(), [stack('iron_pickaxe', 1, worn(49))]);
});

test('a kind is told by enchantments, name and contents, whatever order the server puts them in', () => {
    const ench = (...ids) => [{ type: 'enchantments', data: { enchantments: ids.map(id => ({ id, level: 1 })) } }];
    const box = (...ids) => [{ type: 'container', data: { contents: [{ itemId: 5, components: ench(...ids) }] } }];
    const pick = (components) => identity(item('diamond_pickaxe', 1, components));
    assert.equal(pick(ench(1, 2)), pick(ench(2, 1)));
    assert.equal(pick(box(1, 2)), pick(box(2, 1)));
    assert.notEqual(pick([{ type: 'custom_data', data: { value: { 'a:1,b': 2 } } }]),
        pick([{ type: 'custom_data', data: { value: { a: 1, b: 2 } } }]));
    const said = (components) => describe(item('diamond_pickaxe', 1, components), { enchantments: { 13: { name: 'fortune' } } });
    assert.equal(said([...FORTUNE, ...NAMED, ...worn(3)]), 'fortune 3, "Bob"');
    assert.equal(said(box(1)), 'holds items');
    assert.equal(said(flight(2)), 'differs otherwise');
});

test('rockets of different flight are not merged, and a named stack is not room for a plain one', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('firework_rocket', 20, flight(3)), 1: item('bread', 10, NAMED) } }],
        inventory: { 9: item('firework_rocket', 10, flight(1)), 10: item('bread', 5) } });
    const report = await game.run('!storeIn', 'c1', { firework_rocket: 10, bread: 5 });
    assert.match(report, /^Moved firework_rocket 10, bread 5 into c1\.$/);
    assert.deepEqual(game.inChest(0), [stack('firework_rocket', 20, flight(3)), stack('bread', 10, NAMED),
        stack('firework_rocket', 10, flight(1)), stack('bread', 5)]);
    // the room counted on is that of plain stacks only
    assert.deepEqual(game.stock('c1').room, { bread: 59 });
});

test('part of a stack goes where its like is, and the rest stays where it was', async () => {
    for (const taken of [5, 40]) {
        const game = await counted({ chests: [{ slots: { 3: item('bread', 50, NAMED) } }],
            inventory: { 9: item('bread', 7) } });
        assert.match(await game.run('!takeFrom', 'c1', { bread: taken }), new RegExp(`^Moved bread ${taken} out`));
        assert.deepEqual(game.inChest(0), [stack('bread', 50 - taken, NAMED)]);
        assert.deepEqual(game.carried(), [stack('bread', 7), stack('bread', taken, NAMED)]);
    }
});

test('late answers do not make the moves after a part stack read as not moved', async () => {
    for (const [delay, spread] of [[1, 0], [2, 1], [1, 3], [6, 5]]) {
        for (const n of [30, 64]) {
            const game = await counted({ delay, spread, chests: [{ slots: { 0: item('cobblestone', 64),
                1: item('bread', 5), 2: item('diamond_pickaxe', 1, FORTUNE) } }] });
            const report = await game.run('!takeFrom', 'c1', { cobblestone: n, bread: 5, diamond_pickaxe: 1 });
            assert.equal(report, `Moved cobblestone ${n}, bread 5, diamond_pickaxe 1 out of c1.`, `${delay} ${spread}`);
            assert.equal(sum(game.carried(), 'cobblestone'), n);
            assert.equal(game.stock('c1').stale, false);
        }
    }
});

test('something else put into the target slot in flight is counted out, named and left on its side', async () => {
    for (const into of [true, false]) {
        const pickaxe = item('diamond_pickaxe', 1, FORTUNE);
        const game = await counted({ delay: 2, chests: [{ slots: into ? {} : { 0: item('cobblestone', 64) } }],
            inventory: into ? { 9: item('cobblestone', 64) } : {} });
        game.server.hooks.click = (n) => {
            if (n !== 1) return;
            if (into) {
                game.room[0].items[0] = pickaxe;
                game.server.changed(0);
            } else {
                // picked up off the ground into the first empty slot
                game.own[0] = pickaxe;
                game.server.changed(27);
            }
        };
        const report = await game.run(into ? '!storeIn' : '!takeFrom', 'c1', { cobblestone: 64 });
        assert.match(report, /can't tell where diamond_pickaxe 1 went/);
        assert.match(report, /I stopped because a diamond_pickaxe turned up/);
        // the pickaxe stays where it had turned up, and nothing of it is recorded as fresh
        assert.equal(sum(into ? game.inChest(0) : game.carried(), 'diamond_pickaxe'), 1, report);
        assert.equal(sum(into ? game.carried() : game.inChest(0), 'diamond_pickaxe'), 0);
        assert.equal(game.stock('c1').stale, true);
    }
});

test('a hopper topping up the stack being filled leaves nothing behind unsaid', async () => {
    const game = await counted({ delay: 2, chests: [{ slots: { 0: item('wheat', 24) } }, { label: 'wheat', slots: { 0: item('wheat', 40) } }] });
    await game.run('!planMove', 'wheat from c1 to c2');
    game.server.hooks.click = (n) => {
        if (n === 3) {
            game.room[1].items[0].count++;
            game.server.changed(0);
        }
    };
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /1 of 1 step done[\s\S]*Moved: wheat 24\./);
    assert.deepEqual(game.carried(), []);
    assert.equal(sum(game.inChest(1), 'wheat'), 65);
});

test('a hopper feeding the chest being taken from does not stop the run', async () => {
    const slots = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i, item('wheat', 60)]));
    const game = await counted({ delay: 2, chests: [{ slots }] });
    game.server.hooks.tick = (now) => {
        const at = game.server.open?.items.findIndex(one => one && one.count < 64) ?? -1;
        if (now % 3 || at < 0) return;
        game.server.open.items[at].count++;
        game.server.changed(at);
    };
    const report = await game.run('!takeFrom', 'c1', { wheat: 300 });
    assert.doesNotMatch(report, /can't tell|stopped/);
    assert.ok(sum(game.carried(), 'wheat') >= 300, report);
});

test('what comes out beyond the plan, because the stack grew just then, is said', async () => {
    const game = await counted({ delay: 2, chests: [{ slots: { 0: item('wheat', 60) } }, { label: 'wheat' }] });
    await game.run('!planMove', 'wheat from c1 to c2');
    game.server.hooks.click = (n) => {
        if (n !== 1) return;
        game.room[0].items[0].count++;
        game.server.changed(0);
    };
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /1 of 1 step done[\s\S]*1 more wheat than planned came out of c1/);
    assert.equal(sum(game.carried(), 'wheat'), 1);
});

test('room is used as it was counted: like stacks first', async () => {
    const inventory = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [i + 9, item('dirt', 64)]));
    inventory[42] = item('cobblestone', 10);
    const game = await counted({ inventory, chests: [{ slots: { 0: item('cobblestone', 54) } },
        { slots: { 0: item('iron_ingot', 64) } }, { slots: { 0: item('gold_ingot', 64) } }] });
    const report = await game.run('!fetchItems', 'cobblestone 54, iron_ingot 64, gold_ingot 64');
    assert.match(report, /3 of 3 steps done/);
    assert.equal(sum(game.carried(), 'gold_ingot'), 64);
});

test('a run stopped between pickup and delivery delivers first the next time, and says so until it has', async () => {
    const game = await pickedUp({ chests: COBBLE }, 'cobblestone from c1 to c2');
    assert.match(game.report, /I was stopped with 0 of 1 step done/);
    assert.match(game.report, /Still carrying: cobblestone \d+ \(from c1, for c2\)/);
    assert.match(game.report, /Not finished: 1; runStoragePlan p1 finishes them/);
    assert.deepEqual(game.inChest(1), []);
    const done = await game.run('!runStoragePlan', 'p1');
    assert.match(done, /1 of 1 step done[\s\S]*Moved: cobblestone 100\./);
    assert.doesNotMatch(done, /Still carrying/);
    assert.deepEqual(game.inChest(1), [stack('cobblestone', 64), stack('cobblestone', 36)]);
    assert.deepEqual(game.carried(), []);
});

test('what is on the bot is still delivered when the plan has gone out of date', async () => {
    // one slot free, so the first load is not all of it
    const inventory = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [i + 10, item('diamond_pickaxe')]));
    const game = await pickedUp({ chests: COBBLE, inventory }, 'cobblestone from c1 to c2');
    // somebody puts something into the chest it was taking from
    game.room[0].items[5] = item('wheat', 1);
    await game.run('!countChest', 'c1');
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /out of date \(c1.*changed\), so I only deliver what I carried/);
    assert.equal(game.carried().length, 35);
    assert.deepEqual(game.inChest(1), [stack('cobblestone', 64)]);
    assert.match(await game.run('!runStoragePlan', 'p1'), /no plan p1/);
});

test('a sword used since it was picked up is still delivered', async () => {
    const game = await pickedUp({ chests: [{ slots: { 0: item('netherite_sword', 1, FORTUNE) } }, { label: 'netherite_sword' }] },
        'netherite_sword from c1 to c2');
    // drawn in a fight: another slot, and worn
    game.own[3] = game.own[0];
    game.own[0] = null;
    game.own[3].components.push({ type: 'damage', data: 3 });
    assert.match(await game.run('!runStoragePlan', 'p1'), /1 of 1 step done/);
    assert.deepEqual(game.inChest(1), [stack('netherite_sword', 1, [...FORTUNE, ...worn(3)])]);
});

test('armour put on since it was picked up is taken off and delivered', async () => {
    const game = await pickedUp({ chests: [{ slots: { 0: item('diamond_helmet') } }, { label: 'diamond_helmet' }] },
        'diamond_helmet from c1 to c2');
    game.slots[5] = { ...game.own[0], components: worn(2) };
    game.own[0] = null;
    game.slots[9] = null;
    assert.match(await game.run('!runStoragePlan', 'p1'), /1 of 1 step done/);
    assert.deepEqual(game.inChest(1), [stack('diamond_helmet', 1, worn(2))]);
    assert.equal(game.slots[5], null);
});

test('the helmet of its own that was swapped into its slot is not delivered in its place', async () => {
    for (const wear of [[], worn(2)]) {
        const game = await pickedUp({ chests: [{ slots: { 0: item('diamond_helmet') } }, { label: 'diamond_helmet' }] },
            'diamond_helmet from c1 to c2');
        // as equipping does: the new one on the head, the old one where the new one was
        game.slots[5] = { ...game.own[0], components: wear };
        game.own[0] = item('diamond_helmet', 1, worn(77));
        game.slots[9] = copy(game.own[0]);
        const report = await game.run('!runStoragePlan', 'p1');
        if (wear.length === 0) {
            // untouched, it can be told from the old one: it is taken off and delivered
            assert.deepEqual(game.inChest(1), [stack('diamond_helmet', 1)]);
            assert.equal(sum(game.carried(), 'diamond_helmet'), 1);
        } else {
            assert.match(report, /can't tell which is which[\s\S]*Still carrying: diamond_helmet 1/);
            assert.deepEqual(game.inChest(1), []);
        }
    }
});

test('a tag passes the check of item counts', async () => {
    useVersion('26.1');
    for (const items of [{ 'diamond_pickaxe#a3f': 1 }, 'diamond_pickaxe#a3f 1']) {
        const answer = await executeCommand({}, { name: '!takeFrom', params: { chest: 'c1', items } });
        assert.match(answer, /Storage is unknown/);
    }
});

test('what can not be told apart stays owed, and is said', async () => {
    const game = await pickedUp({ chests: [{ slots: { 0: item('iron_pickaxe', 1, worn(5)) } }, { label: 'iron_pickaxe' }],
        inventory: { 9: item('iron_pickaxe', 1, worn(9)) } }, 'iron_pickaxe from c1 to c2');
    // both have been used since, and have changed places
    game.own[1].components = worn(11);
    [game.own[4], game.own[1]] = [game.own[1], null];
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /2 iron_pickaxe that differ only in wear[\s\S]*1 still carried/);
    assert.match(report, /Still carrying: iron_pickaxe 1/);
    assert.deepEqual(game.inChest(1), []);
});

test('a death takes the load off the plan, and it is said', async () => {
    const game = await pickedUp({ chests: COBBLE }, 'cobblestone from c1 to c2');
    game.own.fill(null);
    game.bot.emit('death');
    // what the bot gathers for itself afterwards is its own
    game.own[5] = item('cobblestone', 64);
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /no plan p1[\s\S]*I died while carrying cobblestone 100 \(from c1, for c2\) for plan p1/);
    assert.deepEqual(game.inChest(1), []);
    assert.deepEqual(game.carried(), [stack('cobblestone', 64)]);
});

test('a load that can not be delivered goes back where it came from', async () => {
    const game = await counted({ chests: COBBLE });
    await game.run('!planMove', 'cobblestone from c1 to c2');
    game.room[1].gone = true;
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /any more; I put 100 back into c1\./);
    assert.doesNotMatch(report, /Still carrying/);
    assert.deepEqual(game.carried(), []);
    assert.equal(sum(game.inChest(0), 'cobblestone'), 100);
    assert.equal(game.agent.storage.chests('c2').chests[0].missing, true);
});

test('a load that can go neither way is reported as carried until it is delivered', async () => {
    const game = await counted({ chests: COBBLE });
    await game.run('!planMove', 'cobblestone from c1 to c2');
    const deposit = game.world.depositInto;
    game.world.depositInto = () => Promise.resolve({ ok: false, error: 'I could not get to the chest.' });
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /100 still carried/);
    assert.match(report, /Still carrying: cobblestone 100 \(from c1, for c2\)/);
    game.world.depositInto = deposit;
    assert.match(await game.run('!runStoragePlan', 'p1'), /1 of 1 step done/);
    assert.deepEqual(game.carried(), []);
});

test('a window the server closes stops the run, and the inventory is asked for again', async () => {
    const game = await counted({ delay: 1, chests: [{ slots: { 0: item('cobblestone', 64), 1: item('bread', 3) } }] });
    // after the stack was picked up, and before it is put down
    game.server.closeAt = 2;
    const report = await game.run('!takeFrom', 'c1', { cobblestone: 64, bread: 3 });
    assert.match(report, /Nothing went out of c1/);
    assert.match(report, /can't tell where cobblestone 64 went/);
    assert.match(report, /I stopped because the chest window closed/);
    assert.equal(game.server.clicks, 2);
    assert.equal(game.stock('c1').stale, true);
    assert.equal(sum(game.bot.inventory.items(), 'cobblestone'), 64);
    assert.doesNotMatch(report, /no room|not there/);
});

test('a plan cut off by a closing window does not call a step done when its rest was given up', async () => {
    const game = await counted({ delay: 1, chests: [{ slots: { 0: item('cobblestone', 64), 1: item('cobblestone', 64) } },
        { label: 'cobblestone' }] });
    await game.run('!planMove', 'cobblestone from c1 to c2');
    // as the second stack is picked up
    game.server.closeAt = 3;
    assert.match(await game.run('!runStoragePlan', 'p1'), /can't tell where 64 cobblestone went/);
    game.server.closeAt = null;
    const done = await game.run('!runStoragePlan', 'p1');
    assert.match(done, /0 of 1 step done[\s\S]*64 delivered; 64 more were not taken/);
});

// one stack of the plan's is put into c2, and what is then on the bot of the same kind is its own
async function cutShort(cut) {
    const game = await counted({ delay: 1, chests: [{ slots: { 0: item('cobblestone', 64) } }, { label: 'cobblestone' }] });
    await game.run('!planMove', 'cobblestone from c1 to c2');
    cut(game.server);
    const report = await game.run('!runStoragePlan', 'p1');
    Object.assign(game.server, { closeAt: null, closeAfter: null, silent: false, hooks: {} });
    return { ...game, report };
}
const mine = (game, i, stack) => {
    game.own[i] = stack;
    game.slots[i + 9] = copy(stack);
};

test('a delivery that landed as the window closed is not made again out of what is the bot\'s', async () => {
    const game = await cutShort(server => server.closeAfter = 4);
    assert.match(game.report, /64 cobblestone are not on me any more, so they are in c2 or on the ground/);
    assert.doesNotMatch(game.report, /Still carrying/);
    mine(game, 0, item('cobblestone', 64));
    assert.match(await game.run('!runStoragePlan', 'p1'), /no plan p1/);
    assert.equal(sum(game.inChest(1), 'cobblestone'), 64);
    assert.equal(sum(game.carried(), 'cobblestone'), 64);
});

test('a delivery the closing window undid is counted as still carried, and made the next time', async () => {
    const game = await cutShort(server => server.closeAt = 4);
    assert.match(game.report, /none of it left me[\s\S]*Still carrying: cobblestone 64/);
    assert.match(await game.run('!runStoragePlan', 'p1'), /1 of 1 step done/);
    assert.equal(sum(game.inChest(1), 'cobblestone'), 64);
});

test('with no word from the server a delivery in doubt is given up, and said', async () => {
    // nothing is heard after the stack was picked up to be put into c2
    const game = await cutShort(server => server.hooks.click = (n) => n === 3 && (server.silent = true));
    assert.match(game.report, /can't tell whether 64 cobblestone reached c2.*send nothing in their place/);
    assert.doesNotMatch(game.report, /Still carrying/);
    mine(game, 0, item('cobblestone', 64));
    assert.match(await game.run('!runStoragePlan', 'p1'), /no plan p1/);
    assert.equal(sum(game.carried(), 'cobblestone'), 64);
});

test('a move the server refuses is not recorded as done', async () => {
    for (const delay of [0, 3]) {
        const game = await counted({ delay, chests: [{ slots: { 0: item('cobblestone', 64) } }] });
        game.server.reject = true;
        const report = await game.run('!takeFrom', 'c1', { cobblestone: 64 });
        assert.match(report, /Nothing went out of c1.*the server did not take the move/);
        assert.deepEqual(game.carried(), []);
        assert.deepEqual(game.stock('c1').items, { cobblestone: 64 });
    }
});

test('a silent server is given up on soon after a stop', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('cobblestone', 64) } }] });
    let stopped_at = null;
    game.server.hooks.click = () => game.server.silent = true;
    game.server.hooks.tick = (now) => {
        if (!game.server.silent || stopped_at !== null) return;
        stopped_at = now;
        game.bot.interrupt_code = true;
    };
    const report = await game.run('!takeFrom', 'c1', { cobblestone: 64 });
    assert.match(report, /the server did not say what the chest holds/);
    // three seconds, where a stopped action has ten
    assert.ok(game.server.now - stopped_at < 100, `${game.server.now - stopped_at} ticks`);
});

test('nothing is equipped, dropped or eaten while a chest is open', async () => {
    const game = await counted({ delay: 1, chests: [{ slots: { 0: item('cobblestone', 64), 12: item('diamond_pickaxe', 1, FORTUNE) } }],
        inventory: { 12: item('netherite_sword') } });
    let drawn = 0;
    // as mineflayer's equip does: clicks by the inventory's slot numbers, into whatever window is open
    game.bot.equip = async () => {
        drawn++;
        if (!game.bot.currentWindow) return;
        await game.bot.clickWindow(12, 0);
        await game.bot.clickWindow(36, 0);
    };
    guardHands(game.bot);
    const equips = [];
    game.server.hooks.click = (n) => n === 1
        && equips.push(game.bot.equip(null, 'hand').then(() => 'drawn', err => err.message));
    await game.run('!takeFrom', 'c1', { cobblestone: 64 });
    assert.deepEqual(await Promise.all(equips), ['my hands are busy with a window that is in use']);
    assert.equal(drawn, 0);
    assert.deepEqual(game.inChest(0), [stack('diamond_pickaxe', 1, FORTUNE)]);
    await game.bot.equip(null, 'hand');
    assert.equal(drawn, 1);
});

test('a window left open by something else is closed, and then the hands do as they are told', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('cobblestone', 64) } }] });
    const seen = [];
    for (const name of ['equip', 'unequip', 'toss', 'tossStack', 'consume'])
        game.bot[name] = () => Promise.resolve(void seen.push([name, game.bot.currentWindow]));
    guardHands(game.bot);
    for (const name of ['equip', 'unequip', 'toss', 'tossStack', 'consume']) {
        await game.leftOpen();
        await game.bot[name]();
    }
    assert.deepEqual(seen, ['equip', 'unequip', 'toss', 'tossStack', 'consume'].map(name => [name, null]));
    // a visit does the same, before it opens its own
    await game.leftOpen();
    assert.match(await game.run('!takeFrom', 'c1', { cobblestone: 64 }), /^Moved cobblestone 64 out of c1/);
    assert.equal(game.bot.currentWindow, null);
});

test('discarding with a window left open ends', async () => {
    const game = await counted({ chests: [{}], inventory: { 9: item('cobblestone', 64), 10: item('cobblestone', 3) } });
    let looked = 0;
    game.bot.inventory.findInventoryItem = (name) => {
        assert.ok(++looked < 20, 'it goes on looking for what it never drops');
        return game.bot.inventory.items().find(one => one.name === name) ?? null;
    };
    game.bot.equip = () => Promise.resolve();
    game.bot.toss = () => {
        game.slots[game.slots.findIndex(one => one?.name === 'cobblestone')] = null;
        return Promise.resolve();
    };
    guardHands(game.bot);
    await game.leftOpen();
    assert.equal(await discard(game.bot, 'cobblestone'), true);
    assert.equal(sum(game.bot.inventory.items(), 'cobblestone'), 0);
});

test('a refusal leaves time for other things, and a fight or a meal goes on after it', async () => {
    const game = setup({ chests: [{}], inventory: { 9: item('bread', 5), 10: item('netherite_sword') } });
    game.bot.equip = () => assert.fail('the hands were used');
    game.bot.registry.foodsByName = { bread: {} };
    game.bot.food = 10;
    guardHands(game.bot);
    await game.leftOpen();
    game.bot.chest_held = true;
    let turned = false;
    setTimeout(() => turned = true);
    await assert.rejects(game.bot.equip(), { handsBusy: true });
    assert.equal(turned, true);
    assert.equal(await eatToHeal(game.bot), true);
});

// as mineflayer's equip does: clicks by the inventory's slot numbers, into whatever window is open
const clicksAway = (game, calls) => async () => {
    calls.push(game.bot.currentWindow);
    if (!game.bot.currentWindow) return;
    await game.bot.clickWindow(12, 0);
    await game.bot.clickWindow(36, 0);
};

test('a window stays with the action that opened it until that ends', async () => {
    const game = await counted({ chests: [{ slots: { 12: item('diamond_pickaxe', 1, FORTUNE) } }] });
    const calls = [];
    let running = 'smelting';
    game.bot.equip = clicksAway(game, calls);
    guardHands(game.bot, () => running);
    await game.leftOpen();
    await assert.rejects(game.bot.equip(), { handsBusy: true });
    assert.ok(game.bot.currentWindow);
    // one still on its way has only just been asked for, whoever asked
    running = null;
    const window = game.bot.currentWindow;
    game.bot.currentWindow = { id: 99 };
    await assert.rejects(game.bot.equip(), { handsBusy: true });
    game.bot.currentWindow = window;
    assert.deepEqual(calls, []);
    // the action has ended, and another runs
    running = 'fighting';
    await game.bot.equip();
    assert.deepEqual(calls, [null]);
    assert.equal(game.bot.currentWindow, null);
    assert.deepEqual(game.inChest(0), [stack('diamond_pickaxe', 1, FORTUNE)]);
});

test('a chest opened while a window left open is being closed gets no clicks', async () => {
    const game = await counted({ delay: 1, chests: [{ slots: { 0: item('cobblestone', 64),
        12: item('diamond_pickaxe', 1, FORTUNE) } }, {}], inventory: { 12: item('netherite_sword') } });
    const calls = [];
    game.bot.equip = clicksAway(game, calls);
    guardHands(game.bot);
    await game.leftOpen(1);
    // the closing takes until the engine has its own chest open
    const wait = game.bot.waitForTicks;
    let closed;
    const closing = new Promise(resolve => closed = resolve);
    let held = true;
    game.bot.waitForTicks = (n) => {
        if (!held) return wait(n);
        held = false;
        return closing;
    };
    const drawn = game.bot.equip().then(() => 'drawn', err => err.message);
    game.server.hooks.click = (n) => n === 1 && closed();
    assert.match(await game.run('!takeFrom', 'c1', { cobblestone: 64 }), /^Moved cobblestone 64 out of c1/);
    assert.equal(await drawn, 'my hands are busy with a window that is in use');
    assert.deepEqual(calls, []);
    assert.deepEqual(game.inChest(0), [stack('diamond_pickaxe', 1, FORTUNE)]);
});

test('a chest is not opened while a call of the hands is under way', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('cobblestone', 64) } }] });
    let done;
    game.bot.equip = () => new Promise(resolve => done = resolve);
    guardHands(game.bot);
    const equipping = game.bot.equip();
    const opened = [];
    const open = game.bot.openBlock;
    game.bot.openBlock = (block) => {
        opened.push(game.server.now);
        return open(block);
    };
    const asked = game.server.now;
    game.server.hooks.tick = (now) => now === asked + 5 && done();
    assert.match(await game.run('!takeFrom', 'c1', { cobblestone: 64 }), /^Moved cobblestone 64/);
    // a visit that did not wait is over before the call is
    done();
    await equipping;
    assert.ok(opened[0] >= asked + 5, `${opened[0] - asked} ticks`);
});

// as mineflayer leaves one with an item it cannot read: open on the server, and never given its close
const unread = async (game) => {
    await game.leftOpen();
    delete game.bot.currentWindow.close;
};

test('a window whose contents never come is closed after a while, and the hands do as they are told', async (t) => {
    const game = await counted({ chests: [{ slots: { 0: item('cobblestone', 64) } }] });
    const calls = [];
    game.bot.equip = () => Promise.resolve(void calls.push(game.bot.currentWindow));
    guardHands(game.bot);
    await unread(game);
    await assert.rejects(game.bot.equip(), { handsBusy: true });
    const later = Date.now() + 5000;
    t.mock.method(Date, 'now', () => later);
    await game.bot.equip();
    assert.deepEqual(calls, [null]);
    assert.equal(game.server.open, null);
});

test('the engine closes a window whose contents never came, and goes on to its own', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('cobblestone', 64) } }, { slots: { 0: item('bread', 3) } }] });
    await unread(game);
    assert.match(await game.run('!takeFrom', 'c2', { bread: 3 }), /^Moved bread 3 out of c2/);
    assert.equal(game.bot.currentWindow, null);
    assert.deepEqual(game.carried(), [stack('bread', 3)]);
});

test('half of a double chest broken does not make the whole chest gone', async () => {
    const block = (name) => ({ name, getProperties: () => ({ facing: 'north', type: 'single' }) });
    const game = (first, second) => ({ blockAt: (p) => block(p.x === 1 ? first : second) });
    const both = [[1, 64, 2], [2, 64, 2]];
    assert.equal((await withdrawFrom(game('air', 'chest'), both, {})).code, 'reshaped');
    assert.equal((await withdrawFrom(game('chest', 'air'), both, {})).code, 'reshaped');
    assert.equal((await withdrawFrom(game('air', 'air'), both, {})).code, 'gone');
});

test('a chest found gone or reshaped is marked so at once', async () => {
    const game = await counted({ chests: [{ label: 'cobblestone', slots: { 0: item('cobblestone', 10) } },
        { slots: { 0: item('wheat', 10) } }] });
    game.room[0].gone = true;
    const countContainer = game.world.countContainer;
    game.world.countContainer = (bot, positions) => positions[0][0] === 3
        ? Promise.resolve({ ok: false, code: 'reshaped', error: 'The chest is not the shape it was.' })
        : countContainer(bot, positions);
    assert.match(await game.run('!countChest', 'c1'), /I could not count c1/);
    assert.match(await game.run('!countChest', 'c2'), /not the shape it was/);
    const [gone, reshaped] = game.agent.storage.chests().chests;
    assert.equal(gone.missing, true);
    assert.equal(reshaped.stock.stale, true);
    assert.doesNotMatch(await game.run('!whereIs', 'cobblestone'), /10 in 1 chest/);
});

test('two singles that became a double are not counted twice', () => {
    const { storage } = setup({ chests: [] }).agent;
    const scan = (...chests) => assert.ok(storage.recordScan(chests.map(positions =>
        ({ positions, dimension: 'overworld', kind: 'chest', label: null }))).ok);
    const count = (id, size, n) => assert.ok(storage.recordAudit(id,
        { size, slots: [{ name: 'wheat', count: n, stackSize: 64 }] }).ok);
    scan([[1, 64, 2]], [[2, 64, 2]]);
    count('c1', 27, 10);
    count('c2', 27, 20);
    // opened by other means before a scan: the window is the double's, with the wheat of both
    count('c1', 54, 30);
    assert.equal(storage.chests('c1').chests[0].stock.stale, true);
    scan([[1, 64, 2], [2, 64, 2]]);
    const [joined, ...others] = storage.chests().chests;
    assert.deepEqual(others, []);
    assert.deepEqual(joined.stock.items, { wheat: 30 });
    assert.equal(joined.stock.stale, true);
});

test('a registry file that vanishes is not written over, and a run says what it could not record', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('cobblestone', 64) } }, { label: 'cobblestone' }] });
    await game.run('!planMove', 'cobblestone from c1 to c2');
    rmSync(game.file);
    const done = game.agent.storage.setTarget('wheat', 5);
    assert.equal(done.ok, false);
    assert.match(done.error, /is gone/);
    assert.match(await game.run('!runStoragePlan', 'p1'), /1 of 1 step done[\s\S]*What I moved is not recorded: .*is gone/);
    assert.equal(existsSync(game.file), false);
    assert.match(await game.run('!scanStorage'), /is gone.*Nothing of/);
    assert.equal(game.agent.storage.chests().chests.length, 2);
});

test('what got into the target while part of a stack was moved is not swapped across unsaid', async () => {
    for (const into of [true, false]) {
        const game = await counted({ delay: 2, chests: [{ slots: into ? {} : { 0: item('cobblestone', 64) } }],
            inventory: into ? { 9: item('cobblestone', 64) } : {} });
        game.server.hooks.click = (n) => {
            if (n !== 1) return;
            const pickaxe = item('diamond_pickaxe', 1, FORTUNE);
            if (into) game.room[0].items[0] = pickaxe;
            // picked up off the ground into the first empty slot
            else game.own[0] = pickaxe;
            game.server.changed(into ? 0 : 27);
        };
        const report = await game.run(into ? '!storeIn' : '!takeFrom', 'c1', { cobblestone: 5 });
        assert.match(report, /can't tell where diamond_pickaxe 1 went/);
        assert.match(report, into ? /diamond_pickaxe is with me now, where I took the cobblestone from/
            : /diamond_pickaxe is in the chest now, where I took the cobblestone from/);
        // all that went is said, not only what was asked
        assert.match(report, /Moved cobblestone 64/);
        assert.equal(game.stock('c1').stale, true);
    }
});

test('a delivery that took the bot\'s own with it says how much', async () => {
    const game = await counted({ delay: 2, chests: [{ slots: { 0: item('cobblestone', 5) } }, { label: 'cobblestone' }],
        inventory: { 9: item('cobblestone', 40) } });
    await game.run('!planMove', 'cobblestone 5 from c1 to c2');
    let swapped = false;
    game.server.hooks.click = () => {
        if (swapped || game.server.open !== game.room[1]) return;
        swapped = true;
        game.room[1].items[0] = item('diamond_pickaxe', 1, FORTUNE);
        game.server.changed(0);
    };
    const report = await game.run('!runStoragePlan', 'p1');
    assert.match(report, /I stopped because a diamond_pickaxe is with me now/);
    assert.match(report, /40 more cobblestone than planned went into c2/);
    assert.equal(sum(game.carried(), 'diamond_pickaxe'), 1);
});

test('a stack that goes while part of it is taken does not send the bot\'s own in unsaid', async () => {
    for (const instead of [null, item('iron_ingot', 64)]) {
        const game = await counted({ delay: 2, chests: [{ slots: { 0: item('wheat', 40) } }],
            inventory: { 9: item('wheat', 12) } });
        game.server.hooks.click = (n) => {
            if (n !== 1) return;
            game.room[0].items[0] = copy(instead);
            game.server.changed(0);
        };
        const report = await game.run('!takeFrom', 'c1', { wheat: 9 });
        const went = 12 - sum(game.carried(), 'wheat');
        assert.ok(went > 0);
        assert.match(report, new RegExp(`${went} of the wheat I had went the other way`));
        assert.match(report, new RegExp(`can't tell where .*wheat ${went}`));
        assert.equal(game.stock('c1').stale, true);
    }
});

test('a used tool is not replaced by the one that was swapped into its slot', async () => {
    const game = await pickedUp({ chests: [{ slots: { 0: item('iron_pickaxe', 1, worn(5)) } }, { label: 'iron_pickaxe' }],
        inventory: { 36: item('iron_pickaxe', 1, worn(140)) } }, 'iron_pickaxe from c1 to c2');
    // drawn with a full hotbar: the two change places, and it wears
    const [taken, own] = [game.own[0], game.own[27]];
    taken.components = worn(6);
    mine(game, 0, own);
    mine(game, 27, taken);
    assert.match(await game.run('!runStoragePlan', 'p1'), /2 iron_pickaxe that differ only in wear/);
    assert.deepEqual(game.inChest(1), []);
});

test('the bot\'s own tool does not go in place of one that is gone', async () => {
    // less worn than the one taken, and more
    for (const wear of [3, 220]) {
        const game = await pickedUp({ chests: [{ slots: { 0: item('iron_pickaxe', 1, worn(200)) } }, { label: 'iron_pickaxe' }],
            inventory: { 12: item('iron_pickaxe', 1, worn(wear)) } }, 'iron_pickaxe from c1 to c2');
        // broken, dropped or handed over
        mine(game, 0, null);
        const report = await game.run('!runStoragePlan', 'p1');
        assert.match(report, /Still carrying: iron_pickaxe 1/, `${wear}`);
        assert.deepEqual(game.inChest(1), []);
        assert.deepEqual(game.carried(), [stack('iron_pickaxe', 1, worn(wear))]);
    }
    // with none of its own, one with less wear is still not the one
    const game = await pickedUp({ chests: [{ slots: { 0: item('iron_pickaxe', 1, worn(200)) } }, { label: 'iron_pickaxe' }] },
        'iron_pickaxe from c1 to c2');
    mine(game, 0, item('iron_pickaxe', 1, worn(3)));
    await game.run('!runStoragePlan', 'p1');
    assert.deepEqual(game.inChest(1), []);
});

test('the helmet off the bot\'s head is not given for one that was handed over', async () => {
    const game = await counted({ chests: [{ slots: { 0: item('diamond_helmet') } }, { label: 'diamond_helmet' }] });
    game.slots[5] = item('diamond_helmet', 1, worn(77));
    await game.run('!planMove', 'diamond_helmet from c1 to c2');
    const restore = stopAfterPickup(game);
    await game.run('!runStoragePlan', 'p1');
    restore();
    mine(game, 0, null);
    assert.match(await game.run('!runStoragePlan', 'p1'), /I wear may be my own/);
    assert.deepEqual(game.inChest(1), []);
    assert.equal(identity(game.slots[5]), identity(item('diamond_helmet', 1, worn(77))));
});

test('whole windows the server sends unasked do not make a move read as not made', async () => {
    const game = await counted({ delay: 6, chests: [{ slots: { 0: item('cobblestone', 64) } }] });
    // enough of them that old ones outnumber the clicks before the answer to those is there
    game.server.hooks.tick = () => game.server.full();
    assert.equal(await game.run('!takeFrom', 'c1', { cobblestone: 64 }), 'Moved cobblestone 64 out of c1.');
    assert.equal(game.stock('c1').stale, false);
});

test('a window closing on part of a stack puts all that was in the hand in doubt', async () => {
    const dirt = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [i + 9, item('dirt', 64)]));
    for (const inventory of [{}, { ...dirt, 44: item('cobblestone', 59) }]) {
        const game = await counted({ delay: 1, inventory, chests: [{ slots: { 0: item('cobblestone', 64) } }] });
        game.server.closeAt = 4;
        const report = await game.run('!takeFrom', 'c1', { cobblestone: 5 });
        assert.match(report, /can't tell where cobblestone 64 went/);
        if (inventory[44]) assert.match(report, /some may lie on the ground/);
        else assert.doesNotMatch(report, /on the ground/);
    }
});

test('a tag is refused in plain words by the commands that go by name', async () => {
    useVersion('26.1');
    for (const name of ['!givePlayer', '!discard']) {
        const params = { items: { 'diamond_pickaxe#a3f': 1 }, ...(name === '!givePlayer' && { player_name: 'Steve' }) };
        const answer = await executeCommand({}, { name, params });
        assert.match(answer, /takes item names alone, not a tag like #a3f/, name);
    }
    for (const name of ['putInChest', 'takeFromChest'])
        assert.deepEqual(buildCommand(name, { items: { 'diamond_pickaxe#a3f': 1 } }).args[0], { 'diamond_pickaxe#a3f': 1 });
});

// ---- putInChest and takeFromChest, as the commands and the bot's own programs call them ----

// the chests of the room are the ones about, and watched as an agent's are
function withSkills(game) {
    watchChests(game.bot, game.agent.storage);
    game.bot.findBlocks = () => game.room.map(chest => new Vec3(...chest.at));
    const skill = async (run, ...args) => {
        game.bot.output = '';
        const done = await run(game.bot, ...args);
        return [done, game.bot.output.replace(/Teleported to .*\n/g, '').trim()];
    };
    return { ...game, put: (...args) => skill(putInChest, ...args), take: (...args) => skill(takeFromChest, ...args) };
}

const filled = (over = {}) => ({ ...Object.fromEntries(Array.from({ length: 27 }, (_, i) => [i, item('dirt', 64)])),
    ...over });

test('chest skills: a plain name does not choose between unlike things, and name#tag does, both ways', async () => {
    const game = withSkills(await counted({ chests: [{}],
        inventory: { 9: item('diamond_pickaxe', 1, FORTUNE), 10: item('diamond_pickaxe') } }));
    const plain_one = stack('diamond_pickaxe', 1);
    const enchanted = stack('diamond_pickaxe', 1, FORTUNE);
    const differ = /diamond_pickaxe differs: #000 plain \(1\), #[0-9a-f]{3} fortune 3 \(1\)\. Ask for one as diamond_pickaxe#/;

    let [done, said] = await game.put('diamond_pickaxe', 1);
    assert.equal(done, false);
    assert.match(said, /^Put 0 of 1 diamond_pickaxe in the chest at \(1, 64, 2\): /);
    assert.match(said, differ);
    assert.match(said, / You still have 2\.$/);
    assert.deepEqual(game.inChest(0), []);

    assert.deepEqual(await game.put('diamond_pickaxe#000', 1), [true,
        'Successfully put 1 diamond_pickaxe#000 in the chest.']);
    assert.deepEqual(game.inChest(0), [plain_one]);
    assert.deepEqual(game.carried(), [enchanted]);
    assert.equal((await game.put(`diamond_pickaxe#${tag(FORTUNE)}`, -1))[0], true);
    assert.deepEqual(game.carried(), []);

    [done, said] = await game.take('diamond_pickaxe', 1);
    assert.equal(done, false);
    assert.match(said, /^Could not take any diamond_pickaxe from the chest: /);
    assert.match(said, differ);
    assert.deepEqual(game.carried(), []);

    assert.deepEqual(await game.take(`diamond_pickaxe#${tag(FORTUNE)}`, 1), [true,
        `Successfully took 1 diamond_pickaxe#${tag(FORTUNE)} from the chest.`]);
    assert.deepEqual(game.carried(), [enchanted]);
    assert.deepEqual(game.inChest(0), [plain_one]);
    assert.equal((await game.take('diamond_pickaxe#000', 1))[0], true);
    assert.deepEqual(game.inChest(0), []);
    assert.equal(game.carried().length, 2);
});

test('chest skills: a kind that is not there is looked for in the next chest, and said if in none', async () => {
    const game = withSkills(setup({ chests: [{ slots: { 0: item('diamond_pickaxe') } },
        { slots: { 0: item('diamond_pickaxe', 1, FORTUNE) } }] }));
    const [done, said] = await game.take(`diamond_pickaxe#${tag(FORTUNE)}`, 1);
    assert.equal(done, true, said);
    assert.deepEqual(game.carried(), [stack('diamond_pickaxe', 1, FORTUNE)]);
    assert.deepEqual(game.inChest(0), [stack('diamond_pickaxe', 1)]);
    const [again, why] = await game.take(`diamond_pickaxe#${tag(FORTUNE)}`, 1);
    assert.equal(again, false);
    assert.match(why, /^Could not find any diamond_pickaxe#[0-9a-f]{3} in the 2 chests looked in\.\nThe chest at \(1, 64, 2\): there is no diamond_pickaxe#[0-9a-f]{3} there\. /);
});

test('chest skills: all of a name or a number of it, and which of several worn ones went', async () => {
    const game = withSkills(setup({ chests: [{}], inventory: { 9: item('cobblestone', 64),
        10: item('cobblestone', 36), 11: item('diamond_pickaxe', 1, worn(100)), 12: item('diamond_pickaxe') } }));
    assert.deepEqual(await game.put('cobblestone'), [true, 'Successfully put 100 cobblestone in the chest.']);
    assert.equal(sum(game.inChest(0), 'cobblestone'), 100);
    assert.deepEqual(await game.take('cobblestone', 5), [true, 'Successfully took 5 cobblestone from the chest.']);
    assert.equal(sum(game.carried(), 'cobblestone'), 5);
    assert.deepEqual(await game.take('cobblestone'), [true, 'Successfully took 95 cobblestone from the chest.']);
    assert.equal(sum(game.carried(), 'cobblestone'), 100);
    const [done, said] = await game.put('diamond_pickaxe', 1);
    assert.equal(done, true);
    assert.equal(said, 'Successfully put 1 diamond_pickaxe in the chest. Put in the diamond_pickaxe with 250 of 250 '
        + 'uses left; 1 more on me, none less worn.');
    assert.deepEqual(await game.put('bread', 1), [false, 'You do not have any bread to put in the chest.']);
});

test('chest skills: what a full chest does not take goes into the next, if one is near and none was named', async () => {
    const chests = [{ slots: filled({ 0: item('cobblestone', 60) }) }, {}];
    const inventory = { 9: item('cobblestone', 20) };
    const game = withSkills(setup({ chests, inventory }));
    assert.deepEqual(await game.put('cobblestone'), [true,
        'The chest at (1, 64, 2) is full after 4 of 20 cobblestone, trying the next chest.\n'
        + 'Successfully put 20 cobblestone in the chest.']);
    assert.deepEqual(game.inChest(1), [stack('cobblestone', 16)]);

    const short = [false, 'Put 4 of 20 cobblestone in the chest at (1, 64, 2): the chest is full. You still have 16.'];
    const alone = withSkills(setup({ chests: [chests[0]], inventory }));
    assert.deepEqual(await alone.put('cobblestone'), short);
    const named = withSkills(setup({ chests, inventory }));
    assert.deepEqual(await named.put('cobblestone', -1, named.bot.blockAt(new Vec3(1, 64, 2))), short);
    assert.deepEqual(named.inChest(1), []);

    // the next one will not open: the summary is of the chest that was used, not of that one
    const shut = withSkills(setup({ chests, inventory }));
    const open = shut.bot.openBlock;
    shut.bot.openBlock = (block) => block.position.x === 1 ? open(block) : Promise.reject(new Error('no answer'));
    assert.deepEqual(await shut.put('cobblestone'), [false,
        'The chest at (1, 64, 2) is full after 4 of 20 cobblestone, trying the next chest.\n'
        + 'The chest at (3, 64, 2) did not open.\n' + short[1]]);
});

test('chest skills: taking stops with a full inventory, and says what the chest still has', async () => {
    const dirt = Object.fromEntries(Array.from({ length: 35 }, (_, i) => [i + 9, item('dirt', 64)]));
    const game = withSkills(setup({ chests: [{ slots: { 0: item('cobblestone', 64) } }],
        inventory: { ...dirt, 44: item('cobblestone', 60) } }));
    assert.deepEqual(await game.take('cobblestone'), [true, 'Successfully took 4 cobblestone from the chest.\n'
        + 'Could not take more: your inventory is full (the chest has 60 cobblestone).']);
    assert.equal(sum(game.carried(), 'cobblestone'), 64);
});

test('chest skills: a number is made up from several chests', async () => {
    const game = withSkills(setup({ chests: [{ slots: { 0: item('cobblestone', 5) } }, {},
        { slots: { 0: item('cobblestone', 10) } }] }));
    assert.deepEqual(await game.take('cobblestone', 12), [true,
        'Successfully took 5 cobblestone from the chest at (1, 64, 2).\n'
        + 'Successfully took 7 cobblestone from the chest at (5, 64, 2).']);
    assert.deepEqual(await game.take('cobblestone', 50), [true,
        'Successfully took 3 cobblestone from the chest at (5, 64, 2).\nFound only 3 of the 50 cobblestone asked for.']);
    assert.deepEqual(await game.take('cobblestone'), [false, 'Could not find any cobblestone in the 3 chests looked in.']);
});

test('chest skills: a chest on the record is noted, and one that is not stays off it', async () => {
    const known = withSkills(await counted({ chests: [{}], inventory: { 9: item('cobblestone', 20) } }));
    await known.put('cobblestone', 15);
    assert.deepEqual(known.stock('c1').items, { cobblestone: 15 });
    await known.take('cobblestone', 5);
    assert.deepEqual(known.stock('c1').items, { cobblestone: 10 });

    const unknown = withSkills(setup({ chests: [{}], inventory: { 9: item('cobblestone', 20) } }));
    assert.equal((await unknown.put('cobblestone'))[0], true);
    assert.deepEqual(unknown.agent.storage.chests().chests, []);
});

test('chest skills: a window that stops answering is said, and nothing is claimed', async () => {
    const game = withSkills(await counted({ chests: [{}], inventory: { 9: item('cobblestone', 20) } }));
    game.server.hooks.click = () => game.server.silent = true;
    const [done, said] = await game.put('cobblestone', 5);
    assert.equal(done, false);
    assert.equal(said, 'Put 0 of 5 cobblestone in the chest at (1, 64, 2). I can\'t tell where cobblestone 5 went: look '
        + 'in the chest at (1, 64, 2) and at what I carry. I stopped because the server did not say what the chest holds.');
    assert.equal(game.stock('c1').stale, true);
});

test('chest skills: a stop part-way says what moved', async () => {
    const stopped = (options) => {
        const game = withSkills(setup(options));
        game.server.hooks.click = (n) => { if (n === 2) game.bot.interrupt_code = true; };
        return game;
    };
    const taking = stopped({ chests: [{ slots: { 0: item('cobblestone', 64), 1: item('cobblestone', 36) } }] });
    assert.deepEqual(await taking.take('cobblestone'), [true, 'Successfully took 64 cobblestone from the chest.']);
    assert.equal(sum(taking.inChest(0), 'cobblestone'), 36);

    const putting = stopped({ chests: [{}], inventory: { 9: item('cobblestone', 64), 10: item('cobblestone', 36) } });
    assert.deepEqual(await putting.put('cobblestone'), [false,
        'Put 64 of 100 cobblestone in the chest at (1, 64, 2). You still have 36.']);
});
