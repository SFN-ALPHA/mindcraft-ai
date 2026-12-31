// Vectors from an Ollama-compatible embedding endpoint (POST /api/embed), for ranking memories by meaning.
// The caller gives the address, model and key, and does any logging.

export class EmbeddingError extends Error {}

const BODY_LIMIT = 200;

/**
 * @param url the server's base address
 * @param key sent as a bearer token, or null for none
 * @param timeout_ms per request
 * @param cooldown_ms after a failure, how long calls fail at once instead of asking again
 * @param fetch, now for tests
 */
export function createEmbedder({ url, model, key = null, timeout_ms = 8000, batch_size = 32, cooldown_ms = 60000,
    fetch = globalThis.fetch, now = Date.now } = {}) {
    if (typeof url !== 'string' || !url) throw new Error('createEmbedder needs the url of the embedding server.');
    if (typeof model !== 'string' || !model) throw new Error('createEmbedder needs the name of the embedding model.');
    if (!Number.isInteger(batch_size) || batch_size < 1)
        throw new Error(`batch_size must be a whole number, at least 1, not ${batch_size}.`);
    const endpoint = `${url.replace(/\/+$/, '')}/api/embed`;
    const headers = { 'Content-Type': 'application/json' };
    if (typeof key === 'string' && key) headers.Authorization = `Bearer ${key}`;
    let retry_at = 0;

    const available = () => now() >= retry_at;

    // a server or a fetch error may echo the request, so the key is cut out of everything quoted
    const clean = text => headers.Authorization ? String(text).replaceAll(key, '***') : String(text);

    const failure = (message, cause) => new EmbeddingError(message, cause === undefined ? undefined : { cause });

    async function request(input) {
        let response, body;
        try {
            response = await fetch(endpoint, {
                method: 'POST',
                headers,
                body: JSON.stringify({ model, input }),
                signal: AbortSignal.timeout(timeout_ms)
            });
            body = await response.text();
        } catch (err) {
            const timed_out = err?.name === 'TimeoutError' || err?.name === 'AbortError';
            const reason = timed_out ? `timed out after ${timeout_ms} ms` : `failed: ${clean(err?.message ?? err)}`;
            // the underlying error is only kept if it does not carry the key
            const said = `${err?.message} ${err?.cause?.message}`;
            throw failure(`Embedding request ${reason}.`, clean(said) === said ? err : undefined);
        }
        if (response.status !== 200)
            throw failure(`Embedding server answered ${response.status}: ${clean(body).slice(0, BODY_LIMIT)}`);
        let data;
        try {
            data = JSON.parse(body);
        } catch {
            // the parse error quotes the body, so it is not kept as the cause
            throw failure('Embedding server answered with something that is not JSON.');
        }
        const vectors = data?.embeddings;
        if (!Array.isArray(vectors) || vectors.length !== input.length)
            throw failure(`Embedding server returned ${Array.isArray(vectors) ? vectors.length : 'no'} vectors ` +
                `for ${input.length} texts.`);
        return vectors.map(toVector);
    }

    function toVector(numbers) {
        if (!Array.isArray(numbers) || numbers.length === 0)
            throw failure('Embedding server returned an empty vector.');
        // checked after the conversion too: a large double is infinite as a float
        const vector = numbers.every(n => typeof n === 'number') ? Float32Array.from(numbers) : null;
        if (!vector?.every(Number.isFinite))
            throw failure('Embedding server returned a value that is not a finite number.');
        return vector;
    }

    async function embed(texts) {
        if (!Array.isArray(texts) || !texts.every(text => typeof text === 'string'))
            throw new Error('embed needs an array of strings.');
        if (texts.length === 0) return [];
        if (!available()) throw failure('Embedding server failed recently, not asking again yet.');
        const vectors = [];
        try {
            for (let i = 0; i < texts.length; i += batch_size) {
                vectors.push(...await request(texts.slice(i, i + batch_size)));
                if (vectors.some(vector => vector.length !== vectors[0].length))
                    throw failure('Embedding server returned vectors of different lengths.');
            }
        } catch (err) {
            retry_at = now() + cooldown_ms;
            throw err;
        }
        retry_at = 0;
        return vectors;
    }

    return { model, available, embed, embedOne: async text => (await embed([text]))[0] };
}
