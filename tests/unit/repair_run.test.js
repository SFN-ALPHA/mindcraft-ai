import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { MAX_ANSWER, runRepair } from '../../src/fork/build/repair_run.js';
import { parseEntry } from '../../src/fork/templates/template.js';
import { repairPlan } from '../../src/fork/templates/repair.js';
import { at, build, GROUND, house, land } from './helpers/houses.js';

const home = house();
const placement = { turns: 0, origin: at };
const PLENTY = { dirt: 500, snow: 50, cobblestone: 99, oak_planks: 99, oak_log: 99, oak_stairs: 99, spruce_planks: 99,
    bricks: 9, oak_door: 9, glass_pane: 9, red_bed: 9, crafting_table: 9, torch: 9 };

// a bot that carries the given items, and a placing function that sets the block and uses the item up
function setup(scene, items = PLENTY, { refuse = () => null } = {}) {
    const stock = { ...items };
    const calls = [];
    const bot = {
        game: { gameMode: 'survival' },
        interrupt_code: false,
        entity: { position: new Vec3(0, 64, 0) },
        inventory: { items: () => Object.entries(stock).filter(([, count]) => count > 0).map(([name, count]) => ({ name, count })) },
    };
    const place = (_, cell, entry, { replace }) => {
        calls.push({ ...cell, entry, replace });
        const reason = refuse(cell, entry);
        if (reason) return { ok: false, reason };
        const { name, properties } = parseEntry(entry);
        const item = name === 'wall_torch' ? 'torch' : name;
        stock[item]--;
        scene.set(cell.x, cell.y, cell.z, name, properties);
        if (properties.half === 'lower') scene.set(cell.x, cell.y + 1, cell.z, name, { ...properties, half: 'upper' });
        if (properties.part === 'foot') scene.set(cell.x + 1, cell.y, cell.z, name, { ...properties, part: 'head' });
        return { ok: true };
    };
    const log = [];
    const run = (options) => runRepair(bot, home, placement,
        { readBlock: scene.read, itemExists: () => true, place, limit: 1000, log: line => log.push(line), ...options });
    return { bot, stock, calls, log, run };
}

const blown = () => {
    const scene = build(land(), home);
    scene.blow(home, 0);
    return scene;
};

test('the ground is set first, then the blocks, and the house is whole again', async () => {
    const { run, calls, log } = setup(blown());
    const result = await run();
    assert.equal(result.set, result.total);
    assert.match(result.text, new RegExp(`^Repairing home: set ${result.total} of ${result.total} cells\\.\\nNothing needs repair\\.$`));
    const first_block = calls.findIndex(c => !['dirt', 'snow'].includes(c.entry));
    assert.ok(first_block > 0);
    assert.ok(calls.slice(first_block).every(c => !['dirt', 'snow'].includes(c.entry)));
    // grass is not asked for, and the second halves come with the first
    assert.ok(!calls.some(c => /grass_block|half=upper|part=head/.test(c.entry)));
    assert.ok(calls.every(c => c.replace === false));
    // a long call says a few times how far it is, not every ten cells
    assert.match(log[0], /^Repairing: \d+ of \d+ cells set so far\.$/);
    assert.ok(log.length <= 5);
    assert.match((await run()).text, /set 0 of 0 cells\.\nNothing needs repair\./);
});

test('a cell without its item is passed over, and what is lacking is counted; a second call does the rest', async () => {
    const { run, stock } = setup(blown(), { ...PLENTY, cobblestone: 2, oak_door: 0 });
    const first = await run();
    assert.match(first.text, /Lacking the item: \d+ cells at \(/);
    assert.match(first.text, /Still lacking: .*\d+ cobblestone/);
    assert.match(first.text, /1 oak_door/);
    assert.match(first.text, /Fetch or craft what is lacking, then call repairBuild again\.$/);
    // everything else was placed
    assert.equal(stock.cobblestone, 0);
    assert.ok(first.set > 0 && first.set < first.total);
    assert.ok(first.text.length <= MAX_ANSWER, first.text);

    Object.assign(stock, { cobblestone: 99, oak_door: 1 });
    const second = await run();
    assert.equal(second.set, second.total);
    assert.equal(second.total, first.total - first.set);
    assert.match(second.text, /Nothing needs repair\.$/);
});

test('the limit caps the cells tried, and the next call goes on', async () => {
    const { run, calls } = setup(blown());
    const first = await run({ limit: 5 });
    assert.equal(calls.length, 5);
    assert.equal(first.set, 5);
    assert.match(first.text, new RegExp(`${first.total - 5} cells not tried yet\\.\\nCall repairBuild again to go on\\.$`));
    assert.equal((await run()).total, first.total - 5);
});

test('an interrupt stops between cells and says how far it got', async () => {
    const scene = blown();
    const { bot, calls, run } = setup(scene, PLENTY, { refuse: () => {
        if (calls.length === 3) bot.interrupt_code = true;
        return null;
    } });
    const result = await run();
    assert.equal(calls.length, 3);
    assert.match(result.text, /^Stopped\. Repairing home: set 3 of /);
    assert.match(result.text, /Call repairBuild again to go on\.$/);
});

test('a cell that can not be done is passed over with its reason', async () => {
    const reasons = {
        oak_door: 'Refused: (1, 2, 3) is inside the protected zone "home"',
        crafting_table: 'I can not get to a spot within reach of it',
        red_bed: 'I can not place red_bed[part=foot] exactly yet',
        glass_pane: 'nothing appeared after 3 tries',
    };
    const { run } = setup(blown(), PLENTY, { refuse: (_, entry) => reasons[parseEntry(entry).name] });
    const { text, set, total } = await run();
    assert.equal(set, total - 4);
    assert.match(text, /Refused by a zone: 1 cell at \(.*protected zone "home"\./);
    assert.match(text, /Out of reach: 1 cell at/);
    assert.match(text, /I can not place these exactly: 1 cell at/);
    assert.match(text, /Failed: 1 cell at .* nothing appeared after 3 tries\./);
    assert.match(text, /may do more of the rest\.$/);
});

test('debris is dug out, and a block that differs only on the owner\'s word', async () => {
    const scene = build(land(), home);
    scene.set(at.x + 1, at.y + 2, at.z, 'gravel');
    scene.set(at.x + 2, at.y + 2, at.z, 'cobblestone');
    const { run, calls } = setup(scene);
    const without = await run();
    assert.deepEqual(calls.map(c => [c.x - at.x, c.entry, c.replace]), [[1, 'oak_planks', true]]);
    assert.match(without.text, /1 block that differ.*only on the owner's word\.\nNothing else needs repair\.$/);

    calls.length = 0;
    const with_word = await run({ replace: true });
    assert.deepEqual(calls.map(c => [c.x - at.x, c.entry, c.replace]), [[2, 'oak_planks', true]]);
    assert.match(with_word.text, /Nothing needs repair\.$/);
});

test('debris in one half of a door does not dig out a changed other half', async () => {
    const scene = build(land(), home);
    const door = { x: at.x + 3, z: at.z + 5 };
    scene.set(door.x, at.y + 1, door.z, 'gravel');
    scene.set(door.x, at.y + 2, door.z, 'oak_door', { facing: 'east', half: 'upper', hinge: 'left' });
    const { run, calls } = setup(scene, PLENTY, { refuse: () => 'gravel is there; say replace to dig it out first' });
    const { text } = await run();
    assert.deepEqual(calls.map(c => c.replace), [false]);
    assert.match(text, /Something is in the way: 1 cell at .*gravel is there/);
});

test('with around the hollow beside the house is filled before the blocks, and none is left', async () => {
    const scene = blown().fill(at.x + 1, GROUND - 2, at.z + 7, at.x + 4, GROUND, at.z + 10, 'air');
    const { run, calls } = setup(scene);
    const result = await run({ around: 5 });
    assert.equal(result.set, result.total);
    assert.match(result.text, /Nothing needs repair\.$/);
    assert.ok(calls.some(c => c.z === at.z + 10 && c.y === GROUND - 2));
    assert.equal(repairPlan(home, placement, scene.read).hollow, null);
});

test('a click the server lets pass is tried once more before the next layer', async () => {
    let missed = null;
    const { run, calls } = setup(blown(), PLENTY, { refuse: (cell) => {
        if (missed) return null;
        missed = cell;
        return 'the server did not put anything there after 3 tries';
    } });
    const result = await run();
    assert.equal(result.set, result.total);
    assert.equal(calls.length, result.total + 1);
    assert.match(result.text, /Nothing needs repair\.$/);
    const again = calls.findLastIndex(c => c.x === missed.x && c.y === missed.y && c.z === missed.z);
    assert.ok(again > 0);
    assert.ok(calls.slice(0, again).every(c => c.y === missed.y) && calls[again + 1].y > missed.y);
});

test('a hole left under a block that was set is not called a finished repair', async () => {
    const scene = build(land(), home).fill(at.x - 1, GROUND - 1, at.z + 2, at.x - 1, GROUND, at.z + 2, 'air');
    const { run } = setup(scene, PLENTY, { refuse: (cell) => cell.y === GROUND - 1 ? 'nothing appeared after 3 tries' : null });
    const { text, set, total } = await run();
    assert.deepEqual([set, total], [1, 2]);
    assert.match(text, /Failed: 1 cell .*\nThe new plan lists nothing more, though not all of these were set\.$/);
});

// the roof is out of reach from the ground: only a bot up a pillar places it
function high(scene, options) {
    const up = { standing: false };
    const raised = [], lowered = [];
    const run = setup(scene, PLENTY, { refuse: (cell) => cell.y >= at.y + 2 && !up.standing ? 'I can not get to a spot within reach of it' : null });
    const raise = (_, point, cells, asked) => {
        raised.push({ point, cells, asked });
        up.standing = true;
        const blocks = [{ x: 0, y: at.y + 1, z: 0 }, { x: 0, y: at.y + 2, z: 0 }];
        return { ok: true, blocks, block: 'dirt', base: blocks[0], ...options?.raised };
    };
    const lower = (_, asked) => {
        lowered.push(asked);
        up.standing = false;
        return { standing: options?.standing ?? [] };
    };
    return { ...run, raised, lowered, run: (more) => run.run({ raise, lower, name: 'home', ...more }) };
}

test('cells out of reach get a second pass from a pillar, which comes down again', async () => {
    const { run, raised, lowered, calls } = high(blown());
    const result = await run();
    assert.equal(result.set, result.total, result.text);
    assert.equal(raised.length, 1, 'one pillar serves them all');
    assert.equal(lowered.length, 1);
    assert.deepEqual(lowered[0].only, [{ x: 0, y: at.y + 1, z: 0 }, { x: 0, y: at.y + 2, z: 0 }]);
    assert.ok(raised[0].cells.length > 0 && raised[0].asked.spare);
    assert.match(result.text, /\nStood on 2 dirt at \(0, 64, 0\) for \d+ cells, and took it down\.\nNothing needs repair\.$/);
    assert.ok(calls.some(c => c.y >= at.y + 2));
});

test('what is left standing is listed', async () => {
    const { run } = high(blown(), { standing: [{ x: 0, y: at.y + 2, z: 0 }] });
    const result = await run();
    assert.match(result.text, /Scaffold left standing: 1 block at \(0, 65, 0\)\. removeScaffold takes it down\./);
    assert.doesNotMatch(result.text, /took it down/);
});

test('scaffold false builds nothing, and a refused pillar is said', async () => {
    const without = high(blown());
    const result = await without.run({ scaffold: false });
    assert.equal(without.raised.length, 0);
    assert.match(result.text, /Out of reach: \d+ cells/);

    const poor = high(blown(), { raised: { ok: false, blocks: [], sentence: 'Carry about 3 dirt to stand on.' } });
    const said = await poor.run();
    assert.match(said.text, /Out of reach: /);
    assert.match(said.text, /Carry about 3 dirt to stand on\./);
    assert.equal(poor.lowered.length, 0);
});

test('the pillar comes down also when placing throws', async () => {
    const scene = high(blown());
    await assert.rejects(scene.run({
        place: (_, cell, entry, { stay }) => {
            if (stay) throw new Error('boom');
            return { ok: false, reason: 'I can not get to a spot within reach of it' };
        },
    }), /boom/);
    assert.equal(scene.lowered.length, 1);
});
