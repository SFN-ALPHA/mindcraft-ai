// The memory database's numbered migrations. PRAGMA user_version is the number of the last one applied.
// A released migration is never edited: a change to the schema is a new one at the end of the list.

// kind, source and status are checked in store.js, not with CHECK constraints: SQLite cannot alter those without
// rebuilding the table, and a rebuild is the riskiest migration there is.
const INITIAL = `
CREATE TABLE memories (
    -- AUTOINCREMENT: a purged id is never handed out again, so an old reference cannot come to mean another memory
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    norm_text TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    speaker TEXT,
    pinned INTEGER NOT NULL DEFAULT 0,
    importance REAL NOT NULL DEFAULT 0,
    dimension TEXT,
    x REAL,
    y REAL,
    z REAL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    last_recalled_at INTEGER,
    recall_count INTEGER NOT NULL DEFAULT 0,
    forgotten_at INTEGER,
    forgotten_by TEXT,
    -- the world it holds in; null: every world. The same in turns and jobs.
    world TEXT
);
CREATE INDEX memories_same ON memories (kind, norm_text) WHERE forgotten_at IS NULL;
CREATE INDEX memories_place ON memories (dimension, x, z, y) WHERE forgotten_at IS NULL;
-- Not partial, unlike the others: only for a whole index does a check compare how many entries it has with the rows
-- there are, which is what shows a page gone back in time. Every table needs one.
CREATE INDEX memories_recent ON memories (updated_at, id);
CREATE INDEX memories_pinned ON memories (importance, updated_at) WHERE pinned = 1 AND forgotten_at IS NULL;

-- what a memory was before each change
CREATE TABLE memory_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    replaced_at INTEGER NOT NULL
);
CREATE INDEX memory_versions_memory ON memory_versions (memory_id);

-- vector: little-endian float32
CREATE TABLE memory_vectors (
    memory_id INTEGER NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
    model TEXT NOT NULL,
    dim INTEGER NOT NULL,
    vector BLOB NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (memory_id, model)
);
CREATE INDEX memory_vectors_model ON memory_vectors (model);

-- the full text indexes hold no copy of the text. The triggers keep them in step with their tables.
CREATE VIRTUAL TABLE memories_fts USING fts5(text, tags, content='memories', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER memories_fts_insert AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts (rowid, text, tags) VALUES (new.id, new.text, new.tags);
END;
CREATE TRIGGER memories_fts_delete AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts (memories_fts, rowid, text, tags) VALUES ('delete', old.id, old.text, old.tags);
END;
CREATE TRIGGER memories_fts_update AFTER UPDATE OF id, text, tags ON memories BEGIN
    INSERT INTO memories_fts (memories_fts, rowid, text, tags) VALUES ('delete', old.id, old.text, old.tags);
    INSERT INTO memories_fts (rowid, text, tags) VALUES (new.id, new.text, new.tags);
END;

CREATE TABLE turns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    role TEXT NOT NULL,
    speaker TEXT,
    content TEXT NOT NULL,
    at INTEGER NOT NULL,
    dimension TEXT,
    x REAL,
    y REAL,
    z REAL,
    session TEXT,
    world TEXT
);
CREATE INDEX turns_at ON turns (at, id);
CREATE INDEX turns_speaker ON turns (speaker, at);

CREATE VIRTUAL TABLE turns_fts USING fts5(content, content='turns', content_rowid='id', tokenize='porter unicode61');
CREATE TRIGGER turns_fts_insert AFTER INSERT ON turns BEGIN
    INSERT INTO turns_fts (rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER turns_fts_delete AFTER DELETE ON turns BEGIN
    INSERT INTO turns_fts (turns_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER turns_fts_update AFTER UPDATE OF id, content ON turns BEGIN
    INSERT INTO turns_fts (turns_fts, rowid, content) VALUES ('delete', old.id, old.content);
    INSERT INTO turns_fts (rowid, content) VALUES (new.id, new.content);
END;

-- finished_at is null while a job runs, or if the bot stopped in the middle of it
CREATE TABLE jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    command TEXT NOT NULL,
    params TEXT NOT NULL,
    dimension TEXT,
    x REAL,
    y REAL,
    z REAL,
    progress TEXT,
    status TEXT NOT NULL,
    result TEXT,
    started_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    finished_at INTEGER,
    world TEXT
);
CREATE INDEX jobs_started ON jobs (started_at, id);
CREATE INDEX jobs_unfinished ON jobs (started_at, id) WHERE finished_at IS NULL;
`;

// the full text indexes, which can be rebuilt from their tables
export const FTS_TABLES = ['memories_fts', 'turns_fts'];

export const MIGRATIONS = [
    { version: 1, up: db => db.exec(INITIAL) },
];

/** Applies the migrations the database has not had, each in one transaction with its version number. */
export function migrate(db, migrations = MIGRATIONS) {
    for (const { version, up } of migrations) {
        if (db.userVersion() >= version) continue;
        db.transaction(() => {
            // asked again under the write lock: another process may have applied it meanwhile
            if (db.userVersion() >= version) return;
            up(db);
            db.exec(`PRAGMA user_version = ${Number(version)}`);
        });
    }
}
