import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { buildCommands, MAX_IDENTIFY, PAGE } from '../../src/fork/commands/build.js';
import { saveTemplate } from '../../src/fork/templates/library.js';
import { at, build, GROUND, house, land } from './helpers/houses.js';

const home = house();
const other = house({ name: 'stone_hut', wall: 'stone_bricks', corner: 'stone_bricks', roof: 'dark_oak_stairs',
    ridge: 'dark_oak_planks', floor: 'stone_bricks' });

// templates are files under the working directory, so the tests work in one of their own
const start = process.cwd();
const dir = mkdtempSync(path.join(tmpdir(), 'build-commands-'));
before(() => {
    process.chdir(dir);
    for (const template of [home, other]) saveTemplate('Jarvis', template);
});
after(() => {
    process.chdir(start);
    rmSync(dir, { recursive: true, force: true });
});

const agentIn = (scene, name = 'Jarvis') => ({
    name,
    bot: {
        game: { dimension: 'overworld' },
        registry: { itemsByName: new Proxy({}, { get: () => ({}) }) },
        blockAt: ({ x, y, z }) => {
            const block = scene.read(x, y, z);
            return block && { name: block.name, getProperties: () => block.properties };
        },
    },
});
const command = (name) => buildCommands.find(c => c.name === name);
const identifyBuild = (scene, ...args) => command('!identifyBuild').perform(agentIn(scene), ...args);
const repairPlan = (scene, ...args) => command('!repairPlan').perform(agentIn(scene), ...args);

// the arguments as the answer gives them
function printed(answer) {
    const found = answer.match(/name "(\w+)", turns (\d), x (-?\d+), y (-?\d+), z (-?\d+)/);
    assert.ok(found, answer);
    const [, name, ...numbers] = found;
    return [name, ...numbers.map(Number)];
}

// a block of the roof, which the blast leaves
const roof = (turns) => [at.x + (turns % 2), GROUND + 3, at.z];

for (const turns of [0, 1]) {
    test(`a damaged house is identified from a block of it at turn ${turns}, and the plan follows`, () => {
        const scene = build(land(), home, turns);
        scene.blow(home, turns);
        const answer = identifyBuild(scene, ...roof(turns));
        assert.match(answer, /^This is home /);
        assert.match(answer, /% of it stands/);
        assert.ok(answer.length <= MAX_IDENTIFY, `${answer.length}`);
        assert.deepEqual(printed(answer), ['home', turns, at.x, at.y, at.z]);

        const plan = repairPlan(scene, ...printed(answer));
        assert.match(plan, /^This is home, /);
        assert.match(plan, /First the ground/);
        assert.match(plan, /To put back: .*oak planks/);
        assert.match(plan, /repairBuild carries out the repair/);
    });
}

test('air beside the building and an explicit box do as well as a block of it', () => {
    const scene = build(land(), home);
    assert.deepEqual(printed(identifyBuild(scene, at.x - 1, at.y + 2, at.z + 2)), ['home', 0, at.x, at.y, at.z]);
    const answer = identifyBuild(scene, at.x + 6, at.y + 4, at.z + 5, at.x, at.y, at.z);
    assert.deepEqual(printed(answer), ['home', 0, at.x, at.y, at.z]);
});

test('a building split by damage is still told from one piece of it', () => {
    const scene = build(land(), home);
    // a gap from top to bottom, so that the two ends no longer touch
    scene.fill(at.x + 4, at.y + 1, at.z - 1, at.x + 5, at.y + 4, at.z + 6, 'air');
    scene.fill(at.x + 4, at.y, at.z - 1, at.x + 5, at.y, at.z + 6, 'dirt');
    const answer = identifyBuild(scene, at.x, at.y + 1, at.z);
    assert.deepEqual(printed(answer), ['home', 0, at.x, at.y, at.z]);
});

test('without templates, or with none that fits, it says what would help', () => {
    const scene = build(land(), home);
    const none = command('!identifyBuild').perform(agentIn(scene, 'Nobody'), at.x, at.y, at.z);
    assert.match(none, /no templates to compare with.*import-structures.*studyBuild/);

    const wall = land().fill(at.x, GROUND + 1, at.z, at.x + 8, GROUND + 4, at.z, 'purple_wool');
    const unfit = identifyBuild(wall, at.x, GROUND + 1, at.z);
    assert.match(unfit, /None of the 2 templates fits\./);
    assert.match(unfit, /import-structures.*studyBuild/);
    assert.ok(unfit.length <= MAX_IDENTIFY, `${unfit.length}`);
});

test('two templates that the damage has made alike are both named, each with what to give repairPlan', () => {
    const scene = build(land(), home);
    scene.blow(home, 0);
    saveTemplate('Twins', home);
    saveTemplate('Twins', house({ name: 'birch_home', low: 'birch_planks' }));
    const answer = command('!identifyBuild').perform(agentIn(scene, 'Twins'), ...roof(0));
    assert.match(answer, /^Too close to call: /);
    assert.match(answer, /% of the first stands\./);
    assert.match(answer, /name "(birch_)?home", turns 0, .* for the first, or name "(birch_)?home", turns 0, .* for the second\./);
    assert.ok(answer.length <= MAX_IDENTIFY, `${answer.length}`);
});

// every page of a part, as its cell lines
function pages(scene, args, part) {
    const cells = [];
    for (let page = 1; ; page++) {
        const text = repairPlan(scene, ...args, part, page);
        const lines = text.split('\n').filter(line => /^-?\d+ -?\d+ -?\d+ /.test(line));
        assert.ok(lines.length > 0 && lines.length <= PAGE, text);
        cells.push(...lines);
        if (!text.includes(`ask for page ${page + 1}`)) return cells;
    }
}

test('the cells of a part are listed a page at a time, in the order of the plan', () => {
    const scene = build(land(), home);
    scene.blow(home, 0);
    const args = ['home', 0, at.x, at.y, at.z];

    const ground = pages(scene, args, 'ground');
    assert.ok(ground.length > PAGE);
    const heights = ground.map(line => Number(line.split(' ')[1]));
    assert.deepEqual(heights, [...heights].sort((a, b) => a - b));
    assert.ok(ground.every(line => / (dirt|snow)$/.test(line)), ground.join('\n'));

    const place = pages(scene, args, 'place');
    assert.ok(place.includes(`${at.x + 3} ${at.y + 1} ${at.z + 5} oak_door[facing=north,half=lower,hinge=left]`), place.join('\n'));
    // the other half of a door and a bed comes with the first
    assert.ok(!place.some(line => /half=upper|part=head/.test(line)), place.join('\n'));

    assert.match(repairPlan(scene, ...args, 'place', 99), /^There are only \d+ pages of place\./);
    assert.equal(repairPlan(scene, ...args, 'replace'), 'The plan has no cells under replace.');
});

test('a block to dig out and one that differs are said with their cells', () => {
    const scene = build(land(), home);
    scene.set(at.x + 1, at.y + 2, at.z, 'gravel');
    scene.set(at.x + 2, at.y + 2, at.z, 'cobblestone');
    const args = ['home', 0, at.x, at.y, at.z];
    assert.match(repairPlan(scene, ...args, 'place'), /oak_planks \(gravel is there: replace true\)/);
    assert.match(repairPlan(scene, ...args, 'replace'), /oak_planks \(now cobblestone\)/);
});

test('a whole house needs nothing', () => {
    const answer = repairPlan(build(land(), home), 'home', 0, at.x, at.y, at.z);
    assert.match(answer, /Nothing needs repair\.$/);
});

test('bad arguments are answered with a sentence', () => {
    const scene = build(land(), home);
    const args = ['home', 0, at.x, at.y, at.z];
    assert.match(identifyBuild(scene, 1.5, 2, 3), /whole numbers/);
    assert.match(identifyBuild(scene, 1, 2, 3, 4), /x2, y2 and z2/);
    assert.match(identifyBuild(scene, at.x + 100, GROUND + 20, at.z), /only air/);
    assert.match(identifyBuild(scene, 0, 0, 0, 200, 200, 200), /too large/);
    assert.match(repairPlan(scene, 'castle', 0, 1, 2, 3), /^Could not plan the repair: There is no template called castle\./);
    assert.match(repairPlan(scene, '../x', 0, 1, 2, 3), /not a valid template name/);
    assert.match(repairPlan(scene, 'home', 4, 1, 2, 3), /turns is 0, 1, 2 or 3/);
    assert.match(repairPlan(scene, 'home', 0, 1, undefined, 3), /whole numbers/);
    assert.match(repairPlan(scene, ...args, 'roof'), /ground, place or replace/);
    assert.match(repairPlan(scene, ...args, 'constructor'), /ground, place or replace/);
    assert.match(repairPlan(scene, ...args, 'place', 0), /from 1/);
});

test('around brings a hollow beside the house into the plan and its cell lists', () => {
    const scene = build(land(), home).fill(at.x + 1, GROUND - 2, at.z + 7, at.x + 4, GROUND, at.z + 10, 'air');
    const args = ['home', 0, at.x, at.y, at.z];
    assert.match(repairPlan(scene, ...args), /hollowed on the south side: 16 columns, up to 3 deep.*around 5\./);
    assert.match(repairPlan(scene, ...args, 'ground'), /no cells under ground/);
    assert.match(repairPlan(scene, ...args, 'ground', 1, 5), /48 cells.*\n-?\d+ 61 -?\d+ dirt/);
    assert.doesNotMatch(repairPlan(scene, ...args, undefined, 1, 5), /hollowed/);
    for (const wrong of [0, 9, 2.5])
        assert.match(repairPlan(scene, ...args, undefined, 1, wrong), /around is a whole number from 1 to 8/);
});
