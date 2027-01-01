// The thoughts that were too long to say: the full text of a plan or a judgment, so that the owner can read it back.
// One JSON file per world in the bot's folder. A file that can't be understood is never written over.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import agent_settings from '../../agent/settings.js';
import { WORLD_NAME } from '../memory/service.js';

const KEPT = 30;
const ASKED_CHARS = 200;

export class Notes {
    /** With no world set, thoughts are held until the restart and no file is written. */
    constructor(name, { dir = path.join('./bots', name, 'thoughts'), world = agent_settings.world, now = Date.now,
        log = console } = {}) {
        this.file = typeof world === 'string' && WORLD_NAME.test(world) ? path.join(dir, `${world}.json`) : null;
        this.now = now;
        this.log = log;
        this.held = { next: 1, thoughts: [] };
    }

    read() {
        if (!this.file) return this.held;
        let json;
        try {
            json = readFileSync(this.file, 'utf8');
        } catch (err) {
            if (err.code === 'ENOENT') return { next: 1, thoughts: [] };
            throw err;
        }
        const data = JSON.parse(json);
        if (data?.version !== 1 || !Number.isInteger(data.next) || !Array.isArray(data.thoughts))
            throw new Error(`${this.file} is not a file of thoughts, and is left as it is.`);
        return data;
    }

    /**
     * @param {Object} thought - who asked, what was asked, the summary said, the full text and the level.
     * @returns {{ok: true, number: number} | {ok: false, error: string}}
     */
    add({ who, asked, said, text, level }) {
        try {
            const data = this.read();
            const number = data.next;
            const thoughts = [...data.thoughts, { number, at: this.now(), who,
                asked: String(asked).replace(/\s+/g, ' ').trim().substring(0, ASKED_CHARS), said, text, level }].slice(-KEPT);
            this.write({ next: number + 1, thoughts });
            return { ok: true, number };
        } catch (err) {
            this.log.warn('Could not keep a thought:', err);
            return { ok: false, error: err.message };
        }
    }

    // written beside the file and moved over it, so that a crash during a save leaves the old one whole
    write({ next, thoughts }) {
        if (!this.file) {
            this.held = { next, thoughts };
            return;
        }
        mkdirSync(path.dirname(this.file), { recursive: true });
        const temporary = `${this.file}.tmp`;
        try {
            writeFileSync(temporary, JSON.stringify({ version: 1, next, thoughts }, null, 2));
            renameSync(temporary, this.file);
        } catch (err) {
            rmSync(temporary, { force: true });
            throw err;
        }
    }

    /** Newest first. */
    list() {
        return [...this.read().thoughts].reverse();
    }
}
