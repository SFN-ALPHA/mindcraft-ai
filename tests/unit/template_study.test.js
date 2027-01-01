import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import path from 'node:path';
import { Vec3 } from 'vec3';
import { Access } from '../../src/fork/access/service.js';
import { deskOf, studyCommands } from '../../src/fork/commands/study.js';
import { analyseBox, analyseSeed } from '../../src/fork/templates/analyse.js';
import { loadTemplate } from '../../src/fork/templates/library.js';
import { MAX_STUDY_ANSWER, STUDY_MS, StudyDesk } from '../../src/fork/templates/study.js';

const GROUND = 63;

// flat land with a house 7 wide and 5 deep, its door to the south, and an oak two blocks east of it
function scene() {
    const placed = new Map();
    const unloaded = new Set();
    const world = {
        set(x, y, z, name, properties = {}) {
            placed.set(`${x},${y},${z}`, { name, properties });
        },
        fill(x1, y1, z1, x2, y2, z2, name, properties) {
            for (let x = x1; x <= x2; x++)
                for (let y = y1; y <= y2; y++)
                    for (let z = z1; z <= z2; z++)
                        world.set(x, y, z, name, properties);
        },
        unload(x, y, z) {
            unloaded.add(`${x},${y},${z}`);
        },
        read(x, y, z) {
            const at = `${x},${y},${z}`;
            if (unloaded.has(at)) return null;
            const name = y > GROUND ? 'air' : y === GROUND ? 'grass_block' : y >= GROUND - 3 ? 'dirt' : 'stone';
            return placed.get(at) ?? { name, properties: {} };
        },
    };
    world.fill(0, GROUND, 0, 6, GROUND, 4, 'oak_planks');
    world.fill(0, 64, 0, 6, 66, 4, 'oak_planks');
    world.fill(1, 64, 1, 5, 66, 3, 'air');
    world.fill(0, 67, 0, 6, 67, 4, 'oak_planks');
    world.set(1, 64, 1, 'chest', { type: 'single' });
    world.set(3, 64, 4, 'oak_door', { facing: 'north', half: 'lower' });
    world.set(3, 65, 4, 'oak_door', { facing: 'north', half: 'upper' });
    world.fill(7, 67, 1, 9, 68, 3, 'oak_leaves', { persistent: false });
    world.set(8, 69, 2, 'oak_leaves', { persistent: false });
    world.fill(8, 64, 2, 8, 67, 2, 'oak_log');
    return world;
}

const SEED = { x: 0, y: 65, z: 0 };
const study = (world, desk = new StudyDesk()) => {
    const text = desk.open(analyseSeed(world.read, SEED), { by: 'Steve', dimension: 'overworld', seed: SEED });
    return { desk, text };
};
const save = (desk, more = {}) => {
    const written = [];
    const result = desk.save('hut', {
        dimension: 'overworld', itemExists: () => true, ...more,
        write: (template) => { written.push(template); return template; },
    });
    return { result, template: written[0] };
};

let dir;
let home;
before(() => {
    home = process.cwd();
    dir = mkdtempSync(path.join(os.tmpdir(), 'study-'));
    process.chdir(dir);
});
after(() => {
    process.chdir(home);
    rmSync(dir, { recursive: true, force: true });
});

test('a study says what it found, asks and says how to go on', () => {
    const { text } = study(scene());
    assert.match(text, /^Studied from the block at 0, 65, 0: the build is 7 by 5 and 5 high/);
    assert.match(text, /Taken as the build: \d+ oak planks, /);
    assert.match(text, /Front: south\. Entrance: an oak door on the south side at 3, 64, 4\./);
    assert.match(text, /1\. tree: There is an oak tree .*I would leave it out\./);
    assert.match(text, /studyAnswer, like "tree=no", then studySave/);
    assert.ok(text.length <= MAX_STUDY_ANSWER, `${text.length}`);
});

test('a box is studied too, and a failed study keeps the one there was', () => {
    const world = scene();
    const desk = new StudyDesk();
    const text = desk.open(analyseBox(world.read, { x: -2, y: 63, z: -2 }, { x: 10, y: 69, z: 7 }), { by: 'Steve', dimension: 'overworld' });
    assert.match(text, /^Studied the box: the build is 7 by 5 /);
    assert.match(desk.open(analyseSeed(world.read, { x: 0, y: 80, z: 0 }), { by: 'Steve', dimension: 'overworld' }), /only air/);
    assert.match(desk.info(), /^Studying a build for Steve/);
});

test('answers are parsed, accumulate, and what is wrong is named', () => {
    const { desk } = study(scene());
    const first = desk.answer('front=north, roof=yes, tree=maybe');
    assert.match(first, /There is no question "roof"\. The ids are: tree, front\./);
    assert.match(first, /The answer to "tree" must be yes or no, not "maybe"\./);
    assert.match(first, /The front faces north\./);
    assert.match(first, /Shall I save it like this\?/);
    assert.match(first, /Still on my suggestion: tree \(leave out\)\./);
    const second = desk.answer('tree1: keep');
    assert.match(second, /The front faces north\./);
    assert.doesNotMatch(second, /Still on my suggestion/);
    assert.match(second, /oak log/);
    // an answer for the kind replaces the one for its part
    assert.doesNotMatch(desk.answer('tree=false'), /oak log/);
    assert.match(desk.answer('front=up'), /The front must be north, east, south or west/);
    const info = desk.info();
    assert.match(info, /- tree, an oak tree .*: answered no\./);
    assert.match(info, /- front: answered north\./);
    assert.match(info, /Shall I save it like this\?/);
});

test('saving waits for the read back and for the owner, then carries the learned facts', () => {
    const { desk } = study(scene());
    assert.match(save(desk).result, /has not heard/);

    desk.answer('tree=no', { mark: 5 });
    assert.match(save(desk, { agreed: () => false }).result, /said nothing since the read back/);
    // saying the same read back again keeps the place it was first said
    desk.info({ mark: 9 });
    let asked;
    const { result, template } = save(desk, { agreed: (mark) => { asked = mark; return true; } });
    assert.equal(asked, 5);
    assert.deepEqual([result.suggested, result.changed], [[], 0]);
    assert.equal(template.learned.front, 'south');
    assert.ok(template.palette.some(entry => entry.startsWith('oak_door')));
    assert.ok(!template.palette.some(entry => /_log|leaves/.test(entry)), template.palette.join(' '));
    assert.equal(desk.info(), 'No build is being studied.');
});

test('a change in the read back asks for a new yes', () => {
    const { desk } = study(scene());
    desk.answer('tree=no', { mark: 1 });
    desk.answer('front=east');
    assert.match(save(desk).result, /has not heard/);
    desk.info({ mark: 2 });
    assert.deepEqual(save(desk).result.suggested, []);
});

test('saving says which suggestions it took, and refuses another dimension and unloaded blocks', () => {
    const world = scene();
    const { desk } = study(world);
    desk.info({ mark: 1 });
    assert.match(save(desk, { dimension: 'the_nether' }).result, /studied that build in overworld/);
    world.unload(2, 65, 0);
    assert.match(save(desk).result, /not loaded.*The study is kept\./s);
    const other = study(scene()).desk;
    other.info({ mark: 1 });
    assert.deepEqual(save(other).result.suggested, ['tree (leave out)']);
});

test('a study is dropped by cancel and by 30 minutes without use', () => {
    let time = 0;
    const { desk } = study(scene(), new StudyDesk({ now: () => time }));
    time += STUDY_MS;
    assert.match(desk.info(), /^Studying/);
    time += STUDY_MS + 1;
    assert.equal(desk.info(), 'No build is being studied.');
    assert.match(desk.answer('tree=no'), /No build is being studied/);
    assert.match(save(desk).result, /No build is being studied/);
    study(scene(), desk);
    assert.match(desk.cancel(), /Nothing was saved/);
    assert.equal(desk.cancel(), 'No build is being studied.');
});

test('an owner has spoken since a position only with words sent after it', () => {
    const agent = { name: 'Jarvis' };
    const access = new Access(agent, { settings: { only_chat_with: ['Steve'] } });
    const early = access.arrived();
    const mark = access.position();
    assert.equal(access.spokenSince(mark), false);
    // sent before the read back and read after it
    access.incoming.run({ source: 'Steve', sent: early }, () => access.said('Steve', 'yes'));
    assert.equal(access.spokenSince(mark), false);
    access.said('Steve', 'yes, save it');
    assert.equal(access.spokenSince(mark), true);
    assert.equal(new Access(agent, { settings: { only_chat_with: [] } }).spokenSince(mark), true);
});

// ---- the commands ----

const command = (name) => studyCommands.find(c => c.name === name).perform;

function fakeAgent(world = scene()) {
    // level and due north, both 0
    const steve = { position: new Vec3(3.5, 64, 8.5), yaw: 0, pitch: 0, eyeHeight: 1.62 };
    const agent = {
        name: 'Jarvis',
        current_speaker: 'Steve',
        bot: {
            username: 'Jarvis',
            game: { dimension: 'minecraft:overworld' },
            registry: { itemsByName: new Proxy({}, { get: () => ({}) }) },
            players: { Steve: { entity: steve }, Alex: {} },
            blockAt: ({ x, y, z }) => {
                const block = world.read(x, y, z);
                return block && { name: block.name, getProperties: () => block.properties };
            },
            world: {
                raycast: (from, direction) => from.y === 65.62 && direction.z === -1
                    ? { name: 'oak_door', position: new Vec3(3, 65, 4) } : null,
            },
        },
    };
    return agent;
}

test('pointedAt names the block a player looks at, or says why it can\'t', () => {
    const agent = fakeAgent();
    assert.equal(command('!pointedAt')(agent, 'steve'), 'Steve is looking at oak_door at 3, 65, 4, 4 blocks away from them.');
    assert.match(command('!pointedAt')(agent, 'Alex'), /I can't see Alex/);
    assert.match(command('!pointedAt')(agent, 'Nobody'), /I can't see Nobody/);
    agent.bot.world.raycast = () => null;
    assert.match(command('!pointedAt')(agent, 'Steve'), /not looking at any block within 64 blocks/);
    agent.bot.world.raycast = () => { throw new Error('no world'); };
    assert.equal(command('!pointedAt')(agent, 'Steve'), 'Could not see what is pointed at: no world');
});

test('the commands study, save on the owner\'s yes and refuse a name that is taken', () => {
    const agent = fakeAgent();
    agent.access = new Access(agent, { settings: { only_chat_with: ['Steve'] } });
    agent.current_turn = { kind: 'owner' };
    assert.match(command('!studySave')(agent, 'hut', false), /No build is being studied/);
    assert.match(command('!studyBuild')(agent, 0, 80, 0), /only air/);
    assert.match(command('!studyBox')(agent, 0, 80, 0, 2, 82, 2), /nothing but air/);
    assert.match(command('!studyBuild')(agent, 0, 65, 0), /Questions:/);
    assert.match(command('!studyAnswer')(agent, 'tree=no'), /Shall I save it like this\?/);
    assert.match(command('!studySave')(agent, 'hut', false), /said nothing since the read back/);
    agent.access.said('Steve', 'yes');
    assert.match(command('!studySave')(agent, 'hut', false), /^Saved template "hut": 7 x 5 x 5/);
    assert.equal(loadTemplate('Jarvis', 'hut').learned.front, 'south');
    assert.match(command('!studyInfo')(agent), /No build is being studied/);

    command('!studyBuild')(agent, 0, 65, 0);
    // a command the owner typed has no turn of the model's
    agent.current_turn = null;
    command('!studyInfo')(agent);
    assert.match(command('!studySave')(agent, 'hut', false), /^Could not save the template: There is already a template called hut/);
    assert.match(command('!studySave')(agent, 'hut', true), /Not answered, so taken as I suggested: tree \(leave out\)\./);
    assert.match(command('!studyCancel')(agent), /No build is being studied/);
});

test('a read back heard by a guest is not the owner\'s', () => {
    const agent = fakeAgent();
    command('!studyBuild')(agent, 0, 65, 0);
    agent.access = { role: () => 'guest', position: () => 3 };
    command('!studyInfo')(agent);
    assert.equal(deskOf(agent).study.shown, null);
});
