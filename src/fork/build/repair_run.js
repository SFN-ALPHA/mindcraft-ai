// Carries a repair plan out: the ground cells, then the blocks, each placed by placeExact, with what the bot carries.
// The plan is made from the world at every call and nothing is kept, so a second call goes on where the world stands.
// A cell that can not be done is passed over and said, and nothing else stops the run but an interrupt or the limit.
// The cells that no ground is within reach of get a second pass from temporary pillars (scaffold.js).

import { Vec3 } from 'vec3';

import { GRASSY, repairPlan } from '../templates/repair.js';
import { materialsFor, parseEntry } from '../templates/template.js';
import { placeExact } from './place.js';
import { raiseTo, takeDown } from './scaffold.js';
import { describe, isReplaceable } from './placement.js';

export const LIMIT = 40; // cells tried in a call of a repair, unless the model says otherwise
// a house that is mostly not there would take dozens of calls at that, each a turn of the model's, so such a call is
// bounded by time instead
export const CALL_TIME = 10 * 60 * 1000;
export const MAX_ANSWER = 900;
const PROGRESS = 10;
const PROGRESS_LINES = 5; // they are part of the answer the model reads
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
function report({ name, doing, plan, fresh, total, set, left, untried, stopped, replace, bot, itemExists, unlimited, scaffolds }) {
    const lines = [`${stopped ? 'Stopped. ' : ''}${doing} ${name}: set ${set} of ${plural(total, 'cell')}.`, ...scaffolds];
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
    else if (done && plan.building) lines.push(differs > 0 ? 'Nothing else is missing.' : 'The build is complete.');
    else if (done) lines.push(differs > 0 ? 'Nothing else needs repair.' : 'Nothing needs repair.');
    else if (stopped || untried.length > 0) lines.push('Call repairBuild again to go on.');
    else if (lacking.length > 0) lines.push('Fetch or craft what is lacking, then call repairBuild again.');
    else if (set > 0) lines.push('Calling repairBuild again may do more of the rest.');
    else if (left.length > 0) lines.push('Calling again will not help until what stops these is sorted out.');
    else if (more > 0) lines.push('Call repairBuild again: the plan has changed.');

    const text = lines.join('\n');
    return text.length > MAX_ANSWER ? `${text.slice(0, MAX_ANSWER - 3)}...` : text;
}

const middle = (cell) => new Vec3(cell.x + 0.5, cell.y + 0.5, cell.z + 0.5);

// every position a cell fills, the second half of a door or bed too
function filledBy(cell) {
    const { properties } = parseEntry(cell.entry);
    const first = new Vec3(cell.x, cell.y, cell.z);
    if (properties.half === 'lower') return [first, first.offset(0, 1, 0)];
    if (properties.part !== 'foot') return [first];
    const [dx, dz] = { north: [0, -1], south: [0, 1], west: [-1, 0], east: [1, 0] }[properties.facing ?? 'north'];
    return [first, first.offset(dx, 0, dz)];
}

// the lines that say what was stood on, and what of it is left
function scaffoldLines(stood, standing, refusal) {
    const lines = [];
    if (stood.length > 0) {
        const pillars = stood.map(one => `${one.count} ${one.block} at ${point(one.base)} for ${plural(one.cells, 'cell')}`);
        const taken = standing.length > 0 ? '' : `, and took ${stood.length === 1 ? 'it' : 'them'} down`;
        lines.push(`Stood on ${pillars.join(' and ')}${taken}.`);
    }
    if (standing.length > 0) {
        const shown = standing.slice(0, EXAMPLES).map(point).join(', ');
        lines.push(`Scaffold left standing: ${plural(standing.length, 'block')} at ${shown}${standing.length > EXAMPLES ? ' and more' : ''}. removeScaffold takes it down.`);
    }
    if (refusal) lines.push(refusal.slice(0, 200));
    return lines;
}

/**
 * Sets the cells of the repair of a template placed as { turns, origin }, as many as the limit allows and the bot
 * carries items for; where nothing of it stands, that builds it. Without a limit a repair tries LIMIT cells, and a
 * template mostly not there as many as CALL_TIME allows. Returns { ok, set, total, text }; text is what to tell the model.
 * @param {object} options - readBlock and itemExists as repairPlan takes them; replace also changes the blocks that
 * differ; around levels the ground that far out; scaffold false builds no pillar for cells out of reach; name says
 * whose scaffold record is used; place, raise and lower stand in for placeExact, raiseTo and takeDown; log hears how
 * far it is.
 */
export async function runRepair(bot, template, placement,
    { readBlock, itemExists, replace = false, limit, around, scaffold = true, name = bot.username,
        place = placeExact, raise = raiseTo, lower = takeDown, log = () => {}, now = Date.now }) {
    const planned = () => repairPlan(template, placement, readBlock, { itemExists, around });
    const plan = planned();
    if (!plan.ok) return { ok: false, set: 0, total: 0, text: plan.error };

    // creative and cheat mode make their own items
    const unlimited = bot.game.gameMode === 'creative' || !!bot.modes?.isOn('cheat');
    const cells = cellsOf(plan, replace);
    const total = cells.length;
    const most = limit ?? (plan.counts.stands * 2 < plan.counts.blocks ? total : LIMIT);
    const doing = plan.building ? 'Building' : 'Repairing';
    const every = Math.max(PROGRESS, Math.ceil(Math.min(most, total) / PROGRESS_LINES));
    const start = now();
    const late = () => now() - start >= CALL_TIME;
    const retried = new Set();
    const left = [];
    let set = 0, tried = 0, next = 0, stopped = false;
    const lacks = (cell) => !unlimited && Object.entries(itemsFor(cell.entry, itemExists))
        .some(([item, count]) => countOf(bot, item) < count);
    for (; next < cells.length && tried < most && !late(); next++) {
        if (bot.interrupt_code) {
            stopped = true;
            break;
        }
        const cell = cells[next];
        if (lacks(cell)) {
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
        if (tried % every === 0) log(`${doing}: ${set} of ${total} cells set so far.`);
    }

    // what had nothing to click may have it now that the rest stands: without this a whole house takes more calls for
    // the few cells that hang on a later one. They have been tried, so the limit does not count them again
    let more = !stopped;
    while (more) {
        more = false;
        for (const one of left.filter(one => one.group === 'support')) {
            if (bot.interrupt_code) stopped = true;
            if (stopped || late()) break;
            if (lacks(one.cell)) continue;
            const result = await place(bot, one.cell, one.cell.entry, { replace: one.cell.dig });
            if (result.ok) {
                left.splice(left.indexOf(one), 1);
                set++;
                more = true;
            } else if (!bot.interrupt_code) {
                Object.assign(one, { group: groupOf(result.reason), reason: result.reason });
            }
        }
    }

    const stood = [], standing = [];
    let refusal = null;

    // The cells out of reach, and those that may only have waited for them, once more from pillars: the lowest and
    // nearest first, and each pillar for all it reaches before it comes down
    async function fromPillars() {
        const pool = () => left.filter(one => one.group === 'reach' || one.group === 'support')
            .sort((a, b) => a.cell.y - b.cell.y
                || middle(a.cell).distanceTo(bot.entity.position) - middle(b.cell).distanceTo(bot.entity.position));
        const succeed = (one) => {
            left.splice(left.indexOf(one), 1);
            set++;
        };
        // from where the bot stands, as long as one more cell gets set
        const reachAll = async () => {
            let count = 0, again = true;
            while (again) {
                again = false;
                for (const one of pool()) {
                    if (bot.interrupt_code) return count;
                    if (lacks(one.cell)) continue;
                    const result = await place(bot, one.cell, one.cell.entry, { replace: one.cell.dig, stay: true });
                    if (result.ok) {
                        succeed(one);
                        count++;
                        again = true;
                    } else if (!bot.interrupt_code && !retried.has(one.cell) && IGNORED_CLICK.test(result.reason)) {
                        retried.add(one.cell);
                        again = true;
                    } else if (!bot.interrupt_code) {
                        Object.assign(one, { group: groupOf(result.reason), reason: result.reason });
                    }
                }
            }
            return count;
        };

        const tried_from = new Set();
        while (!bot.interrupt_code && !late()) {
            const target = pool().find(one => one.group === 'reach' && !tried_from.has(one) && !lacks(one.cell));
            if (!target) break;
            tried_from.add(target);
            const wanted = [...left.map(one => one.cell), ...cells.slice(next)];
            // what the cells still need is not stood on
            const spare = {};
            for (const cell of wanted) {
                for (const [item, count] of Object.entries(itemsFor(cell.entry, itemExists)))
                    spare[item] = (spare[item] ?? 0) + count;
            }
            let up = null;
            try {
                up = await raise(bot, middle(target.cell), wanted.flatMap(filledBy),
                    { name, spare, serve: pool().filter(one => one !== target).map(one => middle(one.cell)) });
                if (!up.ok) {
                    refusal ??= up.sentence;
                    continue;
                }
                const count = await reachAll();
                if (up.blocks.length > 0) stood.push({ block: up.block, count: up.blocks.length, base: up.base, cells: count });
            } finally {
                // also after a failure part of the way up, and after a throw
                const built = up?.blocks ?? [];
                if (built.length > 0) standing.push(...(await lower(bot, { name, only: built })).standing);
            }
        }
        if (bot.interrupt_code) stopped = true;
    }
    if (scaffold && !stopped && left.some(one => one.group === 'reach')) await fromPillars();

    const text = report({
        scaffolds: scaffoldLines(stood, standing, refusal),
        name: template.name, doing, plan, fresh: planned(), total, set, left, untried: cells.slice(next),
        stopped, replace, bot, itemExists, unlimited,
    });
    return { ok: true, set, total, text };
}
