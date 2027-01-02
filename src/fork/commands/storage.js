// Commands for the chest room. Most are queries over the registry, which the bot keeps in its own file; those that
// walk to chests run as actions (chat.js lists them). Plans are text with an id, so that the owner or the model can
// read one before it is run, and run all or part of it.

import * as world_layer from '../storage/world.js';
import { carryOut, changedSince, chestsById, countAll, dimensionOf, noteChest, snapshot, standing, total, visitSteps }
    from '../storage/carry.js';
import { capLines, plural } from '../storage/report.js';
import { differs, hasTag, kindsOf, splitLabel } from '../storage/stacks.js';

const REPORT_CHARS = 1500;
const MOST_PLANS = 5;
// a count older than this is not to be relied on without saying so
const OLD_COUNT = 24 * 60 * 60_000;
const DEFAULT_RADIUS = 16;
const MAX_RADIUS = 32;
// how far under and over the bot's feet a scan around it looks
const BELOW = 3;
const ABOVE = 6;

// a command answers with a sentence whatever goes wrong
const safely = (what, run) => async (agent, ...args) => {
    try {
        const registry = agent.storage;
        if (!registry?.enabled) return registry?.unknown ?? 'Storage is unknown: it has not started.';
        return await run(registry, agent, ...args);
    } catch (err) {
        console.warn(`Could not ${what}:`, err);
        return `Could not ${what}: ${err.message}`;
    }
};

const zonesOf = (agent) => (agent.base?.zones?.() ?? []).filter(zone => zone.kind === 'storage');

const number = (id) => Number(id.slice(1));

// ids in order, runs of them as c1-c9, so that a hundred chests fit in a line
function ids(list, most = 12) {
    const runs = [];
    for (const n of [...new Set(list.map(number))].sort((a, b) => a - b)) {
        if (runs.length > 0 && n === runs.at(-1)[1] + 1) runs.at(-1)[1] = n;
        else runs.push([n, n]);
    }
    const said = runs.flatMap(([a, b]) => a === b ? [`c${a}`] : b === a + 1 ? [`c${a}`, `c${b}`] : [`c${a}-c${b}`]);
    return said.length > most ? `${said.slice(0, most).join(', ')}, and more` : said.join(', ');
}

// a chest is named by id or label as it is, or by coordinates
function refOf(text) {
    const at = /^\s*[([]?\s*(-?\d+)[\s,]+(-?\d+)[\s,]+(-?\d+)\s*[)\]]?\s*$/.exec(text);
    return at ? at.slice(1).map(Number) : String(text).trim();
}

function oneChest(registry, text) {
    const found = registry.chests(refOf(text));
    if (!found.ok) return { error: found.error };
    if (found.chests.length === 0)
        return { error: `There is no chest ${text} in the storage registry. scanStorage finds chests.` };
    if (found.chests.length > 1) {
        return { error: `There are ${found.chests.length} chests called ${text}: `
            + `${ids(found.chests.map(chest => chest.id))}. Say which by its id.` };
    }
    return { chest: found.chests[0] };
}

// one chest that the bot could walk to
function chestHere(registry, agent, text) {
    const { chest, error } = oneChest(registry, text);
    if (error) return { error };
    if (chest.missing) return { error: `${chest.id} was not there at the last scan. Scan again first.` };
    const dimension = dimensionOf(agent.bot);
    if (chest.dimension !== dimension)
        return { error: `${chest.id} is in the ${chest.dimension} and I am in the ${dimension}.` };
    return { chest };
}

// what moves the bot runs as an action, so that it can be stopped, and answers even when it was
async function asAction(agent, label, run) {
    let text = null;
    const done = await agent.actions.runAction(`action:${label}`, async () => {
        // standing at one chest after another is not being stuck
        agent.bot.modes?.pause?.('unstuck');
        try {
            text = await run();
        } catch (err) {
            console.warn(`Could not finish ${label}:`, err);
            text = `Could not finish ${label}: ${err.message}`;
        }
    }, { timeout: -1 });
    return text ?? (done?.message || `${label} was stopped before it began.`);
}

const inventoryCounts = (bot) => bot.inventory.items().reduce((counts, stack) => {
    counts[stack.name] = (counts[stack.name] ?? 0) + stack.count;
    return counts;
}, {});

const listed = (counts) => Object.entries(counts).map(([name, count]) => `${name} ${count}`).join(', ');

const clipList = (entries, most = 6) => entries.length > most
    ? `${entries.slice(0, most).join(', ')}, and ${entries.length - most} more` : entries.join(', ');

// ---- scanning ----

// the boxes a scan looks through: { boxes: [{ name, box }], notes } or { error }
function areas(agent, area) {
    const dimension = dimensionOf(agent.bot);
    const asked = String(area ?? '').trim();
    const around = (radius) => {
        const { x, y, z } = agent.bot.entity.position.floored();
        return { boxes: [{ name: `${radius} blocks around me`,
            box: [[x - radius, y - BELOW, z - radius], [x + radius, y + ABOVE, z + radius]] }], notes: [] };
    };
    if (/^\d+$/.test(asked)) {
        const radius = Number(asked);
        if (radius < 1 || radius > MAX_RADIUS) return { error: `A radius must be from 1 to ${MAX_RADIUS} blocks.` };
        return around(radius);
    }
    const zones = asked ? (agent.base?.zones?.() ?? []).filter(zone => zone.name.toLowerCase() === asked.toLowerCase())
        : zonesOf(agent);
    if (zones.length === 0) {
        if (!asked) return around(DEFAULT_RADIUS);
        return { error: `There is no zone called ${asked} in the base book. Give a storage zone or a radius.` };
    }
    const here = zones.filter(zone => zone.dimension === dimension);
    if (here.length === 0) return { error: `That zone is in the ${zones[0].dimension} and I am in the ${dimension}.` };
    return { boxes: here.map(({ name, box }) => ({ name: `the zone "${name}"`, box })), notes: [] };
}

const shapeOf = (chest) => JSON.stringify([chest.positions, chest.label, chest.source, !!chest.missing]);

// a small area is read from where the bot stands; one that reaches beyond sight is walked through, as an action
async function scan(registry, agent, world, area) {
    const { boxes, error } = areas(agent, area);
    if (error) return error;
    if (!boxes.some(({ box }) => world.needsWalk(agent.bot, box))) return await readAreas(registry, agent, world, boxes);
    return await asAction(agent, 'scanStorage', () => readAreas(registry, agent, world, boxes));
}

async function readAreas(registry, agent, world, boxes) {
    const before = chestsById(registry);
    const seen = new Set();
    const unreadable = new Set();
    const unlabelled = new Set();
    const problems = [];
    const unreached = [];
    let complete = true;
    let walked = false;
    let stopped = false;
    for (const { name, box } of boxes) {
        const walk = !stopped && world.needsWalk(agent.bot, box);
        const found = walk ? await world.surveyContainers(agent.bot, box) : world.findContainers(agent.bot, box);
        walked ||= walk;
        stopped ||= !!found.stopped;
        if (found.error) problems.push(`${name}: ${found.error}`);
        unreached.push(...found.unreached ?? []);
        complete &&= found.complete && !stopped;
        const dimension = dimensionOf(agent.bot);
        // only a box that was looked through all over says which chests are gone, and a scan that was stopped says none
        const done = registry.recordScan(found.containers,
            found.complete && !stopped ? { zone: { box, dimension } } : {});
        if (!done.ok) return `${done.error} Nothing of ${name} was recorded.`;
        for (const id of [...done.added, ...done.updated]) seen.add(id);
        for (const id of done.unreadable) unreadable.add(id);
        for (const id of done.unlabelled) unlabelled.add(id);
    }
    const after = chestsById(registry);
    const added = [...after.keys()].filter(id => !before.has(id));
    const changed = [...seen].filter(id => before.has(id) && after.has(id)
        && shapeOf(before.get(id)) !== shapeOf(after.get(id)));
    const gone = [...before].filter(([id, chest]) => !chest.missing && (!after.has(id) || after.get(id).missing))
        .map(([id]) => id);

    const lines = [`Scanned ${boxes.map(box => box.name).join(' and ')}: ${plural(seen.size, 'chest')} seen.`];
    if (added.length > 0) lines.push(`New: ${ids(added)}.`);
    if (changed.length > 0) lines.push(`Label or shape changed: ${ids(changed)}.`);
    if (gone.length > 0) lines.push(`No longer there: ${ids(gone)}.`);
    if (added.length + changed.length + gone.length === 0) lines.push('Nothing changed since the last scan.');
    if (unlabelled.size > 0) lines.push(`Unlabelled: ${ids([...unlabelled])}.`);
    if (unreadable.size > 0) {
        lines.push(`Labels I can't read: ${clipList([...unreadable]
            .map(id => `${id} ${JSON.stringify(after.get(id)?.label)}`))}.`);
    }
    lines.push(...problems);
    if (unreached.length > 0) {
        lines.push(`I could not walk near ${clipList(unreached.map(([x, z]) => `x ${x} z ${z}`), 4)} `
            + 'without digging or building.');
    }
    const how = walked ? 'I walked the area. ' : '';
    if (stopped) lines.push('I was stopped before I had seen it all, so no chest is taken to be gone.');
    else if (complete) lines.push(`${how}All of it was seen.`);
    else lines.push(`${how}Not all of it was seen: go nearer the rest and scan again.`);
    return lines.join('\n');
}

// ---- plans ----

// "wheat, iron_ingot 32" or "32 iron_ingot", and an object of counts written as text
function parseItems(text) {
    return String(text ?? '').replace(/[{}"'[\]]/g, '').split(/[,;]/).map(part => part.trim()).filter(Boolean)
        .map(part => {
            const before = /^(\d+)\s+(.+)$/.exec(part);
            if (before) return { name: before[2], count: Number(before[1]) };
            const after = /^(.*?[^\s:])[\s:]+(\d+)$/.exec(part);
            return after ? { name: after[1], count: Number(after[2]) } : { name: part };
        });
}

// "wheat from c3 to c7; 32 cobblestone from anywhere to north wall"
function parseMoves(text) {
    const moves = [];
    for (const part of String(text ?? '').split(/[;\n]/).map(one => one.trim()).filter(Boolean)) {
        const found = /^(.+?)\s+from\s+(.+?)\s+to\s+(.+?)[.]?$/i.exec(part);
        if (!found) return { error: `I can't read the move "${part}". Write it like "wheat 32 from c3 to c7".` };
        const items = parseItems(found[1]);
        if (items.length === 0) return { error: `The move "${part}" names nothing to move.` };
        const from = found[2].trim();
        // "wheat 10, iron_ingot 5 from c1 to c2" is a move of each
        for (const { name, count } of items) {
            moves.push({ item: name.replace(/^all\s+/i, ''), ...(count !== undefined && { count }),
                from: /^anywhere$/i.test(from) ? 'anywhere' : refOf(from), to: refOf(found[3]) });
        }
    }
    return moves.length > 0 ? { moves } : { error: 'There are no moves in that. Write them like "wheat from c3 to c7".' };
}

// the chests of a plan whose count, and so whose room, may no longer hold
function doubtful(registry, steps, end) {
    const chests = chestsById(registry);
    return [...new Set(steps.map(step => step[end]))].filter(id => {
        const stock = chests.get(id)?.stock;
        return !stock || stock.stale || registry.now() - stock.at > OLD_COUNT;
    });
}

// chests to be taken from whose sign says something that is no label: it may be somebody's
function unreadNotes(registry, steps) {
    const chests = chestsById(registry);
    const unread = [...new Set(steps.map(step => step.from))].filter(id => {
        const chest = chests.get(id);
        if (!chest?.label || chest.source === 'frame') return false;
        const meaning = registry.meaning(id);
        return !(meaning.item ?? meaning.category ?? meaning.theme);
    });
    if (unread.length === 0) return [];
    return [`Signs I can't read as a label on chests taken from: `
        + `${clipList(unread.map(id => `${id} ${JSON.stringify(chests.get(id).label)}`), 4)}. Check that they may be.`];
}

// ---- kinds of one name ----

const labelOf = (item, tag) => tag ? `${item}#${tag}` : item;

// how many of a kind a chest was counted to hold; one with no kinds noted has only plain ones
function kindCount(stock, item, tag) {
    const kinds = stock?.variants?.[item];
    if (!kinds) return tag === '000' ? stock?.items[item] ?? 0 : 0;
    return kinds.filter(kind => kind.tag.startsWith(tag) || tag.startsWith(kind.tag))
        .reduce((sum, kind) => sum + kind.count, 0);
}

// gives the steps that store an item the kinds that were asked for, splitting a step where two of them share it; which
// of them goes to which of the item's places is no matter
// wants: [{ item, tag, count }]
function withKinds(steps, wants) {
    if (wants.length === 0) return steps;
    const open = wants.map(want => ({ ...want }));
    return steps.flatMap(step => {
        const mine = open.filter(want => want.item === step.item);
        if (mine.length === 0) return [step];
        const parts = [];
        let left = step.count;
        for (const want of mine) {
            const count = Math.min(left, want.count);
            if (count <= 0) continue;
            parts.push({ ...step, item: labelOf(step.item, want.tag), count });
            want.count -= count;
            left -= count;
        }
        // what no kind was named for is moved as it was planned
        if (left > 0) parts.push({ ...step, count: left });
        return parts;
    });
}

// the steps that would leave it to chance which of unlike items goes where, with what there is to choose from
function unlike(registry, agent, steps) {
    const chests = chestsById(registry);
    const groups = new Map();
    for (const step of steps) {
        if (step.item.includes('#')) continue;
        const key = `${step.from ?? ''} ${step.item}`;
        if (!groups.has(key)) groups.set(key, { item: step.item, from: step.from, count: 0, to: new Set() });
        const group = groups.get(key);
        group.count += step.count;
        group.to.add(step.to);
    }
    return [...groups.values()].flatMap(({ item, from, count, to }) => {
        const kinds = from ? chests.get(from)?.stock?.variants?.[item]
            : kindsOf(agent.bot.inventory.items().filter(stack => stack.name === item), agent.bot.registry);
        if (!kinds || kinds.length < 2) return [];
        // all of them into their own places is no choice; out of one chest into two it is
        if (count >= kinds.reduce((sum, kind) => sum + kind.count, 0) && !(from && to.size > 1)) return [];
        return [{ item, from, why: `${from ? `In ${from}` : 'Of what I carry'}, ${differs(item, kinds)}` }];
    });
}

// a plan the owner named the items of is refused, and one the code chose leaves those alone and says so
function settle(registry, agent, draft, asked) {
    const found = draft.error ? [] : unlike(registry, agent, draft.steps);
    if (found.length === 0) return draft;
    if (asked) return { error: [...found.map(one => one.why), 'Nothing was planned.'].join('\n') };
    const left = (step) => found.some(one => one.item === step.item && one.from === step.from);
    return { ...draft, steps: draft.steps.filter(step => !left(step)),
        notes: [...draft.notes, ...found.map(one => `Left as it is. ${one.why}`)] };
}

const unknownNote = (unknown) => unknown.length > 0 && `I don't know an item or category called ${clipList(unknown)}.`;

function storeDraft(registry, agent, items) {
    let inventory = inventoryCounts(agent.bot);
    if (Object.keys(inventory).length === 0) return { error: 'I carry nothing to store.' };
    const asked = parseItems(items).map(({ name, count }) => {
        const { name: word, tag } = splitLabel(name);
        return { word, tag, count, item: registry.parseLabel(word).item };
    });
    const wants = [];
    const limits = new Map();
    const absent = [];
    for (const { word, tag, count, item } of asked) {
        if ((count !== undefined || tag) && !item)
            return { error: `A count only goes with an item name, and ${word} is not one.` };
        if (!item) continue;
        let carried = inventory[item] ?? 0;
        if (tag) {
            carried = agent.bot.inventory.items().filter(stack => stack.name === item && hasTag(stack, tag))
                .reduce((sum, stack) => sum + stack.count, 0);
            wants.push({ item, tag, count: Math.min(count ?? carried, carried) });
        }
        if (carried === 0) absent.push(labelOf(word, tag));
        limits.set(item, (limits.get(item) ?? 0) + Math.min(count ?? carried, carried));
    }
    for (const [item, count] of limits) inventory = { ...inventory, [item]: Math.min(inventory[item] ?? 0, count) };
    const only = asked.length > 0 ? asked.map(one => one.word) : undefined;
    const plan = registry.storePlan(inventory, { zones: zonesOf(agent), from: standing(agent.bot), only });
    if (!plan.ok) return { error: plan.error };
    const steps = withKinds(visitSteps(plan.route, 'store'), wants);
    const unsure = doubtful(registry, steps, 'to');
    return settle(registry, agent, { steps, warnings: unsure.length === 0 ? [] : [`The free room in ${ids(unsure)} is `
        + 'not known for certain (never counted, changed since, or counted over a day ago): auditStorage or countChest '
        + 'checks it.'], notes: [
        absent.length > 0 && `I carry no ${clipList(absent)}.`,
        plan.homeless.length > 0 && `No home for ${clipList(plan.homeless
            .map(one => `${one.name} ${one.count} (${one.reason})`), 4)}.`,
        plan.keep.length > 0 && `Keeping ${clipList(plan.keep.map(one => `${one.name} ${one.count}`))}.`,
        unknownNote(plan.unknown),
    ].filter(Boolean) }, asked.length > 0);
}

// the registry's planner goes by name: one kind is looked for in the chests counted to hold it, the nearest first
function kindFetch(registry, agent, wants) {
    const here = standing(agent.bot);
    const far = ({ positions: [[x, y, z]] }) => Math.hypot(x - here.x, y - here.y, z - here.z);
    const chests = [...chestsById(registry).values()]
        .filter(chest => !chest.missing && chest.stock && chest.dimension === here.dimension)
        .sort((a, b) => far(a) - far(b));
    const steps = [];
    const short = [];
    // count is Infinity for all there is, so what is found is counted up rather than what is left down
    for (const { item, tag, count = Infinity } of wants) {
        let found = 0;
        for (const chest of chests) {
            const there = Math.min(count - found, kindCount(chest.stock, item, tag));
            if (there <= 0) continue;
            steps.push({ item: labelOf(item, tag), count: there, from: chest.id, to: null });
            found += there;
        }
        if (found === 0) short.push(`no ${item}#${tag} at all`);
        else if (count !== Infinity && found < count) short.push(`${item}#${tag}, only ${found} of ${count}`);
    }
    return { steps, short };
}

function fetchDraft(registry, agent, items) {
    const wants = parseItems(items).map(({ name, count }) => {
        const { name: word, tag } = splitLabel(name);
        return { name: word, tag, count, item: registry.parseLabel(word).item };
    });
    if (wants.length === 0) return { error: 'Say what to fetch, like "iron_ingot 32, bread".' };
    const wrong = wants.find(want => want.tag && !want.item);
    if (wrong) return { error: `A tag only goes with an item name, and ${wrong.name} is not one.` };
    const byName = wants.filter(want => !want.tag).map(({ name, count }) => ({ name, count }));
    const plan = registry.fetchPlan(byName, { zones: zonesOf(agent), from: standing(agent.bot) });
    if (!plan.ok) return { error: plan.error };
    const kinds = kindFetch(registry, agent, wants.filter(want => want.tag));
    const steps = [...visitSteps(plan.route, 'fetch'), ...kinds.steps];
    const unsure = doubtful(registry, steps, 'from');
    const uncounted = [...chestsById(registry).values()].filter(chest => !chest.missing && !chest.stock).length;
    const short = [...plan.short.map(one =>
        one.wanted === 'all' ? `no ${one.name} at all` : `${one.name}, only ${one.found} of ${one.wanted}`),
    ...kinds.short];
    return settle(registry, agent, { steps, warnings: unsure.length === 0 ? [] : [`This relies on counts of `
        + `${ids(unsure)} that changed since or are over a day old: countChest or auditStorage checks them first.`],
    notes: [
        short.length > 0 && `Short in the counted chests: ${clipList(short)}.`,
        short.length > 0 && uncounted > 0 && `${plural(uncounted, 'chest')} not counted yet may hold more.`,
        unknownNote(plan.unknown),
        ...unreadNotes(registry, steps),
    ].filter(Boolean) }, true);
}

// tidy and move plans come from the registry as moves, with what could not be placed
function moveDraft(registry, agent, plan, asked = false) {
    if (!plan.ok) return { error: plan.error };
    const steps = plan.moves.map(({ item, count, from, to, reason }) => ({ item, count, from, to, reason }));
    return settle(registry, agent, { steps, notes: [
        ...unreadNotes(registry, steps),
        plan.more > 0 && `${plural(plan.more, 'more move')} after these: plan again once they are done.`,
        plan.skipped?.length > 0
            && `${plural(plan.skipped.length, 'chest')} not looked in, never counted or changed since: audit first.`,
        plan.unplaced.length > 0 && `Not placed: ${clipList(plan.unplaced.map(one => `${one.item}`
            + `${one.count ? ` ${one.count}` : ''}${one.from ? ` in ${one.from}` : ''} (${one.why})`), 4)}.`,
    ].filter(Boolean) }, asked);
}

// moves as the registry takes them, by name, in a group for each tag: a move of one kind becomes moves from the chests
// counted to hold it
function kindMoves(registry, moves) {
    const groups = new Map();
    const add = (tag, move) => {
        if (!groups.has(tag)) groups.set(tag, []);
        groups.get(tag).push(move);
    };
    for (const move of moves) {
        const { name, tag } = splitLabel(move.item);
        if (!tag) {
            add(null, move);
            continue;
        }
        const item = registry.parseLabel(name).item;
        if (!item) return { error: `A tag only goes with an item name, and ${name} is not one.` };
        let sources = [...chestsById(registry).values()].filter(chest => !chest.missing);
        if (move.from !== 'anywhere') {
            const { chest, error } = oneChest(registry, Array.isArray(move.from) ? move.from.join(' ') : move.from);
            if (error) return { error: `Say which chest ${item}#${tag} is to come from. ${error}` };
            sources = [chest];
        }
        const most = move.count ?? Infinity;
        let found = 0;
        for (const chest of sources) {
            const count = Math.min(most - found, kindCount(chest.stock, item, tag));
            if (count <= 0) continue;
            add(tag, { ...move, item, count, from: chest.id });
            found += count;
        }
        if (found === 0)
            return { error: `No chest I counted holds ${item}#${tag} to move. Count them, or look with chestInfo.` };
    }
    return { groups };
}

// each kind is planned on its own, so that no step has to be guessed to be of one of them
function planMoves(registry, groups, options) {
    const all = { ok: true, moves: [], unplaced: [], more: 0, skipped: [] };
    for (const [tag, moves] of groups) {
        const plan = registry.movePlan(moves, options);
        if (!plan.ok) return plan;
        all.moves.push(...plan.moves.map(move => ({ ...move, item: labelOf(move.item, tag) })));
        all.unplaced.push(...plan.unplaced);
        all.more += plan.more ?? 0;
        all.skipped = [...new Set([...all.skipped, ...plan.skipped ?? []])];
    }
    return all;
}

// a chest with what it is for, which for one with a frame is not always the item in it
const chestName = (registry, id) => `${id} (${registry.saidLabel(id).said ?? 'unknown'})`;

function stepText(registry, { item, count, from, to }) {
    if (!from) return `${item} ${count} into ${chestName(registry, to)}`;
    if (!to) return `${item} ${count} from ${chestName(registry, from)}`;
    return `${item} ${count} from ${chestName(registry, from)} to ${chestName(registry, to)}`;
}

// the numbers of "1, 3-5"
function stepNumbers(text) {
    const numbers = new Set();
    for (const part of String(text).split(/[\s,;]+/).filter(Boolean)) {
        const found = /^(\d{1,4})(?:-(\d{1,4}))?$/.exec(part);
        if (!found) return null;
        for (let n = Number(found[1]); n <= Number(found[2] ?? found[1]) && numbers.size < 5000; n++) numbers.add(n);
    }
    return numbers;
}

// ---- the keep list ----

function keepText(registry) {
    const lines = registry.keepRules().map(({ name, count, items }) =>
        `- ${name}: ${count === 'all' ? 'all' : `${count} of each`} of ${items.join(', ')}`);
    const which = registry.data.keep ? 'your own list' : 'the default list';
    const head = `Kept on me when told to store everything (${which}; the first rule that fits an item counts):`;
    return `${head}\n${capLines(lines.length > 0 ? lines : ['- nothing'], { limit: REPORT_CHARS - head.length - 1,
        more: (n) => `${plural(n, 'more rule')} not shown.` })}`;
}

// item names, patterns like cooked_*, and categories, as the registry's keep list takes them
function keepEntries(registry, text) {
    const entries = [];
    const unknown = [];
    for (const word of String(text).replace(/[{}"'[\]]/g, '').split(/[,;]/).map(one => one.trim()).filter(Boolean)) {
        const { item, category } = registry.parseLabel(word);
        if (item) entries.push(item);
        else if (category) entries.push(`category:${category}`);
        else if (/^[a-z0-9_]*\*[a-z0-9_*]*$/.test(word) && /[a-z]/.test(word)) entries.push(word);
        else unknown.push(word);
    }
    return { entries, unknown };
}

// changes one rule of the list, so that the rest is not retyped: { rules } (null for the default list) or { error }
function changedKeep(registry, rule, count, items) {
    const name = rule.trim();
    if (/^(reset|default)$/i.test(name)) return { rules: null };
    const rules = registry.keepRules();
    const at = rules.findIndex(one => one.name.toLowerCase() === name.toLowerCase());
    const amount = count.trim().toLowerCase();
    if (amount === '0' || amount === 'none') {
        if (at < 0) return { error: `There is no rule called ${name} in the keep list.` };
        rules.splice(at, 1);
        return { rules };
    }
    if (amount !== 'all' && !/^\d{1,6}$/.test(amount))
        return { error: 'The count must be a number, "all", or 0 to remove the rule.' };
    const { entries, unknown } = keepEntries(registry, items);
    if (unknown.length > 0) return { error: `I don't know an item or category called ${clipList(unknown)}.` };
    if (at < 0 && entries.length === 0) return { error: `A new rule needs its items, like "torch" or "cooked_*".` };
    const changed = { name: at < 0 ? name : rules[at].name, count: amount === 'all' ? 'all' : Number(amount),
        items: entries.length > 0 ? entries : rules[at].items };
    // a new rule goes first, or an older one that fits the same item would still decide
    if (at < 0) rules.unshift(changed);
    else rules[at] = changed;
    return { rules };
}

// ---- the commands ----

/** The commands, working on the game through `world`: a test gives its own in place of world.js. */
export function createStorageCommands(world = world_layer) {
    const books = new WeakMap();
    const bookOf = (agent) => {
        if (!books.has(agent)) books.set(agent, { next: 1, plans: new Map(), lost: [], bot: null });
        const book = books.get(agent);
        if (agent.bot && book.bot !== agent.bot) {
            book.bot = agent.bot;
            agent.bot.on?.('death', () => lose(book));
        }
        return book;
    };

    // what a plan took from a chest and has not delivered, item by item
    const carried = (plan) => [...plan.holding].flatMap(([n, stacks]) => {
        const { item, from, to } = plan.open.get(n);
        return [`${item} ${total(stacks)} (from ${from}, for ${to})`];
    });

    // what a death took off the bot is not owed any more, and is said once
    function lose(book) {
        for (const [id, plan] of book.plans) {
            if (plan.holding.size === 0) continue;
            book.lost.push(`I died while carrying ${clipList(carried(plan))} for plan ${id}: `
                + 'it lies where I fell unless items are kept on death, and the plan will not deliver it.');
            for (const n of plan.holding.keys()) if (plan.open.get(n).count === 0) plan.open.delete(n);
            plan.holding.clear();
            if (plan.open.size === 0) book.plans.delete(id);
        }
    }

    function keep(registry, agent, { steps }) {
        const book = bookOf(agent);
        const id = `p${book.next++}`;
        const numbered = steps.map((step, i) => ({ ...step, n: i + 1 }));
        book.plans.set(id, { id, steps: numbered, open: new Map(numbered.map(step => [step.n, step])),
            holding: new Map(), state: snapshot(registry, numbered) });
        // a plan with something of its own still on the bot is not dropped for a newer one
        for (const [old, plan] of book.plans) {
            if (book.plans.size <= MOST_PLANS) break;
            if (old !== id && plan.holding.size === 0) book.plans.delete(old);
        }
        return book.plans.get(id);
    }

    function planned(registry, agent, draft) {
        if (draft.error) return draft.error;
        if (draft.steps.length === 0) return ['Nothing to move.', ...draft.notes].join('\n');
        const plan = keep(registry, agent, draft);
        const head = `Plan ${plan.id}, ${plural(plan.steps.length, 'step')}:`;
        // a run counts what it opens, so the doubts are only worth saying of a plan that is shown
        const foot = [...draft.warnings ?? [], ...draft.notes,
            `Nothing has moved. runStoragePlan ${plan.id} carries it out.`].join('\n');
        const lines = plan.steps.map(step => `${step.n}. ${stepText(registry, step)}`
            + (step.reason && step.reason !== 'asked for' ? `: ${step.reason}` : ''));
        return `${head}\n${capLines(lines, { limit: REPORT_CHARS - head.length - 1, foot,
            more: (n) => `${plural(n, 'more step')} not listed; running the plan does them too.` })}`;
    }

    // runs inside an action: the plan's open steps, or those named
    async function run(registry, agent, id, numbers, notes = []) {
        const book = bookOf(agent);
        const plan = book.plans.get(id);
        if (!plan) return [`There is no plan ${id}. Make one first with a plan command.`, ...book.lost.splice(0)].join('\n');
        const asked = numbers ? [...numbers] : [...plan.open.keys()];
        let steps = asked.filter(n => plan.open.has(n)).sort((a, b) => a - b).map(n => plan.open.get(n));
        if (steps.length === 0) return `Plan ${id} has no such step left to run. Its steps left: ${[...plan.open.keys()]
            .join(', ')}.`;
        const changed = changedSince(registry, steps.filter(step => step.count > 0), plan.state);
        if (changed.length > 0) {
            if (plan.holding.size === 0) {
                book.plans.delete(id);
                return `Plan ${id} is out of date: ${ids(changed)} changed since it was made. Nothing was moved; `
                    + 'plan again.';
            }
            // what is on the bot already still goes where it was meant to, and nothing more is taken
            steps = [...plan.holding.keys()].map(n => ({ ...plan.open.get(n), count: 0 }));
            for (const n of [...plan.open.keys()]) if (!plan.holding.has(n)) plan.open.delete(n);
            notes = [...notes, `The plan is out of date (${ids(changed)} changed), so I only deliver what I carried: `
                + 'plan again for the rest.'];
        }

        const before = new Map(steps.map(step => [step.n, total(plan.holding.get(step.n))]));
        const { results, stopped, broken, touched, said, unrecorded } =
            await carryOut({ bot: agent.bot, registry, world }, steps, plan.holding);

        const done = [];
        const problems = [];
        const moved = {};
        for (const step of steps) {
            const result = results.get(step.n);
            if (!result) continue;
            const holds = total(plan.holding.get(step.n));
            const arrived = step.to ? result.put : result.got;
            const expected = step.count + before.get(step.n);
            if (arrived > 0) moved[step.item] = (moved[step.item] ?? 0) + arrived;
            // a step whose rest was given up is not done when the load it kept arrives
            const given_up = step.given_up ?? 0;
            if (arrived === expected && holds === 0 && !given_up) done.push(step.n);
            else if (arrived === expected && holds === 0) {
                problems.push(`${step.n}. ${stepText(registry, { ...step, count: expected })}: ${arrived} delivered; `
                    + `${given_up} more were not taken, as an earlier report of this plan says why.`);
            } else if (result.why) {
                problems.push(`${step.n}. ${stepText(registry, { ...step, count: expected })}: `
                    + `${arrived > 0 ? `only ${arrived}, ` : ''}${result.why}`
                    + `${result.back > 0 ? `; I put ${result.back} back into ${step.from}` : ''}`
                    + `${holds > 0 ? `; ${holds} still carried` : ''}.`);
            }
            // a run that was stopped leaves what it had not begun, and what was not taken, to be run again; what is
            // still carried is owed whatever the reason
            const rest = step.count - (step.from ? result.got : result.put);
            const again = (stopped || broken) && !result.why && rest > 0;
            if (again || holds > 0) {
                plan.open.set(step.n, { ...step, count: again ? rest : 0,
                    given_up: given_up + (again || !step.from ? 0 : Math.max(0, rest)) });
            } else {
                plan.open.delete(step.n);
            }
        }
        // what this run changed is no news to the steps still to come
        const now = snapshot(registry, plan.steps);
        for (const chest of touched) if (now.has(chest)) plan.state.set(chest, now.get(chest));
        const left = steps.filter(step => plan.open.has(step.n)).map(step => step.n);
        if (plan.open.size === 0) book.plans.delete(id);

        const short = `${done.length} of ${plural(steps.length, 'step')} done.`;
        const head = stopped ? `Plan ${id}: I was stopped with ${done.length} of ${plural(steps.length, 'step')} done.`
            : broken ? `Plan ${id}: I stopped because ${broken}, with ${short}`
                : `Plan ${id}: ${short}`;
        const carrying = carried(plan);
        const others = [...book.plans.values()].filter(other => other !== plan && other.holding.size > 0);
        const foot = [
            done.length > 0 && `Done: ${done.length > 30 ? `${done.slice(0, 30).join(', ')}, and more` : done.join(', ')}.`,
            Object.keys(moved).length > 0 && `Moved: ${clipList(listed(moved).split(', '), 10)}.`,
            carrying.length > 0 && `Still carrying: ${clipList(carrying)}.`,
            left.length > 0 && `Not finished: ${clipList(left.map(String), 20)}; runStoragePlan ${id} finishes them.`,
            ...others.map(other => `For plan ${other.id} I still carry: ${clipList(carried(other))}.`),
            ...said,
            ...book.lost.splice(0),
            unrecorded && `What I moved is not recorded: ${unrecorded}`,
            ...notes,
        ].filter(Boolean).join('\n');
        const body = capLines(problems, { limit: REPORT_CHARS - head.length - 1, foot,
            more: (n) => `${plural(n, 'more step')} fell short.` });
        return [head, body].filter(Boolean).join('\n');
    }

    // a plan made and run at once
    async function atOnce(registry, agent, label, draftOf) {
        return await asAction(agent, label, async () => {
            const draft = draftOf();
            if (draft.error) return draft.error;
            if (draft.steps.length === 0) return ['Nothing to move.', ...draft.notes].join('\n');
            return await run(registry, agent, keep(registry, agent, draft).id, null, draft.notes);
        });
    }

    // one chest, one way: what was asked and what came of it
    async function transfer(registry, agent, label, chest_text, items, into) {
        const { chest, error } = chestHere(registry, agent, chest_text);
        if (error) return error;
        return await asAction(agent, label, async () => {
            const result = await (into ? world.depositInto : world.withdrawFrom)(agent.bot, chest.positions, items);
            const recorded = noteChest(registry, chest.id, result);
            if (!result.ok) return result.error;
            const short = Object.entries(items).filter(([item, count]) => (result.moved[item] ?? 0) < count)
                .map(([item, count]) => [item, count - (result.moved[item] ?? 0)]);
            const way = into ? `into ${chest.id}` : `out of ${chest.id}`;
            const unsure = Object.entries(result.unsure ?? {});
            // one reason for all that has none of its own
            const plainly = short.filter(([item]) => !result.why?.[item]);
            const why = short.filter(([item]) => result.why?.[item]).map(([item]) => {
                const reason = String(result.why[item]).replace(/\.$/, '');
                return reason.startsWith(splitLabel(item).name) ? reason : `${item}: ${reason}`;
            });
            return [
                Object.keys(result.moved).length > 0 ? `Moved ${listed(result.moved)} ${way}.` : `Nothing went ${way}.`,
                short.length > 0 && `Not moved: ${short.map(([item, count]) => `${item} ${count}`).join(', ')}`
                    // after a stop of that kind, why is not known
                    + `${plainly.length > 0 && !result.broken ? ` (${into ? 'I do not hold it, or there is no room'
                        : 'it is not there, or I have no room'})` : ''}.`,
                why.length > 0 && `${why.join('. ')}.`,
                unsure.length > 0 && `I can't tell where ${listed(result.unsure)} went: look in ${chest.id} and at `
                    + 'what I carry.',
                result.broken && `I stopped because ${result.broken}.`,
                ...Object.values(result.said ?? {}),
                !recorded.ok && recorded.error,
            ].filter(Boolean).join(' ');
        });
    }

    const chestParam = { type: 'string', description: 'its id like c12, its coordinates "x y z", or its label if only one chest has it' };
    const countsParam = { type: 'ItemCounts', kinds: true, description: 'the items and how many of each, like {"bread": 5}; name#tag for one kind of an item' };
    const sectionParam = { type: 'string', description: 'a section name as storageOverview gives it, or part of one, like "north wall"; leave out for all', optional: true, default: '' };
    const wantsParam = { type: 'string', description: 'item or category names with optional counts, like "iron_ingot 32, bread"; name#tag for one kind of an item' };
    const storeParam = { type: 'string', description: 'item or category names, like "wood, cobblestone 64", name#tag for one kind of an item; leave out for everything but tools, weapons, armor, some food and seeds', optional: true, default: '' };

    return [
        {
            name: '!scanStorage',
            description: 'Find the chests and barrels in the chest room and read their signs and item frames, without opening them; walks through a large room to see it all. Do this first, and again when the room has changed.',
            params: { 'area': { type: 'string', description: 'a zone name or a radius in blocks; leave out for the storage zones, or 16 blocks if there are none', optional: true, default: '' } },
            perform: safely('scan the storage', (registry, agent, area) => scan(registry, agent, world, area))
        },
        {
            name: '!storageOverview',
            description: 'Show the whole chest room in a few lines: its sections, what each is for, how full, and what is odd. Start here for any question about storage.',
            perform: safely('read the storage', (registry, agent) => registry.overview({ zones: zonesOf(agent) }))
        },
        {
            name: '!storageSection',
            description: 'List the chests of one section with their labels and contents. Use it after storageOverview to look closer.',
            params: {
                'name': { type: 'string', description: 'a section name or part of one, like "north wall"' },
                'after': { type: 'string', description: 'the chest id to go on after, when the list was cut', optional: true, default: '' }
            },
            perform: safely('read that section', (registry, agent, name, after) =>
                registry.sectionReport(name, { zones: zonesOf(agent), after: after || undefined }))
        },
        {
            name: '!whereIs',
            description: 'Say how much of an item or category is stored, in which chests, and which chests are meant for it. Use it before fetching or answering where something is.',
            params: { 'item': { type: 'string', description: 'an item or category, like iron_ingot or wood' } },
            perform: safely('look that up', (registry, agent, item) => registry.whereIs(item, { zones: zonesOf(agent) }))
        },
        {
            name: '!chestInfo',
            description: 'Show one registered chest: where it is, its label and what it held when last counted.',
            params: { 'chest': chestParam },
            perform: safely('read that chest', (registry, agent, chest) => registry.chestReport(refOf(chest)))
        },
        {
            name: '!stockReport',
            description: 'Total what is in all the chests, with what is short of its target, in the wrong chest or full. Use it when asked what we have or need.',
            params: {
                'filter': { type: 'string', description: 'only items of this name or category', optional: true, default: '' },
                'by_category': { type: 'boolean', description: 'total by category instead of item', optional: true, default: false }
            },
            perform: safely('make the report', (registry, agent, filter, by_category) =>
                registry.report({ filter: filter || undefined, byCategory: by_category }))
        },
        {
            name: '!suggestLabels',
            description: 'Say what each counted, unlabelled chest seems to be for, or that it is mixed. Use it to propose labels, and ask before labelling a mixed one.',
            params: { 'section': sectionParam },
            perform: safely('suggest labels', (registry, agent, section) => {
                const result = registry.suggestLabels({ zones: zonesOf(agent), section: section || undefined });
                return result.ok ? result.text : result.error;
            })
        },
        {
            name: '!countChest',
            description: 'Walk to one registered chest, open it and record what is in it.',
            params: { 'chest': chestParam },
            perform: safely('count that chest', async (registry, agent, text) => {
                const { chest, error } = chestHere(registry, agent, text);
                if (error) return error;
                return await asAction(agent, 'countChest', async () => {
                    const { failed } = await countAll({ bot: agent.bot, registry, world },
                        [{ chest: chest.id, positions: chest.positions }]);
                    if (failed.length > 0) return `I could not count ${chest.id}: ${failed[0].why}.`;
                    return registry.chestReport(chest.id);
                });
            })
        },
        {
            name: '!auditStorage',
            description: 'Walk the room and count the chests that were never counted or changed since, or only those of one section. Use it after scanStorage and before planning.',
            params: {
                'section': sectionParam,
                'only_stale': { type: 'boolean', description: 'leave out chests never counted', optional: true, default: false },
                'max_age_minutes': { type: 'int', description: 'also recount chests counted longer ago than this, 0 for all; -1 for no limit', optional: true, default: -1 }
            },
            perform: safely('audit the storage', async (registry, agent, section, only_stale, max_age) => {
                if (registry.chests().chests?.length === 0) return 'No chest is registered. Scan the storage room first.';
                return await asAction(agent, 'auditStorage', async () => {
                    const plan = registry.auditPlan({ zones: zonesOf(agent), from: standing(agent.bot),
                        section: section || undefined, onlyStale: only_stale,
                        maxAge: max_age >= 0 ? max_age * 60_000 : undefined });
                    if (!plan.ok) return plan.error;
                    if (plan.visits.length === 0) return plan.summary;
                    const { counted, failed, stopped } =
                        await countAll({ bot: agent.bot, registry, world }, plan.visits);
                    const left = plan.visits.length - counted.length - failed.length;
                    return [
                        `Counted ${counted.length} of ${plural(plan.visits.length, 'chest')} that needed it`
                            + `${section ? ` in ${section}` : ''}${counted.length > 0 ? `: ${ids(counted)}` : ''}.`,
                        failed.length > 0 && `Not counted: ${clipList(failed.map(one => `${one.id} (${one.why})`), 4)}.`,
                        stopped && `I was stopped with ${left} left: run auditStorage again for the rest.`,
                        counted.length > 0 && 'storageSection, stockReport and suggestLabels show what is in them.',
                    ].filter(Boolean).join('\n');
                });
            })
        },
        {
            name: '!storeIn',
            description: 'Put items you carry into one registered chest. Use it when a particular chest was asked for; otherwise storeItems.',
            params: { 'chest': chestParam, 'items': countsParam },
            perform: safely('store that', (registry, agent, chest, items) =>
                transfer(registry, agent, 'storeIn', chest, items, true))
        },
        {
            name: '!takeFrom',
            description: 'Take items out of one registered chest. Use it when a particular chest was asked for; otherwise fetchItems.',
            params: { 'chest': chestParam, 'items': countsParam },
            perform: safely('take that', (registry, agent, chest, items) =>
                transfer(registry, agent, 'takeFrom', chest, items, false))
        },
        {
            name: '!labelChest',
            description: 'Record what a chest is for: an item, a category, a theme or misc. Use it when your employer has said, never on your own guess.',
            params: {
                'chest': chestParam,
                'label': { type: 'string', description: 'like wheat, wood or misc; leave out to take the label off', optional: true, default: '' }
            },
            perform: safely('label that chest', (registry, agent, text, label) => {
                const { chest, error } = oneChest(registry, text);
                if (error) return error;
                const done = registry.labelChest(chest.id, label);
                if (!done.ok) return `${done.error} Nothing was changed.`;
                return done.label ? `${done.id} is now for ${done.label}.` : `Took my label off ${done.id}.`;
            })
        },
        {
            name: '!forgetChest',
            description: 'Drop a chest from the registry that a scan no longer finds. Use it once your employer agrees that it is gone.',
            params: { 'chest': chestParam },
            perform: safely('forget that chest', (registry, agent, text) => {
                const { chest, error } = oneChest(registry, text);
                if (error) return error;
                if (!chest.missing)
                    return `${chest.id} was there at the last scan. Only a chest that a scan no longer finds is dropped.`;
                const done = registry.removeChests([chest.id]);
                return done.ok ? `Dropped ${chest.id} from the storage registry.` : done.error;
            })
        },
        {
            name: '!setStockTarget',
            description: 'Set how many of an item or category should be kept in stock, so stockReport says when it is short.',
            params: {
                'name': { type: 'string', description: 'an item or category' },
                'count': { type: 'int', description: 'how many, 0 to remove the target', domain: [0, 1_000_000, '[]'] }
            },
            perform: safely('set that target', (registry, agent, name, count) => {
                const done = registry.setTarget(name, count);
                if (!done.ok) return `${done.error} Nothing was changed.`;
                return count === 0 ? `Removed the target for ${done.name}.` : `The target for ${done.name} is now ${count}.`;
            })
        },
        {
            name: '!keepList',
            description: 'Show what you keep on yourself when told to store everything. Use it when asked what you keep, or before changing it.',
            perform: safely('read the keep list', (registry) => keepText(registry))
        },
        {
            name: '!setKeepList',
            description: 'Change one rule of what you keep on yourself when storing everything, or reset the list. Use it only when your employer says what to keep or to store.',
            params: {
                'rule': { type: 'string', description: 'the name of a rule from keepList, a new name, or "reset" for the default list' },
                'count': { type: 'string', description: 'how many of each item to keep, "all", or 0 to remove the rule', optional: true, default: 'all' },
                'items': { type: 'string', description: 'item names, categories or patterns, like "torch, cooked_*"; leave out to keep the rule\'s items', optional: true, default: '' }
            },
            perform: safely('change the keep list', (registry, agent, rule, count, items) => {
                const { rules, error } = changedKeep(registry, rule, count, items);
                if (error) return `${error} Nothing was changed.`;
                const done = registry.setKeep(rules);
                if (!done.ok) return `${done.error} Nothing was changed.`;
                // a store plan made with the old list would put away what is now to be kept
                const book = bookOf(agent);
                for (const [id, plan] of book.plans)
                    if (plan.steps.some(step => !step.from)) book.plans.delete(id);
                return keepText(registry);
            })
        },
        {
            name: '!planStore',
            description: 'Plan where what you carry would go, without moving anything. Use it to show before storing.',
            params: { 'items': storeParam },
            perform: safely('plan that', (registry, agent, items) =>
                planned(registry, agent, storeDraft(registry, agent, items)))
        },
        {
            name: '!planFetch',
            description: 'Plan which chests to take items from, without moving anything.',
            params: { 'items': wantsParam },
            perform: safely('plan that', (registry, agent, items) =>
                planned(registry, agent, fetchDraft(registry, agent, items)))
        },
        {
            name: '!planTidy',
            description: 'Plan how to move what is in the wrong chest to where it belongs and join part stacks, without moving anything. Count the chests first.',
            params: { 'section': sectionParam },
            perform: safely('plan that', (registry, agent, section) => planned(registry, agent,
                moveDraft(registry, agent,
                registry.tidyPlan({ zones: zonesOf(agent), from: standing(agent.bot), section: section || undefined }))))
        },
        {
            name: '!planMove',
            description: 'Plan the moves you or your employer chose, from chests or sections to others, without moving anything. Use it to reorganise.',
            params: { 'moves': { type: 'string', description: 'moves split by ";", each "item count from X to Y", like "wheat from c3 to c7; 32 cobblestone from anywhere to north wall"; X and Y are a chest or a section' } },
            perform: safely('plan that', (registry, agent, text) => {
                const asked = parseMoves(text);
                if (asked.error) return asked.error;
                const { groups, error } = kindMoves(registry, asked.moves);
                if (error) return error;
                return planned(registry, agent, moveDraft(registry, agent,
                    planMoves(registry, groups, { zones: zonesOf(agent), from: standing(agent.bot) }), true));
            })
        },
        {
            name: '!runStoragePlan',
            description: 'Carry out a plan made by a plan command: walk to the chests and move the items. Show a big plan to your employer first.',
            params: {
                'id': { type: 'string', description: 'the plan id, like p1' },
                'steps': { type: 'string', description: 'only these steps, like "1,3-5"; leave out for all', optional: true, default: '' }
            },
            perform: safely('run that plan', async (registry, agent, id, steps) => {
                const wanted = id.trim().toLowerCase();
                const numbers = steps.trim() ? stepNumbers(steps) : null;
                if (steps.trim() && !numbers) return `I can't read the steps "${steps}". Write them like "1,3-5".`;
                const book = bookOf(agent);
                if (!book.plans.has(wanted)) {
                    return [`There is no plan ${id}. Make one first with a plan command.`, ...book.lost.splice(0)]
                        .join('\n');
                }
                return await asAction(agent, 'runStoragePlan', () => run(registry, agent, wanted, numbers));
            })
        },
        {
            name: '!storeItems',
            description: 'Put away what you carry into the chests labelled for it, in one go. Use it when told to store things.',
            params: { 'items': storeParam },
            perform: safely('store that', (registry, agent, items) =>
                atOnce(registry, agent, 'storeItems', () => storeDraft(registry, agent, items)))
        },
        {
            name: '!fetchItems',
            description: 'Take items out of whichever chests hold them, in one go. Use it when told to get something from storage.',
            params: { 'items': wantsParam },
            perform: safely('fetch that', (registry, agent, items) =>
                atOnce(registry, agent, 'fetchItems', () => fetchDraft(registry, agent, items)))
        },
    ];
}

export const storageCommands = createStorageCommands();
