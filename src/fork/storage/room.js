// The shape of the chest room, worked out from where the chests are: rooms, then the walls and rows in them, each
// level its own section with a name a person would use. Also the order to walk them in. North is -z, east is +x.

const X = 0;
const Z = 2;
// chests further apart than this are in different rooms
const ROOM_GAP = 16;
const FLOOR_GAP = 4;

const number = (chest) => Number(chest.id.slice(1));
const low = (chest, axis) => Math.min(...chest.positions.map(p => p[axis]));
const high = (chest, axis) => Math.max(...chest.positions.map(p => p[axis]));
const bounds = (chests, axis) => [Math.min(...chests.map(c => low(c, axis))), Math.max(...chests.map(c => high(c, axis)))];
const level = (chest) => chest.positions[0][1];
// the way a double chest's two halves lie, which is the way its row runs
const lie = (chest) => chest.positions.length < 2 ? null : chest.positions[0][X] !== chest.positions[1][X] ? X : Z;

const apart = (a, b, axis) => Math.max(0, low(a, axis) - high(b, axis), low(b, axis) - high(a, axis));
const near = (a, b) => a.dimension === b.dimension && apart(a, b, X) <= ROOM_GAP && apart(a, b, Z) <= ROOM_GAP
    && Math.abs(level(a) - level(b)) <= FLOOR_GAP;

const inZone = (chest, { box: [a, b], dimension }) => chest.dimension === dimension?.replace(/^minecraft:/, '')
    && chest.positions.some(p => p.every((n, i) => n >= Math.min(a[i], b[i]) && n <= Math.max(a[i], b[i])));

const zoneName = (name) => String(name).replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim().slice(0, 32);

// [{ name, chests }]: by the caller's storage zones first, the rest by how near they are to each other
function roomsOf(chests, zones) {
    const zoned = new Map();
    const loose = [];
    for (const chest of chests) {
        const zone = zones.find(one => one.box && inZone(chest, one));
        if (!zone) loose.push(chest);
        else if (zoned.has(zone)) zoned.get(zone).push(chest);
        else zoned.set(zone, [chest]);
    }
    const clusters = [];
    const left = new Set(loose);
    for (const first of loose) {
        if (!left.delete(first)) continue;
        const cluster = [first];
        for (let i = 0; i < cluster.length; i++)
            for (const other of left)
                if (near(cluster[i], other)) {
                    left.delete(other);
                    cluster.push(other);
                }
        clusters.push(cluster);
    }
    const several = clusters.length + zoned.size > 1;
    return [
        ...[...zoned].map(([zone, list]) => ({ name: zoneName(zone.name ?? 'storage'), chests: list })),
        ...clusters.map((list, i) => ({ name: several ? `room ${i + 1}` : '', chests: list })),
    ];
}

// the longest straight, unbroken line of chests still to be placed, along x or along z
function longestRun(chests) {
    let best = null;
    for (const axis of [X, Z]) {
        const other = Z - axis;
        const lines = new Map();
        for (const chest of chests) {
            if (lie(chest) === other) continue;
            const line = chest.positions[0][other];
            if (!lines.has(line)) lines.set(line, []);
            lines.get(line).push(chest);
        }
        for (const [line, list] of [...lines].sort(([a], [b]) => a - b)) {
            list.sort((a, b) => low(a, axis) - low(b, axis));
            let run = [];
            const end = () => {
                if (run.length > (best?.chests.length ?? 0)) best = { axis, line, chests: run };
            };
            for (const chest of list) {
                // one block of air between neighbours is still the same row
                if (run.length > 0 && low(chest, axis) - high(run.at(-1), axis) > 2) {
                    end();
                    run = [];
                }
                run.push(chest);
            }
            end();
        }
    }
    return best;
}

function runsOf(chests) {
    const levels = new Map();
    for (const chest of chests) {
        if (!levels.has(level(chest))) levels.set(level(chest), []);
        levels.get(level(chest)).push(chest);
    }
    const runs = [];
    for (const [y, list] of [...levels].sort(([a], [b]) => a - b)) {
        let left = [...list].sort((a, b) => number(a) - number(b));
        while (left.length > 0) {
            const run = longestRun(left);
            const [first] = run.chests;
            // one single chest has no direction
            if (run.chests.length === 1 && lie(first) === null) run.axis = null;
            runs.push({ ...run, level: y });
            const taken = new Set(run.chests);
            left = left.filter(chest => !taken.has(chest));
        }
    }
    // a lone chest above or below a row belongs to that wall
    for (const run of runs.filter(one => one.axis === null)) {
        const [x, , z] = run.chests[0].positions[0];
        const under = runs.find(one => one.axis !== null && one.level !== run.level
            && one.chests.some(c => c.positions.some(p => p[X] === x && p[Z] === z)));
        if (under) Object.assign(run, { axis: under.axis, line: under.line });
    }
    return runs;
}

const span = (run, axis) => bounds(run.chests, axis);
const overlap = (a, b, axis) => {
    const [from, to] = span(a, axis);
    const [start, end] = span(b, axis);
    return from <= end && start <= to;
};

// what a wall or row is called, and its place in the order sections are listed in
function sideOf(run, runs, room) {
    const [west, east] = bounds(room.chests, X);
    const [north, south] = bounds(room.chests, Z);
    if (room.chests.length === 1) return { side: 'lone chest', rank: 5 };
    if (run.axis === null) {
        const [x, , z] = run.chests[0].positions[0];
        const dx = x - (west + east) / 2;
        const dz = z - (north + south) / 2;
        if (dx === 0 && dz === 0) return { side: 'lone chest in the middle', rank: 5 };
        const side = Math.abs(dz) >= Math.abs(dx) ? (dz < 0 ? 'north' : 'south') : (dx < 0 ? 'west' : 'east');
        return { side: `lone chest, ${side} side`, rank: 5 };
    }
    const across = Z - run.axis;
    const [lo, hi] = across === Z ? [north, south] : [west, east];
    const [first, last] = across === Z ? ['north', 'south'] : ['west', 'east'];
    const rank = (word) => ['north', 'east', 'south', 'west'].indexOf(word);
    const back = runs.find(one => one.axis === run.axis && Math.abs(one.line - run.line) === 1
        && overlap(one, run, run.axis));
    const along = run.axis === X ? 'east-west' : 'north-south';
    if (hi - lo <= 1) {
        const side = back ? `, ${run.line === lo ? first : last} side` : '';
        return { side: `${along} row${side}`, rank: 4 };
    }
    if (run.line === lo) return { side: `${first} wall`, rank: rank(first) };
    if (run.line === hi) return { side: `${last} wall`, rank: rank(last) };
    const middle = (lo + hi) / 2;
    if (back) {
        const at = (run.line + back.line) / 2;
        const where = Math.abs(at - middle) <= (hi - lo) / 4 ? 'centre' : at < middle ? first : last;
        return { side: `${where} island, ${run.line < back.line ? first : last} side`, rank: 4 };
    }
    return { side: Math.abs(run.line - middle) <= 1 ? `centre ${along} row`
        : `inner ${run.line < middle ? first : last} row`, rank: 4 };
}

function levelName(i, count) {
    if (count === 1) return null;
    if (count === 2) return ['lower row', 'upper row'][i];
    if (count === 3) return ['lower row', 'middle row', 'upper row'][i];
    return `row ${i + 1} from the bottom`;
}

function roomSections(room, index) {
    const runs = runsOf(room.chests);
    const lines = new Map();
    const lineKey = (run) => run.axis === null ? `- ${run.chests[0].positions[0][X]} ${run.chests[0].positions[0][Z]}`
        : `${run.axis} ${run.line}`;
    for (const run of runs) {
        if (!lines.has(lineKey(run))) lines.set(lineKey(run), new Set());
        lines.get(lineKey(run)).add(run.level);
    }
    const named = runs.map(run => {
        const { side, rank } = sideOf(run, runs, room);
        const levels = [...lines.get(lineKey(run))].sort((a, b) => a - b);
        const wall = [room.name, side].filter(Boolean).join(', ');
        const name = [wall, levelName(levels.indexOf(run.level), levels.length)].filter(Boolean).join(', ');
        const axis = run.axis ?? X;
        return { run, wall, name, order: [index, rank, run.line ?? 0, low(run.chests[0], axis), run.level] };
    });
    // two of one name, as on both sides of a doorway, are told apart by where they are along the wall
    const same = new Map();
    for (const one of named) {
        if (!same.has(one.name)) same.set(one.name, []);
        same.get(one.name).push(one);
    }
    for (const group of same.values()) {
        if (group.length < 2) continue;
        const axis = group[0].run.axis ?? X;
        group.sort((a, b) => low(a.run.chests[0], axis) - low(b.run.chests[0], axis)
            || a.order[2] - b.order[2] || number(a.run.chests[0]) - number(b.run.chests[0]));
        const ends = axis === X ? ['west part', 'east part'] : ['north part', 'south part'];
        group.forEach((one, i) => one.name += `, ${group.length === 2 ? ends[i] : `part ${i + 1}`}`);
    }
    return named;
}

const compare = (a, b) => a.reduce((found, n, i) => found || n - b[i], 0);

/**
 * The sections of the registered chests: [{ name, wall, room, dimension, axis: 'x'|'z'|null, level, chests: [ids] }],
 * the chests in order from west to east or north to south.
 * @param options zones: [{ name, box, dimension }], which name the rooms they hold
 */
export function sectionsOf(chests, { zones = [] } = {}) {
    const here = chests.filter(chest => !chest.missing).sort((a, b) => number(a) - number(b));
    return roomsOf(here, zones ?? []).flatMap(roomSections)
        .sort((a, b) => compare(a.order, b.order) || number(a.run.chests[0]) - number(b.run.chests[0]))
        .map(({ run, wall, name, order }) => ({
            name, wall, room: order[0], dimension: run.chests[0].dimension,
            axis: run.axis === null ? null : run.axis === X ? 'x' : 'z', level: run.level,
            chests: run.chests.map(chest => chest.id),
        }));
}

const words = (text) => String(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** The sections a name means: the one of that name, or every one whose name has those words. */
export function findSections(sections, query) {
    const asked = words(query);
    if (asked.length === 0) return [];
    const exact = sections.filter(section => words(section.name).join(' ') === asked.join(' '));
    if (exact.length > 0) return exact;
    const together = sections.filter(section => ` ${words(section.name).join(' ')} `.includes(` ${asked.join(' ')} `));
    return together.length > 0 ? together
        : sections.filter(section => asked.every(word => words(section.name).includes(word)));
}

/** As findSections, but a name that means nothing is an error that lists some that do. */
export function namedSections(sections, query) {
    const found = findSections(sections, query);
    if (found.length > 0) return found;
    const names = sections.slice(0, 8).map(section => section.name).join('; ');
    throw new Error(`There is no section called ${JSON.stringify(String(query).slice(0, 40))}. Sections: ${names}`
        + `${sections.length > 8 ? `; and ${sections.length - 8} more` : ''}.`);
}

/**
 * The order to visit chests in, so that the room is walked once: section by section, each along its run from the end
 * nearer to where the one before was left. [{ section, chests: [ids] }]
 */
export function walkOrder(chests, sections, ids, from) {
    const wanted = new Set(ids);
    const where = new Map(chests.map(chest => [chest.id, chest.positions[0]]));
    const left = sections.map(section => ({ section: section.name, chests: section.chests.filter(id => wanted.has(id)) }))
        .filter(stop => stop.chests.length > 0);
    const route = [];
    let at = from ? [from.x, from.y, from.z] : null;
    const away = (id) => at ? Math.hypot(...where.get(id).map((n, i) => n - at[i])) : 0;
    while (left.length > 0) {
        let best = null;
        for (const [i, stop] of left.entries())
            for (const back of [false, true]) {
                const distance = away(stop.chests.at(back ? -1 : 0));
                if (!best || distance < best.distance) best = { i, back, distance };
            }
        const [stop] = left.splice(best.i, 1);
        if (best.back) stop.chests.reverse();
        route.push(stop);
        at = where.get(stop.chests.at(-1));
    }
    return route;
}

/** The visits of a store or fetch plan, grouped by section in walking order: [{ section, visits }]. */
export function routeOf(chests, sections, visits, from) {
    const byId = new Map(visits.map(visit => [visit.chest, visit]));
    return walkOrder(chests, sections, byId.keys(), from)
        .map(stop => ({ section: stop.section, visits: stop.chests.map(id => byId.get(id)) }));
}
