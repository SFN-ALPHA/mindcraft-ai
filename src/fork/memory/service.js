// The agent's long-term memory, as the rest of the bot sees it: one store per bot, for every world it plays in.
// No method throws or rejects: a memory failure must not break a chat turn or stop the bot. Each kind of failure
// is logged once, and the bot carries on without what failed.

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import agent_settings from '../../agent/settings.js';
import { getKey as readKey, hasKey as haveKey } from '../../utils/keys.js';
import { MemoryStore } from './store.js';
import { createEmbedder } from './embedder.js';
import { fillMissingEmbeddings } from './embed_fill.js';
import { formatRecall, recallQuery } from './recall.js';

export const WORLD_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const COORDINATES = /^(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)[\s,]+(-?\d+(?:\.\d+)?)$/;
const DAY = 24 * 60 * 60 * 1000;
const EMBED_BUDGET_MS = 1500;
const MIN_SIMILARITY = 0.5;
const PINNED_LIMIT = 8;
const HIT_LIMIT = 5;
const NEARBY_BLOCKS = 48; // how far places are looked for
const RIGHT_HERE_BLOCKS = 16; // how near a place is shown for being near, whatever was said
const FILL_BATCH = 50;

export class AgentMemory {
    /**
     * Opens the agent's memory. Always returns an object: if the memory can't be used it is disabled, and
     * `reason` says why.
     * @param agent its name says whose memory, its bot where it is
     * @param options all for tests: settings, profile, the folder of the database, getKey and hasKey, now,
     *     embedder (null for none), budget_ms for the query's vector, and log
     */
    static start(agent, options = {}) {
        const memory = new AgentMemory(agent, options);
        try {
            memory.open(options);
        } catch (err) {
            memory.disable(`it could not be opened (${err.message})`);
            memory.log.error('Long-term memory could not be opened, running without it:', err);
        }
        return Promise.resolve(memory);
    }

    /** Use AgentMemory.start. */
    constructor(agent, { settings = agent_settings, now = Date.now, budget_ms = EMBED_BUDGET_MS, log = console } = {}) {
        this.agent = agent;
        this.settings = settings;
        this.now = now;
        this.budget_ms = budget_ms;
        this.log = log;
        this.store = null;
        this.embedder = null;
        this.world = null;
        this.reason = 'it has not started';
        this.session = randomUUID();
        this.warned = new Set();
        this.notices = [];
        this.timer = null;
        this.filling = Promise.resolve();
        this.maintaining = Promise.resolve();
    }

    open({ profile = this.agent.prompter?.profile, dir = path.join('./bots', this.agent.name), getKey = readKey,
        hasKey = haveKey, embedder }) {
        if (this.settings.long_term_memory === false)
            return this.disable('long_term_memory is false in the settings');
        const world = this.settings.world;
        if (typeof world !== 'string' || !WORLD_NAME.test(world)) {
            this.disable('the world setting is missing or invalid');
            this.log.warn('Long-term memory is off: set "world" in settings.js or SETTINGS_JSON to a name for the ' +
                'world this run is in (up to 48 of a-z, 0-9, _ and -, starting with a letter or digit).');
            return;
        }
        this.store = MemoryStore.open(path.join(dir, 'memory.db'), { world, now: this.now });
        this.world = world;
        this.reason = null;
        if (this.store.recovery) this.noteRecovery(this.store.recovery);

        this.embedder = embedder !== undefined ? embedder : this.makeEmbedder(profile, getKey, hasKey);
        this.maintaining = this.maintain();
        this.timer = setInterval(() => { this.maintaining = this.maintain(); }, DAY);
        this.timer.unref();
        this.fill();
    }

    disable(reason) {
        this.close();
        this.reason = reason;
    }

    get enabled() {
        return this.store !== null;
    }

    makeEmbedder(profile, getKey, hasKey) {
        const config = profile?.memory_embedding;
        if (!config) return null;
        return this.guard('set up the embedding model', () => {
            const key_name = config.key_name ?? 'EMBEDDING_API_KEY';
            const key = hasKey(key_name) ? getKey(key_name) : null;
            return createEmbedder({ url: config.url, model: config.model, key });
        }, null);
    }

    warnOnce(what, err) {
        if (this.warned.has(what)) return;
        this.warned.add(what);
        this.log.warn(`Long-term memory: could not ${what}:`, err);
    }

    guard(what, run, fallback) {
        try {
            return run();
        } catch (err) {
            this.warnOnce(what, err);
            return fallback;
        }
    }

    // for the wrappers that answer { ok: true, ... } or { ok: false, error }
    attempt(what, run) {
        if (!this.store) return { ok: false, error: this.reason };
        try {
            return { ok: true, ...run() };
        } catch (err) {
            this.warnOnce(what, err);
            return { ok: false, error: err.message };
        }
    }

    noteRecovery(recovery) {
        this.log.error('Long-term memory was recovered at start:', JSON.stringify(recovery, null, 2));
        const happened = recovery.reason === 'missing' ? 'was missing' : 'was damaged';
        let outcome;
        if (recovery.reindexed) outcome = 'its search indexes were rebuilt and nothing was lost';
        else if (recovery.restored_from) {
            outcome = `it was restored from the backup of ${new Date(recovery.backup_time).toISOString()}, ` +
                'so anything saved after that is lost';
        } else outcome = 'no good backup could be restored, so it started empty';
        this.notices.push(`my long-term memory file ${happened}: ${outcome}.`);
    }

    /** What the model should be told about its memory, once, or null. */
    takeNotice() {
        return this.notices.splice(0).join(' ') || null;
    }

    // a backup and a check of the indexes, both in the background
    async maintain() {
        const store = this.store;
        if (!store) return;
        try {
            await store.backup();
        } catch (err) {
            if (!this.store) return; // closed while it ran
            this.log.error('Long-term memory backup failed:', err);
            this.notices.push(`my memory backup failed: ${String(err.message).slice(0, 200)}`);
        }
        if (!this.store) return;
        this.guard('verify the search indexes', () => {
            const { ok, rebuilt, error } = store.verifyIndexes();
            if (!ok) this.log.error('Long-term memory: the search indexes are still wrong after a rebuild:', error);
            else if (rebuilt) this.log.warn('Long-term memory: the search indexes were wrong and have been rebuilt.');
        });
    }

    // gives memories without a vector one. One fill runs at a time, so two do not embed the same memories
    fill() {
        this.filling = this.filling.then(() => this.fillNow());
        return this.filling;
    }

    async fillNow() {
        const store = this.store, embedder = this.embedder;
        if (!store || !embedder) return;
        const fillAll = async () => {
            let result;
            do result = await fillMissingEmbeddings(store, embedder, { limit: FILL_BATCH });
            while (result.asked === FILL_BATCH && result.stored > 0 && this.store);
        };
        try {
            try {
                await fillAll();
            } catch (err) {
                if (!this.store || !/^Vectors of .* have \d+ numbers/.test(err.message)) throw err;
                this.log.warn('Long-term memory: the length of the embedding vectors changed, making them all again.');
                store.dropEmbeddings(embedder.model);
                await fillAll();
            }
        } catch (err) {
            if (this.store) this.warnOnce('embed memories', err);
        }
    }

    /** Where the bot is, or null before it has spawned. */
    position() {
        return this.guard('read the position', () => {
            const at = this.agent.bot?.entity?.position;
            const dimension = this.agent.bot?.game?.dimension;
            if (!at || !dimension || ![at.x, at.y, at.z].every(Number.isFinite)) return null;
            const round = n => Math.round(n * 10) / 10;
            return { dimension: String(dimension).replace(/^minecraft:/, ''), x: round(at.x), y: round(at.y), z: round(at.z) };
        }, null);
    }

    /** Records one conversation turn. */
    archiveTurn(role, speaker, content) {
        if (!this.store) return;
        this.guard('archive the conversation', () => {
            this.store.addTurn({ role, speaker, content, position: this.position(), session: this.session });
        });
    }

    /** How much a memory is trusted: what the owner says is above what the bot picks up by itself. */
    sourceFor(speaker) {
        // with owners named, access control says who speaks as one: in any case, and for the MindServer page's operator
        const access = this.agent.access;
        if (access?.enabled) {
            const operator = speaker === this.agent.current_speaker && this.agent.current_turn?.operator;
            return operator || access.isOwner(speaker) ? 'owner' : 'self';
        }
        const owners = this.settings.only_chat_with;
        return Array.isArray(owners) && owners.includes(speaker) ? 'owner' : 'self';
    }

    // the position a `where` stands for, or why there is none. Left out, there is no position: where the bot
    // stands says nothing about where a thing is
    placeOf(where) {
        const text = String(where ?? '').trim();
        if (!text) return { position: null };
        const here = text.toLowerCase() === 'here';
        const coordinates = COORDINATES.exec(text);
        if (!here && !coordinates)
            return { error: `where must be "here", coordinates as "x y z" or left out, not "${text}". Nothing was saved.` };
        const position = this.position();
        if (!position) return { error: 'I do not know where I am yet, so no position can be given. Nothing was saved.' };
        if (here) return { position };
        const [x, y, z] = coordinates.slice(1).map(Number);
        return { position: { dimension: position.dimension, x, y, z } };
    }

    /**
     * Saves a memory. where says where the thing is: 'here', 'x y z' in the bot's dimension, or '' for no position.
     * @returns { ok: true, id, position } with the position the memory now has, or { ok: false, error }
     */
    remember({ text, kind = 'note', pinned = false, speaker = null, where = '' } = {}) {
        if (!this.store) return { ok: false, error: this.reason };
        const place = this.placeOf(where);
        if (place.error) return { ok: false, error: place.error };
        const answer = this.attempt('save a memory', () => {
            const source = this.sourceFor(speaker);
            const id = this.store.remember({ text, kind, pinned, speaker, source, position: place.position });
            // told again, a memory keeps the position it had
            return { id, position: this.store.get(id).position };
        });
        if (answer.ok) this.fill();
        return answer;
    }

    /** @returns { ok: true, forgotten } or { ok: false, error } */
    forget(id, { by = null } = {}) {
        return this.attempt('forget a memory', () => ({ forgotten: this.store.forget(id, { by }) }));
    }

    /**
     * Pins or unpins a memory. Pinned memories are in every prompt, so only the owner may, and only so many.
     * @returns { ok: true, found } or { ok: false, error }
     */
    pin(id, pinned = true, { speaker = null } = {}) {
        if (this.store && this.sourceFor(speaker) !== 'owner') {
            const owner = this.settings.only_chat_with?.[0] ?? 'the owner';
            return { ok: false, error: `Only ${owner} can pin or unpin a memory; ask first.` };
        }
        return this.attempt('pin a memory', () => {
            const memory = this.store.get(id);
            if (!memory || memory.forgotten_at !== null) return { found: false };
            // a refusal, not a failure: it replaces the ok of attempt and is not logged
            if (pinned && !memory.pinned && this.store.pinned({ limit: PINNED_LIMIT }).length >= PINNED_LIMIT)
                return { ok: false, error: `${PINNED_LIMIT} memories are pinned already, which is the most. Unpin one first.` };
            this.store.update(id, { pinned });
            return { found: true };
        });
    }

    /**
     * Searches by words and, if the embedding model answers in time, by meaning. Takes the options of
     * MemoryStore.search.
     * @returns { ok: true, memories } or { ok: false, error }
     */
    async search(options = {}) {
        const meaning = await this.meaningOf(options.query);
        return this.attempt('search the memories', () => ({ memories: this.searchStore(options, meaning) }));
    }

    /** Takes the options of MemoryStore.searchTurns. @returns { ok: true, turns } or { ok: false, error } */
    searchTurns(options = {}) {
        return this.attempt('search the conversations', () => ({ turns: this.store.searchTurns(options) }));
    }

    // the vector of a query, or null if there is none to be had within the budget
    async meaningOf(query) {
        const embedder = this.embedder;
        if (!this.store || !embedder || !query) return null;
        let timer;
        try {
            if (!embedder.available()) return null;
            const late = new Promise(resolve => { timer = setTimeout(resolve, this.budget_ms, 'late'); });
            const vector = await Promise.race([embedder.embedOne(query), late]);
            if (vector !== 'late') return vector;
            this.warnOnce('embed a query in time', `no answer within ${this.budget_ms} ms`);
            return null;
        } catch (err) {
            this.warnOnce('embed a query', err);
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    searchStore(options, embedding) {
        if (embedding) {
            try {
                return this.store.search({
                    min_similarity: this.minSimilarity(), ...options,
                    embedding, embedding_model: this.embedder.model,
                });
            } catch (err) {
                this.warnOnce('search by meaning', err);
            }
        }
        return this.store.search(options);
    }

    minSimilarity() {
        return this.settings.memory_min_similarity ?? MIN_SIMILARITY;
    }

    /** What to put in the prompt for this conversation: the pinned memories and those that bear on it, or ''. */
    async recallFor(messages) {
        // nothing of it, pinned memories included, for a guest's turn or one a guest's words hold back
        if (!this.store || this.agent.access?.mayRecall() === false) return '';
        try {
            const query = recallQuery(messages);
            const embedding = await this.meaningOf(query);
            if (!this.store) return ''; // closed while waiting
            const here = this.position();
            const pinned = this.store.pinned({ limit: PINNED_LIMIT });
            const near = here && { ...here, radius: NEARBY_BLOCKS };
            const hits = this.searchStore({ query, near, limit: HIT_LIMIT }, embedding)
                .filter(({ why }) => why.keyword_rank != null || why.all_words_rank != null ||
                    (why.similarity != null && why.similarity >= this.minSimilarity()) ||
                    (why.distance != null && why.distance <= RIGHT_HERE_BLOCKS));
            const text = formatRecall({ pinned, hits, now: this.now(), here });
            if (hits.length > 0)
                this.guard('count a recall', () => this.store.noteRecalled(hits.map(memory => memory.id)));
            return text;
        } catch (err) {
            this.warnOnce('recall', err);
            return '';
        }
    }

    /** Stops the maintenance and closes the store. Safe to call twice. */
    close() {
        clearInterval(this.timer);
        const store = this.store;
        if (!store) return;
        this.store = null;
        this.reason = 'it has been closed';
        this.guard('close the store', () => store.close());
    }
}
