import { existsSync, readdirSync, statSync, readFileSync } from 'fs';
import path from 'path';
import { contextFiles } from '../fork/world_files.js'; // fork: a conversation for each world

// A bot's whole history, read from its folder as the agent leaves it (see src/agent/history.js):
//
//   histories/<when>.json   one file for each time the agent's process ran: the turns that left its context, in order
//   memory.json             the turns still in its context, and its memory
//   history/<world>.json    the same, one for each world, where worlds are named (fork: see world_files.js)
//
// One after another, the files in the order they were written and then memory.json's turns, they are every turn
// the bot has had. A turn is {role, content} and, since turns are stored with it, the time it was added.
// Nothing here writes. A file is read again only when it has changed.

const cache = new Map(); // file -> {key, turns}

function turnsOf(file) {
    let stat;
    try { stat = statSync(file); } catch { return []; }
    const key = `${stat.size}:${stat.mtimeMs}`;
    const have = cache.get(file);
    if (have?.key === key) return have.turns;
    let turns = [];
    try {
        const data = JSON.parse(readFileSync(file, 'utf8'));
        turns = Array.isArray(data) ? data : Array.isArray(data?.turns) ? data.turns : [];
    } catch { /* being written, or not a history: as good as empty until it changes */ }
    cache.set(file, { key, turns });
    if (cache.size > 2000) cache.delete(cache.keys().next().value);
    return turns;
}

/** When a history file was started, from its name: 12-1-2026_6-11-50PM.json. Null when the name is not of that shape. */
function startedAt(name) {
    const m = name.match(/^(\d+)-(\d+)-(\d+)_(\d+)-(\d+)-(\d+)\s*([AP]M)?\.json$/i);
    if (!m) return null;
    let hour = Number(m[4]);
    if (m[7]) hour = (hour % 12) + (m[7].toUpperCase() === 'PM' ? 12 : 0);
    const time = new Date(Number(m[3]), Number(m[1]) - 1, Number(m[2]), hour, Number(m[5]), Number(m[6])).getTime();
    return Number.isFinite(time) ? time : null;
}

/** The parts of a bot's history in order: [{turns, started, live}], the last being what is in its context now. */
function parts(folder) {
    const out = [];
    const context = contextFiles(folder); // fork: one file of what is in context for each world
    const live = context.pop(); // fork: the one written last is in use
    const dir = path.join(folder, 'histories');
    const files = !existsSync(dir) ? [] : readdirSync(dir).filter(name => name.endsWith('.json')).map(name => {
        const file = path.join(dir, name);
        let written = 0;
        try { written = statSync(file).mtimeMs; } catch { /* gone since it was listed */ }
        return { file, name, written };
    });
    // fork: what is in context in another world takes its place among the runs' files, by when it was written
    files.push(...context.map(one => ({ ...one, name: path.basename(one.file) })));
    files.sort((a, b) => a.written - b.written || a.name.localeCompare(b.name)); // a run's file is done before the next is begun
    for (const { file, name } of files) out.push({ turns: turnsOf(file), started: startedAt(name), live: false });
    out.push({ turns: live ? turnsOf(live.file) : [], started: null, live: true });
    return out;
}

/** How many turns a bot has had. */
export function historyLength(folder) {
    return parts(folder).reduce((sum, part) => sum + part.turns.length, 0);
}

/**
 * A page of a bot's history, going back from a turn.
 *   before  the turn to end before: the newest when not given
 *   limit   how many turns, 100 if not given and 500 at most
 * Returns {turns: [{n, role, content, time, live, opens}], next, total}. n counts a bot's turns from 0, time is null
 * for a turn stored before turns had one, and live says it is still in the bot's context. opens is on the first
 * turn of a history file: when that file was started, or 0 where its name does not say. next is what to pass as
 * `before` for the page before this one, and 0 at the start.
 */
export function historyPage(folder, { before, limit } = {}) {
    const list = parts(folder);
    const total = list.reduce((sum, part) => sum + part.turns.length, 0);
    const end = Math.min(total, Number.isInteger(before) && before >= 0 ? before : total);
    const start = Math.max(0, end - Math.min(500, Math.max(1, Number.isInteger(limit) ? limit : 100)));
    const turns = [];
    let at = 0;
    for (const part of list) {
        for (let i = Math.max(0, start - at); i < part.turns.length && at + i < end; i++) {
            const turn = part.turns[i] ?? {};
            const row = {
                n: at + i,
                role: String(turn.role ?? 'system'),
                content: typeof turn.content === 'string' ? turn.content : JSON.stringify(turn.content ?? ''),
                time: Number.isFinite(turn.time) ? turn.time : null,
                live: part.live,
            };
            if (i === 0 && !part.live) row.opens = part.started ?? 0;
            turns.push(row);
        }
        at += part.turns.length;
    }
    return { turns, next: start, total };
}
