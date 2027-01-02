// Upstream's !putInChest and !takeFromChest, and the skills behind them that the bot's own programs call, made by the
// storage engine: exact stacks by slot, so an enchanted or named item is never taken for a plain one, and nothing
// counted as moved until the server has shown it. What upstream did for convenience stays here: the nearest chest, the
// next one when it is full, and looking through several for a number. A label is a name, or name#tag for one kind.

import {
    chestBlocker, goToPosition, log, nearbyChests, nearestOpenableChest, openChest,
} from '../../agent/library/skills.js';
import { dimensionOf, noteChest } from './carry.js';
import { doubtLines } from './report.js';
import { registryOf } from './service.js';
import { BOT_FULL, CHEST_FULL, hasTag, noSuch, splitLabel } from './stacks.js';
import { depositInto, halfOffset, withdrawFrom } from './world.js';

// more than any chest holds
const ALL = Number.MAX_SAFE_INTEGER;

// upstream's walk, which may dig or build its way across open country. Whether it got there is for openChest to
// judge, by what is within reach
async function upstreamWalk(bot, [cell]) {
    await goToPosition(bot, cell.x, cell.y, cell.z, 2);
    return true;
}

// the cells the chest takes up, its own first
function cellsOf(bot, chest) {
    const block = bot.blockAt(chest.position) ?? chest;
    const at = [chest.position.x, chest.position.y, chest.position.z];
    const offset = halfOffset({ name: block.name, properties: block.getProperties?.() ?? {} });
    return offset ? [at, at.map((n, i) => n + offset[i])] : [at];
}

// the id of the chest on the storage record, if it is one
function idOf(registry, bot, [x, y, z]) {
    if (!registry?.enabled) return null;
    const found = registry.chests({ x, y, z, dimension: dimensionOf(bot) });
    return found.ok && found.chests.length === 1 ? found.chests[0].id : null;
}

// one chest, one way. A chest on the record belongs to the chest room: it is walked to as the storage commands walk,
// digging nothing, and what came of it is noted as theirs is
async function through(bot, use, chest, items) {
    // openChest says that a block keeps it shut, and there is no walking to it for that
    if (chestBlocker(bot, chest)) {
        await openChest(bot, chest);
        return { ok: false };
    }
    const cells = cellsOf(bot, chest);
    const registry = registryOf(bot);
    const id = idOf(registry, bot, cells[0]);
    const result = await use(bot, cells, items, { walk: id ? undefined : upstreamWalk });
    if (id) noteChest(registry, id, result);
    return result;
}

const unfinished = (result) => result.broken || Object.keys(result.unsure).length > 0;

/** skills.putInChest. True when all that was asked for, or all there is of it, is in a chest. */
export async function putThroughChests(bot, label, num, chest_block) {
    const { name, tag } = splitLabel(label);
    const held = () => bot.inventory.items()
        .filter(stack => stack.name === name && (!tag || hasTag(stack, tag)))
        .reduce((sum, stack) => sum + stack.count, 0);
    let chest = chest_block ?? nearestOpenableChest(bot);
    if (!chest) {
        log(bot, `Could not find a chest nearby.`);
        return false;
    }
    if (held() === 0) {
        log(bot, `You do not have any ${label} to put in the chest.`);
        return false;
    }
    const to_put = num === -1 ? held() : Math.min(num, held());
    let put = 0;
    let others = null;
    // the last chest gone through, and what came of it
    let last = null;
    let used = null;
    while (true) {
        const result = await through(bot, depositInto, chest, { [label]: to_put - put });
        if (!result.ok) {
            if (result.error) log(bot, result.error);
            // with the first there is nothing to sum up
            if (!last) return false;
            break;
        }
        [last, used] = [result, chest];
        put += result.moved[label] ?? 0;
        // with no chest named, what does not fit goes into the next ones
        if (put >= to_put || result.why[label] !== CHEST_FULL || unfinished(result) || chest_block
            || bot.interrupt_code) break;
        const mine = cellsOf(bot, chest).map(String);
        others ??= nearbyChests(bot).filter(other => !chestBlocker(bot, other)
            && !mine.includes(String(cellsOf(bot, other)[0])));
        if (others.length === 0) break;
        log(bot, `The chest at ${chest.position} is full after ${put} of ${to_put} ${label}, trying the next chest.`);
        chest = others.shift();
    }
    const why = last.why[label] === CHEST_FULL ? 'the chest is full' : last.why[label]?.replace(/\.$/, '');
    const summary = put >= to_put ? `Successfully put ${to_put} ${label} in the chest.`
        : `Put ${put} of ${to_put} ${label} in the chest at ${used.position}${why ? `: ${why}` : ''}.`
            // what is carried can't be counted when it is not known where things went
            + (unfinished(last) ? '' : ` You still have ${held()}.`);
    log(bot, [summary, ...doubtLines(last, `the chest at ${used.position}`)].join(' '));
    return put >= to_put;
}

/** skills.takeFromChest. True when any of it was taken. */
export async function takeThroughChests(bot, label, num, chest_block) {
    const { name } = splitLabel(label);
    const chests = chest_block ? [chest_block] : nearbyChests(bot, 32, 6);
    if (chests.length === 0) {
        log(bot, `Could not find a chest nearby.`);
        return false;
    }
    let taken = 0;
    let looked_in = 0;
    let other_kinds = null;
    for (const chest of chests) {
        if (bot.interrupt_code) break;
        const result = await through(bot, withdrawFrom, chest, { [label]: num === -1 ? ALL : num - taken });
        if (!result.ok) {
            if (result.error) log(bot, result.error);
            continue;
        }
        looked_in++;
        const here = result.moved[label] ?? 0;
        taken += here;
        const where = chests.length > 1 ? ` at ${chest.position}` : '';
        if (here > 0) log(bot, `Successfully took ${here} ${label} from the chest${where}.`);
        const doubts = doubtLines(result, `the chest at ${chest.position}`);
        if (doubts.length > 0) log(bot, doubts.join(' '));
        const why = result.why[label];
        // the name is there but not the kind asked for: another chest may have it
        if (why?.startsWith(noSuch(label))) {
            other_kinds = `The chest${where}: ${why}`;
            continue;
        }
        const more = here > 0 ? 'more' : `any ${label}`;
        if (why === BOT_FULL) {
            const left = result.audit?.slots.filter(slot => slot.name === name)
                .reduce((sum, slot) => sum + slot.count, 0);
            const has = left === undefined ? '' : ` (the chest${where} has ${left} ${name})`;
            log(bot, `Could not take ${more}: your inventory is full${has}.`);
        } else if (why) {
            // also for unlike kinds of the name, which are not chosen between, here or in a further chest
            log(bot, `Could not take ${more} from the chest${where}: ${why.replace(/\.$/, '')}.`);
        }
        if (why || unfinished(result)) return taken > 0;
        // all of it was asked for: the first chest that has any is the one. A number is made up from the next ones
        if (num === -1 ? here > 0 : taken >= num) break;
    }
    if (taken === 0 && looked_in > 0 && !bot.interrupt_code) {
        log(bot, looked_in > 1 ? `Could not find any ${label} in the ${looked_in} chests looked in.`
            : `Could not find any ${label} in the chest.`);
        if (other_kinds) log(bot, other_kinds);
    } else if (num !== -1 && taken > 0 && taken < num && !bot.interrupt_code) {
        log(bot, `Found only ${taken} of the ${num} ${label} asked for.`);
    }
    return taken > 0;
}
