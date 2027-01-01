// Who the bot's actions are for. It is recorded where an action is asked for, ActionManager.runAction, whichever
// command asked, so that a command added later is covered too. The bot's modes are its own and are not recorded.
//
// An action is a guest's, or nobody's (the owner's and the bot's own). The last one a mode or a death cut short is
// remembered, so that the bot going back to it on a turn of its own does not change whose it is.

import { AsyncLocalStorage } from 'node:async_hooks';
import { nameKey } from './store.js';

// long enough for a fight and an answer; later, the same command is a new piece of work
const CUT_MS = 2 * 60 * 1000;

const notStarted = (message) => ({ success: false, message, interrupted: false, timedout: false });

export class Work {
    /**
     * @param agent its actions and its bot
     * @param options allowed: whether a guest may still have things done. now: the clock
     */
    constructor(agent, { allowed, now }) {
        this.agent = agent;
        this.allowed = allowed;
        this.now = now;
        // follows a command through whatever it awaits, while other turns run
        this.asker = new AsyncLocalStorage();
        this.jobs = new Set(); // actions asked for and not over, running or waiting their turn: {guest, what, dropped}
        this.running = null;
        this.cut = null; // {guest, what, until}
    }

    /**
     * Runs a command so that an action it starts is recorded as the claim says.
     * @param {{guest: string|null, own: boolean, what: string}} claim - who asks, whether on a turn of the bot's own,
     *     and what for: the command and what it is about.
     */
    as(claim, perform) {
        return this.asker.run(claim, perform);
    }

    watch(actions) {
        if (!actions?.runAction) return;
        const run = actions.runAction.bind(actions);
        actions.runAction = async (label, fn, options) => {
            if (label.startsWith('mode:')) return run(label, fn, options);
            const claim = this.asker.getStore() ?? { guest: null, own: false, what: label };
            const back = claim.own ? this.carriesOn(claim.what) : null;
            const job = { guest: back ? back.guest : claim.guest, what: claim.what, dropped: false };
            // a guest's action does not cut in on anyone else's, whatever the table says about its command
            if (job.guest && this.busy()) return notStarted('Not started: I am in the middle of something that no guest asked for.');
            this.forget(job.guest); // whatever starts next takes the place of what was cut short
            this.jobs.add(job);
            try {
                const result = await run(label, this.own(job, fn), options);
                // cut short by a mode or a death, not by a request or on purpose: the bot may go back to it
                if (result?.interrupted && !result.timedout && !job.dropped && this.jobs.size === 1)
                    this.cut = { guest: job.guest, what: job.what, until: this.now() + CUT_MS };
                return result;
            } finally {
                this.jobs.delete(job);
            }
        };
    }

    // the action itself. It may start long after it was asked for, behind a mode, or again as a resumed action
    own(job, fn) {
        return async (...args) => {
            if (job.guest && !this.allowed(job.guest)) {
                this.agent.bot.output += `Not started: ${job.guest} is no longer a guest.\n`;
                return undefined;
            }
            const resumed = !this.jobs.has(job);
            this.jobs.add(job);
            this.running = job;
            try {
                return await fn(...args);
            } finally {
                if (this.running === job) this.running = null;
                if (resumed) this.jobs.delete(job);
            }
        };
    }

    /** The action cut short that this would go back to, or null. */
    carriesOn(what) {
        return this.cut?.what === what && this.cut.until > this.now() ? this.cut : null;
    }

    /** Whether an action no guest asked for is running or waiting. */
    busy() {
        return [...this.jobs].some(job => !job.guest);
    }

    /** Whether the action running now is a guest's. One that waits, or a mode saving the bot's life, is not. */
    guest() {
        return !!this.running?.guest;
    }

    /** Forgets what was cut short. A guest does not make the bot forget work that is not a guest's. */
    forget(guest) {
        if (!guest || this.cut?.guest) this.cut = null;
    }

    /** What is stopped on purpose is not gone back to. guest: who stops it, if a guest does. */
    drop(guest) {
        for (const job of this.jobs) job.dropped = true;
        this.forget(guest);
    }

    /**
     * Stops the guest's action if it is the one running. One still waiting finds out when it starts.
     * @returns {Promise<boolean>} whether they had an action running or waiting.
     */
    async stop(name) {
        const theirs = (job) => !!job?.guest && nameKey(job.guest) === nameKey(name);
        const jobs = [...this.jobs].filter(theirs);
        for (const job of jobs) job.dropped = true;
        if (!theirs(this.running)) return jobs.length > 0;
        this.agent.actions.cancelResume();
        await this.agent.actions.stop();
        return true;
    }
}
