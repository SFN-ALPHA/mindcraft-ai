// The templates a bot has saved, one JSON file each in bots/<bot name>/templates/. Names come from a language
// model that repeats what players say, so no name reaches a path before normalizeName has accepted it.

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import path from 'path';
import { nonAirBlocks, sourceOf, validateTemplate } from './template.js';

const NAME = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** The file name a template name stands for. Throws if it is not an allowed name. */
export function normalizeName(name) {
    const normal = typeof name === 'string' ? name.toLowerCase().replaceAll(' ', '_') : '';
    if (!NAME.test(normal))
        throw new Error(`${JSON.stringify(name)} is not a valid template name. Use up to 48 letters, digits, "_" or "-", starting with a letter or digit.`);
    return normal;
}

/** The directory of a bot's templates. botName must be agent.name. */
export function templateDir(botName) {
    if (typeof botName !== 'string' || botName === '' || botName === '.' || /[/\\\0]|\.\./.test(botName))
        throw new Error(`${JSON.stringify(botName)} is not a valid bot name.`);
    return path.join('bots', botName, 'templates');
}

const templatePath = (botName, name) => path.join(templateDir(botName), `${name}.json`);

/** Writes a template under its name, all at once or not at all. An existing one is kept unless replace is true. */
export function saveTemplate(botName, template, { replace = false } = {}) {
    const name = normalizeName(template.name);
    const stored = { ...template, name };
    const problems = validateTemplate(stored);
    if (problems.length > 0) throw new Error(`The template is not valid: ${problems.join('; ')}.`);
    const file = templatePath(botName, name);
    if (!replace && existsSync(file))
        throw new Error(`There is already a template called ${name}. Choose another name, or set replace to true.`);

    mkdirSync(templateDir(botName), { recursive: true });
    const temporary = path.join(templateDir(botName), `.${name}.${randomUUID()}.tmp`);
    try {
        const fd = openSync(temporary, 'wx');
        try {
            writeFileSync(fd, JSON.stringify(stored));
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        renameSync(temporary, file);
    } catch (err) {
        if (existsSync(temporary)) unlinkSync(temporary);
        throw err;
    }
    return stored;
}

// reads and checks a file, its name being one that is known to be safe
function readTemplate(botName, name) {
    let text;
    try {
        text = readFileSync(templatePath(botName, name), 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT') throw new Error(`There is no template called ${name}.`);
        throw err;
    }
    let template;
    try {
        template = JSON.parse(text);
    } catch (err) {
        throw new Error(`Template ${name} can't be read: it is not valid JSON (${err.message}).`);
    }
    const problems = validateTemplate(template);
    if (problems.length > 0)
        throw new Error(`Template ${name} can't be read: ${problems.slice(0, 3).join('; ')}.`);
    // the file may have been copied or renamed by hand, it goes by the name of the file
    return { ...template, name };
}

/** The saved template of a name. Throws if there is none or its file is damaged. */
export function loadTemplate(botName, name) {
    return readTemplate(botName, normalizeName(name));
}

/** Every saved template as { name, size, blocks, at }, with source if it has no place, or { name, error } for a file that can't be read. */
export function listTemplates(botName) {
    const dir = templateDir(botName);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
        .filter(file => file.endsWith('.json') && !file.startsWith('.'))
        .sort()
        .map(file => {
            const name = file.slice(0, -'.json'.length);
            try {
                if (normalizeName(name) !== name) throw new Error('The file name is not a valid template name.');
                const template = readTemplate(botName, name);
                let blocks = 0;
                for (const _ of nonAirBlocks(template)) blocks++;
                const source = sourceOf(template);
                return { name, size: template.size, blocks, at: template.captured.at, ...(source && { source }) };
            } catch (err) {
                return { name, error: err.message };
            }
        });
}

/** Moves a template to the trash directory, and returns where it went. */
export function deleteTemplate(botName, name) {
    const normal = normalizeName(name);
    const file = templatePath(botName, normal);
    if (!existsSync(file)) throw new Error(`There is no template called ${normal}.`);
    const trash = path.join(templateDir(botName), '.trash');
    mkdirSync(trash, { recursive: true });
    let stamp = Date.now();
    while (existsSync(path.join(trash, `${normal}-${stamp}.json`))) stamp++;
    const target = path.join(trash, `${normal}-${stamp}.json`);
    renameSync(file, target);
    return target;
}
