// Commands for learning a build with the owner: study it, put the doubts to him, take his answers, save on a yes.
// !pointedAt is for anything he points at. None of them changes the world, so they are queries.

import { Vec3 } from 'vec3';
import { analyseBox, analyseSeed } from '../templates/analyse.js';
import { saveTemplate } from '../templates/library.js';
import { StudyDesk } from '../templates/study.js';
import { blockReader, dimensionOf, itemCheck, safely, savedSummary } from './templates.js';

const POINT_RANGE = 64;
const EYE_HEIGHT = 1.62;

// not mineflayer's blockAtEntityCursor: it takes a level or due north look, a 0, for none, and looks from the top
// of the head
function lookedAt(bot, { position, yaw, pitch, eyeHeight }) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return null;
    const direction = new Vec3(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
    return bot.world.raycast(position.offset(0, eyeHeight ?? EYE_HEIGHT, 0), direction, POINT_RANGE);
}

const desks = new WeakMap();

export function deskOf(agent) {
    if (!desks.has(agent)) desks.set(agent, new StudyDesk());
    return desks.get(agent);
}

// where the talk is, for the read back: a guest hearing it is not the owner hearing it
const markOf = (agent) => agent.access?.role(agent.current_speaker) === 'guest' ? undefined : agent.access?.position() ?? 0;

// a command the owner typed himself has no turn of the model's, and is his yes
const agreedBy = (agent) => (mark) => !agent.current_turn?.kind || !agent.access || agent.access.spokenSince(mark);

// as the server writes the name, whatever case the model used
const playerName = (bot, name) => Object.keys(bot.players).find(other => other.toLowerCase() === String(name).toLowerCase());

// where the one who asked stands, which settles the front when they are outside the build
const askerAt = (agent) => agent.current_speaker === agent.name
    ? undefined : agent.bot.players[agent.current_speaker]?.entity?.position;

function open(agent, analysis, seed) {
    return deskOf(agent).open(analysis, { by: agent.current_speaker ?? 'nobody', dimension: dimensionOf(agent.bot), seed });
}

const corner = (which, axis) => ({ type: 'int', description: `${axis} coordinate of the ${which} corner` });

export const studyCommands = [
    {
        name: "!pointedAt",
        description: "Tell which block a player is looking at, and where it is. Use it when someone says this, that or here about a thing they are looking at.",
        params: { 'player_name': { type: 'string', description: 'the player who is looking' } },
        perform: safely('see what is pointed at', function (agent, player_name) {
            const { bot } = agent;
            const name = playerName(bot, player_name);
            const entity = name === undefined ? undefined : bot.players[name].entity ?? (name === bot.username ? bot.entity : undefined);
            if (!entity) return `I can't see ${player_name}. They have to be near enough for me to see them.`;
            const block = lookedAt(bot, entity);
            if (!block) return `${name} is not looking at any block within ${POINT_RANGE} blocks.`;
            const { x, y, z } = block.position;
            const away = Math.round(entity.position.distanceTo(block.position.offset(0.5, 0.5, 0.5)));
            return `${name} is looking at ${block.name} at ${x}, ${y}, ${z}, ${away} ${away === 1 ? 'block' : 'blocks'} away from them.`;
        })
    },
    {
        name: "!studyBuild",
        description: "Study a build from one of its blocks, before saving it as a template: finds the whole of it, and what to ask the owner about. Use it when asked to learn a build; get the block from pointedAt.",
        params: {
            'x': { type: 'int', description: 'x coordinate of a block of the build' },
            'y': { type: 'int', description: 'y coordinate of that block' },
            'z': { type: 'int', description: 'z coordinate of that block' }
        },
        perform: safely('study the build', function (agent, x, y, z) {
            const seed = { x, y, z };
            return open(agent, analyseSeed(blockReader(agent.bot), seed, { owner: askerAt(agent) }), seed);
        })
    },
    {
        name: "!studyBox",
        description: "Study the build inside a box given by two opposite corners. Use it instead of studyBuild when the owner gives corners, or studyBuild can't take the build in.",
        params: {
            'x1': corner('first', 'x'), 'y1': corner('first', 'y'), 'z1': corner('first', 'z'),
            'x2': corner('opposite', 'x'), 'y2': corner('opposite', 'y'), 'z2': corner('opposite', 'z')
        },
        perform: safely('study the box', function (agent, x1, y1, z1, x2, y2, z2) {
            return open(agent, analyseBox(blockReader(agent.bot), { x: x1, y: y1, z: z1 }, { x: x2, y: y2, z: z2 }, { owner: askerAt(agent) }));
        })
    },
    {
        name: "!studyAnswer",
        description: "Give the owner's answers about the build being studied, and get the read back. Use it when he has answered questions or wants something changed.",
        params: { 'answers': { type: 'string', description: 'like "tree=no, cellar=yes, front=south": question ids with yes or no, and front with north, east, south or west' } },
        perform: safely('take the answers', function (agent, answers) {
            return deskOf(agent).answer(answers, { mark: markOf(agent) });
        })
    },
    {
        name: "!studyInfo",
        description: "Show the build being studied: the questions, the answers so far and the read back. Use it to see where the study stands.",
        perform: safely('show the study', function (agent) {
            return deskOf(agent).info({ mark: markOf(agent) });
        })
    },
    {
        name: "!studySave",
        description: "Save the studied build as a template. Use it only after you have said the read back to the owner and he has agreed.",
        params: {
            'name': { type: 'string', description: 'a short name for the template, like small_barn' },
            'replace': { type: 'boolean', description: 'overwrite a template that already has this name', optional: true, default: false }
        },
        perform: safely('save the template', function (agent, name, replace) {
            const result = deskOf(agent).save(name, {
                dimension: dimensionOf(agent.bot),
                itemExists: itemCheck(agent.bot),
                agreed: agreedBy(agent),
                write: (template) => saveTemplate(agent.name, template, { replace })
            });
            if (typeof result === 'string') return result;
            const { saved, suggested, changed } = result;
            let res = savedSummary(saved);
            if (!res.endsWith('.')) res += '.';
            if (suggested.length > 0) res += ` Not answered, so taken as I suggested: ${suggested.join(', ')}.`;
            if (changed > 0) res += ` ${changed} of its blocks have changed since I studied it, and were saved as they are now.`;
            return res;
        })
    },
    {
        name: "!studyCancel",
        description: "Drop the build being studied without saving it. Use it when the owner does not want it saved.",
        perform: safely('drop the study', function (agent) {
            return deskOf(agent).cancel();
        })
    },
];
