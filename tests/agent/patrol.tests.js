// Patrols walked on a flat platform. The logic without a game is in tests/unit/patrol_*.test.js.

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { ActionManager } from '../../src/agent/action_manager.js';
import { executeCommand } from '../../src/agent/commands/index.js';
import { buildArea } from '../../src/fork/patrol/area.js';
import { standAt } from '../../src/fork/patrol/ground.js';
import { loadPatrol, newRecord, patrolFile } from '../../src/fork/patrol/record.js';
import { makeRoute } from '../../src/fork/patrol/routes.js';
import { walkRoute } from '../../src/fork/patrol/walk.js';
import { waitFor } from './site.js';

// a zone of 12 by 12 on the platform, and as much of the agent as the commands need
async function patrolling(world, run) {
    const { bot, at, teleport } = world;
    const [low, high] = [at(1, 0, 1), at(12, 2, 12)];
    const zone = { name: 'yard', kind: 'protected', dimension: 'overworld',
        box: [[low.x, low.y, low.z], [high.x, high.y, high.z]] };
    const history = [];
    const agent = {
        name: bot.username, bot, history: { add: (_, text) => history.push(text) },
        base: { enabled: true, zones: () => [zone], findPlace: () => null },
        requestInterrupt: () => { bot.interrupt_code = true; bot.pathfinder.stop(); },
        clearBotLogs: () => { bot.output = ''; bot.interrupt_code = false; },
    };
    agent.actions = new ActionManager(agent);
    const unPauseAll = bot.modes.unPauseAll;
    bot.modes.unPauseAll = () => {};
    const forget = () => rmSync(patrolFile(agent.name), { force: true });
    forget();
    try {
        await teleport(2, 0, 2);
        const patrol = (params) => executeCommand(agent, { name: '!patrol', params: { area: 'yard', ...params } });
        await run({ agent, patrol, history, record: () => loadPatrol(agent.name).record });
    } finally {
        bot.modes.unPauseAll = unPauseAll;
        forget();
    }
}

// a fence from one edge of the platform to the other, so that there is no way round it
async function fenceAcross(world, z) {
    await world.fill(-1, 0, z, 15, 0, z, 'oak_fence');
    await world.expectBlock(15, 0, z, 'oak_fence');
}

const assertWhole = (world, z) => {
    for (let x = -1; x <= 15; x++) assert.equal(world.block(x, 0, z).name, 'oak_fence', `the fence at ${x}`);
    assert.ok(world.bot.entity.position.z < world.at(0, 0, z).z, `went through to ${world.bot.entity.position}`);
};

export const tests = [
    {
        name: 'patrol: a lawnmower sees the whole area and reports the block asked about',
        run: (world) => patrolling(world, async ({ patrol }) => {
            const gold = world.at(5, 0, 8);
            await world.fill(5, 0, 8, 5, 0, 8, 'gold_block');
            await world.expectBlock(5, 0, 8, 'gold_block');
            const answer = await patrol({ pattern: 'lawnmower', watch: 'gold_block' });
            console.log(answer);
            assert.match(answer, /Done\. 1 round walked/);
            assert.match(answer, /All of the area has been seen\./);
            assert.ok(answer.includes(`gold_block at (${gold.x}, ${gold.y}, ${gold.z})`), answer);
            assert.doesNotMatch(answer, /Skipped/);
        })
    },
    {
        name: 'patrol: a perimeter round ends near where it began',
        run: (world) => patrolling(world, async ({ patrol, record }) => {
            const answer = await patrol({ pattern: 'perimeter' });
            console.log(answer);
            assert.match(answer, /Done\. 1 round walked/);
            const [first] = record().route.waypoints;
            const { x, z } = world.bot.entity.position;
            const away = Math.hypot(x - first.x - 0.5, z - first.z - 0.5);
            assert.ok(away <= 2.5, `ended ${away} from the start`);
        })
    },
    {
        name: 'patrol: one interrupted partway goes on where it was when called again',
        run: (world) => patrolling(world, async ({ agent, patrol, history, record }) => {
            const params = { pattern: 'lawnmower', sight: 3 };
            const first = patrol(params);
            await waitFor(() => record()?.passed >= 3, 30000, 'three waypoints to be passed');
            agent.requestInterrupt();
            assert.equal(await first, undefined);
            assert.match(history.at(-1), /Stopped: interrupted\./);
            const { passed, ended } = record();
            assert.equal(ended, 'interrupted');
            const total = record().route.waypoints.length;
            assert.ok(passed >= 3 && passed < total, `${passed} of ${total}`);

            const second = await patrol(params);
            console.log(second);
            const resumed = second.match(/Going on with the patrol from waypoint (\d+) of (\d+)\./);
            assert.ok(resumed, second);
            assert.ok(Number(resumed[1]) >= passed && Number(resumed[1]) <= passed + 3, second);
            assert.match(second, /Done\. 1 round walked/);
            assert.match(second, /All of the area has been seen\./);
        })
    },
    {
        name: 'patrol: a fence across the area is left whole, and the ground behind it is said to be out of reach',
        run: (world) => patrolling(world, async ({ patrol }) => {
            await fenceAcross(world, 8);
            const answer = await patrol({ pattern: 'lawnmower' });
            console.log(answer);
            assert.match(answer, /Done\. 1 round walked/);
            assert.match(answer, /Not walked: 48 cells I cannot walk to/);
            assertWhole(world, 8);
        })
    },
    {
        name: 'patrol: a place shut off by a fence put up after the route was made is skipped, not dug to',
        run: async (world) => {
            const { bot, at, teleport } = world;
            await teleport(6, 0, 2);
            const [low, high] = [at(1, 0, 1), at(12, 0, 12)];
            const ground = buildArea({ box: [low, high] }, standAt(bot), { start: bot.entity.position });
            const points = [at(6, 0, 3), at(6, 0, 10), at(3, 0, 3)];
            const route = makeRoute(ground, 'waypoints', { points, order: 'given', closed: false });
            const record = newRecord({ area: {}, pattern: 'waypoints', options: { sight: 8, watch: [] }, ground, now: Date.now() });
            await fenceAcross(world, 8);
            const result = await walkRoute(bot, route, { ground, record });
            console.log(result.text);
            assert.match(result.reason, /^(done|stuck)$/);
            assert.ok(record.skipped.length > 0 && record.skipped.every(p => p.z >= at(0, 0, 8).z), result.text);
            assertWhole(world, 8);
        }
    },
];
