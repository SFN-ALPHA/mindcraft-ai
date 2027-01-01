// Commands for building by hand. An action: the bot may have to walk to within reach.

import * as skills from '../../agent/library/skills.js';
import { placeExact } from '../build/place.js';

const coordinate = (axis) => ({ type: 'int', description: `${axis} coordinate of the cell` });

export const buildCommands = [
    {
        name: '!placeExact',
        description: 'Place one block turned exactly as wanted and check it, like a stair facing east or a door with its hinge on the left. Use it to place one block when the way it is turned matters; for plain blocks placeHere is enough.',
        params: {
            'block': { type: 'string', description: 'the block with its state, like oak_stairs[facing=east,half=bottom]' },
            'x': coordinate('x'), 'y': coordinate('y'), 'z': coordinate('z'),
            'replace': { type: 'boolean', description: 'true to dig out another block that stands there', optional: true, default: false },
        },
        perform: async function (agent, block, x, y, z, replace) {
            const done = await agent.actions.runAction('action:placeExact', async () => {
                const result = await placeExact(agent.bot, { x, y, z }, block, { replace });
                skills.log(agent.bot, result.sentence);
            }, { timeout: -1 });
            if (done.interrupted && !done.timedout) return;
            return done.message;
        }
    },
];
