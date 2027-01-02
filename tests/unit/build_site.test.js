// Finding ground for a new build, and what is different about building from nothing: the order, the words, the
// warning about protected ground and how much one call does.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { Vec3 } from 'vec3';
import { CALL_TIME, LIMIT, runRepair } from '../../src/fork/build/repair_run.js';
import { findSites, sinkOf, siteText, zonesOver } from '../../src/fork/build/site.js';
import { buildCommands } from '../../src/fork/commands/build.js';
import { saveTemplate } from '../../src/fork/templates/library.js';
import { repairPlan } from '../../src/fork/templates/repair.js';
import { rotateTemplate } from '../../src/fork/templates/rotate.js';
import { captureTemplate, parseEntry } from '../../src/fork/templates/template.js';
import { at, build, GROUND, house, land } from './helpers/houses.js';

const home = house();

// a hut that stands on the ground, not in it: no floor of its own, walls around air, its door in the bottom layer
function hut() {
    const scene = land();
    scene.fill(0, 64, 0, 4, 66, 3, 'oak_planks');
    scene.fill(1, 64, 1, 3, 66, 2, 'air');
    scene.set(2, 64, 3, 'oak_door', { facing: 'north', half: 'lower', hinge: 'left' });
    scene.set(2, 65, 3, 'oak_door', { facing: 'north', half: 'upper', hinge: 'left' });
    scene.set(1, 64, 1, 'chest', { facing: 'south' });
    scene.set(3, 65, 1, 'wall_torch', { facing: 'south' });
    scene.fill(0, 67, 0, 4, 67, 3, 'oak_slab', { type: 'bottom' });
    return captureTemplate(scene.read, { x: 0, y: 64, z: 0 }, { x: 4, y: 67, z: 3 }, { name: 'hut' });
}

const here = { x: 0, y: GROUND + 1, z: 0 };
const search = (scene, options = {}, template = home) =>
    findSites(template, scene.read, { around: here, radius: 12, dimension: 'overworld', ...options });

// whether the footprint of a site, with the ring the plan fills, has the column in it
function covers(site, template, x, z) {
    const { size } = rotateTemplate(template, site.turns);
    return x >= site.x - 1 && x <= site.x + size.x && z >= site.z - 1 && z <= site.z + size.z;
}

test('the door says how deep a template sits: in the ground with a floor, on it without one', () => {
    assert.equal(sinkOf(home), 1);
    assert.equal(sinkOf(hut()), 0);
});

test('on flat land three places apart are offered, nearest first, level and with their corner in the floor layer', () => {
    const { sites } = search(land());
    assert.equal(sites.length, 3);
    for (const site of sites) {
        assert.equal(site.y, GROUND);
        assert.deepEqual([site.fill, site.cut, site.clear, site.box, site.zone], [0, 0, {}, null, null]);
    }
    assert.ok(sites[0].distance <= sites[1].distance && sites[1].distance <= sites[2].distance);
    // not one step apart
    for (const [i, a] of sites.entries())
        for (const b of sites.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) > 5 || Math.abs(a.z - b.z) > 5);
    // what it offers is what the plan then finds nothing to do under
    const plan = repairPlan(home, { turns: sites[0].turns, origin: sites[0] }, land().read);
    assert.equal(plan.ground.cells.length, 0);
    assert.equal(plan.building, true);

    const text = siteText('home', { sites, rejected: {} }, 12);
    assert.match(text, /^Places for home, best first:\n1\. turns \d \(door on the \w+ side\), x -?\d+, y 63, z -?\d+, \d+ blocks away: level and clear\./);
    assert.match(text, /repairPlan with name "home"/);
});

test('a hut without a floor stands on the ground', () => {
    const [site] = search(land(), {}, hut()).sites;
    assert.equal(site.y, GROUND + 1);
    const plan = repairPlan(hut(), { turns: site.turns, origin: site }, land().read);
    assert.equal(plan.ground.cells.length, 0);
});

test('only the turns asked for are tried, and all four when none is', () => {
    for (const turns of [0, 1, 2, 3]) {
        const { sites } = search(land(), { turns: [turns] });
        assert.ok(sites.length > 0 && sites.every(site => site.turns === turns));
        const { size } = rotateTemplate(home, turns);
        assert.equal(size.x, turns % 2 ? 6 : 7);
    }
    // a strip that only the turned footprint fits on: everything else is water
    const scene = land().fill(-24, GROUND, -24, 24, GROUND, 24, 'water').fill(0, GROUND, -10, 7, GROUND, 10, 'grass_block');
    const { sites } = search(scene);
    assert.ok(sites.length > 0);
    assert.ok(sites.every(site => site.turns % 2 === 1), JSON.stringify(sites));
});

test('a slope and water are passed over for flat dry land', () => {
    // east of x -2 the ground climbs a block every second column; west of it a pond
    const scene = land().fill(-20, GROUND, -20, -10, GROUND, 20, 'water');
    for (let x = -2; x <= 24; x++) scene.fill(x, GROUND + 1, -24, x, GROUND + 1 + Math.floor((x + 2) / 2), 24, 'grass_block');
    const { sites, rejected } = search(scene, { radius: 16 });
    assert.ok(sites.length > 0);
    for (const site of sites) {
        const { size } = rotateTemplate(home, site.turns);
        assert.ok(site.x - 1 > -10 && site.x + size.x <= 2, JSON.stringify(site));
        assert.ok(site.fill + site.cut <= 20);
    }
    assert.ok(rejected.uneven > 0 && rejected.wet > 0);
});

test('what stands where a tree or a wall is gets not offered, and leaves and grass are counted and boxed', () => {
    const first = search(land()).sites[0];
    const [x, z] = [first.x + 2, first.z + 2];
    for (const block of ['oak_log', 'cobblestone_wall', 'farmland']) {
        const scene = land().fill(x, GROUND + 1, z, x, GROUND + 3, z, block);
        assert.ok(search(scene).sites.every(site => !covers(site, home, x, z)), block);
    }
    // nothing but this footprint is free, so what lies on it is offered with its cost
    const scene = land().fill(-30, GROUND, -30, 30, GROUND, 30, 'water')
        .fill(first.x - 1, GROUND, first.z - 1, first.x + 7, GROUND, first.z + 6, 'grass_block')
        .set(x, GROUND + 3, z, 'oak_leaves').set(x + 1, GROUND + 1, z, 'short_grass').set(x + 2, GROUND + 1, z, 'dirt')
        .set(first.x, GROUND, first.z, 'air');
    const { sites } = search(scene, { turns: [0] });
    assert.equal(sites.length, 1);
    assert.deepEqual([sites[0].fill, sites[0].cut, sites[0].clear], [1, 1, { oak_leaves: 1, short_grass: 1 }]);
    assert.deepEqual(sites[0].box, [[x, GROUND + 1, z], [x + 2, GROUND + 3, z]]);
    const text = siteText('home', { sites, rejected: {} }, 12);
    assert.match(text, /1 block of ground to fill, 1 block of ground to cut, to clear 1 oak_leaves, 1 short_grass/);
    assert.match(text, new RegExp(`fillBlocks "air" ${x} ${GROUND + 1} ${z} to ${x + 2} ${GROUND + 3} ${z} takes away`));
});

const zone = (kind, name, low, high) => ({ kind, name, dimension: 'overworld', box: [low, high] });
const base = zone('protected', 'base', [-40, 50, -40], [40, 90, 40]);
const yard = zone('build', 'yard', [4, 60, -8], [20, 80, 8]);

test('protected ground is not offered, unless a build area opens it', () => {
    const none = search(land(), { zones: [base] });
    assert.deepEqual(none.sites, []);
    assert.ok(none.rejected.zone > 0);
    assert.match(siteText('home', none, 12), /^There is no place for home within 12 blocks\. .*a protected zone/);

    const { sites } = search(land(), { zones: [base, yard] });
    assert.ok(sites.length > 0);
    for (const site of sites) {
        const { size } = rotateTemplate(home, site.turns);
        assert.equal(site.zone, 'yard');
        assert.ok(site.x - 1 >= 4 && site.x + size.x <= 20 && site.z - 1 >= -8 && site.z + size.z <= 8, JSON.stringify(site));
    }
    assert.match(siteText('home', { sites, rejected: {} }, 12), /inside the build area "yard"/);
    // one protected cell in the middle of a box is found
    assert.equal(zonesOver([zone('protected', 'stump', [3, 65, 3], [3, 65, 3])], 'overworld', [[0, 60, 0], [8, 70, 8]]).refused, 'stump');
    // another dimension's zone is not this one's
    assert.equal(zonesOver([base], 'the_nether', [[0, 60, 0], [8, 70, 8]]).refused, null);
});

test('a search of 48 blocks over four turns, with obstacles about, is quick', () => {
    const scene = land();
    for (let x = -50; x <= 50; x += 9)
        for (let z = -50; z <= 50; z += 7) scene.fill(x, GROUND + 1, z, x, GROUND + 4, z, 'oak_log');
    // the processor's time, not the clock's: the whole suite at once starves a test for seconds
    const start = process.cpuUsage();
    const { rejected } = search(scene, { radius: 48 });
    const { user, system } = process.cpuUsage(start);
    const took = (user + system) / 1000;
    assert.ok(rejected.tree > 0);
    assert.ok(took < 2000, `${took} ms`);
});

test('a build from nothing is ordered so that everything has what it stands or hangs on', () => {
    for (const template of [home, hut()]) {
        const origin = { ...at, y: GROUND + 1 - sinkOf(template) };
        const plan = repairPlan(template, { turns: 0, origin }, land().read);
        assert.equal(plan.building, true);
        const cells = plan.place;
        const when = (p) => cells.findIndex(c => c.x === p.x && c.y === p.y && c.z === p.z);
        cells.forEach((cell, i) => {
            const { name, properties } = parseEntry(cell.entry);
            if (properties.half === 'upper' || properties.part === 'head') return;
            if (name.endsWith('_door') || name.endsWith('_bed') || name === 'torch')
                assert.ok(cell.y - 1 < GROUND + 1 || when({ ...cell, y: cell.y - 1 }) < i, `${cell.entry} before its floor`);
            if (name === 'wall_torch') {
                const [dx, dz] = { south: [0, -1], north: [0, 1], east: [-1, 0], west: [1, 0] }[properties.facing];
                const wall = when({ x: cell.x + dx, y: cell.y, z: cell.z + dz });
                assert.ok(wall >= 0 && wall < i, `${cell.entry} before its wall`);
            }
        });
        // the door, the bed and the torch go in once the walls stand, so nothing has to be built around them
        const attached = cells.findIndex(c => /_door|_bed|torch/.test(c.entry));
        assert.ok(cells.slice(attached).every(c => /_door|_bed|torch/.test(c.entry)));
    }
});

test('a plan says Building only where nothing of the template has been built', () => {
    const empty = repairPlan(home, { turns: 0, origin: at }, land().read);
    assert.equal(empty.building, true);
    assert.match(empty.text, /^Building home, door on the \w+ side, lowest corner \(10, 63, 20\): nothing of it stands yet, \d+ of its \d+ blocks to set\./);
    assert.match(empty.text, /It takes: /);

    const started = land().set(at.x, at.y + 1, at.z, 'oak_log', { axis: 'y' });
    const plan = repairPlan(home, { turns: 0, origin: at }, started.read);
    assert.equal(plan.building, false);
    assert.match(plan.text, /^This is home, /);

    // ground that was there already is not somebody's work
    const scene = land();
    const turf = captureTemplate(build(land(), home).read, { x: at.x - 1, y: at.y, z: at.z }, { x: at.x + 6, y: at.y + 4, z: at.z + 5 }, { name: 'turf' });
    const over = repairPlan(turf, { turns: 0, origin: { ...at, x: at.x - 1 } }, scene.read);
    assert.ok(over.counts.stands > 0);
    assert.equal(over.building, true);
});

function runner(scene, options = {}) {
    const calls = [];
    const bot = {
        game: { gameMode: 'creative' }, interrupt_code: false, entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => [] },
    };
    const place = (_, cell, entry) => {
        calls.push(entry);
        const { name, properties } = parseEntry(entry);
        scene.set(cell.x, cell.y, cell.z, name, properties);
        if (properties.half === 'lower') scene.set(cell.x, cell.y + 1, cell.z, name, { ...properties, half: 'upper' });
        if (properties.part === 'foot') scene.set(cell.x + 1, cell.y, cell.z, name, { ...properties, part: 'head' });
        return { ok: true };
    };
    const log = [];
    const run = (more) => runRepair(bot, home, { turns: 0, origin: at },
        { readBlock: scene.read, itemExists: () => true, place, log: line => log.push(line), ...options, ...more });
    return { calls, log, run };
}

test('a build does all of it in one call, says it is building and that it is complete', async () => {
    const { run, log, calls } = runner(land());
    const result = await run();
    assert.ok(result.total > LIMIT);
    assert.equal(result.set, result.total);
    assert.equal(calls.length, result.total);
    assert.match(result.text, /^Building home: set (\d+) of \1 cells\.\nThe build is complete\.$/);
    assert.ok(log.length > 0 && log.length <= 5 && log.every(line => line.startsWith('Building: ')), log.join('\n'));
});

test('a cell with nothing to click yet is set in the same call once the rest stands', async () => {
    const scene = land();
    let stairs = 0;
    const { run } = runner(scene, { place: (_, cell, entry) => {
        const { name, properties } = parseEntry(entry);
        // the first stair has nothing to click until the block after it stands
        if (name === 'oak_stairs' && stairs++ === 0) return { ok: false, reason: 'there is nothing to place it against' };
        scene.set(cell.x, cell.y, cell.z, name, properties);
        if (properties.half === 'lower') scene.set(cell.x, cell.y + 1, cell.z, name, { ...properties, half: 'upper' });
        if (properties.part === 'foot') scene.set(cell.x + 1, cell.y, cell.z, name, { ...properties, part: 'head' });
        return { ok: true };
    } });
    const result = await run();
    assert.equal(result.set, result.total);
    assert.match(result.text, /The build is complete\.$/);
});

test('a limit still goes in small steps, and a repair keeps to the usual one', async () => {
    const { run } = runner(land());
    assert.equal((await run({ limit: 5 })).set, 5);
    // a house with its roof gone is a repair
    const scene = build(land(), home);
    scene.fill(at.x, at.y + 3, at.z, at.x + 6, at.y + 4, at.z + 5, 'air');
    const holes = build(land(), home);
    assert.ok(repairPlan(home, { turns: 0, origin: at }, holes.read).place.length === 0);
    const repair = await runner(scene).run();
    assert.ok(repair.total > LIMIT);
    assert.equal(repair.set, LIMIT);
    assert.match(repair.text, /^Repairing home: /);
});

test('a call that has taken its time stops and says to call again', async () => {
    let clock = 0;
    const { run } = runner(land(), { now: () => (clock += CALL_TIME / 20) });
    const result = await run();
    assert.ok(result.set > 0 && result.set < result.total);
    assert.match(result.text, /\d+ cells not tried yet\.\nCall repairBuild again to go on\.$/);
});

// the commands, with templates as files in a directory of their own
const start = process.cwd();
const dir = mkdtempSync(path.join(tmpdir(), 'build-site-'));
before(() => {
    process.chdir(dir);
    saveTemplate('Jarvis', home);
});
after(() => {
    process.chdir(start);
    rmSync(dir, { recursive: true, force: true });
});

const agent = (zones) => ({
    name: 'Jarvis',
    base: zones && { enabled: true, zones: () => zones },
    bot: {
        game: { dimension: 'overworld' },
        registry: { itemsByName: new Proxy({}, { get: () => ({}) }) },
        entity: { position: new Vec3(0.5, GROUND + 1, 0.5) },
        blockAt: ({ x, y, z }) => {
            const block = land().read(x, y, z);
            return { name: block.name, getProperties: () => block.properties };
        },
    },
});
const command = (name) => buildCommands.find(c => c.name === name);

test('findSite answers with places, and with a sentence for what it can not do', () => {
    const find = (...args) => command('!findSite').perform(agent(), ...args);
    assert.match(find('home'), /^Places for home, best first:\n1\. turns /);
    assert.match(find('home', 1, 8), /^Places for home, best first:\n1\. turns 1 /);
    assert.match(find('home', 5), /turns is 0, 1, 2 or 3/);
    assert.match(find('home', -1, 49), /radius is a whole number from 1 to 48/);
    assert.match(find('nothing'), /^Could not look for a site: /);
    assert.match(command('!findSite').perform(agent([base]), 'home'), /^There is no place for home/);
});

test('repairPlan says up front that building is refused, and what would open it', () => {
    const plan = (zones) => command('!repairPlan').perform(agent(zones), 'home', 0, at.x, at.y, at.z);
    assert.match(plan(), /^Building home, .*\nrepairBuild builds it\. /s);
    const refused = plan([base]);
    assert.match(refused, /^Building is refused for (\d+) of the \1 cells, inside the protected zone "base"\. .*allowArea.*\nBuilding home, /);
    assert.match(plan([base, zone('build', 'yard', [0, 50, 0], [40, 90, 40])]), /^Building home, /);
    assert.match(command('!repairPlan').perform(agent(), 'home', 0, at.x, at.y, at.z, 'place'), /^Blocks to set, /);
});
