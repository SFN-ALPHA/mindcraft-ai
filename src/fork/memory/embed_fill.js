// Gives memories that have no vector one, so they can be ranked by meaning.

/**
 * Embeds up to `limit` memories that have no vector from the embedder's model, oldest first.
 * An EmbeddingError, or the store's error for a changed vector length (see dropEmbeddings), is the caller's to handle.
 * @returns { asked, stored, skipped }, where skipped memories changed or went away while being embedded
 */
export async function fillMissingEmbeddings(store, embedder, { limit = 50 } = {}) {
    const result = { asked: 0, stored: 0, skipped: 0 };
    if (!embedder.available()) return result;
    const missing = store.missingEmbeddings(embedder.model, limit);
    if (missing.length === 0) return result;
    const vectors = await embedder.embed(missing.map(memory => memory.text));
    result.asked = missing.length;
    missing.forEach(({ id, text }, i) => {
        if (store.setEmbedding(id, vectors[i], embedder.model, text)) result.stored++;
        else result.skipped++;
    });
    return result;
}
