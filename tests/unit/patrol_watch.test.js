import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from 'vec3';
import { addSightings, lookAround, parseWatch, sightingLine } from '../../src/fork/patrol/watch.js';
import { FEET, flatBot } from './helpers/patrol.js';

test('the words of a watch are checked against what exists', () => {
    const { registry } = flatBot();
    assert.deepEqual(parseWatch('Hostiles, minecraft:gold_block,players, gold block', registry).words,
        ['hostiles', 'gold_block', 'players']);
    assert.deepEqual(parseWatch(undefined, registry).words, []);
    assert.match(parseWatch('zombee', registry).error, /^I know nothing called zombee\./);
    assert.match(parseWatch('a,b,c,d,e,f,g,h,i,j,k').error, /at most 10/);
});

const entity = (id, name, type, x, more = {}) => ({ id, name, type, position: new Vec3(x, FEET, 0.5), ...more });

test('mobs, players and blocks in sight are seen, and what is further off is not', () => {
    const bot = flatBot();
    bot.entities = {
        1: entity(1, 'zombie', 'hostile', 3), 2: entity(2, 'villager', 'passive', 4),
        3: entity(3, 'player', 'player', 5, { username: 'Steve' }), 4: entity(4, 'zombie', 'hostile', 30),
        5: bot.entity,
    };
    bot.set(2, FEET, 2, 'gold_block');
    bot.set(20, FEET, 2, 'gold_block');
    const seen = (words) => lookAround(bot, words).map(t => t.what);
    assert.deepEqual(seen(['hostiles']), ['zombie']);
    assert.deepEqual(seen(['players']), ['player Steve']);
    assert.deepEqual(seen(['villager', 'gold_block']), ['villager', 'gold_block']);
    assert.deepEqual(seen([]), []);
});

test('the same thing at about the same place stays one sighting, with a later time', () => {
    const sightings = [];
    const gold = (x) => ({ what: 'gold_block', at: { x, y: 64, z: 0 } });
    assert.equal(addSightings(sightings, [gold(0), gold(2)], 100).length, 1);
    assert.deepEqual(addSightings(sightings, [gold(2)], 200), []);
    assert.deepEqual(sightings, [{ what: 'gold_block', count: 2, at: { x: 0, y: 64, z: 0 }, when: 200 }]);
    assert.equal(addSightings(sightings, [gold(20)], 300).length, 1);
    assert.equal(sightings.length, 2);
    assert.equal(sightingLine(sightings[0]), '2 gold_block at (0, 64, 0)');
});

test('a mob that walked on is the same sighting, where it is now', () => {
    const sightings = [];
    const zombie = (x) => ({ what: 'zombie', id: 7, at: { x, y: 64, z: 0 } });
    addSightings(sightings, [zombie(0)], 100);
    assert.deepEqual(addSightings(sightings, [zombie(30)], 200), []);
    assert.equal(sightings.length, 1);
    assert.equal(sightings[0].at.x, 30);
});

test('a player who logs in again is the same sighting, by name', () => {
    const bot = flatBot();
    const sightings = [];
    const steve = (id, x) => {
        bot.entities = { [id]: entity(id, 'player', 'player', x, { username: 'Steve' }) };
        return addSightings(sightings, lookAround(bot, ['players']), id);
    };
    steve(3, 1);
    assert.deepEqual(steve(9, 7), []);
    assert.equal(sightings.length, 1);
    assert.equal(sightings[0].at.x, 7);
});
