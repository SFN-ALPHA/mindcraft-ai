// What presence does to an agent's process. The one rule that must hold: a new process is never started while the
// one before it is alive, since both would open the bot's memory database.

import { presenceConfig } from './policy.js';
import { PresenceWatch } from './watch.js';

// a process that is stuck cannot act on the request to stop. Shorter than stopAndWait's 5 s, after which a loaded
// session writes over its files
export const KILL_AFTER_MS = 4000;

// by agent name, a process that was asked to stop and is not gone yet. Kept outside the gates: an agent that is
// destroyed and made again gets a new one, which has to wait for it too
const leaving = new Map();

/**
 * Presence for an agent whose profile asks for it, already watching, or null: then the caller starts the agent.
 * @param agent its AgentProcess.
 * @param settings the settings it was created with.
 * @param {any[]|null} first - the arguments of its first start, or null to leave it stopped as if by hand.
 * @param options for tests: ping, now, timers and log.
 */
export function watchPresence(agent, settings, first, options = {}) {
    const log = options.log ?? console;
    const { config, problems } = presenceConfig(settings.profile?.presence);
    for (const problem of problems) log.warn(`Presence: ${problem}`);
    if (!config.enabled) return null;
    const owners = settings.only_chat_with ?? [];
    if (!owners.length) {
        log.warn('Presence: only_chat_with names no owner to wait for, so it is off.');
        return null;
    }
    const gate = new PresenceGate(agent, settings, first);
    gate.watch = new PresenceWatch({
        config, owners, bot_name: agent.name, host: settings.host, port: Number(settings.port),
        stopped_by: first ? 'presence' : 'hand', up: () => gate.up(), down: () => gate.down(), ...options,
    });
    gate.watch.start();
    return gate;
}

export class PresenceGate {
    constructor(agent, settings, first) {
        this.agent = agent;
        this.settings = settings;
        this.first = first;
        this.next = null; // the arguments of a start that waits for the old process to be gone
        this.waiting = false;
        this.killing = new WeakSet(); // the processes that have a time limit on their stop
    }

    up() {
        const agent = this.agent;
        // a crash restart that is being waited for, or a process that is not on its way out, is the bot already
        if (agent.restart_timer || (agent.running && !agent.process.stop_requested)) return;
        // it is the memory on disk that has to be taken up again: without it the first message writes over it
        this.startWhenGone(this.first ?? [true, this.settings.init_message || null]);
    }

    down() {
        this.halt();
    }

    /** The page's start: as forceRestart, but waiting for a process that was already asked to stop. */
    startByHand() {
        this.watch.startedByHand();
        this.agent.fast_exits = 0;
        const args = this.first && !this.agent.restart_message ? this.first : [true, this.agent.takeRestartMessage()];
        this.startWhenGone(args);
    }

    stopByHand() {
        this.watch.stoppedByHand();
        this.halt();
    }

    restartedByHand() {
        this.watch.restartedByHand();
    }

    /** The agent is being destroyed, or the program is ending. */
    close() {
        this.watch.close();
        this.halt();
    }

    startWhenGone(args) {
        const agent = this.agent;
        this.next = args; // the latest wish is the one carried out
        const old = agent.running ? agent.process : leaving.get(agent.name);
        if (!old) return this.startNext();
        if (!this.waiting) {
            this.waiting = true;
            // after AgentProcess's own listener, which was there first
            old.once('exit', () => {
                this.waiting = false;
                if (this.next && !agent.running) this.startNext();
            });
        }
        if (agent.running && !agent.process.stop_requested) this.stopProcess();
    }

    startNext() {
        const args = this.next;
        this.next = null;
        this.first = null;
        this.agent.start(...args);
    }

    // stops the process and calls off a start that was waiting for it
    halt() {
        this.next = null;
        this.stopProcess();
    }

    stopProcess() {
        const agent = this.agent;
        const child = agent.running ? agent.process : null;
        agent.stop(); // also cancels a crash restart that is being waited for
        if (!child || this.killing.has(child)) return;
        this.killing.add(child);
        leaving.set(agent.name, child);
        const timer = setTimeout(() => {
            console.warn('Presence: the agent did not stop in time, so it is killed.');
            child.kill('SIGKILL');
        }, KILL_AFTER_MS);
        child.once('exit', () => {
            clearTimeout(timer);
            if (leaving.get(agent.name) === child) leaving.delete(agent.name);
        });
    }
}
