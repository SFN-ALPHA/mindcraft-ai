// The guests an owner has let in, kept in bots/<name>/access.json so that a restart keeps them. Anything wrong with
// the file means no guests: access fails closed.

import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const DEFAULT_MINUTES = 60;
export const MAX_MINUTES = 24 * 60;
export const MAX_GUESTS = 10;
const MINUTE = 60 * 1000;
// a Java account name, or one from a Bedrock bridge, which starts with a dot
const NAME = /^(?:\w{1,16}|\.\w{1,31})$/;

export const validName = (name) => typeof name === 'string' && NAME.test(name);

/** Account names differ by more than case, so they are compared without it. */
export const nameKey = (name) => String(name).toLowerCase();

export class GuestStore {
    constructor(file, { now = Date.now, log = console } = {}) {
        this.file = file;
        this.now = now;
        this.log = log;
        this.guests = new Map(); // by nameKey: {name, until}
        this.held = null; // a guest who has spoken since an owner did
        this.broken = false;
        this.load();
    }

    load() {
        let text;
        try {
            text = readFileSync(this.file, 'utf8');
        } catch (err) {
            if (err.code === 'ENOENT') return;
            this.broken = true;
            this.log.warn(`Access: ${this.file} cannot be read, so there are no guests: ${err.message}`);
            return;
        }
        try {
            const { guests, held = null } = JSON.parse(text);
            if (!Array.isArray(guests) || guests.length > MAX_GUESTS) throw new Error('it does not hold a list of guests');
            if (held !== null && !validName(held)) throw new Error('it holds a name that is not valid');
            // no grant can end later than this, so one that does was not written by a grant
            const latest = this.now() + (MAX_MINUTES + 1) * MINUTE;
            for (const { name, until } of guests) {
                if (!validName(name) || !Number.isFinite(until) || until > latest) throw new Error('it holds a guest that is not valid');
            }
            for (const { name, until } of guests) this.guests.set(nameKey(name), { name, until });
            this.held = held;
        } catch (err) {
            this.broken = true;
            this.log.warn(`Access: ${this.file} is not valid, so there are no guests. It is left as it is until a guest is let in: ${err.message}`);
        }
    }

    /** The guests whose time has not run out. */
    list() {
        return [...this.guests.values()].filter(guest => guest.until > this.now());
    }

    find(name) {
        const guest = this.guests.get(nameKey(name));
        return guest && guest.until > this.now() ? guest : null;
    }

    /** Lets a guest in for a number of minutes, in place of any time they had. Nothing changes if it can't be saved. */
    grant(name, minutes = DEFAULT_MINUTES) {
        if (!validName(name)) return { ok: false, error: `${JSON.stringify(name)} is not a player name.` };
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_MINUTES)
            return { ok: false, error: `minutes must be a whole number from 1 to ${MAX_MINUTES} (24 hours).` };
        const others = this.list().filter(guest => nameKey(guest.name) !== nameKey(name));
        if (others.length >= MAX_GUESTS)
            return { ok: false, error: `there are ${MAX_GUESTS} guests already, which is the most there can be. Revoke one first.` };
        const guest = { name, until: this.now() + minutes * MINUTE };
        try {
            this.write([...others, guest]);
        } catch (err) {
            this.log.warn(`Access: could not save ${this.file}:`, err);
            return { ok: false, error: `it could not be saved (${err.message}).` };
        }
        this.guests = new Map([...others, guest].map(g => [nameKey(g.name), g]));
        return { ok: true, name, minutes, until: guest.until };
    }

    /** Ends a guest's time. It holds at once, whether or not it can be saved. */
    revoke(name) {
        if (!this.find(name)) return { ok: true, revoked: false };
        this.guests.delete(nameKey(name));
        try {
            this.write(this.list());
            return { ok: true, revoked: true, saved: true };
        } catch (err) {
            this.log.warn(`Access: could not save ${this.file}:`, err);
        }
        // a file that still holds the guest would let them back in after a restart; none at all lets nobody in
        try {
            rmSync(this.file, { force: true });
            return { ok: true, revoked: true, saved: true };
        } catch (err) {
            this.log.warn(`Access: could not remove ${this.file}:`, err);
            return { ok: true, revoked: true, saved: false };
        }
    }

    /** Keeps the name of a guest who has spoken since an owner did, or null, so that a restart does not forget it. */
    hold(name) {
        if (name === this.held) return;
        this.held = name;
        if (this.broken) return; // left as it is until a guest is let in
        try {
            this.write(this.list());
        } catch (err) {
            this.log.warn(`Access: could not save ${this.file}:`, err);
        }
    }

    // written beside the file and moved over it, as memory.json is, so that a crash leaves the old one whole
    write(guests) {
        const temporary = `${this.file}.tmp`;
        mkdirSync(path.dirname(this.file), { recursive: true });
        try {
            const fd = openSync(temporary, 'w');
            try {
                writeFileSync(fd, JSON.stringify({ guests, held: this.held }, null, 2), 'utf8');
                fsyncSync(fd);
            } finally {
                closeSync(fd);
            }
            renameSync(temporary, this.file);
            this.broken = false;
        } catch (err) {
            rmSync(temporary, { force: true });
            throw err;
        }
    }
}
