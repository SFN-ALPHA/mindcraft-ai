// Puts a plan's steps in the order they can be done. Steps that do the same work are joined, as long as neither
// needs the other, and then fetching comes before gathering, and gathering before smelting and crafting.

const RANKS = { need_station: 0, need_tool: 0, take: 1, gather: 2, smelt: 3, craft: 4 };

const keyOf = (step) => step.kind === 'take' ? `take ${step.chest}`
    : step.kind === 'gather' ? `gather ${step.item} ${step.tool}`
        : step.kind === 'smelt' ? `smelt ${step.input} ${step.item}`
            : step.kind === 'craft' ? `craft ${step.item} ${Object.keys(step.ingredients).join(' ')}`
                : `${step.kind} ${step.station ?? step.tool}`;

const sum = (into, more) => {
    const found = into.find(one => one.name === more.name);
    if (found) found.count += more.count;
    else into.push({ ...more });
};

function join(into, step) {
    for (const dep of step.deps) into.deps.add(dep);
    for (const name of step.blocked) into.blocked.add(name);
    if (step.kind === 'take') step.items.forEach(item => sum(into.items, item));
    if (step.kind === 'gather') into.count += step.count;
    if (step.kind === 'smelt') {
        into.count += step.count;
        step.fuel.forEach(fuel => sum(into.fuel, fuel));
    }
    if (step.kind === 'craft') {
        into.count += step.count;
        into.times += step.times;
        for (const [name, n] of Object.entries(step.ingredients))
            into.ingredients[name] = (into.ingredients[name] ?? 0) + n;
    }
}

/** The steps, each { id, deps: Set, blocked: Set, kind, ... }, joined and in order, as plain data. */
export function orderSteps(steps) {
    const nodes = new Map();
    const moved = new Map();
    const at = (id) => moved.has(id) ? at(moved.get(id)) : id;
    // whether `from` needs `to`, through any number of steps
    const needs = (from, to, seen = new Set()) => [...nodes.get(from).deps].map(at).some(dep => {
        if (dep === to) return true;
        if (seen.has(dep)) return false;
        seen.add(dep);
        return needs(dep, to, seen);
    });

    const byKey = new Map();
    for (const step of steps) {
        nodes.set(step.id, step);
        const key = keyOf(step);
        const twins = byKey.get(key) ?? [];
        const into = twins.find(id => !needs(step.id, id) && !needs(id, step.id));
        if (into === undefined) {
            byKey.set(key, [...twins, step.id]);
            continue;
        }
        join(nodes.get(into), step);
        moved.set(step.id, into);
        nodes.delete(step.id);
    }

    const waiting = [...nodes.values()];
    const done = new Map();
    const ordered = [];
    const group = (step) => step.kind === 'take' ? String(step.chest).padStart(12, '0')
        : step.kind === 'gather' ? step.source?.where ?? '~' : '';
    while (waiting.length > 0) {
        const ready = waiting.filter(step => [...step.deps].every(dep => done.has(at(dep)) || at(dep) === step.id));
        const [next] = (ready.length > 0 ? ready : waiting).sort((a, b) => RANKS[a.kind] - RANKS[b.kind]
            || group(a).localeCompare(group(b)) || a.id - b.id);
        waiting.splice(waiting.indexOf(next), 1);
        done.set(next.id, ordered.length + 1);
        ordered.push(next);
    }

    // `after` is the numbers of the steps that must be done first
    return ordered.map(({ id, deps, blocked, ...step }) => ({
        n: done.get(id),
        ...step,
        ...(step.for && { for: [...step.for] }),
        after: [...new Set([...deps].map(dep => done.get(at(dep))))].sort((a, b) => a - b),
        ...(blocked.size > 0 && { blocked: [...blocked] }),
    }));
}
