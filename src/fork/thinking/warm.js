// Holds the model loaded while an owner is in the game: a server that unloads an idle model makes him wait for the
// load and for the whole prompt to be read again. The answer is thrown away. See docs/design/thinking.md.

const ASK = 'Keep-alive: answer with a single dot.';
// the model is asked for nothing, so it may as well stop at once
const OVERRIDE = { max_tokens: 2 };
// what a backend answers when a request fails, which it does not throw
const FAILED_REQUEST = 'My brain disconnected, try again.';

export class Warm {
    /** @param {import('./service.js').Thinking} thinking - its timers, clock, log and calls are used. */
    constructor(thinking) {
        this.thinking = thinking;
        this.bot = null; // set by watch, before which no timer is ever set
        this.timer = null;
        this.last_end = null; // when the latest model request ended
        this.pinging = null; // the call of the ping in flight
        this.online = false; // an owner was in the game when last looked
        this.unready = false; // it was said that there is nothing to ping with
    }

    get interval() {
        return (this.thinking.config?.keep_warm_seconds ?? 0) * 1000;
    }

    /** Starts looking after the model, for a bot that has spawned. */
    watch(bot) {
        if (!(this.interval > 0)) return;
        this.bot = bot;
        bot.on('playerJoined', player => {
            if (this.isOwner(player.username) && this.present()) this.arrived();
        });
        // the one leaving may still be listed
        bot.on('playerLeft', player => this.present(player.username));
        bot.once('end', () => this.stop());
        this.arm();
        if (this.present()) this.arrived();
    }

    stop() {
        this.thinking.timers.clearTimeout(this.timer);
        this.pinging?.abort();
        this.bot = null;
    }

    isOwner(name) {
        const { access } = this.thinking.prompter.agent;
        return !!access?.enabled && access.isOwner(name);
    }

    /** Whether an owner is in the game, a change of which is logged once. */
    present(leaving) {
        const online = Object.keys(this.bot?.players ?? {}).some(name => name !== leaving && this.isOwner(name));
        if (online !== this.online) {
            this.online = online;
            this.thinking.log.log(online ? 'Keep-warm: an owner is online, so the model is held loaded.'
                : 'Keep-warm: no owner is online, so the model may unload.');
        }
        return online;
    }

    arrived() {
        if (this.last_end === null || this.thinking.now() - this.last_end >= this.interval) this.look();
    }

    /** A real request is on its way: it does not wait behind a ping. */
    giveWay() {
        this.pinging?.abort();
        if (this.bot) this.arm();
    }

    /** A request ended, from which the interval counts. */
    ended() {
        this.last_end = this.thinking.now();
        if (this.bot) this.arm();
    }

    arm() {
        const { timers } = this.thinking;
        timers.clearTimeout(this.timer);
        this.timer = timers.setTimeout(() => this.look(), this.interval);
    }

    look() {
        this.arm();
        const connected = !!this.bot?.entity && !this.bot._client?.ended;
        if (!connected || !this.present() || this.pinging || this.thinking.running.size > 0) return;
        this.ping();
    }

    /** The system prompt and turns to ping with, or null if there are none to be had cheaply. */
    async conversation() {
        const { prompter, sent } = this.thinking;
        if (sent) return sent;
        // without conversing_context the system prompt holds what changes every turn, and may ask other models
        const { conversing, conversing_context } = prompter.profile;
        if (!conversing_context) return null;
        return { prompt: await prompter.replaceStrings(conversing, [], prompter.convo_examples), turns: [] };
    }

    async ping() {
        const { prompter, log, now } = this.thinking;
        // no turn: nothing is said while it runs, whatever context the timer was set in
        const call = this.thinking.call('warm', null);
        call.override = OVERRIDE;
        this.pinging = call;
        const started = now();
        const took = () => `${((now() - started) / 1000).toFixed(1)} s`;
        try {
            const sent = await this.conversation();
            if (!sent) {
                if (!this.unready) log.log('Keep-warm: nothing to ping with until the first conversation.');
                this.unready = true;
                return;
            }
            // copies, since a backend may write into the turns it is given
            const turns = [...sent.turns.map(turn => ({ ...turn })), { role: 'user', content: ASK }];
            // not through checkCooldown, which would make the next real request wait
            const answer = await call.run(() => prompter.chat_model.sendRequest(turns, sent.prompt));
            if (call.aborted) log.log(`Keep-warm: ping dropped after ${took()} for a real request.`);
            else if (answer === FAILED_REQUEST) log.warn(`Keep-warm: ping failed after ${took()}.`);
            else log.log(`Keep-warm: pinged the model, ${took()}.`);
        } catch (err) {
            log.warn(`Keep-warm: ping failed after ${took()}: ${err.message}`);
        } finally {
            if (this.pinging === call) this.pinging = null;
        }
    }
}
