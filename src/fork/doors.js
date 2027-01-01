// Iron doors on the way. A hand does not move one, so the path search takes a walk through it only where the bot's
// side of it has something that does: a button or a lever, which the walk then presses, or a pressure plate in front
// of it (the pathfinder's own patch plans that one). Without any, the door is a wall, as it always was. Nothing is
// dug or placed for this, so a walk that may only walk (a guest's errand) may do it too.

import Move from 'mineflayer-pathfinder/lib/move.js';
import { Vec3 } from 'vec3';

const CONTROL = /_button$|^lever$/;
const FACING = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] };
// how long a press is given to show on the door, and how long a control that did nothing is left alone
const OPEN_WAIT_MS = 1000;
const DEAD_MS = 60000;

const dead = new WeakMap(); // bot -> Map of control and door -> when it did nothing
const pressing = new WeakMap(); // bot -> Map of control -> the press under way
const guarded = new WeakSet();

const isIronDoor = (block) => block?.name === 'iron_door';

/** Whether a door's panel lies across a step taken in this direction. By its shape: a door hung sideways is "open" when shut. */
export function barsWay(door, dir) {
    const axis = dir.x !== 0 ? 0 : 2;
    return isIronDoor(door) && door.shapes.some(shape => shape[axis + 3] - shape[axis] < 0.5);
}

/** Whether redstone takes it straight to the door: the control, or the block it hangs on, touches a half of it. */
function powers(control, door) {
    const { face, facing } = control.getProperties();
    const at = control.position;
    const [dx, dz] = FACING[facing] ?? [0, 0];
    const holder = face === 'floor' ? at.offset(0, -1, 0) : face === 'ceiling' ? at.offset(0, 1, 0) : at.offset(-dx, 0, -dz);
    const touches = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.z - b.z) === 1;
    return [door, door.offset(0, 1, 0)].some(half => touches(at, half) || touches(holder, half));
}

/**
 * The button or lever to press to walk through a door, or null. Looked for on the side the bot comes from, up to two
 * blocks out and to either side, from the door's foot to the block above it. One wired straight to the door comes
 * first, then a button before a lever (a button leaves nothing changed), then the nearest.
 * @param {(dx: number, dy: number, dz: number) => object} getBlock - the block at an offset from the door's lower half.
 * @param {Vec3} door - the position of the door's lower half.
 * @param {{x: number, z: number}} dir - the way the bot walks through.
 * @param {(position: Vec3) => boolean} [skip] - controls to leave out.
 */
export function findControl(getBlock, door, dir, skip = () => false) {
    let best = null;
    let best_score = Infinity;
    for (let back = 1; back <= 2; back++) {
        for (let side = -2; side <= 2; side++) {
            for (let dy = 0; dy <= 2; dy++) {
                const block = getBlock(-dir.x * back + dir.z * side, dy, -dir.z * back + dir.x * side);
                if (!block?.name || !CONTROL.test(block.name) || skip(block.position)) continue;
                const score = (powers(block, door) ? 0 : 100) + (block.name === 'lever' ? 10 : 0) + back + Math.abs(side) + dy / 10;
                if (score < best_score) {
                    best = block.position;
                    best_score = score;
                }
            }
        }
    }
    return best;
}

const deadKey = (control, door) => `${control}>${door}`;
const isDead = (bot, control, door) => performance.now() - (dead.get(bot)?.get(deadKey(control, door)) ?? -DEAD_MS) < DEAD_MS;

/** findControl in a bot's world, without the controls that were tried on this door and did nothing. */
export function controlFor(bot, door, dir, getBlock = (dx, dy, dz) => bot.blockAt(door.offset(dx, dy, dz))) {
    return findControl(getBlock, door, dir, control => isDead(bot, control, door));
}

/** The cells in front of and beyond a door, seen from a position. */
export function doorSides(door, from) {
    const { facing } = door.getProperties();
    const along_x = facing === 'east' || facing === 'west';
    const way = (along_x ? from.x - door.position.x : from.z - door.position.z) > 0.5 ? -1 : 1;
    const dir = { x: along_x ? way : 0, z: along_x ? 0 : way };
    return { dir, near: door.position.offset(-dir.x, 0, -dir.z), far: door.position.offset(dir.x, 0, dir.z) };
}

const pause = () => new Promise(resolve => setTimeout(resolve, 50));

async function press(bot, { x, y, z, control: at, dir }) {
    const door = new Vec3(x, y, z);
    const shut = () => barsWay(bot.blockAt(door), dir);
    if (!shut()) return;
    const control = bot.blockAt(at);
    if (control && CONTROL.test(control.name)) {
        await bot.activateBlock(control);
        for (const start = performance.now(); shut() && performance.now() - start < OPEN_WAIT_MS;) await pause();
        if (!shut()) {
            if (control.name === 'lever')
                bot.output += `Switched the lever at (${at.x}, ${at.y}, ${at.z}) to open the iron door, and left it that way.\n`;
            return;
        }
        // it works something else: put a lever back
        if (control.name === 'lever') await bot.activateBlock(bot.blockAt(at));
    }
    if (!dead.has(bot)) dead.set(bot, new Map());
    dead.get(bot).set(deadKey(at, door), performance.now());
    throw new Error(`The control at ${at} did not open the iron door at ${door}`);
}

/**
 * Teaches a pathfinder Movements class iron doors, for every instance of it. The search gives a step through one the
 * control to press, and the patched pathfinder calls useControl when the bot gets there.
 */
export function ironDoorMoves(Movements) {
    const proto = Movements.prototype;
    if (guarded.has(proto)) return;
    guarded.add(proto);
    const { getMoveForward, getNeighbors } = proto;

    // no walk digs an iron door: a hand gets through one in time, and drops nothing for it
    proto.getNeighbors = function (node) {
        return getNeighbors.call(this, node).filter(move =>
            !move.toBreak?.some(p => isIronDoor(this.getBlock(p, 0, 0, 0))));
    };

    // one press at a time: a path planned again while a lever is being switched would switch it back
    proto.useControl = function (step) {
        const bot = this.bot;
        if (!pressing.has(bot)) pressing.set(bot, new Map());
        const under_way = pressing.get(bot);
        const key = step.control.toString();
        if (!under_way.has(key)) under_way.set(key, press(bot, step).finally(() => under_way.delete(key)));
        return under_way.get(key);
    };

    proto.getMoveForward = function (node, dir, neighbors) {
        const ahead = this.getBlock(node, dir.x, 0, dir.z);
        // a bot that the door shut in on is in the door's own cell, with the panel between it and the next one
        const here = this.getBlock(node, 0, 0, 0);
        const into = isIronDoor(ahead);
        const out = !into && barsWay(here, dir) && this.bot.entity.position.floored().equals(here.position);
        const door = into ? ahead : out ? here : null;
        if (!door || !this.canOpenDoors || door.getProperties().half !== 'lower') return getMoveForward.call(this, node, dir, neighbors);

        const position = door.position;
        const open = into && !barsWay(door, dir);
        // from a plate the patched pathfinder plans it itself
        if (!open && into && here.name?.endsWith('pressure_plate')) return getMoveForward.call(this, node, dir, neighbors);
        const control = open ? null : controlFor(this.bot, position, dir,
            (dx, dy, dz) => this.getBlock(position, dx, dy, dz));
        const step = control && { x: position.x, y: position.y, z: position.z, dx: 0, dy: 0, dz: 0, useOne: true, control, dir: { x: dir.x, z: dir.z } };

        if (out) {
            const before = neighbors.length;
            getMoveForward.call(this, node, dir, neighbors);
            for (const move of neighbors.slice(before)) {
                if (step) move.toPlace.unshift(step);
                else neighbors.splice(neighbors.indexOf(move), 1);
            }
            return;
        }
        // no way to open it: a wall, or what the movements may dig, as before
        if (!open && !step) return getMoveForward.call(this, node, dir, neighbors);
        if (!this.getBlock(node, dir.x, -1, dir.z).physical) return;
        // a little dearer than a wooden door, so that a free way of the same length is taken
        const cost = 1 + (step ? 1 : 0) + this.exclusionStep(ahead);
        if (cost > 100) return;
        neighbors.push(new Move(position.x, position.y, position.z, node.remainingBlocks, cost, [], step ? [step] : []));
    };
}
