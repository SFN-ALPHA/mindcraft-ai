// Makes the README's pictures. The scenes are the in-world tests' own, run as they are, so a picture shows what
// the bot's commands really did. Only ever against the local test server: it builds and clears with operator
// commands. Takes the in-world lock, since it uses the test bot's name:
//
//   tools/shots/make.sh [scene...]
//
// which runs this as: tools/remote-test.sh run flock /tmp/mindcraft-in-world.lock xvfb-run -a node tools/shots/run.js
//
// The pictures are written to bots/shots/ of the synced copy, which the next sync leaves alone.

import { mkdirSync } from 'node:fs';
import process from 'node:process';
import { connect, buildSite, removeSite, makeContext, sleep, waitFor, SITE_SIZE } from '../../tests/agent/site.js';
import { tests as build_tests } from '../../tests/agent/build.tests.js';
import { Studio } from './studio.js';

const HOST = '127.0.0.1';
const PORT = 55916;
const OUT = 'bots/shots';
// away from where the in-world tests build, so that a run cut off here leaves nothing in their way
const SPOT = '600,600';
const REACH = 40; // how far the ground goes on around the site, to the horizon of the pictures

const testNamed = (start) => {
    const found = build_tests.find(test => test.name.startsWith(start));
    if (!found) throw new Error(`There is no in-world test starting with "${start}" any more.`);
    return found;
};

// Ground around the site, one block per layer from the bottom. The tests lay their own over the site itself; without
// this the pictures would show a small square floating in the sky.
async function surround(world, layers) {
    // by night this much open ground fills with zombies, and one kills the bot half way through its building
    await world.command('/time set day');
    await world.command('/kill @e[type=!player,distance=..128]');
    const far = SITE_SIZE - 1 + REACH;
    for (const [y, block] of layers) {
        await world.fill(-REACH, y, -REACH, far, y, -1, block);
        await world.fill(-REACH, y, SITE_SIZE, far, y, far, block);
        await world.fill(-REACH, y, 0, -1, y, SITE_SIZE - 1, block);
        await world.fill(SITE_SIZE, y, 0, far, y, SITE_SIZE - 1, block);
    }
    const [top, block] = layers[layers.length - 1];
    if (block !== 'air') await world.expectBlock(-REACH, top, -REACH, block, 10000);
    await sleep(500);
}

// the box around everything standing on the site at or above a layer
function bounds(world, from) {
    let low = null, high = null;
    for (let x = 0; x < SITE_SIZE; x++)
        for (let y = from; y < 8; y++)
            for (let z = 0; z < SITE_SIZE; z++) {
                if (world.block(x, y, z).name.endsWith('air')) continue;
                const p = world.at(x, y, z);
                low = low ? low.min(p) : p.clone();
                high = high ? high.max(p) : p.clone();
            }
    if (!low) throw new Error('Nothing stands on the site.');
    return { low, high: high.offset(1, 1, 1) };
}

// a point above and to one side of the target: azimuth is measured from south towards east, both angles in degrees
function from(target, distance, azimuth, elevation) {
    const a = azimuth * Math.PI / 180, e = elevation * Math.PI / 180;
    return target.offset(distance * Math.cos(e) * Math.sin(a), distance * Math.sin(e), distance * Math.cos(e) * Math.cos(a));
}

async function stand(world, x, y, z) {
    await world.teleport(x, y, z);
    await waitFor(() => world.bot.entity.onGround, 3000, 'the bot to stand').catch(() => {});
    await sleep(500);
}

async function designHut(world, studio) {
    await world.reset();
    await surround(world, [[0, 'grass_block']]);
    await testNamed('design:').run(world);

    const { low, high } = bounds(world, 1);
    // from the south west: the door is on the south side and the window on the west
    const target = low.plus(high).scaled(0.5).offset(-0.3, -0.2, 0.3);
    await stand(world, low.x - world.site.x - 2, 1, high.z - world.site.z);
    await studio.picture(`${OUT}/design-hut.png`, { eye: from(target, 14, -36, 28), target });
    await surround(world, [[0, 'air']]);
}

async function repair(world, studio) {
    await world.reset();
    await surround(world, [[0, 'dirt'], [1, 'grass_block']]);

    const target = world.at(0, 0, 0).offset(7.6, 2.4, 8);
    const view = { eye: from(target, 17, 34, 31), target };
    const shoot = async (name) => {
        await stand(world, 11, 2, 9);
        await studio.picture(`${OUT}/${name}.png`, view);
    };
    // the test switches to survival once the damage is done and planned, and before the first repair
    let damaged = false;
    await testNamed('repair:').run({ ...world, gamemode: async (mode) => {
        if (!damaged) {
            damaged = true;
            await shoot('repair-before');
        }
        await world.gamemode(mode);
    } });
    await shoot('repair-after');
    await surround(world, [[0, 'air'], [1, 'air']]);
}

const SCENES = { 'design-hut': designHut, repair };

const wanted = process.argv.slice(2);
for (const name of wanted) {
    if (!SCENES[name]) {
        console.error(`There is no scene ${name}. The scenes are ${Object.keys(SCENES).join(', ')}.`);
        process.exit(2);
    }
}

async function main(names) {
    let bot, site, studio;
    let exit_code = 1;
    try {
        mkdirSync(OUT, { recursive: true });
        bot = await connect({ host: HOST, port: PORT });
        site = await buildSite(bot, { at: SPOT });
        const world = makeContext(bot, site);
        studio = new Studio(bot);
        for (const name of names) await SCENES[name](world, studio);
        exit_code = 0;
    } catch (err) {
        console.error(err.stack ?? err.message);
    }
    if (bot && site) {
        const world = makeContext(bot, site);
        await surround(world, [[0, 'air'], [1, 'air']]).catch(err => console.error(`The ground was not cleared: ${err.message}`));
        await removeSite(bot, site).catch(err => console.error(`The site was not cleared: ${err.message}`));
    }
    studio?.close();
    bot?.quit();
    await sleep(500);
    process.exit(exit_code);
}

main(wanted.length ? wanted : Object.keys(SCENES)).catch((err) => {
    console.error(err);
    process.exit(1);
});
