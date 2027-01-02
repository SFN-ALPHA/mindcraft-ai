// Carries a materials plan out, one step at a time. The plan is made anew after each step from what is then carried,
// so an old chest count or a step that only half worked corrects itself. What does the steps is handed in, so the
// loop needs no game. It does what the plan says and nothing else, and what came of a step is judged by the
// inventory.

import { progress } from './materials.js';
import { stepText, TEXT_CHARS } from './plan_text.js';

export const MAX_STEPS = 100;
const MOST_LEFT = 4;

// the steps that are done by doing something. A station or a tool is seen to by the step that needs it
const DOING = new Set(['take', 'gather', 'smelt', 'craft']);

const stationFor = (step) => step.kind === 'smelt' ? 'furnace'
    : step.kind === 'craft' && step.table ? 'crafting_table' : null;

// without the counts, which change when a record is put right
const signature = (step) => JSON.stringify([step.kind, step.chest, step.item ?? step.items.map(item => item.name)]);

const asked = (step) => step.kind === 'take' ? step.items : [{ name: step.item, count: step.count }];

const outcome = (step, before, after) => asked(step).map(({ name, count }) =>
    ({ name, count, got: Math.max(0, (after[name] ?? 0) - (before[name] ?? 0)) }));

const of = (got, count) => got >= count ? `${got}` : `${got} of ${count}`;

function report(step, results, note) {
    const items = results.map(one => `${of(one.got, one.count)} ${one.name}`).join(', ');
    const [first] = results;
    const did = step.kind === 'take' ? `Took ${items} from chest ${step.chest}`
        : step.kind === 'smelt' ? `Smelted ${of(first.got, step.count)} ${step.input} into ${first.got} ${step.item}`
            : step.kind === 'craft' ? `Crafted ${items}` : `Gathered ${items}`;
    const short = results.some(one => one.got < one.count);
    return `${did}${short && note ? `: ${String(note).replace(/\.$/, '')}` : ''}.`;
}

const at = (spot) => `${spot.x} ${spot.y} ${spot.z}`;

const some = (steps) => {
    const more = steps.length - MOST_LEFT;
    return `${steps.slice(0, MOST_LEFT).map(step => stepText(step)).join('; ')}${more > 0 ? `; and ${more} more` : ''}`;
};

// the oldest steps go first: the account of where things stand is what has to be read
function fit(lines, closing, limit) {
    let dropped = 0;
    const write = () => [dropped > 0 && `${dropped} earlier step line${dropped === 1 ? '' : 's'} not shown.`,
        ...lines.slice(dropped), ...closing].filter(Boolean).join('\n');
    let text = write();
    while (dropped < lines.length && text.length > limit) {
        dropped++;
        text = write();
    }
    return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 3))}...`;
}

/**
 * Does a plan's steps until every want is carried, a step fails, nothing moves, or the job is interrupted.
 * @param plan as materialsPlan answers it, ok
 * @param replan (inventory) => the plan made anew for the same wants
 * @param inventory () => { item: count }, what is carried now
 * @param actions take(step), craft(step), smelt(step), gather(step), placeStation(name) and takeUp(name, at), each
 *   answering { ok, note, stop }; placeStation also says where in `at`. stop ends the job whatever was moved. A take
 *   that moved nothing is gone on from only when ok, which says that the record of the chest is now right
 * @param standing (name) => whether such a station stands near enough to be used
 * @param gather whether steps that dig and chop in the world may be carried out
 * @returns the report, at most `limit` characters
 */
export async function runPlan({ plan, replan, inventory, actions, standing, gather = false,
    interrupted = () => false, notes = [], maxSteps = MAX_STEPS, limit = TEXT_CHARS }) {
    const lines = [];
    const placed = [];
    const fruitless = new Set();
    const wanted = new Map(plan.wants.map(want => [want.name, want.count]));
    // a wanted station that is set down for the work still counts as carried, and is taken up at the end
    const reckoned = () => {
        const counts = { ...inventory() };
        for (const station of placed) if (station.lent) counts[station.name] = (counts[station.name] ?? 0) + 1;
        return counts;
    };
    const perform = async (action) => {
        try {
            return await action() ?? {};
        } catch (err) {
            console.warn('A step of the materials job failed:', err);
            return { stop: true, note: err.message };
        }
    };

    let current = plan;
    let reason = null;
    let toGather = false;
    const remake = () => {
        const next = replan(reckoned());
        if (next.ok) current = next;
        else reason ??= next.error;
        return next.ok;
    };

    for (let count = 0; !progress(current, reckoned()).done; count++) {
        if (interrupted()) break;
        const step = current.steps.find(one => DOING.has(one.kind) && !one.skip && !one.blocked);
        if (!step) break;
        if (count >= maxSteps) {
            reason = `that was ${maxSteps} steps, the most in one job. Ask again to go on.`;
            break;
        }
        if (fruitless.has(signature(step))) {
            reason = `no progress: "${stepText(step)}" got nothing and is still what the plan says.`;
            break;
        }
        if (step.kind === 'gather' && !gather) {
            toGather = true;
            break;
        }

        const station = stationFor(step);
        const held = station ? inventory()[station] ?? 0 : 0;
        if (held > 0 && !standing(station)) {
            const result = await perform(() => actions.placeStation(station));
            if (!result.ok) {
                lines.push(`Could not set down the ${station}: ${String(result.note).replace(/\.$/, '')}.`);
                reason = `the ${station} is needed for "${stepText(step)}".`;
                break;
            }
            placed.push({ name: station, at: result.at, lent: (wanted.get(station) ?? 0) >= held });
            lines.push(`Set down the ${station} at ${at(result.at)}.`);
            if (!remake()) break;
            continue;
        }

        const before = inventory();
        const result = await perform(() => actions[step.kind](step));
        const results = outcome(step, before, inventory());
        lines.push(report(step, results, result.note));
        const moved = results.some(one => one.got > 0);
        if (result.stop || (!moved && !(step.kind === 'take' && result.ok))) {
            reason = `I could not go on after "${stepText(step)}".`;
            break;
        }
        if (!moved) fruitless.add(signature(step));
        if (interrupted() || !remake()) break;
    }

    const stopped = interrupted();
    // what is left is said from what is carried now, not from before the last step
    if (reason || stopped) remake();

    for (const station of placed.filter(one => one.lent)) {
        if (interrupted()) break;
        const held = inventory()[station.name] ?? 0;
        const result = await perform(() => actions.takeUp(station.name, station.at));
        station.taken = (inventory()[station.name] ?? 0) > held;
        lines.push(station.taken ? `Took the ${station.name} up again, as it is wanted.`
            : `Could not take the ${station.name} up again${result.note ? `: ${result.note.replace(/\.$/, '')}` : ''}.`);
    }

    const { done, wants } = progress(plan, inventory());
    const left = current.steps.filter(step => DOING.has(step.kind) && !step.skip);
    const gathering = left.filter(step => step.kind === 'gather');
    const others = left.length - gathering.length;
    const leftStanding = placed.filter(station => !station.taken);
    const closing = [
        `${done ? 'Done' : 'Not done'}. I carry ${wants.map(want =>
            `${Math.min(want.have, want.count)} of ${want.count} ${want.name}`).join(', ')}.`,
        !done && stopped && 'Stopped: I was interrupted.',
        !done && reason && `Stopped: ${reason}`,
        !done && toGather && `Left to gather, which I do only with gather true: ${some(gathering)}.`
            + `${others > 0 ? ` Then ${others} more step${others === 1 ? '' : 's'} (materialsPlan lists them).` : ''}`,
        !done && !toGather && left.length > 0 && `Still to do: ${some(left)}.`,
        !done && current.missing.length > 0 && `Missing: ${current.missing.map(one =>
            `${one.count} ${one.name} (${one.reason})`).join('; ')}.`,
        leftStanding.length > 0 && `Left standing: ${leftStanding.map(station =>
            `${station.name} at ${at(station.at)}`).join(', ')}.`,
        ...notes,
    ].filter(Boolean);
    return fit(lines, closing, limit);
}
