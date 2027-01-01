// The only file that imports node:sqlite. Node still calls the module experimental, so everything else goes through
// this adapter and another driver can be swapped in here.

import { DatabaseSync, backup as onlineBackup } from 'node:sqlite';

const BUSY_TIMEOUT_MS = 5000;

// SQLITE_CORRUPT and SQLITE_NOTADB: the file itself is bad. A locked file, a full disk or a permission problem have
// other codes, and must never be taken for damage.
const DAMAGE_CODES = new Set([11, 26]);

export function isCorruption(err) {
    return err?.errcode !== undefined && DAMAGE_CODES.has(err.errcode & 0xff);
}

// What quick_check and integrity_check say about a damaged file, as seen with SQLite 3.54.1 (memory_store.test.js
// damages files to show it):
//   thrown, code 11: "database disk image is malformed" (most damaged pages, the full text index's too; truncation)
//   rows: "*** in database main ***\nTree 17 page 32 cell 16: Extends off end of page\n..."
//         "*** in database main ***\nTree 4 page 34: btreeInitPage() returns error code 11"
//         "fts5: corruption found reading blob 2473901162497 from table \"memories_fts\""
//         "fts5: corrupt structure record for table \"memories_fts\""
//   thrown, code 1: "invalid fts5 file format (found 0, expected 4 or 5) - run 'rebuild'"
// Some damage to an index reports "ok" from both checks, so it is not seen at open: a bad averages record, an emptied
// docsize or idx table, words that no longer match the table. The index's own 'integrity-check' command with rank 1
// finds all of these but the emptied idx table.
// A damaged page of an index cannot be got rid of by 'rebuild' or DROP TABLE, which both throw code 11. dbstat still
// lists the page, as 'corrupted', but not the pages that hang from it.
// SQLite can also report that it could not check, which was not provoked here but is in the library's strings:
//   "unable to get the page. error code=N", "failed to get page N",
//   "unable to validate the inverted index for FTS5 table main.memories_fts: <error>"

// the messages of the rows, one each, without the headings
export function checkMessages(rows) {
    return rows.flatMap(row => row.split('\n')).filter(line => line && !line.startsWith('*** in database '));
}

// a failed read, a full memory and the like say nothing about what is in the file
function couldNotCheck(message) {
    if (/unable to validate|failed to get page/.test(message)) return true;
    const code = /unable to get the page\. error code=(\d+)/.exec(message)?.[1];
    return code !== undefined && !DAMAGE_CODES.has(Number(code) & 0xff);
}

/** What the rows of a check mean: 'ok', 'damaged', or 'unchecked' if SQLite could not read what it was to check. */
export function judgeCheck(rows) {
    if (rows.length === 1 && rows[0] === 'ok') return 'ok';
    return rows.length === 0 || checkMessages(rows).some(couldNotCheck) ? 'unchecked' : 'damaged';
}

// true for a complaint about a full text index, which can be rebuilt from its table
export function isIndexComplaint(message) {
    return /^(fts5: |malformed inverted index for FTS5 |invalid fts5 file format)/.test(message);
}

class Database {
    constructor(file_path, { read_only }) {
        this.db = new DatabaseSync(file_path, { readOnly: read_only });
        this.file_path = file_path;
        this.statements = new Map();
        this.depth = 0;
        // the error at which SQLite rolled back the transaction that is still running here
        this.lost = null;
        this.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    }

    exec(sql) {
        this.attempt(() => this.db.exec(sql));
    }

    // SQLite rolls a whole transaction back by itself after some errors, a full disk among them. Nothing more may then
    // run as part of it, or each statement would be committed on its own.
    attempt(statement) {
        const gone = () => this.depth > 0 && !this.db.isTransaction;
        if (gone()) throw this.lost ?? new Error('SQLite has rolled the transaction back.');
        try {
            return statement();
        } catch (err) {
            if (gone()) this.lost ??= err;
            throw err;
        }
    }

    // the SQL of every caller is constant, so the cache stays small
    prepare(sql) {
        let statement = this.statements.get(sql);
        if (!statement) {
            statement = this.db.prepare(sql);
            this.statements.set(sql, statement);
        }
        return statement;
    }

    // params are either positional values or one object for $named ones
    run(sql, ...params) {
        const { changes, lastInsertRowid } = this.attempt(() => this.prepare(sql).run(...params));
        return { changes: Number(changes), id: Number(lastInsertRowid) };
    }

    get(sql, ...params) {
        return this.attempt(() => this.prepare(sql).get(...params));
    }

    all(sql, ...params) {
        return this.attempt(() => this.prepare(sql).all(...params));
    }

    // fn must be synchronous: all of its changes are committed, or none. A call inside another is a savepoint, so
    // that its failure undoes its own changes even if the outer one catches it and goes on.
    transaction(fn) {
        const nested = this.depth > 0;
        // IMMEDIATE takes the write lock now, so a busy database is waited for here and not halfway through
        this.exec(nested ? 'SAVEPOINT nested' : 'BEGIN IMMEDIATE');
        this.depth++;
        try {
            const result = fn();
            if (typeof result?.then === 'function') throw new Error('A transaction function must be synchronous.');
            // throws if SQLite rolled back and fn went on regardless
            this.exec(nested ? 'RELEASE nested' : 'COMMIT');
            return result;
        } catch (err) {
            try {
                this.db.exec(nested ? 'ROLLBACK TO nested; RELEASE nested' : 'ROLLBACK');
            } catch {
                // SQLite has already rolled back after some errors. The first error is the one to report.
            }
            throw err;
        } finally {
            if (--this.depth === 0) this.lost = null;
        }
    }

    inTransaction() {
        return this.depth > 0;
    }

    userVersion() {
        return this.get('PRAGMA user_version').user_version;
    }

    // the rows of the check, for judgeCheck
    quickCheck() {
        return this.all('PRAGMA quick_check').map(row => row.quick_check);
    }

    // every complaint, not only the first hundred
    integrityCheck() {
        return this.all('PRAGMA integrity_check(2147483647)').map(row => row.integrity_check);
    }

    close() {
        if (this.closed) return;
        this.closed = true;
        this.statements.clear();
        this.db.close();
    }
}

export function openDatabase(file_path, { read_only = false } = {}) {
    return new Database(file_path, { read_only });
}

/**
 * Online backup of the database at `from` into the file `to`, while other connections go on writing.
 * The source has a connection of its own and is copied in one step, so the copy is one consistent snapshot.
 */
export async function copyDatabase(from, to) {
    const source = openDatabase(from, { read_only: true });
    try {
        await onlineBackup(source.db, to, { rate: -1 });
    } finally {
        source.close();
    }
}
