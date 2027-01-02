// The emergency shelter on record and taken down again. The conditions are covered without a game in
// tests/unit/build_temporary.test.js.

import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { digIn, isSheltered } from '../../src/agent/library/skills.js';
import { readRecord, scaffoldFile } from '../../src/fork/build/scaffold.js';
import { takeShelterDown } from '../../src/fork/build/temporary.js';
import { waitFor } from './site.js';

const SPOT = [6, 0, 6];

/** Survival with dirt, walled in on the open platform. Returns the cells of the walls. */
async function walledIn(world) {
    const { bot } = world;
    rmSync(scaffoldFile(bot.username), { force: true });
    await world.gamemode('survival');
    await world.give('dirt', 12);
    await world.teleport(...SPOT);
    assert.equal(await digIn(bot), true);
    assert.ok(isSheltered(bot));
    const walls = readRecord(bot.username);
    assert.ok(walls.length >= 9, `${walls.length} walls on record`);
    for (const wall of walls) {
        assert.equal(wall.kind, 'shelter');
        assert.equal(bot.blockAt(bot.entity.position.clone().set(wall.x, wall.y, wall.z))?.name, wall.block, `${wall.x} ${wall.y} ${wall.z}`);
    }
    return walls;
}

// the floor is smooth stone, so all the dirt on the site is the shelter's
function dirtOn(world) {
    const found = [];
    for (let x = -1; x <= 15; x++)
        for (let y = 0; y <= 7; y++)
            for (let z = -1; z <= 15; z++)
                if (world.block(x, y, z)?.name === 'dirt') found.push(`${x} ${y} ${z}`);
    return found;
}

export const tests = [
    {
        name: 'shelter: the walls digIn puts up are on record, and come down from inside with no enemy about',
        run: async (world) => {
            const { bot } = world;
            const walls = await walledIn(world);
            assert.equal(dirtOn(world).length, walls.length);
            bot.output = '';
            await takeShelterDown(bot);
            assert.match(bot.output, /^Took down the shelter I had put up at /);
            await waitFor(() => dirtOn(world).length === 0, 5000, 'the walls to be gone');
            assert.deepEqual(readRecord(bot.username), []);
        }
    },
    {
        name: 'shelter: a wall the bot digs out itself is struck off, and one changed by someone else is left alone',
        run: async (world) => {
            const { bot } = world;
            const walls = await walledIn(world);
            const level = Math.min(...walls.map(w => w.y)) + 1;
            const [dug, changed] = walls.filter(w => w.y === level);
            const cellOf = (w) => bot.entity.position.clone().set(w.x, w.y, w.z);
            await bot.dig(bot.blockAt(cellOf(dug)), true);
            await waitFor(() => readRecord(bot.username).length === walls.length - 1, 3000, 'the dug wall to be struck off');
            await world.command(`/setblock ${changed.x} ${changed.y} ${changed.z} stone`);
            await waitFor(() => bot.blockAt(cellOf(changed))?.name === 'stone', 3000, 'the stone');
            await takeShelterDown(bot);
            await waitFor(() => dirtOn(world).length === 0, 5000, 'the walls to be gone');
            assert.equal(bot.blockAt(cellOf(changed)).name, 'stone');
            assert.deepEqual(readRecord(bot.username), []);
        }
    },
];
