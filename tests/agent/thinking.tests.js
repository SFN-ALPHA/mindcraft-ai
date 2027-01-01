// A long think, seen from the chat. The agent that thinks is an extra one: only its profile has a thinking block.

import assert from 'node:assert/strict';
import { sleep } from './site.js';
import { commandBlock } from '../../src/agent/commands/index.js';

const PLAN = 'The plan, sir. ' + 'Put a double chest along the north wall and leave the next block clear. '.repeat(8);
const ROOF = 'The roof, sir. ' + 'Lay a row of stairs on each side and close the ridge with slabs. '.repeat(8);

export const tests = [
    {
        name: 'says it is thinking, then only the short of a long plan, and keeps the rest',
        extras: 1,
        extraOptions: {
            profile: { thinking: { say: { start: ['Let me think about that, sir.'] } } },
            // a deep turn's latest message is what it is asked to do with its answer
            rules: [{ match: 'careful thought', respond: [
                `${PLAN}\nSAY: Eight double chests along the north wall, sir.`,
                // a plan ahead of a command that answers at once, whose text is otherwise dropped
                `${ROOF}\nSAY: A gable roof, sir.\n${commandBlock('inventory')}`,
                'Noted, sir.',
            ] }],
        },
        run: async ({ extras: [thinker] }) => {
            await sleep(3000); // an agent is in the world a moment before it listens
            thinker.say('plan a chest room for me');
            await thinker.expectOutput(/Let me think about that, sir\./);
            const short = await thinker.expectOutput(/Eight double chests along the north wall, sir\. Details in thought \d+\./);
            await sleep(1000);
            assert.ok(!thinker.outputs.some(output => /leave the next block clear/.test(output)), 'the long text was said');
            thinker.command(`!thought(${/thought (\d+)/.exec(short)[1]})`);
            await thinker.expectOutput(/Thought \d+: The plan, sir\. Put a double chest/);
            thinker.say('plan the roof too');
            const roof = await thinker.expectOutput(/A gable roof, sir\. Details in thought \d+\./);
            await thinker.expectOutput(/Noted, sir\./);
            assert.ok(!thinker.outputs.some(output => /close the ridge/.test(output)), 'the long text was said');
            thinker.command(`!thought(${/thought (\d+)/.exec(roof)[1]})`);
            await thinker.expectOutput(/Thought \d+: The roof, sir\. Lay a row of stairs/);
        }
    },
];
