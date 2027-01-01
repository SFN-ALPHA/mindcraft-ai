// jarvis.service builds the bot's profile with this before each start: the release's profile, with the values of
// this install laid over it. A hand-made copy in /etc went stale whenever the release's profile changed.
//
//   node render-profile.cjs BASE OVERRIDES OUT
'use strict';

const { chmodSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');

const placeholders = ['BOT_ACCOUNT_NAME', 'MODEL_HOST', 'EMBED_HOST'];

const oneLine = text => String(text).replace(/\s+/g, ' ');

function readObject(file) {
    let value;
    try { value = JSON.parse(readFileSync(file, 'utf8')); }
    catch (err) {
        const reason = err instanceof SyntaxError ? `not valid JSON: ${err.message}` : err.message;
        throw new Error(`cannot read ${file}: ${oneLine(reason)}`);
    }
    if (!isObject(value)) throw new Error(`${file} is not a JSON object`);
    return value;
}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Where both values are objects their keys are merged, one level deep, so that an install that sets only a url
// still gets the release's other model settings. Anything else replaces, and null removes the key.
function merge(base, overrides, deeper = true) {
    const result = { ...base };
    for (const [key, value] of Object.entries(overrides)) {
        if (value === null) delete result[key];
        else if (deeper && isObject(base[key]) && isObject(value)) result[key] = merge(base[key], value, false);
        else result[key] = value;
    }
    return result;
}

// the first placeholder that is still there, with the path of its key
function leftover(value, path = '') {
    if (typeof value === 'string') {
        const placeholder = placeholders.find(name => value.includes(name));
        return placeholder ? { placeholder, key: path } : null;
    }
    if (!value || typeof value !== 'object') return null;
    for (const [key, inner] of Object.entries(value)) {
        const found = leftover(inner, path ? `${path}.${key}` : key);
        if (found) return found;
    }
    return null;
}

// a rename, so that a failed write never leaves half a profile
function writeAtomic(file, text) {
    const temporary = `${file}.${process.pid}.tmp`;
    try {
        writeFileSync(temporary, text, { mode: 0o640 });
        chmodSync(temporary, 0o640); // whatever the umask says
        renameSync(temporary, file);
    } catch (err) {
        rmSync(temporary, { force: true });
        throw new Error(`cannot write ${file}: ${oneLine(err.message)}`);
    }
}

// returns the line that tells the operator what the install overrides
function render(baseFile, overridesFile, outFile) {
    const base = readObject(baseFile);
    const overrides = readObject(overridesFile);
    const profile = merge(base, overrides);
    const found = leftover(profile);
    if (found) throw new Error(`${found.placeholder} is still in "${found.key}": set it in ${overridesFile}`);
    writeAtomic(outFile, `${JSON.stringify(profile, null, 4)}\n`);
    const keys = Object.keys(overrides);
    return `profile: ${keys.join(', ') || 'nothing'} from ${overridesFile}; the rest from the release`;
}

module.exports = { merge, leftover, render };

if (require.main === module) {
    const args = process.argv.slice(2);
    try {
        if (args.length !== 3) throw new Error('usage: render-profile.cjs BASE OVERRIDES OUT');
        console.log(render(...args));
    } catch (err) {
        console.error(`render-profile: ${err.message}`);
        process.exitCode = 1;
    }
}
