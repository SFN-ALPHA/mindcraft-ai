// Commands for designing a template and changing one. They touch nothing but the bot's own template files, and every
// change answers with what the check finds, so that the model sees its mistakes without another turn.

import { existsSync } from 'fs';
import path from 'path';
import {
    checkText, copyTemplate, emptyTemplate, isImported, replaceBlocks, resizeTemplate, setBox, turnTemplate, writeLayer,
} from '../templates/edit.js';
import { loadTemplate, normalizeName, saveTemplate, templateDir } from '../templates/library.js';
import { nonAirBlocks } from '../templates/template.js';
import { safely } from './templates.js';

// problems named after a change, and by checkTemplate
const FIRST_PROBLEMS = 5;
const ALL_PROBLEMS = 20;
const WERE_NAMED = 5;

const cellCount = (n) => `${n} cell${n === 1 ? '' : 's'}`;

function state(template) {
    const { size } = template;
    let blocks = 0;
    for (const _ of nonAirBlocks(template)) blocks++;
    return `Template "${template.name}": ${size.x} x ${size.y} x ${size.z} (x by y by z), ${blocks} block${blocks === 1 ? '' : 's'}.`;
}

const report = (agent, what, template) =>
    `${what}\n${state(template)}\n${checkText(template, agent.bot.registry, FIRST_PROBLEMS)}`;

// "20 were air, 4 were cobblestone"
function wereText(was) {
    const names = Object.keys(was).sort((a, b) => was[b] - was[a]);
    const parts = names.slice(0, WERE_NAMED).map(name => `${was[name]} ${was[name] === 1 ? 'was' : 'were'} ${name}`);
    const rest = names.slice(WERE_NAMED).reduce((sum, name) => sum + was[name], 0);
    return [...parts, ...(rest > 0 ? [`${rest} were other blocks`] : [])].join(', ');
}

const exists = (agent, name) => existsSync(path.join(templateDir(agent.name), `${normalizeName(name)}.json`));
const taken = (name) => `There is already a template called ${normalizeName(name)}. Choose another name.`;

// loads, changes and saves a template. change returns what edit.js returns, and tell words it
function edit(agent, name, change, tell) {
    const template = loadTemplate(agent.name, name);
    if (isImported(template))
        return `"${template.name}" is a structure of the game, which is kept as it is. Copy it with copyTemplate and change the copy.`;
    const result = change(template);
    if (result.error) return result.error;
    if (result.changed === 0) return report(agent, `Nothing changed. ${tell(result)}`, template);
    return report(agent, tell(result), saveTemplate(agent.name, result.template, { replace: true }));
}

const setText = (result, entry) => {
    const already = result.same > 0 ? ` ${cellCount(result.same)} already held it.` : '';
    if (result.changed === 0) return already.trim();
    return `Set ${cellCount(result.changed)}${entry ? ` to ${entry}` : ''}: ${wereText(result.was)}.${already}`;
};

const nameParam = { type: 'string', description: 'the name of the template' };
const from0 = (axis, way) => ({ type: 'int', description: `${axis} in the template, 0 is its ${way}` });
const side = (way) => ({ type: 'int', description: `cells to add on the ${way}, negative to cut off`, optional: true, default: 0 });

export const templateEditCommands = [
    {
        name: "!newTemplate",
        description: "Start a new design: an empty template of a size, all air. Then fill it with templateLayer and templateSet.",
        params: {
            'name': { type: 'string', description: 'a short name, like small_hut' },
            'size_x': { type: 'int', description: 'width, west to east' },
            'size_y': { type: 'int', description: 'height' },
            'size_z': { type: 'int', description: 'depth, north to south' }
        },
        perform: safely('make the template', function (agent, name, x, y, z) {
            if (exists(agent, name)) return taken(name);
            const result = emptyTemplate({ name, x, y, z });
            if (result.error) return result.error;
            return report(agent, 'Made an empty template.', saveTemplate(agent.name, result.template));
        })
    },
    {
        name: "!copyTemplate",
        description: "Copy a template under a new name. Use it to change a remembered build or a structure of the game without losing the original.",
        params: { 'from': { type: 'string', description: 'the template to copy' }, 'to': { type: 'string', description: 'the new name' } },
        perform: safely('copy the template', function (agent, from, to) {
            const template = loadTemplate(agent.name, from);
            if (exists(agent, to)) return taken(to);
            const saved = saveTemplate(agent.name, copyTemplate(template, to).template);
            return report(agent, `Copied "${template.name}".`, saved);
        })
    },
    {
        name: "!templateSet",
        description: "Set a box of cells in a template to one block, for floors, walls and roofs, or one cell. Positions are the template's own, as describeTemplate shows them, not world coordinates.",
        params: {
            'name': nameParam,
            'x1': from0('x of one corner', 'west side'),
            'y1': from0('y of one corner', 'bottom'),
            'z1': from0('z of one corner', 'north side'),
            'x2': from0('x of the other corner', 'west side'),
            'y2': from0('y of the other corner', 'bottom'),
            'z2': from0('z of the other corner', 'north side'),
            'block': { type: 'string', description: 'like air, oak_planks or oak_stairs[facing=north]; properties left out get their defaults' },
            'hollow': { type: 'boolean', description: 'only the faces of the box (walls, floor, top), the inside stays', optional: true, default: false }
        },
        perform: safely('set the blocks', function (agent, name, x1, y1, z1, x2, y2, z2, block, hollow) {
            return edit(agent, name,
                template => setBox(template, { from: [x1, y1, z1], to: [x2, y2, z2], block, hollow }, agent.bot.registry),
                result => setText(result, result.entry));
        })
    },
    {
        name: "!templateLayer",
        description: "Draw a layer of a template with symbols, in the form describeTemplate shows a layer. Use it for a floor plan, or for walls with doors and windows.",
        params: {
            'name': nameParam,
            'y': from0('the layer', 'bottom'),
            'rows': { type: 'string', description: 'one row for each z from north to south, a symbol for each x from west to east, rows parted by "/", like AAA/A.A/AAA' },
            'legend': { type: 'string', description: 'the block of each symbol, like "A=oak_planks B=glass". Already known: . air, _ whatever is there, ~ leave as it is' },
            'up_to': { type: 'int', description: 'also draw every layer above y up to this one the same, -1 for one layer', optional: true, default: -1 }
        },
        perform: safely('draw the layer', function (agent, name, y, rows, legend, up_to) {
            return edit(agent, name,
                template => writeLayer(template, { y, rows, legend, up_to: up_to === -1 ? y : up_to }, agent.bot.registry),
                result => [setText(result), result.used.length > 0 ? `Legend read as ${result.used.join(' ')}` : '']
                    .filter(Boolean).join('\n'));
        })
    },
    {
        name: "!templateReplace",
        description: "Swap one block for another everywhere in a template, like oak_stairs for spruce_stairs. Facing, half and the like are kept.",
        params: {
            'name': nameParam,
            'from': { type: 'string', description: 'the block to replace' },
            'to': { type: 'string', description: 'the block to put in its place' }
        },
        perform: safely('replace the blocks', function (agent, name, from, to) {
            return edit(agent, name, template => replaceBlocks(template, { from, to }, agent.bot.registry),
                result => result.changed === 0 ? `All ${cellCount(result.found)} of ${result.from} are ${result.to} already.`
                    : `Replaced ${cellCount(result.changed)} of ${result.from} with ${result.to}.`);
        })
    },
    {
        name: "!templateResize",
        description: "Make a template larger or smaller on any side, to widen it or to make room for another floor.",
        params: {
            'name': nameParam,
            'west': side('west'),
            'east': side('east'),
            'north': side('north'),
            'south': side('south'),
            'down': side('bottom'),
            'up': side('top')
        },
        perform: safely('resize the template', function (agent, name, west, east, north, south, down, up) {
            return edit(agent, name,
                template => {
                    const result = resizeTemplate(template, { west, east, north, south, down, up }, agent.bot.registry);
                    return result.error ? result : { ...result, changed: result.added + result.removed };
                },
                result => {
                    const lost = Object.entries(result.lost).map(([block, count]) => `${count} ${block}`).join(', ');
                    const moved = [west && `x by ${west}`, down && `y by ${down}`, north && `z by ${north}`].filter(Boolean);
                    return `Added ${cellCount(result.added)} of air and cut off ${cellCount(result.removed)}.` +
                        (lost ? ` Blocks lost: ${lost}.` : '') +
                        (moved.length > 0 ? ` What was there has moved: ${moved.join(', ')}.` : '');
                });
        })
    },
    {
        name: "!templateTurn",
        description: "Turn a template clockwise seen from above, to change the side it faces.",
        params: {
            'name': nameParam,
            'quarter_turns': { type: 'int', description: '1 turns north to east, 2 turns it round, 3 turns north to west' }
        },
        perform: safely('turn the template', function (agent, name, quarter_turns) {
            return edit(agent, name,
                template => {
                    const result = turnTemplate(template, quarter_turns);
                    return result.error ? result : { ...result, changed: result.turns };
                },
                result => result.turns === 0 ? 'Whole turns leave it as it is.'
                    : `Turned ${result.turns} quarter turn${result.turns === 1 ? '' : 's'} clockwise.`);
        })
    },
    {
        name: "!checkTemplate",
        description: "Look for mistakes in a template: half a door or bed, blocks that would fall or have nothing to hang on, and blocks the builder cannot place. Use it before building a design.",
        params: { 'name': nameParam },
        perform: safely('check the template', function (agent, name) {
            const template = loadTemplate(agent.name, name);
            return `${state(template)}\n${checkText(template, agent.bot.registry, ALL_PROBLEMS)}`;
        })
    },
];
