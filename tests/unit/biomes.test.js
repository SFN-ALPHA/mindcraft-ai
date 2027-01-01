import { test } from 'node:test';
import assert from 'node:assert/strict';
import nbt from 'prismarine-nbt';
import prismarineRegistry from 'prismarine-registry';
import { biomeNameAt } from '../../src/fork/biomes.js';

// a bot as far as the lookup sees one, standing in the biome with this number, with mineflayer's own registry
const botIn = (id, sent) => {
    const registry = prismarineRegistry('26.1');
    if (sent) {
        const entries = sent.map(key => ({ key, value: nbt.comp({ temperature: nbt.float(0.5) }) }));
        registry.loadDimensionCodec({ id: 'minecraft:worldgen/biome', entries });
    }
    return { registry, world: { getBiome: () => id } };
};

const staticId = (name) => prismarineRegistry('26.1').biomesByName[name].id;

test('the number is looked up in the list the server sent, not in the static table', () => {
    const reordered = Array.from({ length: staticId('plains') + 1 }, () => 'minecraft:savanna');
    reordered[staticId('plains')] = 'minecraft:snowy_slopes';
    assert.equal(biomeNameAt(botIn(staticId('plains'), reordered)), 'snowy_slopes');
});

test('a biome the static table lacks is named by its identifier without minecraft:', () => {
    const sent = ['minecraft:badlands', 'minecraft:dappled_forest', 'somepack:glass_desert'];
    assert.equal(biomeNameAt(botIn(1, sent)), 'dappled_forest');
    assert.equal(biomeNameAt(botIn(2, sent)), 'somepack:glass_desert');
});

test('the static table is used when the server sends no list', () => {
    assert.equal(biomeNameAt(botIn(staticId('warm_ocean'))), 'warm_ocean');
});

test('a number in neither is unknown rather than an error', () => {
    assert.equal(biomeNameAt(botIn(999)), 'unknown');
});
