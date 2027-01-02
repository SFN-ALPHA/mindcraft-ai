// What of the model's reply is said in the chat, and in what pieces.

// mineflayer's own limit on a chat packet, header included
const CHAT_LIMIT = 256;

// how much of a command's result is said when the model says nothing of it
const RESULT_LIMIT = 200;

// commands this fork adds that move the bot, which upstream's list of actions does not hold: isAction asks here too
export const SLOW_FORK_COMMANDS = ['!goToPlace', '!scanStorage', '!countChest', '!auditStorage', '!storeIn', '!takeFrom',
    '!runStoragePlan', '!storeItems', '!fetchItems',
    '!placeExact', '!repairBuild', '!patrol', '!getMaterials'];

// the tags of the tool-call formats models are trained on
const TOOL_MARKUP = /<\/?(?:tool_call|tool_use|function_call|tool_response)\b[^<>]*>|<function=|<\/function>|<parameter=/i;

export const TOOL_MARKUP_NOTICE = 'Your last reply was not sent and nothing ran: the command in it was not written as a command block. ' +
    'Give it again in the documented format, at the end of your reply:\n```command\n{"name": "commandName", "params": {}}\n```';

/**
 * Cuts a whisper into parts that each fit in one chat packet. mineflayer cuts a long one wherever the length ends,
 * inside a word too.
 * @param {string} message - on one line.
 * @param {string} username - who it is whispered to, whose name takes room in every part.
 * @param {number} [limit] - characters a chat packet holds.
 * @returns {string[]} the parts in order; none for an empty message.
 */
export function splitWhisper(message, username, limit = CHAT_LIMIT) {
    return cut(message, Math.max(1, limit - `/tell ${username} `.length));
}

/**
 * The packets of a message said in open chat, as splitWhisper cuts a whisper. A command stays whole, as mineflayer
 * sends it.
 */
export function splitChat(message, limit = CHAT_LIMIT) {
    return message.startsWith('/') ? [message] : cut(message, limit);
}

function cut(message, room) {
    const parts = [];
    let rest = message;
    while (rest.length > room) {
        let cut = rest.lastIndexOf(' ', room);
        if (cut <= 0) {
            cut = room;
            // not between the two halves of one character
            if (cut > 1 && /[\uD800-\uDBFF]/.test(rest[cut - 1])) cut--;
        }
        parts.push(rest.substring(0, cut).trimEnd());
        rest = rest.substring(cut).trimStart();
    }
    parts.push(rest);
    return parts.filter(part => part);
}

// A vanilla server counts 20 for a message, takes 1 off a tick and kicks above 200: about eleven messages at once.
// Six leaves room for the few lines that do not go through the queue
const BURST = 6;
const GAP_MS = 1100;

/**
 * Sends messages in the order given, and no faster than a server takes them: the first few of a burst at once, then
 * one every `gap`. The allowance for a burst comes back one per `gap`. Nothing is dropped. Whispers that are waiting
 * for one player share a packet where they fit, so a busy minute does not leave the answers a long way behind.
 */
export class Pacer {
    /** @param {Object} [options] - for tests: timers, now and log. */
    constructor({ burst = BURST, gap = GAP_MS, timers = { setTimeout }, now = Date.now, log = console } = {}) {
        Object.assign(this, { burst, gap, timers, now, log });
        this.allowed = burst;
        this.counted = now();
        this.queue = [];
        this.waiting = false;
    }

    /**
     * @param {(text?: string) => void} send - sends the message; given the text when there is a `joins`.
     * @param {{to: string, text: string, room: number}} [joins] - a whisper: who to, its text, and how much one
     * packet to them holds. Waiting texts to one player are sent as one, a space between them, in their order.
     */
    push(send, joins = null) {
        this.queue.push({ send, ...joins });
        if (!this.waiting) this.drain();
    }

    // the head of the queue, with the texts behind it that are for the same player and fit in its packet
    take() {
        const head = this.queue.shift();
        if (head.to === undefined) return head;
        for (let i = 0; i < this.queue.length; i++) {
            const next = this.queue[i];
            if (next.to !== head.to) continue;
            // the first that does not fit ends it: a later one sent ahead of it would be out of order
            if (head.text.length + 1 + next.text.length > head.room) break;
            head.text += ` ${next.text}`;
            this.queue.splice(i--, 1);
        }
        return head;
    }

    drain() {
        const now = this.now();
        this.allowed = Math.min(this.burst, this.allowed + Math.max(0, now - this.counted) / this.gap);
        this.counted = now;
        while (this.queue.length && this.allowed >= 1) {
            this.allowed--;
            try {
                const next = this.take();
                next.send(next.text);
            } catch (err) {
                this.log.warn('Could not send a chat message:', err);
            }
        }
        this.waiting = this.queue.length > 0;
        if (this.waiting) this.timers.setTimeout(() => this.drain(), this.gap);
    }
}

const pacers = new WeakMap();

/** Gives a bot a queue of its own making: the tests' stand-in bots take everything at once. */
export function setPacer(bot, pacer) {
    pacers.set(bot, pacer);
}

function pacerOf(bot) {
    if (!pacers.has(bot)) pacers.set(bot, new Pacer());
    return pacers.get(bot);
}

/** Sends through the one queue of this bot, whoever the message is for: the server counts them together. */
export function paced(bot, send) {
    pacerOf(bot).push(send);
}

/** Whispers one part of splitWhisper through the bot's queue, where it may share a packet with others to that player. */
export function pacedWhisper(bot, username, part) {
    const room = Math.max(1, (bot.chatLengthLimit ?? CHAT_LIMIT) - `/tell ${username} `.length);
    pacerOf(bot).push((text) => bot.whisper(username, text), { to: username, text: part, room });
}

/**
 * What is said of a command's result when the reply that should tell it is empty: its first line, since a query's can
 * run to pages.
 */
export function resultSentence(result) {
    const line = String(result).trim().split('\n')[0].trim();
    if (line.length <= RESULT_LIMIT) return line;
    const cut = line.lastIndexOf(' ', RESULT_LIMIT - 3);
    return line.substring(0, cut > 0 ? cut : RESULT_LIMIT - 3).trimEnd() + '...';
}

/** True if a reply holds a command written as a tool call, which runs nothing. */
export function hasToolMarkup(reply) {
    return TOOL_MARKUP.test(reply);
}

/**
 * Whether the text the model wrote before a command is left unsaid. A command that answers at once is followed by a
 * reply that says what came of it, and text ahead of it announces that before it is known, then says it twice.
 * @param {Object} command - from parseCommandBlock.
 * @param {boolean} action - what isAction says of it.
 * @param {boolean} askedAgain - the model gets another reply in this turn: without one the text is all that is heard.
 */
export function holdsTextBack(command, action, askedAgain) {
    return askedAgain && !command.error && !action && !SLOW_FORK_COMMANDS.includes(command.commandName);
}
