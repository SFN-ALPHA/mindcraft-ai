// Finds the game's structure files in a server jar. A jar is a zip, and reading one takes only its list of files and
// zlib, so there is no package and no unzip program to depend on.

import { createHash } from 'crypto';
import { existsSync, readdirSync, readFileSync } from 'fs';
import path from 'path';
import { inflateRawSync } from 'zlib';

const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50;
// "structures" is what older versions call the folder
const STRUCTURE = /^data\/minecraft\/structures?\/.+\.nbt$/;
const NESTED = /^META-INF\/versions\/[^/]+\/[^/]+\.jar$/;
const PATCH = /^META-INF\/versions\/([^/]+)\/[^/]+\.jar\.patch$/;

/** The files of a zip held in a buffer, as a Map from their names to what readEntry takes. Throws if it is no zip. */
export function zipEntries(buffer) {
    // the end record is last, behind a comment of at most 65535 bytes
    let end = buffer.length - 22;
    while (end > 0 && end > buffer.length - 22 - 0xffff && buffer.readUInt32LE(end) !== END) end--;
    if (end < 0 || buffer.readUInt32LE(end) !== END) throw new Error('it is not a zip file');
    const count = buffer.readUInt16LE(end + 10);
    let at = buffer.readUInt32LE(end + 16);
    if (count === 0xffff || at === 0xffffffff) throw new Error('it is a zip64 file, which is not read here');

    const entries = new Map();
    for (let i = 0; i < count; i++) {
        if (buffer.readUInt32LE(at) !== CENTRAL) throw new Error('its list of files is damaged');
        const nameLength = buffer.readUInt16LE(at + 28);
        entries.set(buffer.toString('utf8', at + 46, at + 46 + nameLength), {
            method: buffer.readUInt16LE(at + 10),
            packed: buffer.readUInt32LE(at + 20),
            size: buffer.readUInt32LE(at + 24),
            offset: buffer.readUInt32LE(at + 42),
        });
        at += 46 + nameLength + buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    }
    return entries;
}

/** The bytes of one file of a zip. */
export function readEntry(buffer, { method, packed, size, offset }) {
    if (buffer.readUInt32LE(offset) !== LOCAL) throw new Error('a file in it is damaged');
    const start = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    const data = buffer.subarray(start, start + packed);
    if (data.length !== packed) throw new Error('it is cut short');
    if (method === 0) return data;
    if (method === 8) return inflateRawSync(data, { maxOutputLength: Math.max(1, size) });
    throw new Error(`a file in it is packed by method ${method}, which is not read here`);
}

const structuresIn = (buffer, entries, where) => {
    const files = [...entries.keys()].filter(name => STRUCTURE.test(name)).sort()
        .map(name => ({ path: name, read: () => readEntry(buffer, entries.get(name)) }));
    return files.length > 0 ? { files, where } : null;
};

// the structures of one jar, or of the server jar packed inside it; patched is the version of a launcher jar
function searchJar(file) {
    const buffer = readFileSync(file);
    const entries = zipEntries(buffer);
    const direct = structuresIn(buffer, entries, file);
    if (direct) return { found: direct };
    for (const name of [...entries.keys()].filter(name => NESTED.test(name))) {
        const inner = readEntry(buffer, entries.get(name));
        const found = structuresIn(inner, zipEntries(inner), `${name} inside ${file}`);
        if (found) return { found };
    }
    return { patched: [...entries.keys()].map(name => name.match(PATCH)?.[1]).find(Boolean) };
}

// the jars a server keeps beside its launcher: cache/*.jar and versions/<version>/*.jar
function jarsBeside(file) {
    const folder = path.dirname(file);
    const list = (dir) => existsSync(dir) ? readdirSync(dir, { withFileTypes: true }) : [];
    const jars = (dir) => list(dir).filter(one => one.isFile() && one.name.endsWith('.jar')).map(one => path.join(dir, one.name));
    const versions = path.join(folder, 'versions');
    return [...jars(path.join(folder, 'cache')),
        ...list(versions).filter(one => one.isDirectory()).flatMap(one => jars(path.join(versions, one.name)))]
        .filter(jar => path.resolve(jar) !== path.resolve(file));
}

/**
 * The structure files of a server jar as { files: [{ path, read() }], where }, or { error }. It looks inside the jar,
 * in the jar packed in it, and for a launcher that holds only a patch, in cache/ and versions/ beside it.
 */
export function findStructures(file) {
    let first;
    try {
        first = searchJar(file);
    } catch (err) {
        return { error: `${file} can't be read: ${err.message}.` };
    }
    if (first.found) return first.found;

    const { patched } = first;
    // another version's houses would be worse than none
    const beside = jarsBeside(file).filter(jar => !patched || jar.includes(patched));
    const failed = [];
    for (const jar of beside) {
        try {
            const { found } = searchJar(jar);
            if (found) return found;
        } catch (err) {
            failed.push(`${jar}: ${err.message}`);
        }
    }
    let res = `No structure files in ${file}`;
    if (patched) res += `, which is a launcher for ${patched} that holds only a patch`;
    res += beside.length > 0 ? `, and none in ${beside.join(', ')}.` : `, and no server jar in cache/ or versions/ beside it.`;
    if (failed.length > 0) res += ` Unreadable: ${failed.join('; ')}.`;
    return { error: `${res} Give the jar of a server that has run once (cache/mojang_<version>.jar in its folder).` };
}

/**
 * The template name of a structure file: the prefix and its path, without the folders the file name says again, so
 * village/plains/houses/plains_small_house_1 is vanilla_village_plains_small_house_1. A name over 48 characters, or
 * one already in taken, ends in a few characters of the path's hash.
 */
export function templateName(file, prefix = 'vanilla_', taken = new Set()) {
    const folders = file.replace(/^data\/minecraft\/structures?\//, '').replace(/\.nbt$/, '').split('/');
    const base = folders.pop();
    const words = base.split('_');
    const kept = folders.filter(folder => folder !== 'houses' && !words.includes(folder));
    let name = (prefix + [...kept, base].join('_')).toLowerCase().replace(/[^a-z0-9_-]/g, '_');
    if (name.length > 48 || taken.has(name))
        name = `${name.slice(0, 41)}_${createHash('sha1').update(file).digest('hex').slice(0, 6)}`;
    taken.add(name);
    return name;
}
