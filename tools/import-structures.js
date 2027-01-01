#!/usr/bin/env node
// Imports the game's own structure files from a server jar as a bot's templates. The files are Mojang's: nothing
// read from a jar, converted or not, may be added to this repository. The templates land in bots/<name>/templates/,
// which git ignores.
import { existsSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findStructures, templateName } from '../src/fork/templates/jar.js';
import { normalizeName, saveTemplate, templateDir } from '../src/fork/templates/library.js';
import { templateFromStructure } from '../src/fork/templates/structure_nbt.js';
import { nonAirBlocks } from '../src/fork/templates/template.js';

const USAGE = `Usage: node tools/import-structures.js --jar PATH --match TEXT --bot NAME [options]

  --jar PATH      a server jar: vanilla, Paper's patched jar, or a launcher with its cache/ folder beside it
  --match TEXT    import the structure files whose path holds this, like village/plains/houses
  --bot NAME      whose templates they become, in bots/NAME/templates/
  --prefix TEXT   what their names start with, default vanilla_
  --replace       overwrite templates that are already there
  --list          only print what would be imported

Exit code: 0 if anything was imported or listed, 1 if nothing was or a file could not be read, 2 for bad usage.`;

function usage(problem) {
    console.error(`${problem}\n\n${USAGE}`);
    return 2;
}

/** What the command line does, returning its exit code. */
export function run(args) {
    let options;
    try {
        options = parseArgs({
            args,
            options: {
                jar: { type: 'string' }, match: { type: 'string' }, bot: { type: 'string' },
                prefix: { type: 'string', default: 'vanilla_' },
                replace: { type: 'boolean' }, list: { type: 'boolean' }, help: { type: 'boolean' },
            },
        }).values;
    } catch (err) {
        return usage(err.message);
    }
    const { jar, match, bot, prefix, replace, list, help } = options;
    if (help) {
        console.log(USAGE);
        return 0;
    }
    if (!jar || !match || (!bot && !list)) return usage('--jar, --match and --bot are needed.');
    try {
        if (bot) templateDir(bot);
        normalizeName(`${prefix}x`);
    } catch (err) {
        return usage(err.message);
    }
    if (!existsSync(jar)) return usage(`There is no file ${jar}.`);

    const found = findStructures(path.resolve(jar));
    if (found.error) {
        console.error(found.error);
        return 1;
    }
    console.log(`Structure files from ${found.where}`);
    // templates are kept relative to the folder the bot runs in
    process.chdir(fileURLToPath(new URL('..', import.meta.url)));

    const matched = found.files.filter(file => file.path.includes(match));
    const taken = new Set();
    let done = 0, kept = 0, skipped = 0;
    const unread = [];
    for (const file of matched) {
        const name = templateName(file.path, prefix, taken);
        let line;
        try {
            let template;
            try {
                template = templateFromStructure(file.read(), { name });
            } catch (err) {
                template = { error: `It can't be taken out of the jar (${err.message}).`, unread: true };
            }
            if (template.unread) {
                unread.push(`${file.path}: ${template.error}`);
                console.log(`could not read ${unread.at(-1)}`);
                continue;
            }
            if (template.error) throw new Error(template.error);
            let blocks = 0;
            for (const _ of nonAirBlocks(template)) blocks++;
            const { x, y, z } = template.size;
            line = `${name}  ${x}x${y}x${z}  ${blocks} blocks`;
            if (!list) saveTemplate(bot, template, { replace });
            done++;
        } catch (err) {
            if (line && /already a template/.test(err.message)) {
                kept++;
                console.log(`kept ${line} (already there, --replace overwrites it)`);
            } else {
                skipped++;
                console.log(`skipped ${file.path}: ${err.message}`);
            }
            continue;
        }
        console.log(line);
    }
    console.log(`${list ? 'Would import' : 'Imported'} ${done} of ${matched.length} files matching "${match}"` +
        `${kept ? `, ${kept} already there` : ''}${skipped ? `, ${skipped} skipped` : ''}` +
        // the first reason is repeated, as one change of the game's format fails every file alike
        `${unread.length ? `, ${unread.length} could not be read: ${unread[0]}` : '.'}`);
    return done > 0 && unread.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = run(process.argv.slice(2));
