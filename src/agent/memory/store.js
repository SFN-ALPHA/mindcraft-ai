// The bot's long-term memory on SQLite: memories, the conversation archive and the job log.
// These are the owner's memories, so nothing here deletes data unless asked to by name (purge), and a damaged
// database is moved aside, never removed.

import { closeSync, copyFileSync, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, renameSync,
    rmSync, statSync, writeFileSync } from 'fs';
import path from 'path';
import { checkMessages, copyDatabase, isCorruption, isIndexComplaint, judgeCheck, openDatabase } from './sqlite.js';
import { FTS_TABLES, MIGRATIONS, migrate } from './schema.js';
import { PIN_BOOST, SOURCE_WEIGHTS, cosineSimilarity, recencyFactor, reciprocalRankFusion } from './rank.js';

const KINDS = ['note', 'fact', 'preference', 'event', 'place'];
const SOURCES = ['auto', 'self', 'owner']; // weakest first
const FINAL_STATUSES = ['done', 'failed', 'interrupted'];
const SIDE_FILES = ['-wal', '-shm', '-journal'];
const MAX_LIMIT = 200;
const MAX_QUERY_WORDS = 64;
const MAX_TEXT = 2000;
const MAX_TAGS = 16;
const MAX_TAG_LENGTH = 48;
const MAX_JSON = 16384;
const MAX_TURN = 32000;
const DATE_FIELDS = ['updated_at', 'created_at'];
const BELONGS = 'A place, an event or anything with a position belongs to a world.';
const WORLD_NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const WORLD_CHOICES = ['current', 'all'];
const SCOPES = ['world', 'everywhere'];
// places and events told in the same words are one memory only if they are about one spot
const PLACED_KINDS = ['place', 'event'];
const SAME_SPOT_BLOCKS = 16;
const POSITION = ['dimension', 'x', 'y', 'z'];
const UPDATABLE = ['text', 'kind', 'tags', 'pinned', 'importance', 'position', 'speaker', 'source', 'world'];
// Words that are in nearly everything said, and would make nearly everything match: articles, forms of "be", basic
// prepositions and conjunctions, pronouns, question words, and what contractions leave. None that is also a name, a
// noun or a Minecraft word: "Will", "May", a can or a mine must be findable.
const STOPWORDS = new Set(('a an the am are be been being is was were at by for from in into of on to with ' +
    'and as but if or so i me my you your he him his she her it its we us our they them their this that these those ' +
    'what when where which who why how d ll m re s t ve').split(' '));

// the columns of a memory that can change after it is made
const EDITABLE = ['kind', 'text', 'norm_text', 'tags', 'source', 'speaker', 'pinned', 'importance',
    'dimension', 'x', 'y', 'z', 'world', 'updated_at'];

// A store sees its own world's memories and the shared ones: those with no world that say nothing about a place.
// With no world, its own are the world-less ones. Where a world-less place is cannot be known, so no world has it.
const VISIBLE = `(m.world IS $world
    OR (m.world IS NULL AND m.dimension IS NULL AND m.kind NOT IN ('place', 'event')))`;

// since and until are compared with one of the two dates, and a memory with no position is within nothing.
// Coordinates are stricter: within (and near, below) take this world's rows only, whatever is asked of worlds.
const DATE = `CASE $date_field WHEN 'created_at' THEN m.created_at ELSE m.updated_at END`;
const FILTERS = `m.forgotten_at IS NULL
    AND ($kinds IS NULL OR m.kind IN (SELECT value FROM json_each($kinds)))
    AND ($sources IS NULL OR m.source IN (SELECT value FROM json_each($sources)))
    AND ($since IS NULL OR ${DATE} >= $since)
    AND ($until IS NULL OR ${DATE} <= $until)
    AND ($all_worlds = 1 OR ${VISIBLE})
    AND ($within_dimension IS NULL OR (m.world IS $world AND m.dimension = $within_dimension
        AND (m.x - $within_x) * (m.x - $within_x) + (m.y - $within_y) * (m.y - $within_y)
            + (m.z - $within_z) * (m.z - $within_z) <= $within_radius * $within_radius))`;

const RECENT_SQL = `SELECT * FROM memories m WHERE ${FILTERS} ORDER BY m.updated_at DESC, m.id DESC LIMIT $limit`;

// CROSS JOIN makes SQLite start from the search and look the rows up, not the other way round
const KEYWORD_SQL = `SELECT m.id FROM memories_fts CROSS JOIN memories m ON m.id = memories_fts.rowid
    WHERE memories_fts MATCH $match AND ${FILTERS}
    ORDER BY bm25(memories_fts), m.updated_at DESC, m.id DESC LIMIT $limit`;

const VECTOR_SQL = `SELECT m.id FROM memory_vectors v CROSS JOIN memories m ON m.id = v.memory_id
    WHERE v.model = $model AND v.dim = $dim AND ${FILTERS}`;

// the box around the radius, which the index can answer; the exact distance is checked afterwards
export const PLACE_SQL = `SELECT m.id, m.x, m.y, m.z FROM memories m
    WHERE m.dimension = $dimension AND m.world IS $world
    AND m.x BETWEEN $x - $radius AND $x + $radius
    AND m.z BETWEEN $z - $radius AND $z + $radius
    AND m.y BETWEEN $y - $radius AND $y + $radius
    AND ${FILTERS}`;

const TURN_FILTERS = `($speaker IS NULL OR t.speaker = $speaker)
    AND ($since IS NULL OR t.at >= $since)
    AND ($until IS NULL OR t.at <= $until)
    AND ($all_worlds = 1 OR t.world IS $world)`;

const RECENT_TURNS_SQL = `SELECT * FROM turns t WHERE ${TURN_FILTERS} ORDER BY t.at DESC, t.id DESC LIMIT $limit`;

const MATCH_TURNS_SQL = `SELECT t.* FROM turns_fts CROSS JOIN turns t ON t.id = turns_fts.rowid
    WHERE turns_fts MATCH $match AND ${TURN_FILTERS}
    ORDER BY bm25(turns_fts), t.at DESC, t.id DESC LIMIT $limit`;

// the rows of each table, counted in the table itself and not in an index of it
const ROW_COUNTS_SQL = `SELECT (SELECT count(*) FROM memories NOT INDEXED) AS memories,
    (SELECT count(*) FROM memory_versions NOT INDEXED) AS memory_versions,
    (SELECT count(*) FROM memory_vectors NOT INDEXED) AS memory_vectors,
    (SELECT count(*) FROM turns NOT INDEXED) AS turns,
    (SELECT count(*) FROM jobs NOT INDEXED) AS jobs`;

export class MemoryStore {
    /** Use MemoryStore.open. */
    constructor(db, { file_path, now, backups_dir, keep_backups, recovery, world, latest }) {
        this.db = db;
        this.world = world;
        this.file_path = file_path;
        this.now = now;
        this.backups_dir = backups_dir;
        this.keep_backups = keep_backups;
        this.recovery = recovery;
        this.latest = latest;
        // Backups this object never prunes. After a restore, done or failed, those that were there may hold what this
        // database does not; and one that could not be examined may be sound.
        this.exempt = new Set(recovery && !recovery.reindexed ? listBackups(backups_dir, file_path) : []);
        for (const { file } of recovery?.skipped ?? []) this.exempt.add(file);
        this.backup_queue = Promise.resolve();
        // decoded vectors by model and then memory id, filled by searches
        this.vectors = new Map();
        this.data_version = null;
    }

    /**
     * Opens the store, making it if there is none. A damaged or missing file is made good first: damage that is only
     * in the full text indexes is repaired by making them again, and otherwise the newest good backup takes the
     * file's place. `recovery` then says what happened, and is null otherwise:
     * { reason: 'damaged' | 'missing', quarantined, restored_from, backup_time, reindexed, skipped }.
     * A null restored_from without reindexed means no backup was good and the store started empty. skipped lists the
     * backups that could not be examined, as { file, reason }.
     * Before a database is migrated, a copy of it is written to backups_dir, which nothing removes or restores.
     * Throws, leaving the files as they are, for a database written by newer code, one that cannot be read or
     * checked for another reason than damage (locked, no permission, disk error), and when no backup could be
     * restored but some could not be examined.
     * A repair or restore cut off by a crash is finished by the next open.
     * @param world required: the name of the world this run is in (a-z, 0-9, _ and -), or null for a store that does
     * not use worlds. Places, events, turns and jobs belong to the world they were written in, and reads leave out
     * what belongs to another: see remember, search and worlds.
     * @param keep_backups how many days' backups are kept, at least 1
     * @param migrations for tests only
     * @param swap_step for tests only: called between the steps of replacing the database
     */
    static open(file_path, { now = Date.now, backups_dir, keep_backups = 14, world, migrations = MIGRATIONS,
        swap_step = () => {} } = {}) {
        // before any file is touched
        world = worldName(world);
        if (!Number.isInteger(keep_backups) || keep_backups < 1)
            throw new Error(`keep_backups must be a whole number of days, at least 1, not ${keep_backups}.`);
        file_path = path.resolve(file_path);
        backups_dir = path.resolve(backups_dir ?? path.join(path.dirname(file_path), 'backups'));
        const latest = migrations.at(-1).version;
        mkdirSync(path.dirname(file_path), { recursive: true });
        mkdirSync(backups_dir, { recursive: true });

        const recovery = recover(file_path, { backups_dir, latest, stamp: timeStamp(now()), step: swap_step });
        const db = openDatabase(file_path);
        try {
            db.exec('PRAGMA journal_mode = WAL');
            // a memory once saved must outlast a power cut, and there are few enough writes to wait for the disk
            db.exec('PRAGMA synchronous = FULL');
            db.exec('PRAGMA foreign_keys = ON');
            const version = db.userVersion();
            const copy = copyBeforeMigrating(db, { file_path, backups_dir, latest, stamp: timeStamp(now()) });
            try {
                migrate(db, migrations);
            } catch (err) {
                // the database is as it was, so the copy adds nothing: every start would otherwise leave one more
                if (copy && db.userVersion() === version) rmSync(copy, { force: true });
                throw err;
            }
        } catch (err) {
            db.close();
            throw err;
        }
        return new MemoryStore(db, { file_path, now, backups_dir, keep_backups, recovery, world, latest });
    }

    /** Closes the database. Safe to call twice. */
    close() {
        this.db.close();
    }

    // ---- memories

    /**
     * Saves a memory and returns its id. Telling a live memory again (same kind, same words) adds no second one:
     * the old one is refreshed, gains the new tags and the stronger source, and stays pinned if either was.
     * A place or event is the same one only within 16 blocks in one dimension, or if neither has a position.
     * A position is never changed by telling again (update does that), only filled in if there was none.
     * A new speaker replaces the old one only if this source is at least as strong.
     * A place, an event and anything with a position belong to the current world. Anything else holds in every
     * world, unless scope is 'world'. The same words in two worlds are two memories. Without a scope, telling again
     * finds the memory in this world or among those every world sees, and a shared one given a position moves here.
     */
    remember({ text, kind = 'note', tags = [], source = 'self', speaker = null, position = null, pinned = false,
        importance = 0, scope = null } = {}) {
        const said = {
            kind: oneOf(kind, KINDS, 'memory kind'),
            text: cleanText(text),
            tags: cleanTags(tags),
            source: oneOf(source, SOURCES, 'memory source'),
            speaker: optionalString(speaker),
            pinned: pinned ? 1 : 0,
            importance: finiteNumber(importance, 'importance'),
            ...positionColumns(position),
        };
        said.norm_text = normalizeText(said.text);
        if (scope !== null) oneOf(scope, SCOPES, 'memory scope');
        if (scope === 'everywhere' && isPlaced(said)) throw new Error(BELONGS);
        said.world = isPlaced(said) || scope === 'world' ? this.world : null;

        const counts = other => (scope !== 'everywhere' && other.world === this.world)
            || (scope !== 'world' && isShared(other));
        return this.db.transaction(() => {
            const same = this.findSame(said, { counts });
            if (same) {
                this.mergeInto(same, said);
                return same.id;
            }
            const at = this.time();
            return this.db.run(
                `INSERT INTO memories (${EDITABLE.join(', ')}, created_at)
                VALUES (${EDITABLE.map(column => '$' + column).join(', ')}, $created_at)`,
                { ...pick(said, EDITABLE), tags: JSON.stringify(said.tags), updated_at: at, created_at: at }).id;
        });
    }

    // The live memory that is the same one as this, if any, among those counts lets through: by default the ones of
    // this memory's own world. One of a world comes before a world-less one. except_id: its own id, when stored.
    findSame(memory, { except_id = 0, counts = other => other.world === memory.world } = {}) {
        return this.db.all(`SELECT * FROM memories WHERE kind = ? AND norm_text = ? AND forgotten_at IS NULL AND id != ?
            ORDER BY world IS NULL, id`, memory.kind, memory.norm_text, except_id)
            .find(other => counts(other) && (!PLACED_KINDS.includes(memory.kind) || sameSpot(memory, other)));
    }

    // folds another telling of a memory into the stored one, and returns the row as it then is
    mergeInto(row, said, { keep_version = false } = {}) {
        const no_weaker = SOURCES.indexOf(said.source) >= SOURCES.indexOf(row.source);
        const renames = said.speaker !== null && (no_weaker || row.speaker === null);
        const next = {
            ...row,
            // the limit is on what one telling may bring: a merge takes new tags only while there is room
            tags: JSON.stringify(uniqueTags([...JSON.parse(row.tags), ...said.tags]).slice(0, MAX_TAGS)),
            source: no_weaker ? said.source : row.source,
            speaker: renames ? said.speaker : row.speaker,
            pinned: row.pinned || said.pinned,
            importance: Math.max(row.importance, said.importance),
            ...(row.dimension === null && pick(said, POSITION)),
            updated_at: this.time(),
        };
        // what has come to say where something is belongs to the world it was said in
        next.world = row.world ?? (isPlaced(next) ? said.world : null);
        // a speaker about to be written over is kept, as any change is
        if (keep_version || (row.speaker !== null && next.speaker !== row.speaker)) this.keepVersion(row);
        this.write(next);
        return next;
    }

    // Two stored rows have become the same memory: the one just changed or restored is merged into the one that was
    // there, and stays in the database as a forgotten one, so nothing is lost. Returns the survivor's row.
    foldInto(survivor, row) {
        const said = { ...row, tags: JSON.parse(row.tags), speaker: survivor.speaker === null ? row.speaker : null };
        const merged = this.mergeInto(survivor, said, { keep_version: true });
        this.db.run('UPDATE memories SET forgotten_at = ?, forgotten_by = ? WHERE id = ?',
            this.time(), `merged into ${survivor.id}`, row.id);
        return merged;
    }

    write(row) {
        this.db.run(`UPDATE memories SET ${EDITABLE.map(column => `${column} = $${column}`).join(', ')} WHERE id = $id`,
            pick(row, [...EDITABLE, 'id']));
    }

    keepVersion(row) {
        this.db.run('INSERT INTO memory_versions (memory_id, text, snapshot, replaced_at) VALUES (?, ?, ?, ?)',
            row.id, row.text, JSON.stringify(toMemory(row)), this.time());
    }

    row(id) {
        return this.db.get('SELECT * FROM memories WHERE id = ?', asId(id));
    }

    /** The memory with this id, forgotten or not, or null. */
    get(id) {
        const row = this.row(id);
        return row ? toMemory(row) : null;
    }

    /**
     * Changes the given fields of a memory (text, kind, tags, pinned, importance, position, speaker, source, world)
     * and returns it. A null position or speaker removes it. world is the current one or null (every world): see
     * worldAfter for what a position does to it. What the memory was before is kept in memory_versions.
     * New text drops the memory's vectors, so that missingEmbeddings asks for them again.
     * If the change makes it the same memory as another live one, it is merged into that one, which is returned.
     */
    update(id, changes = {}) {
        const unknown = Object.keys(changes).filter(key => !UPDATABLE.includes(key));
        if (unknown.length > 0)
            throw new Error(`update cannot change ${unknown.join(', ')}. It can change ${UPDATABLE.join(', ')}.`);
        const { text, kind, tags, pinned, importance, position, speaker, source, world } = changes;
        return this.db.transaction(() => {
            const row = this.row(id);
            if (!row) throw new Error(`There is no memory ${id}.`);
            const next = { ...row };
            if (text !== undefined) {
                next.text = cleanText(text);
                next.norm_text = normalizeText(next.text);
            }
            if (kind !== undefined) next.kind = oneOf(kind, KINDS, 'memory kind');
            if (tags !== undefined) next.tags = JSON.stringify(cleanTags(tags));
            if (pinned !== undefined) next.pinned = pinned ? 1 : 0;
            if (importance !== undefined) next.importance = finiteNumber(importance, 'importance');
            if (position !== undefined) Object.assign(next, positionColumns(position));
            if (speaker !== undefined) next.speaker = optionalString(speaker);
            if (source !== undefined) next.source = oneOf(source, SOURCES, 'memory source');
            next.world = this.worldAfter(row, next, { world, position });
            if (EDITABLE.every(key => next[key] === row[key])) return toMemory(row);

            next.updated_at = this.time();
            this.keepVersion(row);
            this.write(next);
            if (next.text !== row.text) {
                this.db.run('DELETE FROM memory_vectors WHERE memory_id = ?', row.id);
                this.dropHeld(row.id);
            }
            // only these can turn it into a memory that is there already
            const reshaped = ['kind', 'norm_text', 'world', ...POSITION].some(key => next[key] !== row[key]);
            const twin = reshaped && row.forgotten_at === null ? this.findSame(next, { except_id: row.id }) : undefined;
            return toMemory(twin ? this.foldInto(twin, next) : next);
        });
    }

    // The world a changed memory is in, such that coordinates of one world are never offered in another. A position
    // given now is one of this world.
    worldAfter(row, next, asked) {
        if (asked.world !== undefined && asked.world !== null && asked.world !== this.world)
            throw new Error(`A memory can be moved to the current world (${this.world}) or to none, ` +
                `not to "${asked.world}".`);
        const moved = next.dimension !== null && POSITION.some(key => next[key] !== row[key]);
        if (asked.world === undefined) {
            if (moved && row.world !== null && row.world !== this.world)
                throw new Error(`Memory ${row.id} is in world ${row.world}. To put it here, give world too.`);
            return moved || (isPlaced(next) && !isPlaced(row)) ? row.world ?? this.world : row.world;
        }
        if (asked.world === null && isPlaced(next) && (this.world !== null || row.world !== null))
            throw new Error(BELONGS);
        if (asked.position === undefined && next.dimension !== null && row.world !== null && asked.world !== row.world)
            throw new Error(`Memory ${row.id} has a position in world ${row.world}. To move it, give a position too.`);
        return asked.world;
    }

    /** Hides a memory from every search but keeps it. @returns false if there is no live memory with this id */
    forget(id, { by = null } = {}) {
        return this.db.run(
            'UPDATE memories SET forgotten_at = ?, forgotten_by = ? WHERE id = ? AND forgotten_at IS NULL',
            this.time(), optionalString(by), asId(id)).changes > 0;
    }

    /**
     * Brings back a forgotten memory. If the same memory has been saved again since, it is merged into that one.
     * @returns the id of the memory that is now live (this one, or the one it merged into), or null for an unknown id
     */
    restore(id) {
        return this.db.transaction(() => {
            const row = this.row(id);
            if (!row) return null;
            if (row.forgotten_at === null) return row.id;
            const twin = this.findSame(row, { except_id: row.id });
            if (twin) return this.foldInto(twin, row).id;
            this.db.run('UPDATE memories SET forgotten_at = NULL, forgotten_by = NULL WHERE id = ?', row.id);
            return row.id;
        });
    }

    /** Deletes a memory for good, with its versions and vectors. Backups made before still hold it. */
    purge(id) {
        this.dropHeld(asId(id));
        return this.db.run('DELETE FROM memories WHERE id = ?', asId(id)).changes > 0;
    }

    /** What the memory was before each change, oldest first: [{ id, memory_id, text, snapshot, replaced_at }]. */
    versions(id) {
        return this.db.all('SELECT * FROM memory_versions WHERE memory_id = ? ORDER BY id', asId(id)).map(toVersion);
    }

    /** The live pinned memories of this world and of every world, most important first. */
    pinned({ limit = 20 } = {}) {
        return this.db.all(`SELECT * FROM memories m WHERE pinned = 1 AND forgotten_at IS NULL AND ${VISIBLE}
            ORDER BY importance DESC, updated_at DESC, id DESC LIMIT $limit`,
            { world: this.world, limit: clampLimit(limit, 20) }).map(toMemory);
    }

    /**
     * Stores a memory's vector from one embedding model, replacing an earlier one from the same model.
     * Making a vector takes time, so the words it was made from are asked for.
     * @returns false, storing nothing, if the memory is gone or its text is no longer this
     */
    setEmbedding(id, vector, model_name, text) {
        const model = requiredString(model_name, 'embedding model name');
        if (typeof text !== 'string') throw new Error('setEmbedding needs the text the vector was made from.');
        checkVector(vector);
        return this.db.transaction(() => {
            if (this.row(id)?.text !== text) return false;
            this.checkDimension(model, vector);
            this.db.run(`INSERT INTO memory_vectors (memory_id, model, dim, vector, created_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (memory_id, model) DO UPDATE
                SET dim = excluded.dim, vector = excluded.vector, created_at = excluded.created_at`,
                asId(id), model, vector.length, toBlob(vector), this.time());
            this.dropHeld(asId(id));
            return true;
        });
    }

    // the length of the model's stored vectors, or null if there are none. Throws if this vector does not match.
    checkDimension(model, vector) {
        const dim = this.db.get('SELECT dim FROM memory_vectors WHERE model = ? LIMIT 1', model)?.dim ?? null;
        if (dim !== null && dim !== vector.length)
            throw new Error(`Vectors of ${model} have ${dim} numbers, this one has ${vector.length}.`);
        return dim;
    }

    /**
     * Deletes every vector of one model, as when the length of its vectors changes, and returns how many there were.
     * missingEmbeddings then asks for them again.
     */
    dropEmbeddings(model_name) {
        const model = requiredString(model_name, 'embedding model name');
        this.vectors.delete(model);
        return this.db.run('DELETE FROM memory_vectors WHERE model = ?', model).changes;
    }

    /** Live memories that have no vector from this model, oldest first: [{ id, text }]. */
    missingEmbeddings(model_name, limit = 50) {
        return this.db.all(`SELECT id, text FROM memories m WHERE forgotten_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM memory_vectors v WHERE v.memory_id = m.id AND v.model = ?)
            ORDER BY id LIMIT ?`,
            requiredString(model_name, 'embedding model name'), clampLimit(limit, 50))
            .map(({ id, text }) => ({ id, text }));
    }

    /** Counts a recall of each of these memories. */
    noteRecalled(ids) {
        this.db.run(`UPDATE memories SET recall_count = recall_count + 1, last_recalled_at = ?
            WHERE id IN (SELECT value FROM json_each(?))`, this.time(), JSON.stringify(ids.map(asId)));
    }

    /**
     * Recalls live memories by keywords, by meaning (embedding, compared only with vectors of embedding_model) and
     * by place (near), merged by reciprocal rank fusion and weighted by source, pin and age. With none of the three,
     * the most recent; a query with no letter or digit counts as none. Keywords make two lists, memories with any of
     * the words and memories with all of them, so that an exact match counts twice. since and until are compared with
     * date_field ('updated_at' or
     * 'created_at'), inclusive. within ({ dimension, x, y, z, radius }) leaves out everything further away, and
     * everything with no position, which near does not. min_similarity leaves out vector hits less similar than
     * that, so that an empty result can mean that nothing relevant is remembered.
     * Only memories of this world and of every world are recalled, unless worlds is 'all'. near and within match
     * this world's alone either way.
     * Any query text is safe: only its words are searched for.
     * @returns memories with score and why:
     * { keyword_rank, all_words_rank, vector_rank, distance, similarity, recency, source_weight }
     */
    search({ query = '', embedding = null, embedding_model = null, kinds = null, sources = null, since = null,
        until = null, date_field = 'updated_at', near = null, within = null, min_similarity = null, limit = 8,
        worlds = 'current' } = {}) {
        const filters = {
            kinds: filterList(kinds, KINDS, 'memory kind'),
            sources: filterList(sources, SOURCES, 'memory source'),
            since: optionalTime(since),
            until: optionalTime(until),
            date_field: oneOf(date_field, DATE_FIELDS, 'date field'),
            ...withinColumns(within),
            ...this.worldFilter(worlds),
        };
        const count = clampLimit(limit, 8);
        const least = min_similarity === null ? -Infinity : finiteNumber(min_similarity, 'min_similarity');
        const { any, all } = matchQueries(String(query ?? ''));
        if (!any && !embedding && !near)
            return this.db.all(RECENT_SQL, { ...filters, limit: count }).map(row => this.result(row));

        const matching = match => match
            ? this.db.all(KEYWORD_SQL, { ...filters, match, limit: MAX_LIMIT }).map(row => row.id) : [];
        const keyword = matching(any);
        const all_words = matching(all);
        const vector = embedding
            ? this.similarTo(embedding, embedding_model, filters).filter(hit => hit.similarity >= least) : [];
        const place = near ? this.placesNear(near, filters) : [];
        const distances = new Map(place.map(({ id, distance }) => [id, distance]));
        const similarities = new Map(vector.map(({ id, similarity }) => [id, similarity]));
        const found = reciprocalRankFusion(
            [keyword, all_words, vector.map(({ id }) => id), place.map(({ id }) => id)]);

        return this.db.all('SELECT * FROM memories WHERE id IN (SELECT value FROM json_each(?))',
            JSON.stringify([...found.keys()]))
            .map(row => this.result(row, found.get(row.id), distances.get(row.id), similarities.get(row.id)))
            .sort((a, b) => b.score - a.score || b.updated_at - a.updated_at || b.id - a.id)
            .slice(0, count);
    }

    similarTo(embedding, model_name, filters) {
        const model = requiredString(model_name, 'embedding model name');
        checkVector(embedding);
        const dim = this.checkDimension(model, embedding);
        if (dim === null) return [];
        const held = this.heldVectors(model);
        return this.db.all(VECTOR_SQL, { ...filters, model, dim })
            .flatMap(({ id }) => {
                const vector = held.get(id) ?? this.readVector(id, model, held);
                return vector ? [{ id, similarity: cosineSimilarity(embedding, vector) }] : [];
            })
            .sort((a, b) => b.similarity - a.similarity || b.id - a.id)
            .slice(0, MAX_LIMIT);
    }

    // Decoding thousands of vectors on every search would stall the bot, so they are held once read. This
    // connection's changes drop what they change; a commit by any other empties the lot.
    heldVectors(model) {
        const { data_version } = this.db.get('PRAGMA data_version');
        if (data_version !== this.data_version) {
            this.vectors.clear();
            this.data_version = data_version;
        }
        let held = this.vectors.get(model);
        if (!held) this.vectors.set(model, held = new Map());
        return held;
    }

    readVector(id, model, held) {
        const row = this.db.get('SELECT vector FROM memory_vectors WHERE memory_id = ? AND model = ?', id, model);
        // another process may have deleted it since it was listed
        if (!row) return null;
        const vector = fromBlob(row.vector);
        // inside a transaction it may yet be rolled back
        if (!this.db.inTransaction()) held.set(id, vector);
        return vector;
    }

    dropHeld(id) {
        for (const held of this.vectors.values()) held.delete(id);
    }

    placesNear(near, filters) {
        const centre = positionColumns(near);
        const radius = finiteNumber(near.radius, 'near.radius');
        return this.db.all(PLACE_SQL, { ...filters, ...centre, radius })
            .map(({ id, x, y, z }) => ({ id, distance: Math.hypot(x - centre.x, y - centre.y, z - centre.z) }))
            .filter(({ distance }) => distance <= radius)
            .sort((a, b) => a.distance - b.distance || b.id - a.id)
            .slice(0, MAX_LIMIT);
    }

    result(row, found, distance = null, similarity = null) {
        const source_weight = SOURCE_WEIGHTS[row.source];
        const recency = recencyFactor(this.time() - row.updated_at);
        const [keyword_rank, all_words_rank, vector_rank] = found?.ranks ?? [null, null, null];
        const score = (found?.score ?? 1) * source_weight * (row.pinned ? PIN_BOOST : 1) * recency;
        return {
            ...toMemory(row), score,
            why: { keyword_rank, all_words_rank, vector_rank, distance, similarity, recency, source_weight },
        };
    }

    // ---- conversation archive

    /** Records one conversation turn and returns its id. Very long content is cut, never refused. */
    addTurn({ role, speaker = null, content, at = this.time(), position = null, session = null } = {}) {
        if (typeof content !== 'string') throw new Error('A turn needs its content as a string.');
        const columns = {
            role: requiredString(role, 'role'),
            speaker: optionalString(speaker),
            content: cutContent(stripControls(content)),
            at: finiteNumber(at, 'at'),
            ...positionColumns(position),
            session: optionalString(session),
            world: this.world,
        };
        return this.db.run(`INSERT INTO turns (role, speaker, content, at, dimension, x, y, z, session, world)
            VALUES ($role, $speaker, $content, $at, $dimension, $x, $y, $z, $session, $world)`, columns).id;
    }

    /**
     * Turns matching the words of the query, best first; newest first without a query. Those of another world are
     * left out unless worlds is 'all'.
     */
    searchTurns({ query = '', speaker = null, since = null, until = null, limit = 20, worlds = 'current' } = {}) {
        const filters = {
            speaker: optionalString(speaker),
            since: optionalTime(since),
            until: optionalTime(until),
            limit: clampLimit(limit, 20),
            ...this.worldFilter(worlds),
        };
        const match = matchQueries(String(query ?? '')).any;
        if (!match) return this.db.all(RECENT_TURNS_SQL, filters).map(toTurn);
        return this.db.all(MATCH_TURNS_SQL, { ...filters, match }).map(toTurn);
    }

    /**
     * The turn with the ones of its own world just before and after it, in time order. Empty if there is no such
     * turn.
     */
    turnsAround(id, before = 3, after = 3) {
        const hit = this.db.get('SELECT * FROM turns WHERE id = ?', asId(id));
        if (!hit) return [];
        const count = n => Math.min(MAX_LIMIT, Math.max(0, Math.trunc(n) || 0));
        const earlier = this.db.all(`SELECT * FROM turns WHERE (at, id) < (?, ?) AND world IS ?
            ORDER BY at DESC, id DESC LIMIT ?`, hit.at, hit.id, hit.world, count(before));
        const later = this.db.all('SELECT * FROM turns WHERE (at, id) > (?, ?) AND world IS ? ORDER BY at, id LIMIT ?',
            hit.at, hit.id, hit.world, count(after));
        return [...earlier.reverse(), hit, ...later].map(toTurn);
    }

    // ---- job log

    /** Records that a command has started and returns the job's id. */
    startJob({ command, params = {}, position = null } = {}) {
        const at = this.time();
        return this.db.run(`INSERT INTO jobs
            (command, params, dimension, x, y, z, status, started_at, updated_at, world)
            VALUES ($command, $params, $dimension, $x, $y, $z, 'running', $at, $at, $world)`,
            { command: requiredString(command, 'command'), params: toJson(params, 'params'),
                ...positionColumns(position), at, world: this.world }).id;
    }

    /** Saves how far a running job is. @returns false if no unfinished job has this id */
    updateJob(id, { progress } = {}) {
        return this.db.run('UPDATE jobs SET progress = ?, updated_at = ? WHERE id = ? AND finished_at IS NULL',
            toJson(progress, 'progress'), this.time(), asId(id)).changes > 0;
    }

    /** Ends a job. The first ending stands. @returns false if no unfinished job has this id */
    finishJob(id, { status, result = '' } = {}) {
        const at = this.time();
        return this.db.run(`UPDATE jobs SET status = ?, result = ?, updated_at = ?, finished_at = ?
            WHERE id = ? AND finished_at IS NULL`,
            oneOf(status, FINAL_STATUSES, 'job status'), optionalString(result) ?? '', at, at, asId(id)).changes > 0;
    }

    /**
     * Jobs of this world that never finished, such as ones cut off by a restart, oldest first. One cut off in another
     * world is not to be resumed here.
     */
    unfinishedJobs() {
        return this.db.all('SELECT * FROM jobs WHERE finished_at IS NULL AND world IS ? ORDER BY started_at, id',
            this.world).map(toJob);
    }

    /** The latest jobs, newest first: of this world, or of every one if worlds is 'all'. */
    recentJobs(limit = 20, { worlds = 'current' } = {}) {
        return this.db.all(`SELECT * FROM jobs WHERE $all_worlds = 1 OR world IS $world
            ORDER BY started_at DESC, id DESC LIMIT $limit`,
            { ...this.worldFilter(worlds), limit: clampLimit(limit, 20) }).map(toJob);
    }

    // ---- worlds

    /** Every world something is stored of: [{ world, memories, turns, jobs }], memories counting the live ones. */
    worlds() {
        return this.db.all(`SELECT world, sum(memories) AS memories, sum(turns) AS turns, sum(jobs) AS jobs FROM (
                SELECT world, forgotten_at IS NULL AS memories, 0 AS turns, 0 AS jobs FROM memories
                UNION ALL SELECT world, 0, 1, 0 FROM turns
                UNION ALL SELECT world, 0, 0, 1 FROM jobs)
            WHERE world IS NOT NULL GROUP BY world ORDER BY world`)
            .map(({ world, memories, turns, jobs }) => ({ world, memories, turns, jobs }));
    }

    worldFilter(worlds) {
        return { world: this.world, all_worlds: oneOf(worlds, WORLD_CHOICES, 'worlds choice') === 'all' ? 1 : 0 };
    }

    // ---- maintenance

    /**
     * Compares both full text indexes with the rows they index, which the check at open does not do fully, and
     * rebuilds them if they disagree. Does not find an emptied idx table (see sqlite.js).
     * @returns { ok, rebuilt }, with the error if they are still not right
     */
    verifyIndexes() {
        const complaint = err => {
            // a lock or a full disk is not for this to report
            if (!isCorruption(err) && !isIndexComplaint(err.message)) throw err;
            return err.message;
        };
        try {
            checkIndexes(this.db);
            return { ok: true, rebuilt: false };
        } catch (err) {
            complaint(err);
        }
        try {
            rebuildIndexes(this.db);
            checkIndexes(this.db);
            return { ok: true, rebuilt: true };
        } catch (err) {
            return { ok: false, rebuilt: true, error: complaint(err) };
        }
    }

    /**
     * Copies the database into backups_dir while it is in use, checks the copy, and then keeps the newest backup of
     * each of the latest keep_backups days (UTC) that have one, removing the rest. Of those dated later than today
     * the newest keep_backups are kept besides. A run that restored leaves alone what was there when it opened.
     * @returns a promise of the new backup's path
     */
    async backup() {
        // one at a time, so two cannot pick the same name
        const next = this.backup_queue.then(() => this.writeBackup());
        this.backup_queue = next.catch(() => {});
        return await next;
    }

    async writeBackup() {
        mkdirSync(this.backups_dir, { recursive: true });
        removePartials(this.backups_dir, this.file_path);
        const target = nextBackupName(this.backups_dir, this.file_path, this.time());
        // it gets a backup's name only once it has passed the check
        const partial = `${target}.partial`;
        // asked before the copy, as the store may be closed by the time it is done
        const version = this.db.userVersion();
        try {
            await copyDatabase(this.file_path, partial);
            const copy = openDatabase(partial);
            try {
                // one self-contained file, with no -wal beside it
                copy.exec('PRAGMA journal_mode = DELETE');
                // an empty database passes the check, so the version is what shows that the data arrived
                if (copy.userVersion() !== version || judgeCheck(copy.integrityCheck()) !== 'ok')
                    throw new Error(`The backup of ${this.file_path} failed its check.`);
            } finally {
                copy.close();
            }
            renameSync(partial, target);
        } catch (err) {
            for (const suffix of ['', ...SIDE_FILES]) rmSync(partial + suffix, { force: true });
            throw err;
        }
        this.pruneBackups();
        return target;
    }

    pruneBackups() {
        const keep = this.keep_backups;
        const today = timeStamp(this.time()).slice(0, 8);
        const past = new Set();
        const ahead = new Set();
        let dated_ahead = 0;
        // Newest first, so the first one met of a day is the one that stays, and the one just made is always kept.
        // Counted in days, not files, so that many restarts in an hour do not push out the history.
        const backups = listBackups(this.backups_dir, this.file_path).filter(file => !this.exempt.has(file));
        for (const file of backups.reverse()) {
            const day = timeStamp(backupTime(file)).slice(0, 8);
            // One dated later than today is its own day. One a day of them stays too: a clock that is now behind makes
            // the whole history look like that.
            const future = day > today;
            const days = future ? ahead : past;
            const first_of_day = !days.has(day) && days.size < keep;
            days.add(day);
            const its_own_day = future && ++dated_ahead <= keep;
            if (!first_of_day && !its_own_day) this.removeBackup(file);
        }
    }

    // one that cannot be examined may be the only sound one there is: it is left for a person
    removeBackup(file) {
        try {
            examine(file, this.latest);
        } catch {
            return;
        }
        rmSync(file, { force: true });
    }

    /** Counts of what is stored, the size of the database on disk and its schema version. */
    stats() {
        const counts = this.db.get(`SELECT
            (SELECT count(*) FROM memories WHERE forgotten_at IS NULL) AS memories,
            (SELECT count(*) FROM memories WHERE forgotten_at IS NOT NULL) AS forgotten,
            (SELECT count(*) FROM turns) AS turns,
            (SELECT count(*) FROM jobs) AS jobs,
            (SELECT count(*) FROM memories m WHERE forgotten_at IS NULL
                AND EXISTS (SELECT 1 FROM memory_vectors v WHERE v.memory_id = m.id)) AS with_embeddings`);
        const file_bytes = [this.file_path, `${this.file_path}-wal`]
            .reduce((sum, file) => sum + fileSize(file), 0);
        return { ...counts, file_bytes, schema_version: this.db.userVersion() };
    }

    /**
     * Writes memories.jsonl (forgotten ones included), memory_versions.jsonl, turns.jsonl and jobs.jsonl into dir,
     * without vectors.
     * @returns how many lines each file has
     */
    exportJsonl(dir) {
        mkdirSync(dir, { recursive: true });
        const write = (table, convert) => writeLines(path.join(dir, `${table}.jsonl`),
            after => this.db.all(`SELECT * FROM ${table} WHERE id > ? ORDER BY id LIMIT 500`, after), convert);
        return {
            memories: write('memories', toMemory), memory_versions: write('memory_versions', toVersion),
            turns: write('turns', toTurn), jobs: write('jobs', toJob),
        };
    }

    time() {
        return Math.trunc(this.now());
    }
}

// ---- files: recovery, backups, export

function fileSize(file) {
    return existsSync(file) ? statSync(file).size : 0;
}

function timeStamp(ms) {
    return new Date(ms).toISOString().replace(/[-:.]/g, '');
}

function refuseNewer(db, file_path, latest) {
    const version = db.userVersion();
    if (version > latest)
        throw Object.assign(new Error(`${file_path} has schema version ${version}, newer than this code's ${latest}. ` +
            'It was left untouched.'), { newer_schema: true });
}

// one look at a database file: whether it is damaged, its schema version and what SQLite said. Throws for a newer
// database, and when it cannot be told whether there is damage.
function look(file_path, latest, read_only, check) {
    let db;
    try {
        db = openDatabase(file_path, { read_only });
        // before the check: newer code may use things that would fail it here
        refuseNewer(db, file_path, latest);
        const version = db.userVersion();
        const rows = db[check]();
        const verdict = judgeCheck(rows);
        if (verdict === 'unchecked')
            throw new Error(`${file_path} could not be checked, so it was left as it is: ${rows.join('; ')}`);
        return { damaged: verdict === 'damaged', version };
    } catch (err) {
        if (isCorruption(err) || isIndexComplaint(err.message)) return { damaged: true, version: null };
        throw err;
    } finally {
        db?.close();
    }
}

function inspect(file_path, latest, check) {
    // read-only first, so that looking changes nothing
    try {
        return look(file_path, latest, true, check);
    } catch (err) {
        if (err.errcode === undefined) throw err;
        // a crash can leave a journal that only a connection allowed to write can replay
        return look(file_path, latest, false, check);
    }
}

// damage is believed only when a second look, on a new connection, finds it too
function examine(file_path, latest, check = 'quickCheck') {
    const first = inspect(file_path, latest, check);
    return first.damaged ? inspect(file_path, latest, check) : first;
}

// a backup of ours has a schema version, so an empty database is not one
function isGoodBackup(file, latest) {
    if (fileSize(file) === 0) return false;
    // in full: a backup takes the database's place only if everything in it holds
    const { damaged, version } = examine(file, latest, 'integrityCheck');
    return !damaged && version >= 1;
}

// the newest backup that is sound. One that cannot be examined is noted in skipped and passed over; one from newer
// code still stops everything.
function newestGoodBackup(backups, latest, skipped) {
    for (const file of backups.toReversed()) {
        try {
            if (isGoodBackup(file, latest)) return file;
        } catch (err) {
            if (err.newer_schema) throw err;
            skipped.push({ file, reason: err.message });
        }
    }
    return null;
}

// The name of a backup of this store, up to its .db: the store's name, the time, and the number that orders it. An
// earlier form had no s before a number that only told apart backups of one time.
function backupPattern(file_path) {
    return `^${escapePattern(path.parse(file_path).name)}-(\\d{8}T\\d{9}Z)(?:-(\\d+)|-s(\\d+))?\\.db`;
}

function escapePattern(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// this store's backups, oldest first. Nothing else in the folder is ever restored or removed.
function listBackups(backups_dir, file_path) {
    const pattern = new RegExp(`${backupPattern(file_path)}$`);
    if (!existsSync(backups_dir)) return [];
    return readdirSync(backups_dir)
        .map(file => pattern.exec(file))
        .filter(Boolean)
        // those of the earlier form are older than any with a number
        .sort((a, b) => Number(a[3] ?? 0) - Number(b[3] ?? 0) || a[1].localeCompare(b[1])
            || Number(a[2] ?? 0) - Number(b[2] ?? 0))
        .map(match => path.join(backups_dir, match.input));
}

// what a backup cut off halfway left behind
function removePartials(backups_dir, file_path) {
    const pattern = new RegExp(`${backupPattern(file_path)}\\.partial(?:-wal|-shm|-journal)?$`);
    for (const file of readdirSync(backups_dir))
        if (pattern.test(file)) rmSync(path.join(backups_dir, file), { force: true });
}

// Backups are ordered by a number that only goes up, whatever the clock does: it decides which is restored. The time
// is what the clock says, and is for pruning by day.
function nextBackupName(backups_dir, file_path, at) {
    const newest = listBackups(backups_dir, file_path).at(-1);
    const last = Number(/-s(\d+)\.db$/.exec(newest)?.[1] ?? 0);
    return path.join(backups_dir, `${path.parse(file_path).name}-${timeStamp(at)}-s${last + 1}.db`);
}

// A migration rewrites on purpose, and a wrong one is only noticed later: what was there is copied aside first, under
// a name that no pruning or restore takes for a backup.
function copyBeforeMigrating(db, { file_path, backups_dir, latest, stamp }) {
    const version = db.userVersion();
    // a new database has nothing to keep
    if (version < 1 || version >= latest) return null;
    const target = freeName(path.join(backups_dir, `${path.parse(file_path).name}-before-v${latest}-${stamp}.db`));
    const partial = `${target}.partial`;
    try {
        rmSync(partial, { force: true });
        db.run('VACUUM INTO ?', partial);
        syncFile(partial);
        const copy = openDatabase(partial, { read_only: true });
        try {
            if (copy.userVersion() !== version || judgeCheck(copy.quickCheck()) !== 'ok')
                throw new Error('the copy failed its check');
        } finally {
            copy.close();
        }
        renameSync(partial, target);
        return target;
    } catch (err) {
        rmSync(partial, { force: true });
        throw new Error(`${file_path} was not migrated, as no copy of it could be made first: ${err.message}`,
            { cause: err });
    }
}

function backupTime(file) {
    const [, year, month, day, hour, minute, second, ms] =
        /(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(\d{3})Z(?:-s?\d+)?\.db$/.exec(file);
    return Date.UTC(year, month - 1, day, hour, minute, second, ms);
}

// Puts a sound database at file_path before it is opened, if there should be one and is not, and says what was
// done. Nothing is removed: what was there is set aside under a .corrupt- name.
function recover(file_path, { backups_dir, latest, stamp, step }) {
    // a swap that was cut off is finished before anything is looked at: what is at file_path is then only half there
    const finished = finishSwap(file_path, backups_dir, step);
    const backups = listBackups(backups_dir, file_path);
    let reason = null;
    if (fileSize(file_path) > 0) {
        const found = examine(file_path, latest);
        if (found.damaged) {
            reason = 'damaged';
        } else if (found.version === 0 && backups.length > 0) {
            // never used, where there should be one with memories in it
            reason = 'missing';
        }
    } else if (backups.length > 0 || fileSize(`${file_path}-wal`) > 0) {
        // SQLite deletes a WAL that has no database, so a stray one is set aside even with no backup
        reason = 'missing';
    }
    // sound, or a first run
    if (!reason) return finished;

    // damage may be to the indexes alone, which is repaired on a copy: the rows they index are then all still there
    let staged = reason === 'damaged' ? reindexedCopy(file_path) : null;
    const recovery = { reason, quarantined: null, restored_from: null, backup_time: null, reindexed: staged !== null,
        skipped: [] };
    if (!staged) {
        // chosen before anything is touched: a backup from newer code stops open() with every file as it was
        recovery.restored_from = newestGoodBackup(backups, latest, recovery.skipped);
        if (recovery.restored_from) {
            recovery.backup_time = backupTime(recovery.restored_from);
            staged = `${file_path}.restoring`;
            try {
                copyFileSync(recovery.restored_from, staged);
                syncFile(staged);
            } catch (err) {
                rmSync(staged, { force: true });
                throw err;
            }
        } else if (recovery.skipped.length > 0) {
            // what could not be examined may well be sound: starting empty in its place would lose it
            throw new Error(`No backup of ${file_path} could be restored, and some could not be examined, so it was ` +
                `left as it is: ${recovery.skipped.map(({ reason }) => reason).join('; ')}`);
        }
    }
    const aside = freeName(`${file_path}.corrupt-${stamp}`);
    if (staged) {
        staged = makeReady(file_path, staged, { reason, aside, backup: recovery.restored_from });
        step('ready');
    }
    recovery.quarantined = swapIn(file_path, staged, aside, step);
    return recovery;
}

// a copy of the database and its WAL with the full text indexes made anew and everything checked, or null if it is
// beyond that. Throws for any other trouble, such as a full disk, with nothing replaced.
function reindexedCopy(file_path) {
    const staged = `${file_path}.reindexing`;
    const discard = () => {
        for (const suffix of ['', ...SIDE_FILES]) rmSync(staged + suffix, { force: true });
    };
    // rebuilt as any index is, and failing that replaced without reading their pages, which may be the damaged ones
    for (const remake of [rebuildIndexes, replaceIndexes]) {
        // what an earlier attempt left is ours to remove, and an old WAL must not meet the new copy
        discard();
        let db;
        try {
            for (const suffix of ['', '-wal', '-journal'])
                if (existsSync(file_path + suffix)) copyFileSync(file_path + suffix, staged + suffix);
            db = openDatabase(staged);
            remake(db);
            const rows = db.integrityCheck();
            const verdict = judgeCheck(rows);
            if (verdict === 'damaged') throw failedCheck(rows.join('; '));
            if (verdict !== 'ok') throw new Error(`${staged} could not be checked: ${rows.join('; ')}`);
            checkIndexes(db);
            // folds the WAL in, so that the one file is the whole database
            db.exec('PRAGMA journal_mode = DELETE');
            db.close();
            syncFile(staged);
            return staged;
        } catch (err) {
            db?.close();
            // the next way, and after them the backups. But rolling back for a full disk would lose what is here.
            if (!beyondRepair(err)) {
                discard();
                throw err;
            }
        }
    }
    discard();
    return null;
}

function failedCheck(message) {
    return Object.assign(new Error(message), { failed_check: true });
}

// whether a failed repair says that the copy cannot be repaired, and not that something got in the way
function beyondRepair(err) {
    // 1 is SQLite's plain error, as for a table that a damaged schema no longer has
    return err.failed_check === true || isCorruption(err) || isIndexComplaint(err.message) || (err.errcode & 0xff) === 1;
}

function rebuildIndexes(db) {
    db.transaction(() => {
        for (const table of FTS_TABLES) {
            // without its format number an index cannot be rebuilt, or even dropped: put it back first
            db.exec(`INSERT OR REPLACE INTO ${table}_config (k, v) VALUES ('version', 4)`);
            db.exec(`INSERT INTO ${table} (${table}) VALUES ('rebuild')`);
        }
    });
}

// A damaged index page cannot be rebuilt over, or even dropped. So the indexes are struck from the schema unread,
// VACUUM leaves their pages behind, and they are made again from the rows. VACUUM would as quietly leave behind rows
// that had come loose from their table, so before it everything must be sound, and every page no longer in use must
// be known to have been an index's. That is not known of what hangs from a damaged page, so then this gives up.
// The rows are counted before and after, as a second guard.
function replaceIndexes(db) {
    const rows = JSON.stringify(db.get(ROW_COUNTS_SQL));
    const names = FTS_TABLES.flatMap(table =>
        ['', '_config', '_data', '_docsize', '_idx'].map(part => table + part));
    const created = FTS_TABLES.map(table => db.get('SELECT sql FROM sqlite_master WHERE name = ?', table)?.sql);
    if (created.includes(undefined)) throw failedCheck('The schema has lost a full text index.');
    // dbstat lists a damaged page too
    const struck = new Set(db.all('SELECT pageno FROM dbstat WHERE name IN (SELECT value FROM json_each(?))',
        JSON.stringify(names)).map(row => row.pageno));
    db.exec('PRAGMA writable_schema = ON');
    for (const name of names) db.run('DELETE FROM sqlite_master WHERE tbl_name = ?', name);
    db.exec('PRAGMA writable_schema = RESET');
    const wrong = checkMessages(db.integrityCheck())
        .filter(message => !struck.has(Number(/^Page (\d+): never used$/.exec(message)?.[1])));
    if (wrong.length > 0) throw failedCheck(wrong.join('; '));
    db.exec('VACUUM');
    db.transaction(() => created.forEach(sql => db.exec(sql)));
    rebuildIndexes(db);
    if (JSON.stringify(db.get(ROW_COUNTS_SQL)) !== rows) throw failedCheck('Rows were lost in replacing the indexes.');
}

// throws if an index disagrees with its table, which is what rank 1 compares
function checkIndexes(db) {
    for (const table of FTS_TABLES) db.exec(`INSERT INTO ${table} (${table}, rank) VALUES ('integrity-check', 1)`);
}

function syncFile(file) {
    const fd = openSync(file, 'r+');
    try {
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
}

function freeName(base) {
    const taken = name => ['', ...SIDE_FILES].some(suffix => existsSync(name + suffix));
    let name = base;
    for (let n = 1; taken(name); n++) name = `${base}.${n}`;
    return name;
}

// so that a rename outlasts a power cut
function syncDir(dir) {
    const fd = openSync(dir, 'r');
    try {
        fsyncSync(fd);
    } finally {
        closeSync(fd);
    }
}

// Marks a staged file as complete: from here on, a start that finds it finishes the swap, whatever the live files
// then look like, and it is never thrown away. Its name keeps what the report of that start needs.
function makeReady(file_path, staged, { reason, aside, backup }) {
    const stamp = aside.slice(`${file_path}.corrupt-`.length);
    const ready = `${file_path}.ready-${reason}-${stamp}${backup ? `-from-${path.basename(backup)}` : ''}`;
    renameSync(staged, ready);
    syncDir(path.dirname(file_path));
    return ready;
}

// finishes a swap that was cut off, and returns what recover would have reported for it, or null if there was none
function finishSwap(file_path, backups_dir, step) {
    const pattern = new RegExp(
        `^${escapePattern(path.basename(file_path))}\\.ready-(damaged|missing)-([^-]+)(?:-from-(.+))?$`);
    const dir = path.dirname(file_path);
    const match = readdirSync(dir).map(file => pattern.exec(file)).find(Boolean);
    if (!match) return null;
    const [ready, reason, stamp, backup] = match;
    const restored_from = backup ? path.join(backups_dir, backup) : null;
    return {
        reason, restored_from, backup_time: backup ? backupTime(backup) : null, reindexed: !backup, skipped: [],
        quarantined: swapIn(file_path, path.join(dir, ready), `${file_path}.corrupt-${stamp}`, step),
    };
}

// Moves what is at file_path to the name aside, and ready (if any) into its place. Each step can be taken again, so
// a swap cut off partway is finished by running it once more. Returns aside, or null if nothing was kept.
function swapIn(file_path, ready, aside, step) {
    const setAsideDatabase = () => {
        if (!existsSync(file_path)) return;
        // not over what an earlier try kept
        const name = existsSync(aside) ? freeName(aside) : aside;
        // linked aside and then replaced in one step: at no moment is there no file here
        if (ready) keepAs(file_path, name);
        else renameSync(file_path, name);
    };
    // With nothing to put there, the database goes first: a crash then leaves a WAL with no database, which is set
    // aside, and not a database short of its WAL, which would pass for whole.
    if (!ready) setAsideDatabase();
    // the side files go before anything takes the name: SQLite would apply a WAL or journal left here to it
    for (const suffix of SIDE_FILES)
        if (existsSync(file_path + suffix)) renameSync(file_path + suffix, freeName(aside + suffix));
    step('moved');
    if (ready) {
        setAsideDatabase();
        step('kept');
        renameSync(ready, file_path);
    }
    syncDir(path.dirname(file_path));
    return ['', ...SIDE_FILES].some(suffix => existsSync(aside + suffix)) ? aside : null;
}

function keepAs(file, other_name) {
    try {
        linkSync(file, other_name);
    } catch {
        // not every file system has hard links
        copyFileSync(file, other_name);
    }
}

// written beside the file and renamed over it, so a failed export leaves the last one whole
function writeLines(file, page, convert) {
    const partial = `${file}.partial`;
    const fd = openSync(partial, 'w');
    let count = 0;
    try {
        let rows = page(0);
        while (rows.length > 0) {
            writeFileSync(fd, rows.map(row => JSON.stringify(convert(row)) + '\n').join(''));
            count += rows.length;
            rows = page(rows.at(-1).id);
        }
    } finally {
        closeSync(fd);
    }
    renameSync(partial, file);
    return count;
}

// ---- values: checking what comes in, and making plain objects of what goes out

function oneOf(value, allowed, name) {
    if (!allowed.includes(value))
        throw new Error(`Unknown ${name} "${value}". Use one of: ${allowed.join(', ')}.`);
    return value;
}

function filterList(values, allowed, name) {
    if (values === null) return null;
    if (!Array.isArray(values)) throw new Error(`The ${name} filter must be an array.`);
    return JSON.stringify(values.map(value => oneOf(value, allowed, name)));
}

// every string that is stored comes through one of these two, or through cleanText, uniqueTags or addTurn
function requiredString(value, name) {
    const cleaned = typeof value === 'string' ? stripControls(value) : '';
    if (!cleaned) throw new Error(`The ${name} must be a non-empty string.`);
    return cleaned;
}

function optionalString(value) {
    return value === null || value === undefined ? null : stripControls(String(value));
}

// a world's name, or null for a store that does not use worlds
function worldName(world) {
    // left out, everything saved would be world-less, and its coordinates of no known world
    if (world === undefined)
        throw new Error('MemoryStore.open needs world: the name of the world this run is in, or null for a store ' +
            'that does not use worlds.');
    if (world !== null && !(typeof world === 'string' && WORLD_NAME.test(world)))
        throw new Error(`A world name is up to 48 of a-z, 0-9, _ and -, starting with a letter or digit, ` +
            `not "${world}".`);
    return world;
}

// bound to a world: it says where something is, or what happened somewhere
function isPlaced(memory) {
    return memory.dimension !== null || PLACED_KINDS.includes(memory.kind);
}

// seen in every world, as VISIBLE has it
function isShared(memory) {
    return memory.world === null && !isPlaced(memory);
}

function finiteNumber(value, name) {
    if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number, not ${value}.`);
    return value;
}

function optionalTime(value) {
    return value === null || value === undefined ? null : finiteNumber(value, 'since/until');
}

function clampLimit(limit, fallback) {
    if (typeof limit !== 'number' || Number.isNaN(limit)) return fallback;
    return Math.min(MAX_LIMIT, Math.max(1, Math.trunc(limit)));
}

// Number() would make 1 of true and of [1], and purge would then delete that memory: nothing else is taken for an id
function asId(id) {
    const number = typeof id === 'string' && /^\d+$/.test(id) ? Number(id) : id;
    if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`Not an id: ${String(id)} (${typeof id}).`);
    return number;
}

// Control characters but newline and tab are taken out. node:sqlite (Node 22.24) stores all of 'a\u0000b' but reads
// back 'a', and SQLite's length() says 1 too: a NUL would silently cut a text short.
function stripControls(text) {
    return text.replace(/\p{Cc}/gu, char => char < ' ' && char !== '\n' && char !== '\t' ? '' : char);
}

function cleanText(text) {
    const trimmed = typeof text === 'string' ? stripControls(text).trim() : '';
    if (!trimmed) throw new Error('A memory needs some text.');
    if (trimmed.length > MAX_TEXT)
        throw new Error(`A memory can be ${MAX_TEXT} characters long at most, not ${trimmed.length}.`);
    return trimmed;
}

function cutContent(content) {
    if (content.length <= MAX_TURN) return content;
    // not through the middle of a character that takes two
    const kept = content.slice(0, MAX_TURN).replace(/[\ud800-\udbff]$/, '');
    return `${kept}…[cut, ${content.length} characters in all]`;
}

// what makes two tellings of a memory the same one
function normalizeText(text) {
    return text.normalize('NFC').toLowerCase().replace(/\s+/g, ' ');
}

function uniqueTags(tags) {
    if (!Array.isArray(tags) || tags.some(tag => typeof tag !== 'string'))
        throw new Error('Tags must be an array of strings.');
    const unique = new Map();
    for (const tag of tags.map(tag => stripControls(tag).replace(/\s+/g, ' ').trim()).filter(Boolean))
        if (!unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
    return [...unique.values()];
}

function cleanTags(tags) {
    const cleaned = uniqueTags(tags);
    if (cleaned.length > MAX_TAGS)
        throw new Error(`A memory can have ${MAX_TAGS} tags at most, not ${cleaned.length}.`);
    if (cleaned.some(tag => tag.length > MAX_TAG_LENGTH))
        throw new Error(`A tag can be ${MAX_TAG_LENGTH} characters long at most.`);
    return cleaned;
}

// the game says "minecraft:overworld" and mineflayer "overworld": one dimension
function dimensionName(value) {
    return requiredString(typeof value === 'string' ? value.replace(/^minecraft:/, '') : value, 'position dimension');
}

function sameSpot(a, b) {
    if (a.dimension === null || b.dimension === null) return a.dimension === b.dimension;
    return a.dimension === b.dimension && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= SAME_SPOT_BLOCKS;
}

function positionColumns(position) {
    if (position === null || position === undefined) return { dimension: null, x: null, y: null, z: null };
    return {
        dimension: dimensionName(position.dimension),
        x: finiteNumber(position.x, 'position.x'),
        y: finiteNumber(position.y, 'position.y'),
        z: finiteNumber(position.z, 'position.z'),
    };
}

function withinColumns(within) {
    if (within === null)
        return { within_dimension: null, within_x: null, within_y: null, within_z: null, within_radius: null };
    const { dimension, x, y, z } = positionColumns(within);
    const radius = finiteNumber(within.radius, 'within.radius');
    if (radius < 0) throw new Error(`within.radius must not be negative, not ${radius}.`);
    return { within_dimension: dimension, within_x: x, within_y: y, within_z: z, within_radius: radius };
}

// The words of the query as two FTS5 queries: any of them may match, and all of them must (null unless there are two
// telling words). Each is quoted so that none is read as query syntax. Stopwords are left out, unless there is
// nothing else.
function matchQueries(query) {
    const words = query.toLowerCase().match(/[\p{L}\p{M}\p{N}\p{Co}]+/gu);
    if (!words) return { any: null, all: null };
    const telling = words.filter(word => !STOPWORDS.has(word));
    const quoted = [...new Set(telling.length > 0 ? telling : words)].slice(0, MAX_QUERY_WORDS)
        .map(word => `"${word}"`);
    return {
        any: quoted.join(' OR '),
        all: telling.length > 0 && quoted.length > 1 ? quoted.join(' AND ') : null,
    };
}

function toJson(value, name) {
    const json = JSON.stringify(value);
    if (json === undefined) throw new Error(`${name} must be a JSON value.`);
    if (json.length > MAX_JSON)
        throw new Error(`${name} can be ${MAX_JSON} characters of JSON at most, not ${json.length}.`);
    return json;
}

function checkVector(vector) {
    if (!(vector instanceof Float32Array) || vector.length === 0)
        throw new Error('An embedding must be a Float32Array with numbers in it.');
    if (!vector.every(Number.isFinite)) throw new Error('An embedding must hold finite numbers only.');
}

// little-endian float32 whatever the machine, so the file can move
function toBlob(vector) {
    const blob = new Uint8Array(vector.length * 4);
    const view = new DataView(blob.buffer);
    for (let i = 0; i < vector.length; i++) view.setFloat32(i * 4, vector[i], true);
    return blob;
}

function fromBlob(blob) {
    const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
    const vector = new Float32Array(blob.byteLength / 4);
    for (let i = 0; i < vector.length; i++) vector[i] = view.getFloat32(i * 4, true);
    return vector;
}

function pick(object, keys) {
    return Object.fromEntries(keys.map(key => [key, object[key]]));
}

function toPosition({ dimension, x, y, z }) {
    return dimension === null ? null : { dimension, x, y, z };
}

function toMemory(row) {
    return {
        id: row.id, kind: row.kind, text: row.text, tags: JSON.parse(row.tags), source: row.source,
        speaker: row.speaker, pinned: row.pinned === 1, importance: row.importance, position: toPosition(row),
        created_at: row.created_at, updated_at: row.updated_at, last_recalled_at: row.last_recalled_at,
        recall_count: row.recall_count, forgotten_at: row.forgotten_at, forgotten_by: row.forgotten_by,
        world: row.world,
    };
}

function toVersion(row) {
    return {
        id: row.id, memory_id: row.memory_id, text: row.text, snapshot: JSON.parse(row.snapshot),
        replaced_at: row.replaced_at,
    };
}

function toTurn(row) {
    return {
        id: row.id, role: row.role, speaker: row.speaker, content: row.content, at: row.at,
        position: toPosition(row), session: row.session, world: row.world,
    };
}

function toJob(row) {
    return {
        id: row.id, command: row.command, params: JSON.parse(row.params), position: toPosition(row),
        progress: row.progress === null ? null : JSON.parse(row.progress), status: row.status, result: row.result,
        started_at: row.started_at, updated_at: row.updated_at, finished_at: row.finished_at, world: row.world,
    };
}
