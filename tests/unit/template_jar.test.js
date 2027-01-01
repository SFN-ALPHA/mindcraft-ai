import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Buffer } from 'buffer';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import process from 'process';
import { deflateRawSync, gzipSync } from 'zlib';
import nbt from 'prismarine-nbt';
import { findStructures, readEntry, templateName, zipEntries } from '../../src/fork/templates/jar.js';
import { run } from '../../tools/import-structures.js';

// a zip as a jar is one: a local header and the data for each file, then the list of files and the end record
function zip(files, { stored = [] } = {}) {
    const parts = [], list = [];
    let offset = 0;
    for (const [name, content] of Object.entries(files)) {
        const data = Buffer.from(content);
        const method = stored.includes(name) ? 0 : 8;
        const packed = method === 0 ? data : deflateRawSync(data);
        const named = Buffer.from(name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(method, 8);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(named.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(method, 10);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(named.length, 28);
        central.writeUInt32LE(offset, 42);
        parts.push(local, named, packed);
        list.push(central, named);
        offset += local.length + named.length + packed.length;
    }
    const directory = Buffer.concat(list);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(list.length / 2, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, directory, end]);
}

const stone = gzipSync(nbt.writeUncompressed(nbt.comp({
    size: nbt.list(nbt.int([1, 1, 1])),
    palette: nbt.list(nbt.comp([{ Name: nbt.string('minecraft:stone') }])),
    blocks: nbt.list(nbt.comp([{ pos: nbt.list(nbt.int([0, 0, 0])), state: nbt.int(0) }])),
}, ''), 'big'));
const PIECE = 'data/minecraft/structure/village/plains/houses/plains_small_house_1.nbt';

const folder = (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'jar-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
};
const write = (dir, name, data) => {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
    return file;
};

test('the files of a zip are listed and read, packed or stored', () => {
    const jar = zip({ 'a.txt': 'aaaaaaaaaaaa', 'b/c.bin': 'plain' }, { stored: ['b/c.bin'] });
    const entries = zipEntries(jar);
    assert.deepEqual([...entries.keys()], ['a.txt', 'b/c.bin']);
    assert.equal(readEntry(jar, entries.get('a.txt')).toString(), 'aaaaaaaaaaaa');
    assert.equal(readEntry(jar, entries.get('b/c.bin')).toString(), 'plain');
    assert.throws(() => zipEntries(Buffer.from('not a zip at all, but long enough to look')), /not a zip/);
    assert.throws(() => zipEntries(Buffer.alloc(3)), /not a zip/);
});

test('structures are found in the jar, in the jar inside it, and beside a launcher', (t) => {
    const dir = folder(t);
    const server = zip({ [PIECE]: stone, 'data/minecraft/recipe/x.json': '{}' });
    const direct = findStructures(write(dir, 'server.jar', server));
    assert.deepEqual(direct.files.map(f => f.path), [PIECE]);
    assert.deepEqual(direct.files[0].read(), stone);

    const bundle = zip({ 'META-INF/versions/9.9/server-9.9.jar': server });
    const nested = findStructures(write(dir, 'bundle.jar', bundle));
    assert.deepEqual(nested.files.map(f => f.path), [PIECE]);
    assert.match(nested.where, /server-9\.9\.jar inside/);

    const launcher = write(dir, 'run/paper.jar', zip({ 'META-INF/versions/9.9/server-9.9.jar.patch': 'x' }));
    assert.match(findStructures(launcher).error, /launcher for 9\.9 .* no server jar/);
    write(dir, 'run/cache/mojang_8.8.jar', server);
    assert.match(findStructures(launcher).error, /no server jar/, 'another version is not taken');
    write(dir, 'run/cache/mojang_9.9.jar', bundle);
    assert.match(findStructures(launcher).where, /inside .*mojang_9\.9\.jar/);
    assert.match(findStructures(write(dir, 'junk.jar', 'junk')).error, /can't be read/);
});

test('template names are short, readable and distinct', () => {
    assert.equal(templateName(PIECE), 'vanilla_village_plains_small_house_1');
    assert.equal(templateName('data/minecraft/structures/igloo/top.nbt', ''), 'igloo_top');
    const long = `data/minecraft/structure/village/savanna/zombie/town_centers/${'very_long_'.repeat(4)}1.nbt`;
    const taken = new Set();
    const first = templateName(long, 'vanilla_', taken);
    assert.equal(first.length, 48);
    assert.notEqual(templateName(long.replace('1.nbt', '2.nbt'), 'vanilla_', taken), first);
    assert.notEqual(templateName(PIECE, 'vanilla_', new Set(['vanilla_village_plains_small_house_1'])), 'vanilla_village_plains_small_house_1');
});

test('the import tool lists what matches and answers bad usage with 2', (t) => {
    const dir = folder(t);
    const jar = write(dir, 'server.jar', zip({ [PIECE]: stone }));
    const said = [];
    t.mock.method(console, 'log', (line) => said.push(line));
    t.mock.method(console, 'error', () => {});
    // the tool moves to the repository folder, where its templates go
    const from = process.cwd();
    t.after(() => process.chdir(from));

    assert.equal(run(['--jar', jar, '--match', 'village/plains', '--list']), 0);
    assert.ok(said.includes('vanilla_village_plains_small_house_1  1x1x1  1 blocks'), said.join('\n'));
    assert.match(said.at(-1), /Would import 1 of 1/);
    assert.equal(run(['--jar', jar, '--match', 'desert', '--list']), 1);
    assert.equal(run(['--jar', jar]), 2);
    assert.equal(run(['--jar', jar, '--match', 'village', '--bot', '../x']), 2);
});

test('the import tool counts a file it does not understand, says why and exits with 1', (t) => {
    const dir = folder(t);
    const strange = gzipSync(nbt.writeUncompressed(nbt.comp({
        size: nbt.list(nbt.int([1, 1, 1])),
        palette: nbt.list(nbt.comp([{ block: nbt.string('minecraft:stone') }])),
        blocks: nbt.list(nbt.comp([{ pos: nbt.list(nbt.int([0, 0, 0])), state: nbt.int(0) }])),
    }, ''), 'big'));
    const other = PIECE.replace('_1.nbt', '_2.nbt');
    const said = [];
    t.mock.method(console, 'log', (line) => said.push(line));
    const from = process.cwd();
    t.after(() => process.chdir(from));

    const none = write(dir, 'none.jar', zip({ [PIECE]: strange, [other]: strange }));
    assert.equal(run(['--jar', none, '--match', 'village', '--list']), 1);
    assert.match(said.at(-1), /Would import 0 of 2 .*, 2 could not be read: .*_1\.nbt: .*palette entry 0 has no block name/);
    assert.equal(said.filter(line => line.startsWith('could not read ')).length, 2);

    const some = write(dir, 'some.jar', zip({ [PIECE]: stone, [other]: strange }));
    assert.equal(run(['--jar', some, '--match', 'village', '--list']), 1);
    assert.match(said.at(-1), /Would import 1 of 2 .*, 1 could not be read: .*_2\.nbt/);
});
