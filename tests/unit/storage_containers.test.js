import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isChestLike, joins, pairs } from '../../src/fork/storage/containers.js';

const COPPER = ['', 'waxed_'].flatMap(wax => ['', 'exposed_', 'weathered_', 'oxidized_']
    .map(age => `${wax}${age}copper_chest`));

test('chests, trapped chests, barrels and every copper chest are chest-like', () => {
    assert.equal(COPPER.length, 8);
    for (const name of ['chest', 'trapped_chest', 'barrel', ...COPPER]) assert.ok(isChestLike(name), name);
    for (const name of ['copper_block', 'chest_minecart', 'ender_chest', 'chiseled_copper', 'air'])
        assert.ok(!isChestLike(name), name);
});

test('everything chest-like but a barrel can be half of a double chest', () => {
    for (const name of ['chest', 'trapped_chest', ...COPPER]) assert.ok(pairs(name), name);
    assert.ok(!pairs('barrel'));
    assert.ok(!pairs('ender_chest'));
});

test('copper chests join whatever their oxidation, and other chests only their own kind', () => {
    assert.ok(joins('chest', 'chest'));
    assert.ok(joins('copper_chest', 'exposed_copper_chest'));
    assert.ok(joins('waxed_oxidized_copper_chest', 'copper_chest'));
    assert.ok(!joins('chest', 'trapped_chest'));
    assert.ok(!joins('chest', 'copper_chest'));
    assert.ok(!joins('barrel', 'barrel'));
});
