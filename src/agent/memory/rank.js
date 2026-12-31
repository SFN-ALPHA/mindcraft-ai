// How recalled memories are ranked. Pure functions: no database.

// the constant of reciprocal rank fusion. The usual 60 makes the first and the tenth hit nearly equal, so that age
// and source decided the order. At 10, being found by two searches still counts for more than being first in one,
// for hits near the top.
export const RRF_K = 10;
export const SOURCE_WEIGHTS = { owner: 1.3, self: 1.0, auto: 0.8 };
export const PIN_BOOST = 1.25;
export const RECENCY_HALF_LIFE_MS = 90 * 24 * 60 * 60 * 1000;
export const RECENCY_FLOOR = 0.8;

/**
 * Merges ranked lists of ids, best first. An id scores 1 / (k + rank) for each list it is in.
 * @returns a Map from id to { score, ranks }, with a rank (from 1) or null for each list
 */
export function reciprocalRankFusion(lists, k = RRF_K) {
    const fused = new Map();
    lists.forEach((list, i) => {
        list.forEach((id, position) => {
            let entry = fused.get(id);
            if (!entry) {
                entry = { score: 0, ranks: lists.map(() => null) };
                fused.set(id, entry);
            }
            if (entry.ranks[i] !== null) return;
            entry.ranks[i] = position + 1;
            entry.score += 1 / (k + position + 1);
        });
    });
    return fused;
}

/** Cosine similarity of two vectors of one length. A zero vector is similar to nothing: 0, not NaN. */
export function cosineSimilarity(a, b) {
    if (a.length !== b.length) throw new Error(`Cannot compare vectors of ${a.length} and ${b.length} numbers.`);
    let dot = 0, norm_a = 0, norm_b = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        norm_a += a[i] * a[i];
        norm_b += b[i] * b[i];
    }
    if (norm_a === 0 || norm_b === 0) return 0;
    return dot / Math.sqrt(norm_a * norm_b);
}

/** 1 for something new, halfway to the floor at the half-life, never below the floor. */
export function recencyFactor(age_ms, half_life_ms = RECENCY_HALF_LIFE_MS, floor = RECENCY_FLOOR) {
    return floor + (1 - floor) * Math.pow(0.5, Math.max(0, age_ms) / half_life_ms);
}
