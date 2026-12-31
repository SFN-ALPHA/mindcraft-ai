// The fork may change upstream's files, but every such change has to be written down in fork/deviations.json,
// so that a merge from upstream knows where to expect conflicts. No npm dependencies: it runs without an install.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const list = JSON.parse(readFileSync(new URL('../../fork/deviations.json', import.meta.url), 'utf8'));
const listed = list.changed_upstream_files;

const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** Why git can't compare against upstream here, or false when it can. */
function unavailable() {
    try {
        // a copy without .git can sit inside some other repository, which must not be compared
        if (realpathSync(git('rev-parse', '--show-toplevel').trim()) !== root) return 'this copy is not a git repository';
    } catch {
        return 'this copy is not a git repository';
    }
    try {
        git('cat-file', '-e', `${list.upstream_base}^{commit}`);
    } catch {
        return `the upstream base commit ${list.upstream_base} is not in this clone`;
    }
    return false;
}

const skip = unavailable();

/** Upstream files that differ in the working tree. A renamed file counts under its upstream name. */
const changed = () => git('diff', '--name-only', '--no-renames', '--diff-filter=MDRT', '-z', list.upstream_base)
    .split('\0').filter(Boolean);

test('every changed upstream file is in fork/deviations.json', { skip }, () => {
    const files = new Set(listed.map(entry => entry.file));
    const unlisted = changed().filter(file => !files.has(file));
    assert.equal(unlisted.length, 0, `Changed upstream files missing from fork/deviations.json: ${unlisted.join(', ')}`);
});

test('every entry in fork/deviations.json is a file that differs from upstream', { skip }, () => {
    const differing = new Set(changed());
    const stale = listed.map(entry => entry.file).filter(file => !differing.has(file));
    assert.equal(stale.length, 0, `Stale entries in fork/deviations.json: ${stale.join(', ')}`);
});

test('every entry in fork/deviations.json has a reason', () => {
    const empty = listed.filter(entry => !entry.reason?.trim()).map(entry => entry.file);
    assert.equal(empty.length, 0, `Entries without a reason in fork/deviations.json: ${empty.join(', ')}`);
});
