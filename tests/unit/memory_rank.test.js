// The ranking of recalled memories (memory/rank.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reciprocalRankFusion, cosineSimilarity, recencyFactor, RRF_K, RECENCY_HALF_LIFE_MS, RECENCY_FLOOR }
    from '../../src/jarvis/memory/rank.js';

const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

test('fusion scores each list an id is in by its rank there', () => {
    const fused = reciprocalRankFusion([[1, 2], [2], []]);
    assert.deepEqual(fused.get(1).ranks, [1, null, null]);
    assert.deepEqual(fused.get(2).ranks, [2, 1, null]);
    close(fused.get(1).score, 1 / (RRF_K + 1));
    close(fused.get(2).score, 1 / (RRF_K + 2) + 1 / (RRF_K + 1));
    assert.equal(fused.size, 2);
});

test('being tenth in two lists beats being first in one', () => {
    assert.equal(RRF_K, 10);
    const filler = Array.from({ length: 8 }, (_, i) => 100 + i);
    const fused = reciprocalRankFusion([[1, ...filler, 2], [...filler, 2]]);
    assert.ok(fused.get(2).score > fused.get(1).score);
});

test('an id twice in one list counts once, and nothing fuses to nothing', () => {
    assert.deepEqual(reciprocalRankFusion([[5, 5]]).get(5), { score: 1 / (RRF_K + 1), ranks: [1] });
    assert.equal(reciprocalRankFusion([[], []]).size, 0);
});

test('cosine similarity', () => {
    close(cosineSimilarity([1, 2, 3], [2, 4, 6]), 1);
    close(cosineSimilarity([1, 0], [0, 1]), 0);
    close(cosineSimilarity([1, 0], [-3, 0]), -1);
    close(cosineSimilarity(new Float32Array([3e38, 0]), new Float32Array([3e38, 0])), 1);
    assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
    assert.equal(cosineSimilarity([0, 0], [0, 0]), 0);
    assert.throws(() => cosineSimilarity([1], [1, 2]), /Cannot compare/);
});

test('recency halves its way down to the floor', () => {
    assert.equal(RECENCY_HALF_LIFE_MS, 90 * 86400000);
    assert.equal(RECENCY_FLOOR, 0.8);
    assert.equal(recencyFactor(0), 1);
    close(recencyFactor(RECENCY_HALF_LIFE_MS), 0.9);
    close(recencyFactor(2 * RECENCY_HALF_LIFE_MS), 0.85);
    close(recencyFactor(1000 * RECENCY_HALF_LIFE_MS), 0.8);
    assert.equal(recencyFactor(-5000), 1);
});
