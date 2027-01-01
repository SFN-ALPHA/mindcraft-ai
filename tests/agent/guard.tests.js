// The block guard against a real world: what is refused still stands, and the skills and the pathfinder go round
// it. tests/unit/base_guard.test.js covers the edges.

import assert from 'node:assert/strict';
import * as skills from '../../src/agent/library/skills.js';
import { initBot } from '../../src/utils/mcdata.js';
import { installGuard } from '../../src/fork/base/guard.js';
import { SITE_SIZE, sleep, waitFor } from './site.js';

// the test bot keeps the guard once it is installed, so every test empties the zones again
let zones = [];

/** A zone between two site positions, both inside. */
function zone({ bot, at }, name, a, b, extra = {}) {
    const corner = (p) => [p.x, p.y, p.z];
    return { name, kind: 'protected', dimension: bot.game.dimension, box: [corner(at(...a)), corner(at(...b))], ...extra };
}

const guarded = (name, run) => ({
    name,
    run: async (world) => {
        installGuard(world.bot, () => zones);
        try { await run(world); } finally { zones = []; }
    },
});

const REFUSED = /Refused: .* is inside the protected zone "home"/;

export const tests = [
    guarded('guard: a dig inside a protected zone is refused, just outside it works', async (world) => {
        const { bot, block, fill, teleport, expectBlock } = world;
        await fill(3, 0, 3, 4, 0, 3, 'stone');
        await expectBlock(4, 0, 3, 'stone');
        await teleport(2, 0, 2);
        zones = [zone(world, 'home', [1, 0, 1], [3, 2, 3])];

        await assert.rejects(bot.dig(block(3, 0, 3)), REFUSED);
        const { x, y, z } = world.at(3, 0, 3);
        await assert.rejects(skills.breakBlockAt(bot, x, y, z), REFUSED);
        await bot.dig(block(4, 0, 3));
        await expectBlock(4, 0, 3, 'air');
        await sleep(300);
        assert.equal(block(3, 0, 3).name, 'stone');
    }),

    guarded('guard: nothing is placed or poured into a protected zone, outside it both work', async (world) => {
        const { bot, at, block, give, teleport, expectBlock } = world;
        await give('cobblestone', 8);
        await give('water_bucket');
        await teleport(4, 0, 2);
        zones = [zone(world, 'home', [1, 0, 1], [3, 3, 3])];

        await skills.equip(bot, 'cobblestone');
        const up = at(0, 1, 0).minus(at(0, 0, 0));
        await assert.rejects(bot.placeBlock(block(3, -1, 2), up), REFUSED);
        await bot.placeBlock(block(5, -1, 2), up);
        await expectBlock(5, 0, 2, 'cobblestone');

        await skills.equip(bot, 'water_bucket');
        await bot.lookAt(at(2, 0, 2).offset(0.5, 0, 0.5), true);
        await bot.waitForTicks(2);
        assert.throws(() => bot.activateItem(), REFUSED);
        await assert.rejects(bot.activateBlock(block(2, -1, 2)), REFUSED);
        await sleep(300);
        assert.equal(block(3, 0, 2).name, 'air');
        assert.equal(block(2, 0, 2).name, 'air');

        await bot.lookAt(at(7, 0, 2).offset(0.5, 0, 0.5), true);
        await bot.waitForTicks(2);
        bot.activateItem();
        await waitFor(() => block(7, 0, 2).name === 'water' || block(6, 0, 2).name === 'water', 3000, 'water outside the zone');
        bot.deactivateItem();
    }),

    guarded('guard: a mine zone in a protected zone gives up its stone, not its planks, and stone outside it stays', async (world) => {
        const { bot, block, fill, teleport, expectBlock } = world;
        await fill(3, 0, 3, 3, 0, 3, 'stone');
        await fill(4, 0, 3, 4, 0, 3, 'oak_planks');
        await fill(5, 0, 3, 5, 0, 3, 'stone');
        await expectBlock(5, 0, 3, 'stone');
        await teleport(4, 0, 1);
        zones = [zone(world, 'home', [1, 0, 1], [7, 2, 5]), zone(world, 'pit', [3, 0, 3], [4, 0, 3], { kind: 'mine' })];

        await bot.dig(block(3, 0, 3));
        await expectBlock(3, 0, 3, 'air');
        await assert.rejects(bot.dig(block(4, 0, 3)), /the mine zone "pit" allows digging natural stone, dirt and ore, not oak_planks/);
        await assert.rejects(bot.dig(block(5, 0, 3)), REFUSED);
        await sleep(300);
        assert.equal(block(4, 0, 3).name, 'oak_planks');
        assert.equal(block(5, 0, 3).name, 'stone');
    }),

    guarded('guard: collecting logs takes the one outside a protected zone and leaves the one inside', async (world) => {
        const { bot, block, fill, gamemode, teleport, expectBlock, count } = world;
        await gamemode('survival');
        await fill(4, 0, 4, 4, 0, 4, 'oak_log');
        await fill(9, 0, 4, 9, 0, 4, 'oak_log');
        await expectBlock(9, 0, 4, 'oak_log');
        await teleport(2, 0, 4);
        zones = [zone(world, 'home', [3, 0, 3], [5, 2, 5])];

        await skills.collectBlock(bot, 'oak_log', 2);

        assert.equal(block(4, 0, 4).name, 'oak_log', bot.output);
        assert.equal(block(9, 0, 4).name, 'air', bot.output);
        assert.equal(count('oak_log'), 1, bot.output);
        assert.match(bot.output, /Left 1 oak_log alone: inside a protected zone/);
    }),

    guarded('guard: a walk does not dig through a protected wall', async (world) => {
        const { bot, at, block, fill, gamemode, give, teleport, expectBlock } = world;
        await gamemode('survival');
        await give('iron_pickaxe');
        // right across the platform and its rim, and too high to jump, with no blocks to climb it with
        await fill(7, 0, -1, 7, 3, SITE_SIZE, 'stone');
        await expectBlock(7, 3, SITE_SIZE, 'stone');
        await teleport(4, 0, 7);
        zones = [zone(world, 'home', [7, 0, -1], [7, 3, SITE_SIZE])];
        const goal = at(10, 0, 7);
        const beyond = () => bot.entity.position.x > at(8, 0, 0).x;

        await skills.goToPosition(bot, goal.x, goal.y, goal.z, 1).catch(() => {});
        assert.ok(!beyond(), `the bot got past the wall. ${bot.output}`);
        for (let z = -1; z <= SITE_SIZE; z++)
            for (let y = 0; y <= 3; y++) assert.equal(block(7, y, z).name, 'stone', `the wall at ${y}, ${z}. ${bot.output}`);

        // without the zone the same walk digs through, so it was the zone that kept it out
        zones = [];
        await skills.goToPosition(bot, goal.x, goal.y, goal.z, 1);
        assert.ok(beyond(), bot.output);
    }),

    guarded('guard: on an errand that only walks, no column of sand is let run out to make a way', async (world) => {
        const { bot, at, block, fill, gamemode, teleport, expectBlock } = world;
        await gamemode('survival');
        // walled in and roofed with bedrock, with sand standing in the one open side and nothing over it
        await fill(4, 0, 4, 6, 3, 6, 'bedrock');
        await fill(5, 0, 5, 5, 1, 5, 'air');
        await fill(6, 3, 5, 6, 3, 5, 'air');
        await fill(6, 0, 5, 6, 2, 5, 'sand');
        await expectBlock(6, 2, 5, 'sand');
        await teleport(5, 0, 5);
        const goal = at(10, 4, 5);
        const sand = () => [0, 1, 2].filter(y => block(6, y, 5)?.name === 'sand').length;
        const climb = () => skills.goToPosition(bot, goal.x, goal.y, goal.z, 1).catch(() => {});
        try {
            installGuard(bot, () => zones, { mayTunnel: () => false });
            await climb();
            assert.equal(sand(), 3, bot.output);

            installGuard(bot, () => zones, { mayTunnel: () => true });
            await climb();
            assert.ok(sand() < 3, `it may dig, so the column runs out. ${bot.output}`);
        } finally {
            installGuard(bot, () => zones);
        }
    }),

    guarded('guard: a ripe crop of a farm in a protected zone is harvested, the block beside it is not dug', async (world) => {
        const { bot, block, fill, gamemode, teleport, expectBlock, count } = world;
        await gamemode('survival');
        await fill(4, -1, 4, 4, -1, 4, 'farmland');
        await fill(4, 0, 4, 4, 0, 4, 'wheat[age=7]');
        await fill(5, 0, 4, 5, 0, 4, 'stone');
        await expectBlock(5, 0, 4, 'stone');
        await expectBlock(4, 0, 4, 'wheat');
        await teleport(2, 0, 4);
        zones = [
            zone(world, 'home', [2, -1, 2], [6, 2, 6]),
            zone(world, 'wheat field', [4, -1, 4], [4, 0, 4], { kind: 'farm', crop: 'wheat' }),
        ];

        await skills.collectBlock(bot, 'wheat', 1);

        assert.equal(block(4, 0, 4).name, 'air', bot.output);
        // the drop can appear after collectBlock has looked for it, guard or no guard, so it is fetched here
        await sleep(1000);
        await skills.pickupNearbyItems(bot);
        assert.equal(count('wheat'), 1, bot.output);
        await assert.rejects(bot.dig(block(5, 0, 4)), REFUSED);
        await assert.rejects(bot.dig(block(4, -1, 4)), REFUSED);
        assert.equal(block(5, 0, 4).name, 'stone');
    }),

    {
        name: 'guard: installed right after the bot is made, as the agent does it',
        run: async ({ bot }) => {
            const other = initBot('guard_tester');
            const everywhere = [[-3e7, -2048, -3e7], [3e7, 2048, 3e7]];
            installGuard(other, () => [{ name: 'home', kind: 'protected', box: everywhere }]);
            try {
                await waitFor(() => other.entity && other.blockAt(other.entity.position), 30000, 'the second bot to join');
                await assert.rejects(other.dig(other.blockAt(other.entity.position.offset(0, -1, 0))), REFUSED);
            } finally {
                other.quit();
                await waitFor(() => !bot.players.guard_tester, 5000, 'the second bot to leave').catch(() => {});
            }
        },
    },
];
