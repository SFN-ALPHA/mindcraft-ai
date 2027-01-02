// Temporary places to stand: a pillar of cheap blocks, jumped up on, for a cell that no ground the bot can walk to is
// within reach of, and taken down again. Every block is put on record, one record for each world (world_files.js),
// before it is placed, so that a crash leaves nothing on the owner's building that the bot does not know of. Placing
// and digging go through bot._genericPlace and bot.dig, which the block guard wraps. Nothing here throws.
//
// The same record holds the walls of the emergency shelter, as kind 'shelter' (see temporary.js).

import pf from 'mineflayer-pathfinder';
import { Vec3 } from 'vec3';
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'fs';
import path from 'path';
import * as mc from '../../utils/mcdata.js';
import { currentWorld, recordFile, worldTag } from '../world_files.js';
import { EYE, REACH, getWithinReach, overlaps, walk } from './place.js';
import { isReplaceable } from './placement.js';

// the game's own scaffolding is left out: it is climbed, not jumped on, and falls when what bears it goes
export const SCAFFOLD_BLOCKS = ['dirt', 'cobblestone', 'cobbled_deepslate', 'netherrack'];
export const MAX_HEIGHT = 12;
// a placement clicks a face of a neighbour, half a block and more from the middle of the cell: with this to spare,
// placeExact reaches its click from where the bot stands
export const SURE_REACH = REACH - 0.6;
const SIDE = 4;
const SHOWN = 4;
// grass and mycelium spread onto a dirt pillar
const GROWS = { dirt: ['grass_block', 'mycelium'] };

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const at = (p) => `(${p.x}, ${p.y}, ${p.z})`;
const key = (p) => `${p.x},${p.y},${p.z}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const countOf = (bot, item) => bot.inventory.items().filter(i => i.name === item).reduce((sum, i) => sum + i.count, 0);

async function until(check, timeout) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        if (check()) return true;
        await sleep(50);
    }
    return check();
}

export function scaffoldFile(name) {
    return recordFile(name, 'scaffold');
}

// A block that names another world is not this one's to dig: that cell may hold the owner's own dirt here. One with
// no world is from a version that knew only one.
const ofThisWorld = (one) => one.world === undefined || one.world === currentWorld();

// every block in the file, whatever world it names
function readAll(name) {
    try {
        // records written before there were kinds are all scaffold
        return JSON.parse(readFileSync(scaffoldFile(name), 'utf8')).blocks.map(one => ({ kind: 'scaffold', ...one }));
    } catch (err) {
        if (err.code === 'ENOENT') return [];
        // an unreadable record is not written over: it is all there is to find the blocks by
        throw new Error(`the scaffold record ${scaffoldFile(name)} can not be read: ${err.message}`);
    }
}

/**
 * The temporary blocks of this world on record, as { x, y, z, block, dimension, kind, world }: kind is 'scaffold' or
 * 'shelter'.
 */
export function readRecord(name) {
    return readAll(name).filter(ofThisWorld);
}

export function writeRecord(name, blocks) {
    // what readRecord does not give is not struck off either
    const others = readAll(name).filter(one => !ofThisWorld(one));
    const file = scaffoldFile(name);
    mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    const fd = openSync(temporary, 'w');
    try {
        // the file says its world as the other records do, and each block says its own
        const tagged = blocks.map(one => ({ ...one, ...worldTag() }));
        writeFileSync(fd, JSON.stringify({ ...worldTag(), blocks: [...others, ...tagged] }));
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
    renameSync(temporary, file);
}

const forget = (name, record) => writeRecord(name, readRecord(name)
    .filter(one => key(one) !== key(record) || one.dimension !== record.dimension));

const canStand = (feet, point, cells) =>
    feet.offset(0, EYE, 0).distanceTo(point) <= SURE_REACH && !cells.some(cell => overlaps(feet, cell));

/**
 * Where the bot could come within reach of point: on firm ground, as it is or up a pillar, best first.
 * @param {Vec3[]} cells - cells that the pillar and the bot stay out of, and that the pillar does not touch.
 * @param {object} [options] - serve: other points, which make a column better that reaches them too.
 * @returns {{base: Vec3, height: number, served: number}[]} base is the lowest block of the pillar.
 */
export function columnsFor(bot, point, cells, { serve = [], maxHeight = MAX_HEIGHT } = {}) {
    const open = (p) => {
        const block = bot.blockAt(p);
        return block?.boundingBox === 'empty' && block.name !== 'lava' && block.name !== 'water';
    };
    // only a whole block bears a pillar squarely
    const firm = (p) => {
        const block = bot.blockAt(p);
        return block?.boundingBox === 'block' && (!block.shapes || block.shapes.join() === '0,0,0,1,1,1');
    };
    // a block placed later must find nothing of the scaffold to hang on
    const touches = (p) => cells.some(c => Math.abs(c.x - p.x) + Math.abs(c.y - p.y) + Math.abs(c.z - p.z) <= 1);
    const target = point.floored();
    const columns = [];
    for (let dx = -SIDE; dx <= SIDE; dx++) {
        for (let dz = -SIDE; dz <= SIDE; dz++) {
            for (let y = target.y + 1; y >= target.y - maxHeight - 2; y--) {
                const base = new Vec3(target.x + dx, y, target.z + dz);
                if (!firm(base.offset(0, -1, 0)) || !open(base)) continue;
                for (let height = 0; height <= maxHeight; height++) {
                    const feet = base.offset(0.5, height, 0.5);
                    if (height > 0) {
                        const under = base.offset(0, height - 1, 0);
                        if (!open(under) || !isReplaceable(bot.blockAt(under).name) || touches(under)) break;
                    }
                    // the head goes through here on the way up, so what is in the way here ends the column
                    if (!open(feet.floored().offset(0, 1, 0))) break;
                    if (!open(feet.floored()) || !canStand(feet, point, cells)) continue;
                    const served = serve.filter(other => canStand(feet, other, [other.floored()])).length;
                    columns.push({ base, height, served });
                    break;
                }
            }
        }
    }
    const from = bot.entity.position;
    const cost = ({ base, height, served }) => (height > 0 ? 10 + height : 0) + base.distanceTo(from) / 4 - 2 * served;
    return columns.sort((a, b) => cost(a) - cost(b));
}

// walks to whichever of the bases is nearest by foot, and says which one the bot came to
async function walkToOne(bot, bases) {
    const here = () => bases.find(base => base.equals(bot.entity.position.floored()));
    if (here()) return here();
    await walk(bot, new pf.goals.GoalCompositeAny(bases.map(b => new pf.goals.GoalBlock(b.x, b.y, b.z))));
    await until(() => bot.entity.onGround, 2000);
    return here() ?? null;
}

// off the middle of its block the bot snags on a neighbour, or lands beside its own pillar
async function centre(bot, base) {
    const middle = base.offset(0.5, 0, 0.5);
    const off = () => Math.hypot(bot.entity.position.x - middle.x, bot.entity.position.z - middle.z);
    const start = Date.now();
    try {
        while (off() > 0.15 && Date.now() - start < 3000 && !bot.interrupt_code) {
            await bot.lookAt(middle.offset(0, EYE, 0), true);
            bot.setControlState('sneak', true);
            bot.setControlState('forward', true);
            await bot.waitForTicks(1);
        }
    } finally {
        bot.setControlState('forward', false);
        bot.setControlState('sneak', false);
    }
}

// jumps and puts a block into the cell the bot stood in. Returns why not, or null. Throws what the block guard throws
async function jumpPlace(bot, cell, item) {
    await bot.equip(bot.inventory.items().find(i => i.name === item), 'hand');
    const ground = bot.blockAt(cell.offset(0, -1, 0));
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    const placed = () => bot.blockAt(cell).name === item;
    // sneaking, or a click on a chest or a crafting table underneath would open it
    bot.setControlState('sneak', true);
    bot.setControlState('jump', true);
    try {
        if (!await until(() => bot.entity.position.y >= cell.y + 1, 2000)) return 'I could not jump high enough';
        await bot._genericPlace(ground, new Vec3(0, 1, 0), { delta: new Vec3(0.5, 1, 0.5), forceLook: 'ignore', swingArm: 'right' });
        bot.setControlState('jump', false);
        if (!await until(placed, 2000)) return 'the server did not put the block there';
    } finally {
        bot.setControlState('jump', false);
        bot.setControlState('sneak', false);
    }
    // a block the server takes back shows only after a moment
    await until(() => bot.entity.onGround, 2000);
    await sleep(100);
    if (!placed()) return 'the server took the block back';
    return bot.entity.position.y >= cell.y + 0.9 ? null : 'I did not come to stand higher';
}

/**
 * Brings the bot within reach of point: by walking where that is enough, else up a pillar it builds.
 * @param {{x: number, y: number, z: number}} point - what to reach, like the middle of a cell.
 * @param {Vec3[]} cells - cells to stay out of: what is still to be set, and the cell itself.
 * @param {object} [options]
 * @param {string} [options.name] - whose record; the bot's own name by default.
 * @param {string[]} [options.blocks] - what to build with, the first that is carried in number enough.
 * @param {object} [options.spare] - item counts that are spoken for and not to be built with.
 * @param {object[]} [options.serve] - other points worth reaching from the same pillar.
 * @param {(bot, bases) => Promise<Vec3|null>} [options.goTo] - stands in for the walk.
 * @returns {Promise<{ok: boolean, blocks: object[], block: string|null, base: Vec3|null, reason: string|null, sentence: string}>}
 * blocks are the records of what was placed. After a failure nothing of it is left, unless the sentence says so.
 */
export async function raiseTo(bot, point, cells, options = {}) {
    const { name = bot.username, blocks = SCAFFOLD_BLOCKS, spare = {}, serve = [], goTo = walkToOne } = options;
    const target = new Vec3(point.x, point.y, point.z);
    const where = at(target.floored());
    const placed = [];
    let block = null, base = null;
    const done = (ok, reason, sentence) => ({ ok, blocks: placed, block, base, reason, sentence });
    const fail = async (reason) => {
        let sentence = `Could not get within reach of ${where}: ${reason}.`;
        // what was built for nothing comes down again
        if (placed.length > 0) sentence += ` ${(await takeDown(bot, { name, only: placed })).sentence}`;
        return done(false, reason, sentence);
    };
    const standing = () => `I stand at ${at(bot.entity.position.floored())}, within reach of ${where}`;
    try {
        if (canStand(bot.entity.position, target, cells)) return done(true, null, `${standing()}. No scaffold was needed.`);
        const columns = columnsFor(bot, target, cells, { serve: serve.map(p => new Vec3(p.x, p.y, p.z)) });
        if (columns.length === 0) return await fail(`there is no place to stand, also not on a pillar up to ${MAX_HEIGHT} high`);

        const creative = bot.game.gameMode === 'creative';
        const itemFor = (height) => blocks.find(one => one !== 'scaffolding'
            && (creative || countOf(bot, one) - (spare[one] ?? 0) >= height));
        const usable = columns.filter(c => c.height === 0 || itemFor(c.height));
        const pillars = usable.filter(c => c.height > 0);
        const most = Math.max(0, ...pillars.map(c => c.served));
        const best = pillars.filter(c => c.served === most);
        // the walk takes the nearest of what it is given, so the better columns are offered first
        let column = null;
        // a walk with no way to its end takes seconds, so the same choice is not offered twice
        const rest = best.length < pillars.length ? pillars : [];
        for (const offered of [usable.filter(c => c.height === 0), best, rest]) {
            if (offered.length === 0 || bot.interrupt_code) continue;
            const came = await goTo(bot, offered.map(c => c.base));
            column = came && offered.find(c => c.base.equals(came));
            if (column) break;
        }
        if (bot.interrupt_code) return await fail('I was stopped');
        if (!column) {
            if (usable.length === columns.length) return await fail('I can not walk to a place to pillar up from');
            const needed = Math.min(...columns.map(c => c.height).filter(h => h > 0));
            const reason = `carry about ${needed} ${blocks[0]} to stand on`;
            return done(false, reason, `Carry about ${needed} ${blocks[0]} to stand on, to get within reach of ${where}.`);
        }
        if (column.height === 0) return done(true, null, `${standing()}. No scaffold was needed.`);

        block = itemFor(column.height);
        base = column.base;
        if (creative && countOf(bot, block) < column.height)
            await bot.creative.setInventorySlot(36, mc.makeItem(block, 64));
        for (let height = 0; height < column.height; height++) {
            let why = null;
            for (let tries = 0; tries < 2; tries++) {
                if (bot.interrupt_code) return done(false, 'I was stopped', `I was stopped on the way up to ${where}. ${plural(placed.length, 'scaffold block')} from ${at(base)} up still stand; removeScaffold takes them down.`);
                await centre(bot, base);
                const cell = base.offset(0, height, 0);
                if (!isReplaceable(bot.blockAt(cell).name)) return await fail(`${bot.blockAt(cell).name} is in the way at ${at(cell)}`);
                const record = { x: cell.x, y: cell.y, z: cell.z, block, dimension: bot.game.dimension, kind: 'scaffold' };
                // on record before it is placed: a crash between the two must not lose it
                writeRecord(name, [...readRecord(name), record]);
                try {
                    why = await jumpPlace(bot, cell, block);
                } finally {
                    if (bot.blockAt(cell).name === block) placed.push(record);
                    else forget(name, record);
                }
                if (!why || bot.blockAt(cell).name === block) break;
            }
            if (why) return await fail(why);
        }
        if (!canStand(bot.entity.position, target, cells)) return await fail('the pillar did not bring me near enough');
        return done(true, null, `${standing()}, on ${placed.length} ${block} placed from ${at(base)} up. removeScaffold takes them down.`);
    } catch (err) {
        // the guard's refusal arrives here
        if (!err.message.startsWith('Refused:')) console.warn('Could not raise a scaffold:', err);
        return await fail(err.message.replace(/\.$/, '')).catch(error => done(false, error.message, `Could not get within reach of ${where}: ${error.message}`));
    }
}

const isOn = (bot, cell) => {
    const feet = bot.entity.position;
    return feet.y > cell.y + 0.4 && feet.y < cell.y + 1.6 && overlaps(new Vec3(feet.x, cell.y, feet.z), cell);
};

// digs one recorded block. Returns why it is still there, or null
async function digOne(bot, cell) {
    // the cell under the feet needs no walk, and from a pillar there is none to take
    if (!isOn(bot, cell) && !await getWithinReach(bot, cell.offset(0.5, 0.5, 0.5), [cell])) return 'I can not get within reach of it';
    const found = bot.blockAt(cell);
    await bot.tool?.equipForBlock(found);
    await bot.dig(found, true);
    if (!await until(() => isReplaceable(bot.blockAt(cell).name), 2000)) return 'it would not break';
    await until(() => bot.entity.onGround, 2000);
    return null;
}

// what was dug from the side lies on the ground
async function pickUp(bot, cells, stop) {
    const drops = () => Object.values(bot.entities ?? {}).filter(e => e.name === 'item'
        && cells.some(c => Math.abs(e.position.x - c.x - 0.5) < 2 && Math.abs(e.position.z - c.z - 0.5) < 2));
    // a drop is seen a few ticks late, and what fell onto the bot comes in by itself after a moment
    await sleep(600);
    await until(() => drops().length === 0, 800);
    for (const drop of drops().slice(0, 3)) {
        if (bot.interrupt_code || stop?.()) return;
        await walk(bot, new pf.goals.GoalNear(drop.position.x, drop.position.y, drop.position.z, 0));
        await until(() => !drop.isValid, 1000);
    }
}

/**
 * Takes down the temporary blocks on record, top first: from above where the bot stands on them, else from the side.
 * A cell that no longer holds what was put there is struck off and left alone. An interrupt stops it: what is left
 * stays on record, as does what could not be dug.
 * @param {object} [options] - name: whose record. only: records to take down, all by default. stop: asked before each
 * block; what it returns is why the rest is left standing.
 * @returns {Promise<{ok: boolean, removed: object[], changed: object[], standing: object[], sentence: string}>}
 */
export async function takeDown(bot, { name = bot.username, only = null, stop = null } = {}) {
    const removed = [], changed = [], standing = [];
    try {
        const wanted = only && new Set(only.map(key));
        let todo = readRecord(name).filter(one => !wanted || wanted.has(key(one))).sort((a, b) => b.y - a.y);
        while (todo.length > 0) {
            // what is under the feet goes first, or the walk to another would leave the bot's own pillar standing
            const under = todo.find(one => one.dimension === bot.game.dimension && isOn(bot, new Vec3(one.x, one.y, one.z)));
            const record = under ?? todo[0];
            todo = todo.filter(one => one !== record);
            const cell = new Vec3(record.x, record.y, record.z);
            const keep = (why) => standing.push({ ...record, why });
            // digging is stopped again and again while an action is being stopped, so nothing is tried
            if (bot.interrupt_code) {
                keep('I was stopped');
                continue;
            }
            const halt = stop?.();
            if (halt) {
                keep(halt);
                continue;
            }
            if (record.dimension !== bot.game.dimension) {
                keep('it is in another dimension');
                continue;
            }
            if (!bot.blockAt(cell)) await walk(bot, new pf.goals.GoalNear(cell.x, cell.y, cell.z, 3));
            const found = bot.blockAt(cell);
            if (!found) {
                keep('that place is not loaded');
                continue;
            }
            // a wall that was never set, or that a blast took, is nobody's change to tell of
            if (record.kind === 'shelter' && isReplaceable(found.name)) {
                forget(name, record);
                continue;
            }
            if (found.name !== record.block && !GROWS[record.block]?.includes(found.name)) {
                changed.push(record);
                forget(name, record);
                continue;
            }
            const why = await digOne(bot, cell).catch(err => err.message.replace(/\.$/, ''));
            if (why && !isReplaceable(bot.blockAt(cell).name)) {
                keep(bot.interrupt_code ? 'I was stopped' : why);
                continue;
            }
            removed.push(record);
            forget(name, record);
        }
        if (removed.length > 0 && bot.game.gameMode !== 'creative' && !bot.interrupt_code) await pickUp(bot, removed, stop);
    } catch (err) {
        console.warn('Could not take the scaffold down:', err);
        return { ok: false, removed, changed, standing, sentence: `Could not take the scaffold down: ${err.message.replace(/\.$/, '')}.` };
    }

    const lines = [];
    const walls = removed.filter(one => one.kind === 'shelter').length;
    if (removed.length > 0) lines.push(walls === 0 ? `Took down ${plural(removed.length, 'scaffold block')}.`
        : `Took down ${plural(removed.length, 'temporary block')}, ${walls} of them from a shelter.`);
    if (changed.length > 0)
        lines.push(`${plural(changed.length, 'recorded block')} had been changed by someone else and ${changed.length === 1 ? 'is' : 'are'} left alone.`);
    if (standing.length > 0) {
        const shown = standing.slice(0, SHOWN).map(one => `${one.block} at ${at(one)} (${one.why})`).join(', ');
        lines.push(`Still standing: ${shown}${standing.length > SHOWN ? ` and ${standing.length - SHOWN} more` : ''}.`);
    }
    return { ok: standing.length === 0, removed, changed, standing, sentence: lines.join(' ') || 'There is no scaffold on record.' };
}
