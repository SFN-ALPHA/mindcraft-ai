// The memory summary is rewritten when the model is not needed, not in the turn that fills the conversation up: that
// turn waited half a minute with nothing said. The old turns stay in the conversation until the new summary is there,
// so nothing is ever in neither. See docs/design/model-latency.md.

import { AsyncResource } from 'node:async_hooks';

// how long after the latest turn or request a summary starts: long enough for a quick command and what follows it
const QUIET_MS = 3000;
const RETRY_MS = 60_000; // after one that failed
// this many turns over max_messages, the summary is waited for after all, or the prompt would grow without end
const SLACK = 15;
// what a backend answers when a request fails, which it does not throw
const FAILED_REQUEST = 'My brain disconnected, try again.';

export const usableSummary = (text) => typeof text === 'string' && !!text.trim() && text.trim() !== FAILED_REQUEST;

export class Compaction {
    /** @param {Object} options - for tests: timers. */
    constructor(history, { timers = { setTimeout, clearTimeout } } = {}) {
        this.history = history;
        this.timers = timers;
        this.timer = null;
        this.current = null; // the attempt under way: {call, dropped, needed, done}
        this.bound = 0; // raised when a summary that was waited for failed
        this.waiting = 0; // the turns that wait for one
        this.told = false; // an owner among them was told why
        // outside any turn, whichever turn's add or timer starts it: the summary is nobody's
        this.start = AsyncResource.bind(this.start.bind(this));
    }

    // none without a thinking block in the profile, and then no request can be cut off
    get thinking() {
        const thinking = this.history.agent.prompter?.thinking;
        return thinking?.on ? thinking : null;
    }

    get over() {
        return this.history.turns.length >= this.history.max_messages;
    }

    /**
     * Called for every turn added. Returns nothing to wait for unless the conversation is at its bound.
     * @param {Object} [turn] - access control's, of an entry the model is about to be asked about.
     */
    consider(turn) {
        if (!this.over) return;
        if (this.thinking) this.thinking.compaction = this;
        const { turns, max_messages } = this.history;
        if (turn && turns.length >= Math.max(max_messages + SLACK, this.bound)) return this.wait(turn);
        this.arm(QUIET_MS);
    }

    arm(ms) {
        this.timers.clearTimeout(this.timer);
        this.timer = this.timers.setTimeout(() => this.look(), ms);
        this.timer?.unref?.();
    }

    look() {
        if (this.current || !this.over) return; // the one under way looks again when it ends
        if (this.needed()) this.arm(QUIET_MS);
        else this.start();
    }

    // somebody is being answered or code is being written. Without a thinking block this alone keeps the summary
    // behind the answer
    needed() {
        const { agent } = this.history;
        if (agent.prompting > 0 || agent.prompter.awaiting_coding || agent.player_message_timer) return true;
        return [...this.thinking?.running ?? []].some(call => call.purpose !== 'memory' && call.purpose !== 'warm');
    }

    /** Starts an attempt. Its done answers 'landed', 'dropped' (it gave way) or 'failed'. */
    start() {
        this.timers.clearTimeout(this.timer);
        const attempt = this.current = {
            call: null, dropped: false, needed: false, last_prompt_time: this.history.agent.prompter.last_prompt_time,
        };
        attempt.done = this.summarize().then(landed => {
            const outcome = landed ? 'landed' : attempt.dropped ? 'dropped' : 'failed';
            this.current = null;
            if (landed) this.bound = 0;
            // not waited for again on every message, which would add a failing request's time to each
            else if (outcome === 'failed' && attempt.needed) this.bound = this.history.turns.length + SLACK;
            if (this.over) this.arm(outcome === 'failed' ? RETRY_MS : QUIET_MS);
            return outcome;
        });
        return attempt;
    }

    // true if the oldest turns are now in the summary. Never rejects: not every caller of add waits for it
    async summarize() {
        const { history } = this;
        let end = Math.min(history.summary_chunk_size, history.turns.length);
        // what remains starts with a user or system message
        while (end < history.turns.length && history.turns[end].role === 'assistant') end++;
        const chunk = history.turns.slice(0, end);
        let landed = false;
        try {
            await history.summarizeMemories(chunk.map(({ role, content }) => ({ role, content })), () => {
                // cleared or loaded anew meanwhile: the summary is of a conversation that is gone
                if (!chunk.every(entry => history.turns.includes(entry))) return false;
                // by identity, since turns have been added meanwhile
                const summarised = new Set(chunk);
                history.turns = history.turns.filter(entry => !summarised.has(entry));
                return landed = true;
            });
            if (landed) {
                await history.appendFullHistory(chunk);
                await history.save();
            }
        } catch (err) {
            console.error('Error compacting history:', err);
        }
        return landed;
    }

    // the conversation is at its bound: the summary is waited for, and gives way to nothing
    async wait(turn) {
        this.waiting++;
        try {
            if (turn.kind === 'owner' && !this.told) {
                this.told = true;
                this.thinking?.tidy(turn.speaker);
            }
            let outcome;
            do {
                const attempt = this.current ?? this.start();
                attempt.needed = true;
                outcome = await attempt.done;
            } while (outcome === 'dropped'); // it had given way before it was needed
        } finally {
            if (--this.waiting === 0) this.told = false;
        }
    }

    /** The memory call of the attempt under way, whose request has not been sent yet. */
    sending(call) {
        if (!this.current) return;
        this.current.call = call;
        if (this.current.dropped) call.abort();
    }

    /** A request somebody waits for is on its way: the summary does not hold the model's only slot against it. */
    giveWay() {
        const attempt = this.current;
        if (!attempt || attempt.needed || attempt.dropped) return;
        attempt.dropped = true;
        attempt.call?.abort();
        // nor is it made to wait out the cooldown of a request that was dropped for it
        this.history.agent.prompter.last_prompt_time = attempt.last_prompt_time;
        console.log('Memory summary dropped for a request, to be written afterwards.');
    }

    /** A request somebody waited for has ended, from which the quiet is counted. */
    ended() {
        if (!this.current && this.over) this.arm(QUIET_MS);
    }
}
