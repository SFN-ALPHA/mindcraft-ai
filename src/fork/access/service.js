// Who the bot listens to, as the rest of the bot sees it, as agent.access. The owners are the names in
// only_chat_with; a guest is a player an owner let in for a time. Everything here fails closed.
// With no owners named, access control is off and upstream's behaviour stands. See docs/design/access.md.
//
// A model can repeat anything in its prompt, so a guest's prompt holds their own part of the conversation only: mark()
// records it as it is added, and visible() and reader() leave out the rest when a guest's prompt is written.
//
// Three things decide what happens with several people in one conversation:
// - words: History.add reports every player's words to said(), so they are numbered in the order the model reads
//   them, however they got there. A turn is held to a guest's limits when a guest's words came after the owner's.
//   The owners' latest words are kept: a change of who is heard goes by them, whichever turn acts on them.
// - work (work.js): who each action is for.
// - the floor: who may ask the model next.

import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import agent_settings from '../../agent/settings.js';
import { DEFAULT_MINUTES, GuestStore, nameKey, validName } from './store.js';
import { POLICY, mentions, refusalFor } from './policy.js';
import { Work } from './work.js';

const MINUTE = 60 * 1000;
const WAIT_MS = 100;
const TYPED_MS = 1000; // between the commands a guest types
// how long the owner's words count for a turn that did not start with them: room for a slow answer and a short command,
// and what keeps a long chore or a goal from coming back to an old order
const LATE_MS = 2 * MINUTE;
// the lines a server sends for chat, "<Name> text", and for a whisper, "Name whispers to you: text"
const SENDER = /^<([^<>]*)> |^(?!<)([^]*?) whispers to you: /;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const keyOf = (name) => nameKey(String(name).trim()); // of a name as a command gives it
// a command and what it is about: "follow Alex" and "follow Steve" are different pieces of work
const subject = (commandName, args) => `${commandName} ${JSON.stringify(args?.[0] ?? null)}`;

/** Runs what takes a chat message into the conversation, so that History.add's words are known to be that message's. */
export function taking(agent, message, take) {
    return agent.access ? agent.access.incoming.run(message, take) : take();
}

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
        this.work = new Work(agent, { allowed: name => this.hears(name), now: () => this.now() });
        // words: numbered in the order they are in the conversation
        this.stamp = 0;
        this.owner_at = 0; // the latest words of an owner's, or command an owner gave
        this.owner_words_at = 0; // the latest words of an owner's
        // those of the last LATE_MS: {text, at: where the model reads them, sent: when they came in, time}
        this.owner_said = [];
        this.used = new Map(); // by nameKey, how far into the conversation a model's grant has acted on what was said of them
        this.let_in = new Map(); // by nameKey, when a command typed or picked last let them in
        this.revoked = new Map(); // by nameKey, when they were last revoked
        this.guest_words = null; // {name, at}: the latest words of a guest's
        this.paused_at = 0; // when a step of the bot's own was last left undone for a guest's words
        this.earlier = []; // messages answered along with a later one of the same sender
        // the floor
        this.writer = null; // whose answer the model is writing, or wrote last: 'owner', 'guest' or 'own'
        this.owners_waiting = 0;
        this.line = []; // the other turns waiting to ask, of guests and of the bot's own, in the order they came
        this.inbox = new Map(); // by nameKey, guests being answered: what they said next, or null
        this.acting = new Map(); // by nameKey: for the turn about to be made, called when it sets about doing something
        this.chores = new Map(); // by nameKey: the guest's turn that last did
        this.typed_at = new Map(); // by nameKey
        this.prompting = new AsyncLocalStorage(); // the turn a prompt is being written for, or a guest's command is running for
        this.incoming = new AsyncLocalStorage(); // the chat message being taken into the conversation
        this.timers = new Map();
    }

    open({ dir = path.join('./bots', this.agent.name) } = {}) {
        this.store = new GuestStore(path.join(dir, 'access.json'), { now: this.now, log: this.log });
        // what a guest said before a restart may still be in the history. A file that can't be read can't say
        if (this.enabled && (this.store.held || this.store.broken))
            this.guest_words = { name: this.store.held ?? 'someone', at: ++this.stamp };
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
    hears(name) {
        return !this.enabled || this.isOwner(name) || !!this.store?.find(name);
    }

    /**
     * Called by History.add for every player's words. Whoever is not an owner counts as a guest.
     * @param {string} name - who the words are.
     * @param {string} [text] - what they wrote, if these are their own words and not what their turn added.
     */
    said(name, text) {
        if (!this.enabled) return;
        if (this.ownerWords(name)) {
            this.ownerSpoke();
            this.owner_words_at = this.stamp;
            // kept only under an owner's own name: the operator has the command itself to pick
            if (text && this.isOwner(name)) this.keep(name, text);
            return;
        }
        this.guest_words = { name, at: ++this.stamp };
        this.store?.hold(name);
    }

    // an owner's, or the page operator's, giving a command that goes into the conversation
    ownerWords(name) {
        return this.isOwner(name) || (!!this.agent.current_turn?.operator && name === this.agent.current_speaker);
    }

    // an owner's words, for the changes of who is heard that they may lead to. A chat message counts as said when it came
    // in, though it may reach the conversation only after it has waited
    keep(name, text) {
        const incoming = this.incoming.getStore();
        const message = incoming && !incoming.words && nameKey(incoming.source) === nameKey(name) ? incoming : null;
        const words = { text, at: this.stamp, sent: message?.sent ?? this.stamp, time: this.now() };
        if (message) message.words = words;
        this.owner_said = this.owner_said.filter(old => this.now() - old.time <= LATE_MS);
        this.owner_said.push(words);
    }

    /** Where the talk is now, to ask later whether an owner has spoken since. */
    position() {
        return this.stamp;
    }

    // what came in before the position and was only read after it does not count: it can't answer what was said there
    spokenSince(position) {
        if (!this.enabled) return true;
        if (!(this.owner_words_at > position)) return false;
        const last = this.owner_said.at(-1);
        return last?.at !== this.owner_words_at || last.sent > position;
    }

    /** The moment a chat message came in, before it is translated, gathered or made to wait. */
    arrived() {
        return ++this.stamp;
    }

    ownerSpoke() {
        this.owner_at = ++this.stamp;
        this.store?.hold(null);
    }

    /**
     * The turn of a command given directly: none, but for the operator's. An owner who gives one has spoken, unless it
     * takes a guest's time away: that guest's words are still the latest.
     */
    commandTurn(source, operator, command) {
        if (this.enabled && command !== '!revokeUser' && (operator || this.isOwner(source))) this.ownerSpoke();
        return operator ? { operator: true } : null;
    }

    /** Whether a command a guest typed is taken: one a second, and the others are dropped without an answer. */
    takesCommand(name) {
        const key = nameKey(name);
        if (this.now() - (this.typed_at.get(key) ?? -Infinity) < TYPED_MS) return false;
        this.typed_at.set(key, this.now());
        return true;
    }

    /** Whether a typed command's arguments may be written where the model reads them as the bot's own. */
    trusts(source) {
        return !this.enabled || this.isOwner(source);
    }

    /**
     * Answers a guest's messages one at a time, so that a guest can't queue up work for the model: while one waits or
     * is being answered, only the latest of what they say next is kept. A turn that has set about doing something is
     * no longer being answered, or a guest could not ask for it to stop.
     * @param {(message: string) => Promise<any>} answer - resolves when the turn is over.
     * @param {number} delay - how long a message is gathered for, as anyone's is: an owner who speaks in that time
     *     goes first.
     */
    async fromGuest(name, message, answer, delay = 0) {
        const key = nameKey(name);
        const waiting = this.inbox.has(key);
        this.inbox.set(key, message);
        if (waiting) return;
        try {
            while (this.inbox.get(key) !== null) {
                await sleep(delay);
                const next = this.inbox.get(key);
                this.inbox.set(key, null);
                if (!this.hears(name)) break;
                const acted = new Promise(resolve => this.acting.set(key, resolve));
                const answered = Promise.resolve(answer(next)).catch(err => this.log.error('Error handling message:', err));
                await Promise.race([answered, acted]);
            }
        } finally {
            this.inbox.delete(key);
        }
    }

    /**
     * Takes the messages that are answered along with a later one.
     * @param {{source: string, message: string}[]} messages
     * @param {string} last - who sent the message that gets the answer.
     */
    batched(messages, last) {
        this.earlier = messages.filter(({ source }) => nameKey(source) === nameKey(last));
    }

    /**
     * What handleMessage keeps for one turn.
     * @param {string} speaker - who it answers, or the bot's name.
     */
    turn(speaker) {
        const role = this.role(speaker);
        const kind = role === 'self' ? 'own' : role === 'owner' ? 'owner' : 'guest';
        const turn = { speaker, kind, from: this.stamp, refused: 0 };
        if (kind === 'guest') {
            turn.acted = this.acting.get(nameKey(speaker));
            this.acting.delete(nameKey(speaker));
        }
        if (kind === 'owner') {
            // the messages it starts with, theirs answered along with this one and this one: their words count for it
            // however long it runs
            const theirs = this.earlier.filter(m => nameKey(m.source) === nameKey(speaker));
            this.earlier = this.earlier.filter(m => nameKey(m.source) !== nameKey(speaker));
            turn.own = [...theirs, this.incoming.getStore()].filter(Boolean);
        }
        return turn;
    }

    /**
     * The guest whose words hold this turn to a guest's limits, if any do. A command a player gave directly has no
     * turn, and no such limit.
     * @param {number} [answered] - where the owner's words that a command goes by are in the conversation, if it does.
     */
    heldBy(turn, answered) {
        if (!turn || turn.operator || turn.kind === 'guest') return null;
        // the bot's own turn is free once any owner speaks. An owner's turn answers what was said before it
        const since = answered ?? (turn.kind === 'own' ? this.owner_at : turn.from);
        // what the model had read when it was asked for the answer: words added while it wrote are for the next one
        const latest = turn.read === undefined ? this.guest_words : turn.read;
        return latest?.at > since ? latest.name : null;
    }

    /**
     * Waits until this turn may ask the model, and an owner's or a guest's until it may put its words in the
     * conversation. A newer question throws away the answer being written, so: an owner waits only for a guest's
     * answer; a guest's and the bot's own turns wait for any answer and for an owner, and then for each other in the
     * order they came, so that one that asks again and again does not shut the others out.
     * @returns {Promise<boolean>} false if the turn is over: a guest who is one no longer, or whose later turn has set
     *     about something else, or an event of the bot's own that an owner has spoken since (turn.overtaken).
     */
    async floor(turn) {
        if (!turn || !this.enabled) return true;
        // the bot's own turn puts its message in the conversation when it happens, and only waits to ask
        if (turn.kind === 'own' && !turn.added) {
            Object.assign(turn, { added: true, from: this.stamp });
            return true;
        }
        const taken = () => {
            const writing = this.agent.prompting > 0;
            if (turn.kind === 'owner') return writing && this.writer === 'guest';
            // an owner whose message is being gathered, or waiting, goes first
            return writing || this.owners_waiting > 0 || !!this.agent.player_message_timer || this.line[0] !== turn;
        };
        if (turn.kind === 'owner') this.owners_waiting++;
        else this.line.push(turn);
        try {
            while (taken()) await sleep(WAIT_MS);
        } finally {
            if (turn.kind === 'owner') this.owners_waiting--;
            else this.line.splice(this.line.indexOf(turn), 1);
        }
        if (turn.kind === 'own') {
            // old news, as it is with nobody else about, where the owner's question throws its answer away
            turn.overtaken = !turn.asked && this.owner_words_at > turn.from;
            return !turn.overtaken;
        }
        if (turn.kind === 'guest')
            return this.hears(turn.speaker) && !(turn.chore && this.chores.get(nameKey(turn.speaker)) !== turn);
        // what it answers goes into the conversation now: words added from here on came after
        if (!turn.added) Object.assign(turn, { added: true, from: this.stamp });
        return true;
    }

    // The owners' words naming this player that a turn may still change who is heard by: read by the model for this
    // request, and sent after any revoke of the player. To let them in, no grant may have acted on them either; to end
    // their time that does not matter, or an order to stop later would be lost. In the order the model read them
    namedFor(turn, name, narrows) {
        const key = keyOf(name);
        const used = narrows ? 0 : this.used.get(key) ?? 0;
        const since = Math.max(this.revoked.get(key) ?? 0, narrows ? 0 : this.let_in.get(key) ?? 0);
        return this.wordsFor(turn).filter(words => words.at <= turn.seen && words.at > used && words.sent > since
            && mentions(words.text, name)).sort((a, b) => a.at - b.at);
    }

    // what the turn started with, whatever its age, and what any owner has said lately
    wordsFor(turn) {
        const own = (turn.own ?? []).map(message => message.words).filter(Boolean);
        return [...own, ...this.owner_said.filter(words => this.now() - words.time <= LATE_MS)];
    }

    // a grant acts on what has been said of the player, and no turn, the same one neither, lets them in on it again. A
    // model's grant acts on what its turn had read. One typed or picked answers all that was sent before it, some of
    // which may still wait to reach the conversation
    useUp(name) {
        const turn = this.agent.current_turn;
        if (turn?.kind) this.used.set(keyOf(name), turn.seen);
        else this.let_in.set(keyOf(name), ++this.stamp);
    }

    /** Writes the model's answer for a turn, so that the prompt knows whose it is. */
    asking(turn, ask) {
        if (turn) {
            Object.assign(turn, { asked: true, read: this.guest_words, seen: this.stamp });
            this.writer = turn.kind;
        }
        return this.prompting.run(turn, ask);
    }

    /** Whether long-term memory may go into the prompt being written: not for a guest, or after a guest's words. */
    mayRecall() {
        const turn = this.prompting.getStore();
        return !turn || !this.enabled || !(turn.kind === 'guest' || this.heldBy(turn));
    }

    /** The guest the prompt being written is for, or null: then it may hold the whole conversation and its summary. */
    reader() {
        const turn = this.prompting.getStore();
        return turn?.kind === 'guest' ? turn.speaker : null;
    }

    /**
     * Marks an entry of the conversation, as it is added, with the guest it belongs to, who alone of the guests is shown
     * it again: none for an owner's words or the page's, nor with access control off.
     * @param {Object} entry - as History keeps it.
     * @param {string|null} by - who said it, or the guest whose turn added it.
     * @param {Object} [turn] - the one that adds it, if a turn does.
     */
    mark(entry, by, turn) {
        if (!by || !this.enabled) return;
        if (turn?.kind !== 'guest') {
            if (!this.ownerWords(by)) entry.guest = by;
            return;
        }
        // a guest's own turn adds theirs, whatever the page does meanwhile under their name
        entry.guest = turn.speaker;
        if (entry.role === 'user') turn.question = entry;
    }

    /** The entries of the conversation that the prompt being written may hold: for a guest, their own only. */
    visible(entries) {
        const turn = this.prompting.getStore();
        if (turn?.kind !== 'guest') return entries;
        // one with no mark, as all that was saved before there were marks, is no guest's
        const theirs = entries.filter(({ guest }) => guest && nameKey(guest) === nameKey(turn.speaker));
        // summarising may have taken what they asked while the turn ran, and the model has to know what it answers
        return turn.question && !theirs.includes(turn.question) ? [turn.question, ...theirs] : theirs;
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
        // a change of who is heard goes by the owners' words, whichever turn they started: a newer question throws away
        // the answer being written, so the one that acts on them need not be theirs
        const { ownerOnly, narrows } = POLICY[commandName] ?? {};
        const named = turn?.kind && turn.kind !== 'guest' && ownerOnly ? this.namedFor(turn, args[0], narrows) : [];
        // and is judged from those words on: only a guest who spoke after them holds it back
        const held = this.heldBy(turn, named.at(-1)?.at);
        // the words of someone who is gone start nothing: the bot's own turn waits for an owner, unless it is going
        // back to work that was not that guest's
        if (role === 'self' && held && !this.hears(held) && POLICY[commandName]?.body
            && this.work.carriesOn(subject(commandName, args))?.guest !== null)
            return `Refused: ${held} has spoken since ${this.owners[0]} did and is not a guest now, so I start nothing on my own. Ask ${this.owners[0]}.`;
        const refused = refusalFor(commandName, {
            role, speaker, args, held, owners: this.owners, busy: this.work.busy(),
            words: turn?.kind && named.map(words => words.text),
        });
        return refused && (this.whyNot(commandName, args[0], role, turn, named) ?? refused);
    }

    // A change of who is heard may be refused for more than want of the owner asking: it may be so already, as when the
    // same words have been acted on, or a revoke may have come after they asked. Then that is said instead
    whyNot(commandName, name, role, turn, named) {
        if (!POLICY[commandName]?.ownerOnly || (role !== 'owner' && role !== 'self')) return undefined;
        const key = keyOf(name);
        const guest = this.guests().find(g => nameKey(g.name) === key);
        if (commandName === '!revokeUser') return guest ? undefined : `${name} is not a guest.`;
        if (guest)
            return `${guest.name} is a guest already, with ${guest.minutes} minute${guest.minutes === 1 ? '' : 's'} left, `
                + `so nothing has changed. To change how long, ${this.owners[0]} has to name them again.`;
        const revoked = this.revoked.get(key);
        if (turn?.kind && !named.length && this.wordsFor(turn).some(words => words.sent <= revoked && mentions(words.text, name)))
            return `Refused: ${name} has been revoked since ${this.owners[0]} asked for that. ${this.owners[0]} has to ask again.`;
        return undefined;
    }

    /** The one check every command passes, from executeCommand. */
    refusal(command) {
        const refused = this.check(command);
        if (!refused) return undefined;
        console.log(`Access: ${command.commandName} for ${this.agent.current_speaker} was refused.`);
        this.countRefusal(this.agent.current_turn, refused);
        return refused;
    }

    // the model is asked again at once after a command, so a turn ends at its third refusal, and one of the bot's
    // own, with nobody waiting on it, at its first. turn.end is what to say then
    countRefusal(turn, refused) {
        if (!turn || turn.operator) return;
        if (++turn.refused < 3 && turn.kind !== 'own') return;
        turn.end = refused;
        const held = turn.kind === 'own' && this.heldBy(turn);
        if (!held) return;
        // said once, and the goal waits until an owner speaks
        turn.end = this.waiting() ? ''
            : `I have left a step undone: ${held} has spoken since ${this.owners[0]} did. Say anything and I will go on.`;
        this.paused_at = ++this.stamp;
    }

    /** Whether the bot's goal waits for an owner. */
    waiting() {
        return this.paused_at > this.owner_at;
    }

    /** Runs a command so that an action it starts is recorded as the right person's. */
    run({ commandName, args }, perform) {
        const turn = this.agent.current_turn;
        // a turn that sets about doing something has been answered: the guest's next message is read, to say stop with
        if (turn?.kind === 'guest' && POLICY[commandName]?.body) {
            this.chores.set(nameKey(turn.speaker), turn);
            turn.chore = true;
            turn.acted?.();
        }
        const role = turn?.operator ? 'owner' : this.role(this.agent.current_speaker);
        let guest = role === 'guest' ? this.agent.current_speaker : null;
        // a guest's stop, or one a guest's words may have asked for, ends the guests' work and nothing else
        const stopper = guest ?? this.heldBy(turn);
        if (commandName === '!stop' && stopper) return this.work.stopGuests(stopper).then(() => 'Agent stopped.');
        if (commandName === '!stop' || commandName === '!endGoal') this.work.drop();
        // what the bot starts on its own after a guest's words is that guest's, unless it is going back to other work
        if (role === 'self' && POLICY[commandName]?.guest) guest = this.heldBy(turn);
        const work = () => this.work.as({ guest, held: !guest && !!stopper, own: role === 'self', what: subject(commandName, args) },
            perform);
        // what a guest's command asks a model, as !lookAt does, is asked as on a guest's turn, though it was typed. Any
        // other command drops a guest's turn that it may have been started under
        const asker = role !== 'guest' ? undefined : turn?.kind === 'guest' ? turn : { kind: 'guest', speaker: guest };
        return this.prompting.run(asker, work);
    }

    /** True exactly while the action now running was asked for by a guest. */
    guestWork() {
        return this.work.guest();
    }

    /** False while the action now running may not use the owner's work areas: a guest asked for it, or may have. */
    mayUseWorkAreas() {
        return !this.work.guest() && !this.work.held();
    }

    /**
     * Who a reply is whispered to: the owners, and with them the guest it answers, while they are one and in the game.
     * Goes by the source the reply was made for: another turn may have taken current_speaker since.
     * @param {string} [source] - who is being answered; none for what the bot says of itself.
     * @returns {string[]}
     */
    audience(source) {
        const guest = this.role(source) === 'guest' && this.listed(source);
        return guest ? [...this.owners, guest] : [...this.owners];
    }

    // a player's name as the game lists it, if they are in it: a whisper under another spelling finds nobody
    listed(name) {
        return Object.keys(this.agent.bot?.players ?? {}).find(player => nameKey(player) === nameKey(name));
    }

    /** Whispers to a player, if they are in the game. A whisper that fails is only logged. */
    tell(name, sentence) {
        try {
            const player = this.listed(name);
            if (player) this.agent.bot.whisper(player, sentence);
        } catch (err) {
            this.log.warn(`Access: could not whisper to ${name}:`, err);
        }
    }

    allow(name, minutes = DEFAULT_MINUTES) {
        if (!this.store) return { ok: false, error: 'guests could not be set up when I started.' };
        if (validName(name) && this.isOwner(name)) return { ok: false, error: `${name} is an owner already.` };
        // the bot itself, and the name its system messages come under
        if (validName(name) && [this.agent.name, 'system'].map(nameKey).includes(nameKey(name)))
            return { ok: false, error: `${name} cannot be a guest.` };
        const granted = this.store.grant(name, minutes);
        if (granted.ok) {
            this.useUp(name);
            this.watch(granted);
        }
        return granted;
    }

    /** Ends a guest's time, and stops what they asked for. */
    async revoke(name) {
        if (!this.store) return { ok: false, error: 'guests could not be set up when I started.' };
        // final for all that was said before it, whether or not they are a guest yet
        this.revoked.set(keyOf(name), ++this.stamp);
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
