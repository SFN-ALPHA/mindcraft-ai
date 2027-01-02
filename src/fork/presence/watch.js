// Watches the server for an owner without being in the game: a status ping (the server-list ping) to the address the
// bot connects to says who is online. What follows from an answer is policy.js's to say.
//
// The log never names a player: a log of this bot must not collect who plays.

import mc from 'minecraft-protocol';
import { decide, graced, initialState, observe, startedByHand, stoppedByHand } from './policy.js';

const ANSWER_MS = 4000; // the longest a ping is given
const ping = options => mc.ping(options);

export class PresenceWatch {
    /**
     * @param {object} options
     * @param {object} options.config - from presenceConfig.
     * @param {() => void} options.up - an owner is there: the agent should run.
     * @param {() => void} options.down - no owner for long enough: the agent should stop.
     * @param {'presence'|'hand'} [options.stopped_by] - how it begins.
     */
    constructor({ config, host, port, owners, bot_name, up, down, stopped_by = 'presence',
        ping: send = ping, now = Date.now, timers = globalThis, log = console }) {
        Object.assign(this, { config, host, port, owners, bot_name, up, down, send, now, timers, log });
        this.state = initialState(stopped_by);
        this.answer_ms = Math.min(ANSWER_MS, config.check_seconds * 1000 / 3);
        this.interval = null;
        this.busy = false;
        this.closed = false;
        this.silent = false; // said that the server does not answer
        this.blind = false; // said that it does not say who is there
        this.told_waiting = false;
    }

    start() {
        this.interval = this.timers.setInterval(() => this.check(), this.config.check_seconds * 1000);
        return this.check();
    }

    close() {
        this.closed = true;
        this.timers.clearInterval(this.interval);
    }

    startedByHand() { this.state = startedByHand(this.state); }

    stoppedByHand() { this.state = stoppedByHand(this.state); }

    restartedByHand() { this.state = graced(this.state); }

    /** One ping and what follows from it. Does nothing while the last ping is still out. */
    async check() {
        if (this.busy || this.closed) return;
        this.busy = true;
        let status = null;
        try { status = await this.ask(); } catch { /* no answer */ }
        this.busy = false;
        if (this.closed) return;
        try { this.take(status); } catch (err) { this.log.error('Presence: could not act on the ping:', err); }
    }

    ask() {
        const { host, port, answer_ms } = this;
        return new Promise((resolve, reject) => {
            // the ping closes itself after closeTimeout: this is only for one that does not
            const timer = this.timers.setTimeout(() => reject(new Error('no answer')), answer_ms * 2);
            Promise.resolve(this.send({ host, port, closeTimeout: answer_ms, noPongTimeout: answer_ms / 2 }))
                .then(resolve, reject)
                .finally(() => this.timers.clearTimeout(timer));
        });
    }

    take(status) {
        if (!status && !this.silent) this.log.log('Presence: the server does not answer.');
        this.silent = !status;
        const observation = observe(status, { owners: this.owners, bot_name: this.bot_name });
        const { action, state } = decide(this.state, observation, this.now(), this.config.leave_after_seconds * 1000);
        this.state = state;
        if (status) {
            const blind = observation === 'unknown';
            if (blind && !this.blind)
                this.log.log('Presence: the server does not say who all the players are, so an owner may be there unseen.');
            this.blind = blind;
            // deploy/container.sh takes this line for a good start: it shows that the server was reached
            if (!this.told_waiting && !state.up && observation !== 'present') {
                this.log.log('Presence: waiting for an owner to join.');
                this.told_waiting = true;
            }
        }
        if (action === 'start') {
            this.log.log('Presence: an owner joined, starting the bot.');
            this.up();
        } else if (action === 'stop') {
            this.log.log(`Presence: no owner for ${this.config.leave_after_seconds} s, stopping the bot.`);
            this.down();
        }
    }
}
