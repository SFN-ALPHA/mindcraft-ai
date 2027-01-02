// Commands for structure memory: capture a build into a template, look at templates and compare them with the world.
// They only read the world and the bot's own files, so they are queries.

import { Vec3 } from 'vec3';
import {
    captureTemplate, compareTemplate, describeComparison, describeTemplate, nonAirBlocks, sourceOf,
} from '../templates/template.js';
import { deleteTemplate, listTemplates, loadTemplate, saveTemplate } from '../templates/library.js';

export const dimensionOf = (bot) => String(bot.game.dimension).replace(/^minecraft:/, '');
export const itemCheck = (bot) => (name) => bot.registry.itemsByName[name] !== undefined;

// reads the world in the form templates take it, null where the chunk is not loaded
export const blockReader = (bot) => (x, y, z) => {
    const block = bot.blockAt(new Vec3(x, y, z));
    if (!block) return null;
    const result = { name: block.name, properties: block.getProperties() };
    if (block.name.endsWith('_sign')) {
        try {
            const [front, back] = block.getSignText?.() ?? [];
            result.sign = { front: front?.trimEnd() ?? '', back: back?.trimEnd() ?? '' };
        } catch {
            // the text is left out when it can't be read
        }
    }
    return result;
};

// a command answers with a sentence whatever goes wrong
export const safely = (what, run) => (agent, ...args) => {
    try {
        return run(agent, ...args);
    } catch (err) {
        console.warn(`Could not ${what}:`, err);
        return `Could not ${what}: ${err.message}`;
    }
};

export function savedSummary(saved) {
    const { size, materials } = saved;
    let count = 0;
    for (const _ of nonAirBlocks(saved)) count++;
    const top = Object.keys(materials).sort((a, b) => materials[b] - materials[a]);
    let res = `Saved template "${saved.name}": ${size.x} x ${size.y} x ${size.z} (x by y by z), ${count} blocks.`;
    if (top.length > 0) res += ` Materials: ${top.slice(0, 5).map(item => `${materials[item]} ${item}`).join(', ')}`;
    if (top.length > 5) res += ` and ${top.length - 5} more kinds`;
    return res;
}

// more names than this are not listed one by one: the game's own structures come by the hundred
const MAX_LISTED = 20;
// the least a group has to hold to be told as a group
const MIN_GROUP = 5;

/**
 * The answer of listTemplates for what the library lists, all of it or the names that hold a word. Too many to list
 * are told by group, a group being the templates that share the first three words of their name.
 */
export function listText(templates, word = '') {
    const wanted = String(word ?? '').trim().toLowerCase();
    const shown = wanted ? templates.filter(t => t.name.includes(wanted)) : templates;
    if (shown.length === 0)
        return wanted ? `No template has "${wanted}" in its name.` : 'There are no templates yet. captureTemplate makes one.';
    const line = (t) => t.error
        ? `\n- ${t.name}: unreadable. ${t.error}`
        : `\n- ${t.name}: ${t.size.x} x ${t.size.y} x ${t.size.z}, ${t.blocks} blocks, ${t.source ?? 'captured'} ${t.at}`;
    if (shown.length <= MAX_LISTED) return 'TEMPLATES' + shown.map(line).join('');
    const groups = new Map();
    for (const t of shown) {
        const key = t.name.split('_').slice(0, 3).join('_');
        groups.set(key, [...groups.get(key) ?? [], t]);
    }
    let text = `TEMPLATES (${shown.length}, too many to list each)`;
    for (const [key, members] of groups) {
        text += members.length < MIN_GROUP ? members.map(line).join('') : `\n- ${key}...: ${members.length} templates`;
    }
    return `${text}\nGive a word to list the ones whose name holds it, like listTemplates("${[...groups.keys()][0].split('_').pop()}").`;
}

const nameParam = { type: 'string', description: 'the name of the template' };

export const templateCommands = [
    {
        name: "!captureTemplate",
        description: "Remember a build block by block as a named template, from two opposite corners of a box around it. Use it when asked to remember, save or copy a structure.",
        params: {
            'name': { type: 'string', description: 'a short name for the template, like small_barn' },
            'x1': { type: 'int', description: 'x coordinate of the first corner' },
            'y1': { type: 'int', description: 'y coordinate of the first corner' },
            'z1': { type: 'int', description: 'z coordinate of the first corner' },
            'x2': { type: 'int', description: 'x coordinate of the opposite corner' },
            'y2': { type: 'int', description: 'y coordinate of the opposite corner' },
            'z2': { type: 'int', description: 'z coordinate of the opposite corner' },
            'replace': { type: 'boolean', description: 'overwrite a template that already has this name', optional: true, default: false }
        },
        perform: safely('capture the template', function (agent, name, x1, y1, z1, x2, y2, z2, replace) {
            const template = captureTemplate(blockReader(agent.bot), { x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 },
                { name, dimension: dimensionOf(agent.bot), itemExists: itemCheck(agent.bot) });
            if (template.error) return template.error;
            return savedSummary(saveTemplate(agent.name, template, { replace }));
        })
    },
    {
        name: "!listTemplates",
        description: "List the templates of builds you have remembered. Use it to find a template's name. With many templates it lists groups: give a word to see the templates whose name holds it.",
        params: {
            'word': { type: 'string', description: 'only templates whose name holds this, like "desert" or "house"', optional: true, default: '' }
        },
        perform: safely('list the templates', function (agent, word) {
            return listText(listTemplates(agent.name), word);
        })
    },
    {
        name: "!describeTemplate",
        description: "Show a template's size, materials and a map of its layers. Use it to see what a remembered build looks like or what it takes to build it.",
        params: {
            'name': nameParam,
            'layer': { type: 'int', description: 'one layer to show, 0 is the bottom, -1 for no particular layer', optional: true, default: -1 }
        },
        perform: safely('describe the template', function (agent, name, layer) {
            return describeTemplate(loadTemplate(agent.name, name), { layer: layer === -1 ? undefined : layer, itemExists: itemCheck(agent.bot) });
        })
    },
    {
        name: "!compareTemplate",
        description: "Compare a template with the place it was captured from, listing missing, extra and wrong blocks. Use it to check a build for damage or changes.",
        params: { 'name': nameParam },
        perform: safely('compare the template', function (agent, name) {
            const template = loadTemplate(agent.name, name);
            const source = sourceOf(template);
            if (source) {
                return `Template "${template.name}" was ${source === 'designed' ? 'designed' : 'imported from the game'}, so it has no place ` +
                    'of its own to compare with. findSite chooses a site to build it. For a building that stands, identifyBuild ' +
                    'finds which template it is, and repairPlan then compares the two there.';
            }
            const dimension = dimensionOf(agent.bot);
            if (template.captured.dimension !== dimension)
                return `Template "${template.name}" was captured in ${template.captured.dimension} and you are in ${dimension}. Go there to compare it.`;
            return describeComparison(compareTemplate(template, blockReader(agent.bot), template.captured.origin));
        })
    },
    {
        name: "!deleteTemplate",
        description: "Forget a template. Use it only when asked to delete or forget one.",
        params: { 'name': nameParam },
        perform: safely('delete the template', function (agent, name) {
            deleteTemplate(agent.name, name);
            return `Deleted template "${name}".`;
        })
    },
];
