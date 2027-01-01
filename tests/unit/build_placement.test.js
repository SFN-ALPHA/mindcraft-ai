// How each kind of block is placed, without a game. tests/agent/build.tests.js proves the same rules on a server.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { YAW, isWanted, placementFor, stateOf } from '../../src/fork/build/placement.js';
import { parseEntry } from '../../src/fork/templates/template.js';

const cube = (name = 'stone', properties = {}) => ({ name, properties, solid: true, full: true });
const FLOOR = { '0,-1,0': cube() };
const ALL = { ...FLOOR, '0,1,0': cube(), '1,0,0': cube(), '-1,0,0': cube(), '0,0,1': cube(), '0,0,-1': cube() };
const world = (cells) => (dx, dy, dz) => cells[`${dx},${dy},${dz}`] ?? null;

function plan(entry, cells = FLOOR, options) {
    const result = placementFor(entry, world(cells), options);
    assert.ok(result.ok, `${entry}: ${result.reason}`);
    return result;
}
const refusal = (entry, cells = FLOOR) => {
    const result = placementFor(entry, world(cells));
    assert.equal(result.ok, false, entry);
    return result.reason;
};
const first = (entry, cells) => plan(entry, cells).ways[0];

test('placement: a plain block is clicked onto the floor first, and onto whatever else there is', () => {
    assert.equal(first('stone').side, 'down');
    assert.deepEqual(first('stone').face, [0, 1, 0]);
    assert.equal(first('glass', { '1,0,0': cube() }).side, 'east');
    assert.deepEqual(first('glass', { '1,0,0': cube() }).cursor, [0, 0.5, 0.5]);
    for (const name of ['oak_fence', 'glass_pane', 'cobblestone_wall', 'white_carpet', 'stone_pressure_plate', 'iron_bars'])
        assert.equal(first(`${name}`).side, 'down', name);
    // what a fence takes from its neighbours is not steered and not compared
    plan('oak_fence[east=true,north=false,waterlogged=false]');
});

test('placement: nothing to click on is refused, naming what would have to stand', () => {
    assert.equal(refusal('stone', {}), 'nothing to place it against; it needs a block below, on its north side, on its south side, on its west side, on its east side or above');
    assert.equal(refusal('torch', { '1,0,0': cube() }), 'nothing to place it against; it needs a block below');
    assert.equal(refusal('wall_torch[facing=east]'), 'nothing to place it against; it needs a block on its west side');
    // a plant or a fluid can not be clicked
    assert.match(refusal('stone', { '0,-1,0': { name: 'short_grass', solid: false } }), /nothing to place it against/);
    for (const name of ['sand', 'anvil', 'red_carpet', 'white_concrete_powder'])
        assert.match(refusal(name, { '1,0,0': cube() }), /needs a block below/, name);
});

test('placement: stairs face where the bot looks, and the click gives the half', () => {
    for (const facing of ['north', 'south', 'east', 'west']) {
        const bottom = plan(`oak_stairs[facing=${facing},half=bottom,shape=straight]`, ALL).ways;
        assert.equal(bottom[0].side, 'down');
        assert.ok(bottom.every(way => way.yaw === YAW[facing]));
        assert.ok(bottom.slice(1).every(way => way.cursor[1] === 0.2 && way.ref[1] === 0));
        const top = plan(`oak_stairs[facing=${facing},half=top]`, ALL).ways;
        assert.equal(top[0].side, 'up');
        assert.ok(top.slice(1).every(way => way.cursor[1] === 0.8));
    }
    assert.equal(first('oak_stairs[facing=east,half=bottom]', { '0,0,1': cube() }).side, 'south');
});

test('placement: slabs, and a double slab as two', () => {
    assert.equal(first('stone_slab[type=bottom]', ALL).side, 'down');
    assert.equal(first('stone_slab[type=top]', ALL).side, 'up');
    assert.equal(first('stone_slab[type=top]', { '1,0,0': cube() }).cursor[1], 0.8);
    const double = plan('stone_slab[type=double]');
    assert.equal(double.count, 2);
    assert.equal(double.merge, true);
    const rest = plan('stone_slab[type=double]', { ...FLOOR, '0,0,0': cube('stone_slab', { type: 'bottom' }) });
    assert.equal(rest.count, 1);
    assert.deepEqual(rest.ways.map(way => [way.side, way.face]), [['here', [0, 1, 0]]]);
    assert.deepEqual(first('stone_slab[type=double]', { '0,0,0': cube('stone_slab', { type: 'top' }) }).face, [0, -1, 0]);
    // the slab below would swallow the second one instead
    const onSlab = { '0,-1,0': cube('stone_slab', { type: 'bottom' }), '1,0,0': cube() };
    assert.equal(first('stone_slab[type=bottom]', onSlab).side, 'east');
});

test('placement: trapdoors face out of a side face, or towards the bot', () => {
    const ways = plan('oak_trapdoor[facing=east,half=top,open=false]', ALL).ways;
    assert.deepEqual(ways.map(way => [way.side, way.cursor[1], way.yaw]),
        [['west', 0.8, null], ['up', 0, YAW.west]]);
    assert.equal(first('oak_trapdoor[facing=north,half=bottom]').yaw, YAW.south);
});

test('placement: a pillar takes the axis of the face clicked', () => {
    for (const [axis, side] of [['y', 'down'], ['x', 'west'], ['z', 'north']])
        for (const name of ['oak_log', 'hay_block', 'basalt', 'iron_chain']) assert.equal(first(`${name}[axis=${axis}]`, ALL).side, side);
    assert.match(refusal('oak_log[axis=x]'), /on its west side or on its east side$/);
});

test('placement: a door faces the way the bot looks, and the click picks the hinge', () => {
    // the half of the floor cell on the placer's left, for the left hinge
    for (const [facing, x, z] of [['north', 0.2, 0.5], ['south', 0.8, 0.5], ['east', 0.5, 0.2], ['west', 0.5, 0.8]]) {
        const left = plan(`oak_door[facing=${facing},half=lower,hinge=left]`);
        assert.deepEqual(left.ways[0].cursor, [x, 1, z], facing);
        assert.equal(left.ways[0].yaw, YAW[facing]);
        assert.deepEqual(first(`oak_door[facing=${facing},hinge=right]`).cursor.map(v => v.toFixed(1)),
            [1 - x, 1, 1 - z].map(v => v.toFixed(1)), facing);
    }
    assert.deepEqual(plan('oak_door').fills, [[0, 0, 0], [0, 1, 0]]);
    // asked by its upper half, the lower one is placed
    const upper = plan('oak_door[facing=north,half=upper,hinge=left]', { '0,-2,0': cube() });
    assert.deepEqual(upper.offset, [0, -1, 0]);
    assert.equal(upper.wanted.properties.half, 'lower');
});

test('placement: a door whose neighbours decide the hinge is refused the other one', () => {
    const wall_left = { ...FLOOR, '-1,0,0': cube() };
    plan('oak_door[facing=north,hinge=left]', wall_left);
    assert.match(refusal('oak_door[facing=north,hinge=right]', wall_left), /^the hinge would come out left/);
    const door_left = { ...FLOOR, '-1,0,0': { name: 'oak_door', properties: { half: 'lower' }, solid: true } };
    plan('oak_door[facing=north,hinge=right]', door_left);
    assert.match(refusal('oak_door[facing=north,hinge=left]', door_left), /^the hinge would come out right/);
    assert.equal(refusal('oak_door[facing=north]', {}), 'nothing to place it against; it needs a block below');
    assert.match(refusal('oak_door', { ...FLOOR, '0,1,0': cube() }), /cell above it is taken/);
});

test('placement: a bed needs room for its head, and is placed by its foot', () => {
    const bed = plan('red_bed[facing=east,part=foot,occupied=false]');
    assert.deepEqual(bed.fills, [[0, 0, 0], [1, 0, 0]]);
    assert.equal(bed.ways[0].yaw, YAW.east);
    assert.match(refusal('red_bed[facing=east]', { ...FLOOR, '1,0,0': cube() }), /no room for the head/);
    assert.deepEqual(plan('red_bed[facing=east,part=head]', { '-1,-1,0': cube() }).offset, [-1, 0, 0]);
});

test('placement: torches, ladders and lanterns', () => {
    assert.equal(plan('torch', ALL).item, 'torch');
    assert.equal(first('torch', ALL).side, 'down');
    for (const [facing, side] of [['north', 'south'], ['south', 'north'], ['east', 'west'], ['west', 'east']]) {
        const torch = plan(`wall_torch[facing=${facing}]`, ALL);
        assert.equal(torch.item, 'torch');
        assert.deepEqual(torch.ways.map(way => way.side), [side]);
        assert.deepEqual(plan(`ladder[facing=${facing}]`, ALL).ways.map(way => way.side), [side]);
    }
    assert.equal(first('lantern[hanging=true]', ALL).side, 'up');
    assert.equal(first('soul_lantern[hanging=false]', ALL).side, 'down');
    plan('sea_lantern');
});

test('placement: buttons and levers by their face', () => {
    assert.equal(first('lever[face=floor,facing=east,powered=false]', ALL).yaw, YAW.east);
    assert.equal(first('lever[face=ceiling,facing=east]', ALL).side, 'up');
    assert.equal(first('stone_button[face=wall,facing=east]', ALL).side, 'west');
});

test('placement: blocks that face the bot, away from it, or out of what they are put on', () => {
    for (const name of ['furnace', 'chest', 'lectern', 'stonecutter', 'loom', 'white_glazed_terracotta', 'copper_chest', 'carved_pumpkin'])
        assert.equal(first(`${name}[facing=east]`).yaw, YAW.west, name);
    for (const name of ['campfire', 'oak_fence_gate']) assert.equal(first(`${name}[facing=east]`).yaw, YAW.east, name);
    assert.equal(first('anvil[facing=north]').yaw, YAW.west);
    for (const name of ['barrel', 'dispenser', 'dropper', 'piston']) {
        assert.equal(first(`${name}[facing=up]`).pitch, -Math.PI / 2, name);
        assert.equal(first(`${name}[facing=north]`).yaw, YAW.south, name);
    }
    assert.equal(first('observer[facing=up]').pitch, Math.PI / 2);
    assert.equal(first('observer[facing=north]').yaw, YAW.north);
    assert.equal(first('hopper[facing=east]', ALL).side, 'east');
    assert.equal(first('hopper[facing=down]', ALL).side, 'down');
    assert.equal(first('end_rod[facing=east]', ALL).side, 'west');
    assert.equal(first('shulker_box[facing=down]', ALL).side, 'up');
});

test('placement: a reference a click would open is sneaked at, and comes last', () => {
    const ways = plan('stone', { '0,-1,0': cube('chest'), '1,0,0': cube() }).ways;
    assert.deepEqual(ways.map(way => [way.side, way.sneak]), [['east', false], ['down', true]]);
});

test('placement: what is not covered is said, never guessed', () => {
    for (const entry of ['oak_sign', 'oak_wall_sign[facing=north]', 'white_banner', 'skeleton_skull', 'rail', 'water', 'wheat', 'redstone_wire', 'vine', 'bell'])
        assert.equal(refusal(entry), `I can not place ${entry.split('[')[0]} exactly yet`);
    for (const entry of ['jigsaw[orientation=up_north]', 'pink_petals[flower_amount=3]', 'candle[candles=3]',
        'repeater[delay=3,facing=north]', 'comparator[mode=subtract]', 'snow[layers=4]', 'crafter[orientation=north_up]'])
        assert.match(refusal(entry), /^I can not place .+ exactly yet$/, entry);
    plan('repeater[delay=1,facing=north]');
    plan('candle[candles=1,lit=false]');
    assert.match(refusal('not a block!'), /is not a block/);
});

test('placement: only what was asked for is compared, and not what the world decides', () => {
    const wanted = parseEntry('oak_stairs[facing=east,half=bottom,shape=straight]');
    assert.ok(isWanted(wanted, { name: 'oak_stairs', properties: { facing: 'east', half: 'bottom', shape: 'inner_left', waterlogged: false } }));
    assert.ok(!isWanted(wanted, { name: 'oak_stairs', properties: { facing: 'west', half: 'bottom' } }));
    assert.ok(!isWanted(wanted, { name: 'stone', properties: {} }));
    assert.deepEqual(stateOf('chest', { type: 'left', facing: 'north', waterlogged: false }), { facing: 'north' });
    assert.deepEqual(stateOf('stone_slab', { type: 'top' }), { type: 'top' });
});
