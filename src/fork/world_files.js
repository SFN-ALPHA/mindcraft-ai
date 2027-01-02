// The bot's records that hold one world's coordinates and tasks: the conversation (its summary, turns, goal and
// timers), the temporary blocks and the patrol. With a world named they are bots/<bot name>/<kind>/<world>.json.
// Without one they are the single files they were before there were worlds.

import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import agent_settings from '../agent/settings.js';
import { WORLD_NAME } from './memory/service.js';

// by kind, which is also the folder: the single file of a bot that names no world
const SINGLE = { history: 'memory.json', scaffold: 'scaffold.json', patrol: 'patrol.json' };
const warned = new Set();

/** The world the settings name, or null. */
export function currentWorld() {
    const { world } = agent_settings;
    return typeof world === 'string' && WORLD_NAME.test(world) ? world : null;
}

/** What a record written now says of its world: nothing when none is named. */
export function worldTag() {
    const world = currentWorld();
    return world ? { world } : {};
}

function warnOnce(message) {
    if (warned.has(message)) return;
    warned.add(message);
    console.warn(message);
}

// A single file is renamed to the world the bot is first in, once: never copied, so nothing is half done. One that
// names another world, or that cannot be read, is nobody's to guess at and is left alone. Returns the file to use:
// the old one if it could not be moved, which is tried again the next time.
function takeOver(old, file, world) {
    if (existsSync(file) || !existsSync(old)) return file;
    let owner;
    try {
        owner = JSON.parse(readFileSync(old, 'utf8'))?.world;
    } catch (err) {
        warnOnce(`${old} is left where it is, as it cannot be read: ${err.message}`);
        return file;
    }
    if (owner !== undefined && owner !== world) {
        warnOnce(`${old} is left where it is: it is of the world ${JSON.stringify(owner)}, not ${world}.`);
        return file;
    }
    try {
        mkdirSync(path.dirname(file), { recursive: true });
        renameSync(old, file);
    } catch (err) {
        warnOnce(`${old} is used as it is, as it could not be moved to ${file}: ${err.message}`);
        return old;
    }
    console.log(`Took over ${old} for the world ${world}: it is now ${file}.`);
    return file;
}

/**
 * The file of one of a bot's records, of the world the bot is in.
 * @param {string} name - the bot's.
 * @param {'history'|'scaffold'|'patrol'} kind
 */
export function recordFile(name, kind) {
    if (typeof name !== 'string' || name === '' || name === '.' || /[/\\\0]|\.\./.test(name))
        throw new Error(`${JSON.stringify(name)} is not a valid bot name.`);
    const old = path.join('bots', name, SINGLE[kind]);
    const world = currentWorld();
    return world ? takeOver(old, path.join('bots', name, kind, `${world}.json`), world) : old;
}

/**
 * Where a starting agent keeps its conversation, with the folder made. Every single file is taken over here, not
 * when its record is first asked for: a patrol first asked for after a move would go to the wrong world.
 */
export function historyFile(name) {
    for (const kind of Object.keys(SINGLE)) recordFile(name, kind);
    const file = recordFile(name, 'history');
    mkdirSync(path.dirname(file), { recursive: true });
    return file;
}

/**
 * The conversation files in a bot's folder, or in a save of it: the single one and that of each world it has been
 * in, as {file, written}, the one written last at the end.
 */
export function contextFiles(folder) {
    const files = [path.join(folder, SINGLE.history)];
    const dir = path.join(folder, 'history');
    try {
        files.push(...readdirSync(dir).filter(name => name.endsWith('.json')).map(name => path.join(dir, name)));
    } catch { /* no world was ever named */ }
    return files.flatMap(file => {
        try { return [{ file, written: statSync(file).mtimeMs }]; } catch { return []; }
    }).sort((a, b) => a.written - b.written);
}
