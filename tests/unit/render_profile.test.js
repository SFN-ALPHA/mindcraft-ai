import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import process from 'node:process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { merge, leftover, render } = require('../../deploy/render-profile.cjs');
const { dropProfiles } = require('../../deploy/drop-env-profiles.cjs');

const repo = relative => fileURLToPath(new URL(`../../${relative}`, import.meta.url));
const script = repo('deploy/render-profile.cjs');

// a temporary folder with base.json and overrides.json; text is written as it is
function files(t, base, overrides) {
    const folder = mkdtempSync(join(tmpdir(), 'render-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const paths = { folder, base: join(folder, 'base.json'), overrides: join(folder, 'overrides.json'), out: join(folder, 'out.json') };
    for (const [path, value] of [[paths.base, base], [paths.overrides, overrides]]) {
        writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    }
    return paths;
}

const read = path => JSON.parse(readFileSync(path, 'utf8'));

test('an override replaces the value of its key, and null removes the key', () => {
    const base = { name: 'a', memory_embedding: { url: 'e' }, conversing: 'hi' };
    const profile = merge(base, { name: 'Steve', memory_embedding: null });
    assert.deepEqual(profile, { name: 'Steve', conversing: 'hi' });
    assert.equal(base.name, 'a');
});

test('two objects are merged key by key, one level deep, and null removes an inner key', () => {
    const base = { model: { api: 'x', url: 'u', params: { a: 1, b: 2 } } };
    assert.deepEqual(merge(base, { model: { url: 'v' } }).model, { api: 'x', url: 'v', params: { a: 1, b: 2 } });
    assert.deepEqual(merge(base, { model: { params: { a: 3 } } }).model.params, { a: 3 });
    assert.deepEqual(merge(base, { model: { params: null } }).model, { api: 'x', url: 'u' });
    assert.deepEqual(base.model, { api: 'x', url: 'u', params: { a: 1, b: 2 } });
});

test('an object and a non-object replace each other, and arrays replace', () => {
    const base = { model: 'name', embedding: { api: 'x' }, modes: ['a', 'b'], stop: { a: 1 } };
    const overrides = { model: { url: 'v' }, embedding: 'y', modes: ['c'], stop: ['d'] };
    assert.deepEqual(merge(base, overrides), overrides);
});

test('an install that has a whole model overrides every key it names', () => {
    const base = { model: { api: 'x', url: 'u', model: 'm', params: { a: 1 } } };
    const model = { api: 'y', url: 'v', model: 'n', params: { b: 2 } };
    assert.deepEqual(merge(base, { model }).model, model);
});

test('the profile is written with mode 0640 and the overriding keys are named', t => {
    const paths = files(t, { name: 'BOT_ACCOUNT_NAME', conversing: '$OWNER $NAME $BASE' }, { name: 'Steve' });
    const line = render(paths.base, paths.overrides, paths.out);
    assert.equal(line, `profile: name from ${paths.overrides}; the rest from the release`);
    assert.deepEqual(read(paths.out), { name: 'Steve', conversing: '$OWNER $NAME $BASE' });
    assert.equal(statSync(paths.out).mode & 0o777, 0o640);
});

test('a placeholder that is left over is found at the top and nested', () => {
    assert.deepEqual(leftover({ name: 'BOT_ACCOUNT_NAME' }), { placeholder: 'BOT_ACCOUNT_NAME', key: 'name' });
    assert.deepEqual(leftover({ model: { url: 'http://MODEL_HOST:8080' } }), { placeholder: 'MODEL_HOST', key: 'model.url' });
    assert.deepEqual(leftover({ a: ['http://EMBED_HOST'] }), { placeholder: 'EMBED_HOST', key: 'a.0' });
    assert.equal(leftover({ conversing: 'You serve $OWNER as $NAME at $BASE.', n: 1, b: null }), null);
});

test('a failed render says why in one line and leaves the old profile alone', t => {
    const cases = [
        [{ name: 'BOT_ACCOUNT_NAME' }, {}, /BOT_ACCOUNT_NAME is still in "name": set it in .*overrides\.json/],
        [{ model: { url: 'MODEL_HOST' } }, {}, /MODEL_HOST is still in "model\.url"/],
        [{}, '{\n "name": Steve\n}', /cannot read .*overrides\.json: not valid JSON/],
        ['{', {}, /cannot read .*base\.json: not valid JSON/],
        [{}, '[]', /overrides\.json is not a JSON object/],
        [{}, 'null', /overrides\.json is not a JSON object/],
    ];
    for (const [base, overrides, message] of cases) {
        const paths = files(t, base, overrides);
        writeFileSync(paths.out, 'old');
        const run = spawnSync(process.execPath, [script, paths.base, paths.overrides, paths.out], { encoding: 'utf8' });
        assert.equal(run.status, 1);
        assert.match(run.stderr, message);
        assert.equal(run.stderr.trimEnd().split('\n').length, 1);
        assert.equal(readFileSync(paths.out, 'utf8'), 'old');
        assert.deepEqual(readdirSync(paths.folder).sort(), ['base.json', 'out.json', 'overrides.json']);
    }
});

test('a missing file is named', t => {
    const paths = files(t, {}, {});
    const run = spawnSync(process.execPath, [script, paths.base, join(paths.folder, 'none.json'), paths.out], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /cannot read .*none\.json: ENOENT/);
});

test('the repo profile with the example values is refused, and with real values keeps the prompts', t => {
    const base = repo('profiles/jarvis.json');
    const example = repo('deploy/config/jarvis.json.example');
    const filled = readFileSync(example, 'utf8')
        .replace('BOT_ACCOUNT_NAME', 'Steve').replace('MODEL_HOST', '127.0.0.1').replace('EMBED_HOST', '127.0.0.1');
    const paths = files(t, {}, filled);
    assert.throws(() => render(base, example, paths.out), /is still in/);
    execFileSync(process.execPath, [script, base, paths.overrides, paths.out]);
    const profile = read(paths.out);
    assert.equal(profile.name, 'Steve');
    assert.equal(profile.conversing, read(base).conversing);
    assert.deepEqual(profile.conversing_context, read(base).conversing_context);
    assert.ok(profile.conversing && profile.conversing_context);
    // the example names only the address: the rest of the model is the release's
    assert.deepEqual(profile.model, { ...read(base).model, url: 'http://127.0.0.1:8080/v1' });
});

test('an install turns presence on with one key and keeps the rest of the release\'s block', t => {
    const paths = files(t, {}, { name: 'TestBot', model: { url: 'u' }, memory_embedding: null, presence: { enabled: true } });
    render(repo('profiles/jarvis.json'), paths.overrides, paths.out);
    assert.deepEqual(read(paths.out).presence, { enabled: true, leave_after_seconds: 180, check_seconds: 15 });
});

test('the profiles entry of an installed jarvis.env is dropped, and nothing else', () => {
    const env = { SETTINGS_JSON: '{"world":"w","profiles":["/etc/mindcraft/jarvis.json"]}' };
    assert.equal(dropProfiles(env), true);
    assert.deepEqual(JSON.parse(env.SETTINGS_JSON), { world: 'w' });
    for (const text of ['{"world":"w"}', 'not json', 'null', undefined]) {
        const other = { SETTINGS_JSON: text };
        assert.equal(dropProfiles(other), false);
        assert.equal(other.SETTINGS_JSON, text);
    }
});
