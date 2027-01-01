// Who the bot listens to, as the rest of the bot sees it, as agent.access. The owners are the names in
// only_chat_with; a guest is a player an owner let in for a time. Everything here fails closed.
// With no owners named, access control is off and upstream's behaviour stands. See docs/design/access.md.

import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import agent_settings from '../../agent/settings.js';
import { DEFAULT_MINUTES, GuestStore, nameKey, validName } from './store.js';
import { POLICY, refusalFor } from './policy.js';
import { Work } from './work.js';

const MINUTE = 60 * 1000;
const WAIT_MS = 100;
// the lines a server sends for chat, "<Name> text", and for a whisper, "Name whispers to you: text"
const SENDER = /^<([^<>]*)> |^(?!<)([^]*?) whispers to you: /;

/** The check from executeCommand. With owners named and no access control, nothing runs. */
export function refusal(agent, command) {
    if (agent.access) return agent.access.refusal(command);
    if (agent_settings.only_chat_with?.length > 0) return 'Refused: access control is not running, so no command may run.';
    return undefined;
}

export class Access {
    /**
     * Opens access control. Always returns an object: if the guests can't be set up, only owners are heard.
     * @param agent its name says whose guests, current_speaker and current_turn whose turn it is
     * @param options all for tests: settings, now, log and the folder of access.json
     */
    static start(agent, options = {}) {
        const access = new Access(agent, options);
        access.work.watch(agent.actions);
        try {
            access.open(options);
        } catch (err) {
            access.log.error('Access control could not be started, so only the owner is heard:', err);
        }
        return access;
    }

    /** Use Access.start. */
    constructor(agent, { settings = agent_settings, now = Date.now, log = console } = {}) {
        this.agent = agent;
        this.settings = settings;
        this.now = now;
        this.log = log;
        this.store = null;
        this.work = new Work(agent, name => this.mayTalk(name));
        // what is heard is numbered, to tell whether a guest has spoken since an owner did
        this.heard = 0;
        this.owner_heard = new Map(); // by nameKey
        this.last_owner = 0;
        this.guest_heard = null; // {name, at}
        this.earlier = []; // messages answered along with a later one of the same sender
        this.stalled_at = 0; // when a turn of the bot's own was last stopped for a guest's words
        this.guest_asking = false;
        this.guests_waiting = 0;
        this.prompting = new AsyncLocalStorage(); // the turn a prompt is being written for
        this.timers = new Map();
    }

    open({ dir = path.join('./bots', this.agent.name) } = {}) {
        this.store = new GuestStore(path.join(dir, 'access.json'), { now: this.now, log: this.log });
        // what a guest said before a restart may still be in the history. A file that can't be read can't say
        if (this.store.held || this.store.broken) this.noteGuest(this.store.held ?? 'someone');
        for (const guest of this.store.list()) this.watch(guest);
    }

    get owners() {
        return this.settings.only_chat_with ?? [];
    }

    get enabled() {
        return this.owners.length > 0;
    }

    isOwner(name) {
        return this.owners.some(owner => nameKey(owner) === nameKey(name));
    }

    /** Whose turn a name stands for: 'owner', 'guest', 'self' (the bot's own or the system's) or 'stranger'. */
    role(name) {
        if (name === null || name === undefined || name === 'system' || name === this.agent.name) return 'self';
        if (!this.enabled || this.isOwner(name)) return 'owner';
        return this.store?.find(name) ? 'guest' : 'stranger';
    }

    /**
     * Who a message from the game is from, or null to ignore it. mineflayer reads a name out of the chat line with
     * loose patterns, which skip what comes before it: "<*Steve>" or "<Bo> Steve whispers to you:" arrive as "Steve".
     * So the whole sender is taken from the line, and it has to be the name mineflayer gave, or that name with the
     * dot a Bedrock bridge puts before it.
     * @param {string} username - as mineflayer gave it.
     * @param {any} line - the whole chat line.
     */
    sender(username, line) {
        if (!this.enabled) return username;
        const match = SENDER.exec(String(line ?? ''));
        const name = match?.[1] ?? match?.[2];
        if (name === username || (name === `.${username}` && validName(name))) return name;
        this.log.warn(`Access: ignored a message read as ${username}'s, since the chat line does not give it as theirs: ${line}`);
        return null;
    }

    /** Whether this player may be heard now. */
    mayTalk(name) {
        return !this.enabled || this.isOwner(name) || !!this.store?.find(name);
    }

    /** Whether a player's words reach the bot. What is heard is numbered, for turn(). */
    hears(name) {
        if (!this.enabled) return true;
        if (this.isOwner(name)) {
            this.ownerSpoke(name);
            return true;
        }
        const guest = this.store?.find(name);
        if (guest) this.noteGuest(guest.name);
        return !!guest;
    }

    ownerSpoke(name) {
        this.last_owner = ++this.heard;
        if (name) this.owner_heard.set(nameKey(name), this.last_owner);
        this.store?.hold(null);
    }

    noteGuest(name) {
        this.guest_heard = { name, at: ++this.heard };
        this.store?.hold(name);
    }

    /** The turn of a command picked in the MindServer page: the operator's, which counts as an owner speaking. */
    operatorTurn() {
        if (this.enabled) this.ownerSpoke();
        return { operator: true };
    }

    /**
     * Takes the messages that are answered along with a later one. A guest's words among them count as the latest,
     * or they would be acted on as the words of whoever spoke last.
     * @param {{source: string, message: string}[]} messages - all of them heard.
     * @param {string} last - who sent the message that gets the answer.
     */
    batched(messages, last) {
        for (const { source } of messages)
            if (!this.isOwner(source)) this.noteGuest(source);
        this.earlier = messages.filter(({ source }) => nameKey(source) === nameKey(last));
    }

    /**
     * What handleMessage keeps for one turn.
     * @param {string} speaker - who it answers, or the bot's name.
     * @param {string} message - what it answers.
     */
    turn(speaker, message) {
        const role = this.role(speaker);
        const turn = { speaker, guest: role === 'guest', self: role === 'self', refused: 0, stalled: false };
        if (role === 'owner') {
            // where the words it answers stand among what has been heard, and the words themselves
            turn.since = this.owner_heard.get(nameKey(speaker)) ?? 0;
            const theirs = this.earlier.filter(m => nameKey(m.source) === nameKey(speaker));
            this.earlier = this.earlier.filter(m => nameKey(m.source) !== nameKey(speaker));
            turn.words = [...theirs.map(m => m.message), message];
        }
        if (turn.self) turn.follows = this.work.takeInterrupted();
        return turn;
    }

    /**
     * The guest whose words hold this turn to a guest's limits, if any do. A command a player gave directly has no
     * turn, and no such limit.
     */
    heldBy(turn) {
        if (!turn || turn.operator || !this.guest_heard) return null;
        // the bot's own turn is free again once an owner speaks. An owner's turn answers what was said before
        const since = turn.self ? this.last_owner : turn.since;
        return this.guest_heard.at > since ? this.guest_heard.name : null;
    }

    /**
     * A guest's turn and anyone else's do not ask the model at once, since the later question throws the earlier
     * answer away: a guest waits for the others, and they wait for a guest's answer. The bot's own turns also let a
     * waiting guest go first, or a goal that asks again at once would keep them out for good.
     * @returns {Promise<boolean>} false if a guest was revoked or ran out of time while waiting.
     */
    async floor(turn) {
        const guest = !!turn?.guest;
        const taken = () => guest ? this.agent.prompting > 0
            : (this.agent.prompting > 0 && this.guest_asking) || (!!turn?.self && this.guests_waiting > 0);
        if (guest) this.guests_waiting++;
        try {
            while (taken()) await new Promise(resolve => setTimeout(resolve, WAIT_MS));
        } finally {
            if (guest) this.guests_waiting--;
        }
        this.guest_asking = guest;
        return !guest || this.mayTalk(turn.speaker);
    }

    /** Writes the model's answer for a turn, so that the prompt knows whose it is. */
    asking(turn, ask) {
        return this.prompting.run(turn, ask);
    }

    /** Whether long-term memory may go into the prompt being written: not for a guest, or after a guest's words. */
    mayRecall() {
        const turn = this.prompting.getStore();
        return !turn || !this.enabled || !(turn.guest || this.heldBy(turn));
    }

    /**
     * Why a command may not run for the current turn, as a sentence, or nothing if it may. Changes nothing.
     * @param {{commandName: string, args: any[]}} command
     */
    check({ commandName, args }) {
        if (!this.enabled) return undefined;
        const turn = this.agent.current_turn;
        const speaker = this.agent.current_speaker;
        const role = turn?.operator ? 'owner' : this.role(speaker);
        const held = this.heldBy(turn);
        // the words of someone who is gone start nothing: the bot's own turn waits for an owner
        if (role === 'self' && held && !this.mayTalk(held) && POLICY[commandName]?.body)
            return `Refused: ${held} has spoken since ${this.owners[0]} did and is not a guest now, so I start nothing on my own. Ask ${this.owners[0]}.`;
        return refusalFor(commandName, {
            role, speaker, args, held, owners: this.owners, busy: this.work.busy(), words: turn?.words,
        });
    }

    /** The one check every command passes, from executeCommand. */
    refusal(command) {
        const refused = this.check(command);
        if (!refused) return undefined;
        console.log(`Access: ${command.commandName} for ${this.agent.current_speaker} was refused.`);
        this.countRefusal(this.agent.current_turn, refused);
        return refused;
    }

    // the model is asked again at once after a command, so a turn that only meets refusals has to end: one of the
    // bot's own at the first, with nobody waiting on it, and a guest's at the third
    countRefusal(turn, refused) {
        if (!turn || turn.operator) return;
        turn.refused++;
        if (!turn.self && !(turn.guest && turn.refused >= 3)) return;
        turn.stalled = true;
        const held = turn.self && this.heldBy(turn);
        if (!held) {
            turn.notice = refused;
            return;
        }
        // said once, and the goal waits until an owner speaks
        if (!this.waiting()) turn.notice = `I have left a step undone: ${held} has spoken since ${this.owners[0]} did. Say anything and I will go on.`;
        this.stalled_at = ++this.heard;
    }

    /** Whether the bot's goal waits for an owner. */
    waiting() {
        return this.stalled_at > this.last_owner;
    }

    /** Runs a command so that an action it starts is recorded as the right person's. */
    run({ commandName }, perform) {
        if (commandName === '!stop') this.work.dropAll();
        return this.work.as(this.askerOf(commandName), perform);
    }

    // the guest an action of this command would be for, or null
    askerOf(commandName) {
        const turn = this.agent.current_turn;
        const speaker = this.agent.current_speaker;
        if (turn?.operator) return null;
        const role = this.role(speaker);
        if (role === 'guest') return speaker;
        // the bot's own turn may be carrying on what a guest asked for
        if (role === 'self' && POLICY[commandName]?.guest) return turn?.follows ?? this.heldBy(turn);
        return null;
    }

    /** True while the running or a waiting action was asked for by a guest. */
    guestWork() {
        return this.work.guest();
    }

    /** Who an answer is whispered to: the owners, and the guests who are in the game. */
    listeners() {
        const online = Object.keys(this.agent.bot?.players ?? {});
        const guests = (this.store?.list() ?? [])
            .map(guest => online.find(name => nameKey(name) === nameKey(guest.name)))
            .filter(Boolean);
        return [...this.owners, ...guests];
    }

    allow(name, minutes = DEFAULT_MINUTES) {
        if (!this.store) return { ok: false, error: 'guests could not be set up when I started.' };
        if (validName(name) && this.isOwner(name)) return { ok: false, error: `${name} is an owner already.` };
        // the bot itself, and the name its system messages come under
        if (validName(name) && [this.agent.name, 'system'].map(nameKey).includes(nameKey(name)))
            return { ok: false, error: `${name} cannot be a guest.` };
        const granted = this.store.grant(name, minutes);
        if (granted.ok) this.watch(granted);
        return granted;
    }

    /** Ends a guest's time, and stops what they asked for. */
    async revoke(name) {
        if (!this.store) return { ok: false, error: 'guests could not be set up when I started.' };
        const done = this.store.revoke(name);
        if (!done.revoked) return done;
        clearTimeout(this.timers.get(nameKey(name)));
        return { ...done, stopped: await this.work.stop(name) };
    }

    // when a grant runs out, what its guest still has running is stopped: a follow would otherwise go on for good
    watch({ name, until }) {
        clearTimeout(this.timers.get(nameKey(name)));
        const timer = setTimeout(() => {
            this.work.stop(name).catch(err => this.log.warn(`Access: could not stop what ${name} had running:`, err));
        }, Math.max(0, until - this.now()));
        timer.unref?.();
        this.timers.set(nameKey(name), timer);
    }

    /** The guests, with the whole minutes each has left. */
    guests() {
        return (this.store?.list() ?? []).map(({ name, until }) => ({ name, minutes: Math.ceil((until - this.now()) / MINUTE) }));
    }
}
