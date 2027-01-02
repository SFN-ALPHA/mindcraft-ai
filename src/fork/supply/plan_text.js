// The plan as the model and the owner read it: short numbered lines, then what is missing or taken for granted.

export const TEXT_CHARS = 1500;

const list = (entries) => entries.map(([name, n]) => `${n} ${name}`).join(' + ');
const wantsOf = (plan) => plan.wants.map(want => `${want.count} ${want.name}`).join(', ');

// how a count is carried, which matters once it is more than one slot
function inStacks(count, size) {
    if (size <= 1 || count <= size) return '';
    const full = Math.floor(count / size);
    const rest = count % size;
    return ` (${full} stack${full === 1 ? '' : 's'}${rest ? ` + ${rest}` : ''})`;
}

function line(step, { stackSize, short }) {
    const waits = step.blocked ? ` [waits: ${step.blocked.join(', ')}]` : '';
    switch (step.kind) {
    case 'take':
        return `take ${step.items.map(item => `${item.count} ${item.name}`).join(', ')} from `
            + `${step.chest ?? 'storage'}${waits}`;
    case 'gather': {
        const from = step.source ? `from ${step.source.where} (${step.source.kind})`
            : 'no source known: nearest natural supply, or ask';
        const what = step.blocks?.length && !step.blocks.includes(step.item) && !short
            ? ` (dig ${step.blocks[0]})` : !step.blocks?.length && step.mobs?.length && !short
                ? ` (from ${step.mobs[0]})` : '';
        const using = step.tool ? ` with ${step.tool}` : '';
        return `gather ${step.count} ${step.item}${inStacks(step.count, stackSize(step.item))}${what}${using}; `
            + `${from}${waits}`;
    }
    case 'smelt':
        return `smelt ${step.count} ${step.input} -> ${step.item}`
            + `${step.fuel.length ? `, fuel ${step.fuel.map(f => `${f.count} ${f.name}`).join(' + ')}` : ''}${waits}`;
    case 'craft':
        return `craft ${step.count} ${step.item}`
            + `${short ? '' : ` from ${list(Object.entries(step.ingredients))}`}${waits}`;
    case 'need_station':
        return `set down the ${step.station}${waits}`;
    default:
        return `hold the ${step.tool} (for ${step.for.join(', ')})${waits}`;
    }
}

function choiceLine(choice, short) {
    const others = short || choice.others.length === 0 ? ''
        : ` (also possible: ${choice.others.slice(0, 4).join(', ')}${choice.others.length > 4 ? ', ...' : ''})`;
    return `${choice.chose} for ${choice.for.join(', ')}: ${choice.why}${others}`;
}

/** One step in the plan's words, for a report of what a job did or has left. */
export const stepText = (step) => line(step, { stackSize: () => 64, short: true });

// what is left out when the text is too long: how small a step is
const size = (step) => step.kind === 'take' ? step.items.reduce((n, item) => n + item.count, 0) : step.count ?? 1;

function write(plan, { stackSize }, level, dropped) {
    const short = level > 0;
    const shown = plan.steps.filter(step => !step.skip);
    const gathered = plan.raw.map(one => `${one.count} ${one.item}`).join(', ');
    const taken = plan.from_storage.map(one => `${one.count} ${one.name}`).join(', ');
    const head = `Plan for ${wantsOf(plan)}: ${shown.length} step${shown.length === 1 ? '' : 's'}.`
        + `${taken && !short ? ` From storage: ${taken}.` : ''}`
        + `${gathered && !short ? ` To gather: ${gathered}.` : ''}`;

    const lines = [];
    let number = 0;
    let crafts = [];
    const flush = () => {
        if (crafts.length > 0)
            lines.push(`${++number}. craft${crafts.length > 1 ? ' in this order:' : ''} ${crafts.join(', ')}`);
        crafts = [];
    };
    for (const step of shown) {
        if (dropped.has(step)) continue;
        if (level > 1 && step.kind === 'craft' && !step.blocked) {
            crafts.push(`${step.count} ${step.item}`);
            continue;
        }
        flush();
        lines.push(`${++number}. ${line(step, { stackSize, short })}`);
    }
    flush();
    if (shown.length === 0 && plan.missing.length === 0) lines.push('Nothing to do: it is all carried already.');
    if (dropped.size > 0)
        lines.push(`${dropped.size} smaller steps not shown; plan again after the first stages to see them.`);

    const carried = plan.steps.filter(step => step.skip).map(step => step.nearby
        ? `${step.station} nearby` : step.station ?? step.tool);
    const tail = [
        plan.met.length > 0 && `Already carried: ${plan.met.map(want => `${want.count} ${want.name}`).join(', ')}.`,
        carried.length > 0 && `Already have: ${carried.join(', ')}.`,
        plan.missing.length > 0 && `Missing: ${plan.missing.map(one =>
            `${one.count} ${one.name} (${one.reason})`).join('; ')}.`,
        plan.choices.length > 0 && level < 3
            && `Chose: ${plan.choices.map(choice => choiceLine(choice, short)).join('; ')}.`,
        ...plan.assumptions,
    ];
    return [head, ...lines, ...tail].filter(Boolean).join('\n');
}

/** The text of a plan, no longer than `limit`: details go first, then the smallest steps. */
export function planText(plan, { stackSize, limit = TEXT_CHARS }) {
    const dropped = new Set();
    let level = 0;
    let text = write(plan, { stackSize }, level, dropped);
    while (text.length > limit && level < 3) text = write(plan, { stackSize }, ++level, dropped);
    const smallest = plan.steps.filter(step => !step.skip).sort((a, b) => size(a) - size(b) || b.n - a.n);
    for (const step of smallest) {
        if (text.length <= limit) break;
        dropped.add(step);
        text = write(plan, { stackSize }, level, dropped);
    }
    return text.length <= limit ? text : `${text.slice(0, Math.max(0, limit - 3))}...`;
}
