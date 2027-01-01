// Commands to think harder, and to read back the thoughts that were too long to say. They touch nothing in the world.

import { ageText, oneLine } from '../memory/recall.js';
import { currentTurn } from '../thinking/service.js';

const LISTED = 10;
const TEXT_CHARS = 3000;
const ASKED_CHARS = 60;

// a command answers with a sentence whatever goes wrong
const safely = (what, run) => async (agent, ...args) => {
    try {
        const thinking = agent.prompter?.thinking;
        if (!thinking?.on) return 'Thinking depth is not set up here, so think it through in your reply.';
        return await run(thinking, ...args);
    } catch (err) {
        console.warn(`Could not ${what}:`, err);
        return `Could not ${what}: ${err.message}`;
    }
};

export const thinkingCommands = [
    {
        name: "!think",
        description: "Think harder before the next reply: for a plan, a judgment between options, or when two tries have failed.",
        params: {
            'about': { type: 'string', description: 'what to think about, in a few words' }
        },
        perform: safely('think harder', function (thinking, about) {
            if (currentTurn()?.think() === false)
                return 'Keeping it short, as you were asked to: answer now, without a longer think.';
            return `Thinking it through: ${oneLine(about, 200).replace(/[.!?]+$/, '')}.`;
        })
    },
    {
        name: "!thoughts",
        description: "List your earlier long plans and judgments, which were kept in your notes.",
        perform: safely('list the thoughts', function (thinking) {
            const kept = thinking.notes.list().slice(0, LISTED);
            if (!kept.length) return 'No thoughts are kept yet.';
            return ['KEPT THOUGHTS, newest first', ...kept.map(({ number, at, asked, said }) =>
                `${number}. ${ageText(thinking.now() - at)}, asked "${oneLine(asked, ASKED_CHARS)}": ${oneLine(said, 200)}`)].join('\n');
        })
    },
    {
        name: "!thought",
        description: "Read one kept thought in full, by its number.",
        params: {
            'number': { type: 'int', description: 'the number of the thought' }
        },
        perform: safely('read that thought', function (thinking, number) {
            const found = thinking.notes.list().find(thought => thought.number === number);
            if (!found) return `There is no thought ${number}. List them with thoughts.`;
            const { text } = found;
            if (text.length <= TEXT_CHARS) return `Thought ${number}: ${text}`;
            return `Thought ${number}, cut after ${TEXT_CHARS} of ${text.length} characters: ${text.substring(0, TEXT_CHARS)}...`;
        })
    }
];
