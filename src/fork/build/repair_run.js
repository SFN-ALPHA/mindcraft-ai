// Carries a repair plan out: the ground cells, then the blocks, each placed by placeExact, with what the bot carries.
// The plan is made from the world at every call and nothing is kept, so a second call goes on where the world stands.
// A cell that can not be done is passed over and said, and nothing else stops the run but an interrupt or the limit.

import { GRASSY, repairPlan } from '../templates/repair.js';
import { materialsFor, parseEntry } from '../templates/template.js';
import { placeExact } from './place.js';
import { describe, isReplaceable } from './placement.js';

export const LIMIT = 40; // cells tried in a call, which keeps one to a few minutes
export const MAX_ANSWER = 900;
const PROGRESS = 10;
const EXAMPLES = 3;
// a click the server now and then lets pass without a word
const IGNORED_CLICK = /did not put anything there|nothing appeared/;

// grass grows onto dirt by itself and can hardly be carried
export const carried = (entry) => GRASSY.includes(entry) ? 'dirt' : entry;

export function exact(entry) {
    const { name, properties } = parseEntry(entry);
    return describe(name, properties);
}

// the other half of a door or a bed comes with the first, so it is no cell of its own
export function comesWith(cell, cells) {
    const { name, properties } = parseEntry(cell.entry);
    if (properties.half !== 'upper' && properties.part !== 'head') return false;
    return cells.some(other => {
        const partner = parseEntry(other.entry);
        if (partner.name !== name) return false;
        const away = Math.abs(other.x - cell.x) + Math.abs(other.z - cell.z);
        return properties.part === 'head'
            ? partner.properties.part === 'foot' && other.y === cell.y && away === 1
            : partner.properties.half === 'lower' && other.y === cell.y - 1 && away === 0;
    });
}

// whether placing this cell with replace could also dig the other half of a door or bed that differs
function reachesChanged(cell, changed) {
    const { name, properties } = parseEntry(cell.entry);
    if (!['upper', 'lower'].includes(properties.half) && properties.part === undefined) return false;
    return changed.some(other => parseEntry(other.entry).name === name &&
        Math.abs(other.x - cell.x) + Math.abs(other.y - cell.y) + Math.abs(other.z - cell.z) === 1);
}

// the cells of a plan in the order they are done. What differs goes before what is missing, so that nothing is hung on
// a block that is about to be dug out
function cellsOf(plan, replace) {
    const cell = ({ x, y, z }, entry, dig) => ({ x, y, z, entry, dig });
    const blocks = (list) => list.filter(c => !comesWith(c, list));
    return [
        ...plan.ground.cells.map(c => cell(c, carried(c.entry), false)),
        ...(replace ? blocks(plan.replace).map(c => cell(c, exact(c.entry), true)) : []),
        // what stands in the way of a missing block is dug only when it is debris, never a block that differs
        ...blocks(plan.place).map(c => cell(c, exact(c.entry),
            !!c.clear && !isReplaceable(c.clear) && (replace || !reachesChanged(c, plan.replace)))),
    ];
}

const itemsFor = (entry, itemExists) => materialsFor({ palette: [entry], blocks: [[1, 0]] }, itemExists).items;
const countOf = (bot, item) => bot.inventory.items().filter(i => i.name === item).reduce((sum, i) => sum + i.count, 0);

const GROUPS = [
    ['lacking', 'Lacking the item'],
    ['support', 'Nothing to place it against yet'],
    ['blocked', 'Something is in the way'],
    ['reach', 'Out of reach'],
    ['exact', 'I can not place these exactly'],
    ['zone', 'Refused by a zone'],
    ['failed', 'Failed'],
];

function groupOf(reason) {
    if (/^Refused:/.test(reason)) return 'zone';
    if (/exactly yet/.test(reason)) return 'exact';
    if (/within reach|close enough|could not walk/.test(reason)) return 'reach';
    if (/needs? a block below|nothing to place it against/.test(reason)) return 'support';
    if (/is there; say replace|in the way|is taken|no room/.test(reason)) return 'blocked';
    return 'failed';
}

const point = (p) => `(${p.x}, ${p.y}, ${p.z})`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// what is left, a line for each reason, and what has to happen before more can be done
function report({ name, plan, fresh, total, set, left, untried, stopped, replace, bot, itemExists, unlimited }) {
    const lines = [`${stopped ? 'Stopped. ' : ''}Repairing ${name}: set ${set} of ${plural(total, 'cell')}.`];
    for (const [group, title] of GROUPS) {
        const cells = left.filter(one => one.group === group);
        if (cells.length === 0) continue;
        const examples = cells.slice(0, EXAMPLES).map(one => point(one.cell)).join(', ');
        // one reason stands for the rest, where the title does not say it all
        const why = ['blocked', 'zone', 'failed'].includes(group) ? ` ${cells[0].reason.replace(/\.$/, '').slice(0, 110)}.` : '';
        lines.push(`${title}: ${plural(cells.length, 'cell')} at ${examples}${cells.length > EXAMPLES ? ' and more' : ''}.${why}`);
    }

    // everything still to be set counts, also what this call did not come to
    const need = {};
    for (const cell of [...left.map(one => one.cell), ...untried]) {
        for (const [item, count] of Object.entries(itemsFor(cell.entry, itemExists))) need[item] = (need[item] ?? 0) + count;
    }
    const lacking = unlimited ? [] : Object.entries(need)
        .map(([item, count]) => [item, count - countOf(bot, item)]).filter(([, count]) => count > 0);
    if (lacking.length > 0) lines.push(`Still lacking: ${lacking.map(([item, count]) => `${count} ${item}`).join(', ')}.`);
    if (untried.length > 0) lines.push(`${plural(untried.length, 'cell')} not tried yet.`);

    const more = fresh.ground.cells.length + fresh.place.length;
    const hidden = fresh.counts.unloaded;
    if (hidden > 0) lines.push(`${plural(hidden, 'position')} not loaded, so not looked at: go closer and call again.`);
    const differs = fresh.replace.length;
    if (differs > 0 && !replace)
        lines.push(`${plural(differs, 'block')} that differ from the template are left; replace true changes them, only on the owner's word.`);

    const done = more === 0 && hidden === 0 && (differs === 0 || !replace);
    // a cell under one that was set is out of the plan's sight, which looks down to the first firm block
    if (done && left.length > 0) lines.push('The new plan lists nothing more, though not all of these were set.');
    else if (done) lines.push(differs > 0 ? 'Nothing else needs repair.' : 'Nothing needs repair.');
    else if (stopped || untried.length > 0) lines.push('Call repairBuild again to go on.');
    else if (lacking.length > 0) lines.push('Fetch or craft what is lacking, then call repairBuild again.');
    else if (set > 0) lines.push('Calling repairBuild again may do more of the rest.');
    else if (left.length > 0) lines.push('Calling again will not help until what stops these is sorted out.');
    else if (more > 0) lines.push('Call repairBuild again: the plan has changed.');

    const text = lines.join('\n');
    return text.length > MAX_ANSWER ? `${text.slice(0, MAX_ANSWER - 3)}...` : text;
}

/**
 * Sets the cells of the repair of a template placed as { turns, origin }, as many as the limit allows and the bot
 * carries items for. Returns { ok, set, total, text }; text is what to tell the model.
 * @param {object} options - readBlock and itemExists as repairPlan takes them; replace also changes the blocks that
 * differ; around levels the ground that far out; place stands in for placeExact; log hears how far it is.
 */
export async function runRepair(bot, template, placement,
    { readBlock, itemExists, replace = false, limit = LIMIT, around, place = placeExact, log = () => {} }) {
    const planned = () => repairPlan(template, placement, readBlock, { itemExists, around });
    const plan = planned();
    if (!plan.ok) return { ok: false, set: 0, total: 0, text: plan.error };

    // creative and cheat mode make their own items
    const unlimited = bot.game.gameMode === 'creative' || !!bot.modes?.isOn('cheat');
    const cells = cellsOf(plan, replace);
    const total = cells.length;
    const retried = new Set();
    const left = [];
    let set = 0, tried = 0, next = 0, stopped = false;
    for (; next < cells.length && tried < limit; next++) {
        if (bot.interrupt_code) {
            stopped = true;
            break;
        }
        const cell = cells[next];
        const lacks = !unlimited && Object.entries(itemsFor(cell.entry, itemExists))
            .some(([item, count]) => countOf(bot, item) < count);
        if (lacks) {
            left.push({ cell, group: 'lacking', reason: 'no item' });
            continue;
        }
        const result = await place(bot, cell, cell.entry, { replace: cell.dig });
        // a cell cut short by an interrupt has not failed
        if (!result.ok && bot.interrupt_code) {
            stopped = true;
            break;
        }
        tried++;
        // once more when its layer is done, before the next is laid over it
        if (!result.ok && !retried.has(cell) && IGNORED_CLICK.test(result.reason)) {
            retried.add(cell);
            let end = next + 1;
            while (end < cells.length && cells[end].y === cell.y) end++;
            cells.splice(end, 0, cell);
            continue;
        }
        if (result.ok) set++;
        else left.push({ cell, group: groupOf(result.reason), reason: result.reason });
        if (tried % PROGRESS === 0) log(`Repairing: ${set} of ${total} cells set so far.`);
    }

    const text = report({
        name: template.name, plan, fresh: planned(), total, set, left, untried: cells.slice(next),
        stopped, replace, bot, itemExists, unlimited,
    });
    return { ok: true, set, total, text };
}
