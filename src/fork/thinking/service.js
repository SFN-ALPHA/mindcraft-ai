// How deep each model call thinks, what is said while it does, and what of a long answer reaches the chat. Off unless
// the profile has a "thinking" block. See docs/design/thinking.md.

import { AsyncLocalStorage } from 'node:async_hooks';
import { asksSpeed, depthFor, failed } from './depth.js';
import { Notes } from './notes.js';
import { requestAtLevel } from './request.js';
import { clip, clipThought, firstSentence, plain, splitSay } from './text.js';
import { Warm } from './warm.js';

const STILL_LINES = 5;
// what the backend answers when a request fails
const FAILED_REQUEST = 'My brain disconnected, try again.';

export const DEEP_INSTRUCTION = 'This one deserves careful thought. Think it through and write the plan or the judgment '
    + 'out in full, as long as it needs. End with one line that starts with SAY: and holds at most two short sentences. '
    + 'Only that line is spoken in the chat; the rest is kept in your notes. If you need to find something out first, '
    + 'give the command alone and plan once it has answered. A command block goes after the SAY: line.';

const DEFAULTS = {
    levels: {
        // quick and normal share one reasoning_effort: a model server writes it at the start of the prompt, so a
        // change of it makes the server read the whole prompt again, 20 seconds and more. The budget is not written
        quick: { reasoning_effort: 'low', thinking_budget_tokens: 0, max_tokens: 600 },
        normal: { reasoning_effort: 'low', thinking_budget_tokens: 400, max_tokens: 2000 },
        deep: { reasoning_effort: 'high', thinking_budget_tokens: 4000, max_tokens: 8000 },
        deepest: { reasoning_effort: 'xhigh', thinking_budget_tokens: 12000, max_tokens: 18000 },
    },
    purposes: { conversation: 'normal', coding: 'deep', memory: 'normal', summary: 'quick', warm: 'quick' },
    say: {
        start: ['Let me think about that.'],
        long: ['One moment, still thinking.'],
        still: 'Still thinking',
        lost: 'I ran out of room before I had an answer.',
        tidy: ['One moment, I am putting my notes in order.'],
    },
    long_after_seconds: 20,
    still_every_seconds: 40,
    chat_chars: 300,
    share_thoughts: true,
    keep_warm_seconds: 0, // off
};

/** The profile's thinking block with the defaults filling its gaps, or null with none. */
export function readThinking(block) {
    if (!block || typeof block !== 'object') return null;
    const merged = { ...DEFAULTS, ...block };
    for (const key of ['levels', 'purposes', 'say']) merged[key] = { ...DEFAULTS[key], ...block[key] };
    return merged;
}

const pick = (lines) => Array.isArray(lines) ? lines[Math.floor(Math.random() * lines.length)] : lines;

const turns = new AsyncLocalStorage(); // the turn a call or a command is for
const calls = new AsyncLocalStorage(); // the call a request is sent for

/** The call whose request is being sent, which a backend hands it to; none with thinking off. */
export const currentCall = () => calls.getStore();
export const currentTurn = () => turns.getStore();

// what stands in for a turn or a call with thinking off
const OFF_TURN = Object.freeze({ stopped: false, run: fn => fn(), did() {}, chat: text => text, keeps: () => false });
const OFF_CALL = Object.freeze({ aborted: false, context: context => context, run: send => send() });

/** The turn handleMessage keeps, from what access control says of it. */
export function thinkingTurn(agent, speaker, { kind } = {}, unasked, words) {
    const who = unasked ? 'nobody' : kind === 'guest' ? 'guest' : 'owner';
    return agent.prompter?.thinking?.turn(speaker, who, words) ?? OFF_TURN;
}

/** A prompter's call at a depth: one that changes nothing without a thinking service. */
export const thinkingCall = (prompter, purpose) => prompter.thinking?.call(purpose) ?? OFF_CALL;

export class Thinking {
    /** @param {Object} options - for tests: timers, now, log and the notes. */
    constructor(prompter, { timers = { setTimeout, clearTimeout }, now = Date.now, log = console, notes } = {}) {
        this.prompter = prompter;
        this.config = readThinking(prompter.profile.thinking);
        this.timers = timers;
        this.now = now;
        this.log = log;
        this.kept = notes;
        this.latest = new Map(); // by speaker, the turn being answered
        this.running = new Set();
        this.conversation = null; // the latest conversation call, which may not have been sent yet
        this.sent = null; // {prompt, turns} of the latest conversation request
        this.warm = new Warm(this);
        this.compaction = null; // set by the history's compaction once it has something to summarize
    }

    get on() {
        return !!this.config;
    }

    get notes() {
        return this.kept ??= new Notes(this.prompter.agent.name);
    }

    turn(speaker, who, words) {
        if (!this.on) return OFF_TURN;
        const turn = new Turn(this, speaker, who, words);
        this.latest.set(speaker, turn);
        return turn;
    }

    /** Something was said to this speaker, so their turn needs no line to show the bot is there. */
    heard(speaker) {
        const turn = this.latest.get(speaker);
        if (turn) turn.heard = true;
    }

    /** An owner waits for the memory summary before they can be answered: the one line said for such a call. */
    tidy(speaker) {
        const turn = this.latest.get(speaker);
        if (turn?.who === 'owner') turn.tell(pick(this.config.say.tidy));
    }

    call(purpose, turn = currentTurn()) {
        if (!this.on) return OFF_CALL;
        if (purpose !== 'warm') this.warm.giveWay();
        const call = new Call(this, purpose, turn);
        // a memory summary is written in quiet moments, and gives way to any request somebody waits for
        if (purpose === 'memory') this.compaction?.sending(call);
        else if (purpose !== 'warm') this.compaction?.giveWay();
        if (purpose === 'conversation') {
            // the newer question's answer is the one that is read, and the older one holds the only slot
            this.conversation?.abort();
            this.conversation = call;
        }
        return call;
    }

    /** A stop: what is being thought about the conversation or a program is dropped. A memory summary goes on. */
    interrupt() {
        this.conversation?.abort();
        for (const call of this.running)
            if (call.purpose === 'conversation' || call.purpose === 'coding') call.abort();
    }
}

class Call {
    constructor(thinking, purpose, turn) {
        this.thinking = thinking;
        this.purpose = purpose;
        this.turn = turn;
        this.controller = new AbortController();
        this.thought = '';
        this.override = null; // request fields laid over the level's, for this call only
        const { level, why } = depthFor({
            purpose, who: turn?.who ?? 'nobody', words: turn?.words, after: turn?.after,
            asked: turn?.asked, asks: turn?.asks, failures: turn?.failures,
        }, thinking.config.purposes);
        Object.assign(this, { level, why });
        if (turn && purpose === 'conversation') {
            Object.assign(turn, { after: null, asked: false, level, stopped: false });
        }
    }

    get aborted() {
        return this.controller.signal.aborted;
    }

    abort() {
        if (this.turn && this.purpose === 'conversation') this.turn.stopped = true;
        this.controller.abort();
    }

    /** The text sent after the conversation, with what a deep turn is asked to do. */
    context(context) {
        if (this.purpose !== 'conversation' || this.turn?.who === 'guest' || !['deep', 'deepest'].includes(this.level))
            return context;
        return context ? `${context}\n${DEEP_INSTRUCTION}` : DEEP_INSTRUCTION;
    }

    /**
     * Sends the request, saying meanwhile that the bot is thinking. '' if it was aborted.
     * @param {() => Promise<string>} send
     * @param {{prompt: string, turns: Object[]}} [sent] - kept with the turn, for asking for a short form later.
     */
    async run(send, sent) {
        if (this.aborted) return '';
        const { thinking, turn } = this;
        if (sent && turn) turn.sent = sent;
        if (sent && this.purpose === 'conversation') thinking.sent = sent;
        const started = thinking.now();
        const quiet = turn?.hold(this);
        thinking.running.add(this);
        let answer = '';
        try {
            answer = await calls.run(this, send);
            return this.aborted ? '' : answer;
        } finally {
            quiet?.();
            thinking.running.delete(this);
            thinking.warm.ended();
            if (this.purpose !== 'memory' && this.purpose !== 'warm') thinking.compaction?.ended();
            // a keep-alive writes its own line
            if (this.purpose !== 'warm') {
                thinking.log.log(`Thinking: ${this.purpose} at ${this.level} (${this.why}), `
                    + `${((thinking.now() - started) / 1000).toFixed(1)} s, ${this.thought.length} characters of thought, `
                    + `${this.aborted ? 'aborted' : `${String(answer ?? '').length} of answer`}`);
            }
        }
    }

    /** What the backend does instead of its own request. Answers in the shape it reads. */
    async complete(openai, pack) {
        const { levels, say } = this.thinking.config;
        const answer = await requestAtLevel(openai, pack, {
            levels, level: this.level, signal: this.controller.signal, override: this.override,
            onThought: piece => { this.thought += piece; },
        });
        this.level = answer.level;
        // a sentence only where somebody waits for it: a summary or a program made of it would be kept or run
        const content = answer.spent && this.purpose === 'conversation' ? say.lost : answer.content;
        return { choices: [{ finish_reason: 'stop', message: { content } }] };
    }
}

class Turn {
    constructor(thinking, speaker, who, words) {
        Object.assign(this, { thinking, speaker, who, words });
        this.after = null; // the command whose result the next call reads
        this.asked = false; // !think, for the next call
        this.asks = 0;
        this.failures = 0;
        this.level = 'normal';
        this.started = false; // the start line was said
        this.heard = false; // something was said in this turn
        this.shared = new Set(); // thoughts already said
        this.stopped = false; // the last conversation call was aborted
        this.sent = null;
    }

    run(fn) {
        return turns.run(this, fn);
    }

    /** !think: the next call thinks harder. False if the owner asked for speed, which it does not overrule. */
    think() {
        if (this.who === 'owner' && asksSpeed(this.words)) return false;
        this.asks++;
        this.asked = true;
        return true;
    }

    /**
     * Whether text written ahead of a command that answers at once is said and kept all the same: a plan written out
     * for the owner would otherwise be lost.
     */
    keeps(text) {
        return this.who === 'owner' && !!text
            && (splitSay(text).said !== null || text.length > this.thinking.config.chat_chars);
    }

    /** A command was used: its result is what the next call reads. */
    did(command, result) {
        if (command === '!think') return;
        this.after = command;
        this.failures = failed(result) ? this.failures + 1 : 0;
    }

    tell(line) {
        this.heard = true;
        Promise.resolve(this.thinking.prompter.agent.routeResponse(this.speaker, line))
            .catch(err => this.thinking.log.warn('Could not say that I am thinking:', err));
    }

    /** Says the holding lines of a call while it runs. Returns what ends them. */
    hold(call) {
        if (this.who === 'nobody' || call.purpose === 'memory') return () => {};
        const { timers, config } = this.thinking;
        const { say } = config;
        if (['deep', 'deepest'].includes(call.level) && !this.started) {
            this.started = true;
            this.tell(pick(say.start));
        }
        const long = timers.setTimeout(() => {
            if (!this.heard) this.tell(pick(say.long));
        }, config.long_after_seconds * 1000);
        let still = null;
        let count = 0;
        const next = () => timers.setTimeout(() => {
            const thought = this.who === 'owner' && config.share_thoughts ? clipThought(call.thought, this.shared) : null;
            if (thought) this.shared.add(thought);
            this.tell(thought ? `${say.still}: ${thought}` : `${say.still}.`);
            if (++count < STILL_LINES) still = next();
        }, config.still_every_seconds * 1000);
        still = next();
        const quiet = () => {
            timers.clearTimeout(long);
            timers.clearTimeout(still);
        };
        call.controller.signal.addEventListener('abort', quiet, { once: true });
        return quiet;
    }

    /**
     * What is said of the model's words: the text itself, or a promise of a short form of it, the whole being kept.
     * @param {string} text
     * @returns {string | Promise<string>}
     */
    chat(text) {
        if (!text) return text;
        const { chat_chars } = this.thinking.config;
        const { said, rest } = splitSay(text);
        // a guest can't read a thought back, and must not push the owner's out of the notes
        if (this.who === 'guest') return said === null ? text : [rest, said].filter(Boolean).join('\n');
        if (said === null && text.length <= chat_chars) return text;
        if (said !== null && !rest) return clip(said, chat_chars);
        return this.keep(said && clip(said, chat_chars), rest);
    }

    async keep(said, text) {
        const short = said ?? await this.summary(text);
        const saved = this.thinking.notes.add({ who: this.speaker, asked: this.words, said: short, text, level: this.level });
        // not kept, so nothing is left out of what is said
        if (!saved.ok) return text;
        return `${/[.!?]$/.test(short) ? short : `${short}.`} Details in thought ${saved.number}.`;
    }

    async summary(text) {
        const { prompter, config, log } = this.thinking;
        const ask = { role: 'user', content: 'Say this in at most two short sentences, in your own manner, for the chat. '
            + `Give only the words to say, with no command:\n\n${text}` };
        try {
            // after the conversation as it was sent, so the server can reuse what it has read
            const earlier = (this.sent?.turns ?? []).map(turn => ({ ...turn }));
            const answer = await this.thinking.call('summary', this).run(async () => {
                await prompter.checkCooldown();
                return await prompter.chat_model.sendRequest([...earlier, ask], this.sent?.prompt ?? '');
            });
            const short = plain(splitSay(String(answer).replace(/<think>[\s\S]*?<\/think>/g, ''))
                .said ?? String(answer).replace(/<think>[\s\S]*?<\/think>/g, ''));
            if (short && short !== FAILED_REQUEST && short.length <= config.chat_chars) return short;
        } catch (err) {
            log.warn('Could not ask for a short form:', err);
        }
        return firstSentence(text, config.chat_chars);
    }
}
