// Who the bot's actions are for. It is recorded where an action is asked for, ActionManager.runAction, whichever
// command asked, so that a command added later is covered too. The bot's modes are its own and are not recorded.

import { AsyncLocalStorage } from 'node:async_hooks';
import { nameKey } from './store.js';

const notStarted = (message) => ({ success: false, message, interrupted: false, timedout: false });

export class Work {
    /**
     * @param agent its actions and its bot
     * @param allowed whether a guest may still have things done
     */
    constructor(agent, allowed) {
        this.agent = agent;
        this.allowed = allowed;
        // follows a command through whatever it awaits, while other turns run
        this.asker = new AsyncLocalStorage();
        this.jobs = new Set(); // actions asked for and not over, running or waiting their turn: {guest, dropped}
        this.running = null;
        this.interrupted = null; // the guest whose action was cut short, for the bot's next turn, which may take it up
    }

    /** Runs a command so that an action it starts is this guest's, or nobody's for null. */
    as(guest, perform) {
        return this.asker.run(guest, perform);
    }

    watch(actions) {
        if (!actions?.runAction) return;
        const run = actions.runAction.bind(actions);
        actions.runAction = async (label, fn, options) => {
            if (label.startsWith('mode:')) return run(label, fn, options);
            const job = { guest: this.asker.getStore() ?? null, dropped: false };
            // a guest's action does not cut in on anyone else's, whatever the table says about its command
            if (job.guest && this.busy()) return notStarted('Not started: I am in the middle of something that no guest asked for.');
            if (!job.guest) this.interrupted = null; // new work takes the place of what was cut short
            this.jobs.add(job);
            try {
                const result = await run(label, this.own(job, fn), options);
                // cut short by a mode or a death, not by a request or on purpose: the bot may go back to it
                if (job.guest && result?.interrupted && !result.timedout && !job.dropped && this.jobs.size === 1)
                    this.interrupted = job.guest;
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

    /** Whether an action no guest asked for is running or waiting. */
    busy() {
        return [...this.jobs].some(job => !job.guest);
    }

    /** Whether the running or a waiting action is a guest's. */
    guest() {
        return [...this.jobs].some(job => job.guest);
    }

    takeInterrupted() {
        const guest = this.interrupted;
        this.interrupted = null;
        return guest;
    }

    /** What is stopped on purpose is not taken up again. */
    dropAll() {
        for (const job of this.jobs) job.dropped = true;
        this.interrupted = null;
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
