// A request to an OpenAI-compatible server at a depth level, streamed: the thinking comes apart from the answer, so it
// can be followed while it runs, and an answer nobody will read can be cut off, which frees the model's single slot.

import { LEVELS } from './depth.js';

async function streamAnswer(openai, pack, signal, onThought) {
    let content = '';
    let finish = null;
    try {
        const stream = await openai.chat.completions.create({ ...pack, stream: true }, { signal });
        for await (const chunk of stream) {
            const choice = chunk.choices?.[0];
            if (choice?.delta?.reasoning_content) onThought(choice.delta.reasoning_content);
            content += choice?.delta?.content ?? '';
            finish = choice?.finish_reason ?? finish;
        }
    } catch (err) {
        if (signal.aborted) return { aborted: true };
        throw err;
    }
    // the library ends an aborted stream without a word
    if (signal.aborted) return { aborted: true };
    if (!finish) throw new Error('The answer stopped before it was finished.');
    return { content, finish };
}

// a server that keeps the thinking inline may be cut off inside it, which is no answer
const answerIn = (content) => content.includes('<think>') && !content.includes('</think>') ? '' : content;

/**
 * @param {Object} openai - the client.
 * @param {Object} pack - the request as the backend made it; the level's fields are laid over it.
 * @param {Object} options - levels: the fields of each; level; signal; onThought for each piece of thinking;
 *     override: fields laid over the level's.
 * @returns {Promise<{content: string, level: string, spent: boolean, aborted: boolean}>} spent: the tokens allowed
 *     ran out with no answer, twice.
 */
export async function requestAtLevel(openai, pack, { levels, level, signal, onThought, override }) {
    for (let attempt = 0; ; attempt++) {
        const answer = await streamAnswer(openai, { ...pack, ...levels[level], ...override }, signal, onThought);
        if (answer.aborted) return { content: '', level, spent: false, aborted: true };
        const cut = answer.finish === 'length';
        const content = cut ? answerIn(answer.content) : answer.content;
        if (!cut || content.trim()) return { content, level, spent: false, aborted: false };
        // the cause is our own max_tokens, so less thinking helps where less history would not
        const lower = LEVELS[LEVELS.indexOf(level) - 1];
        if (attempt > 0 || !lower) return { content: '', level, spent: true, aborted: false };
        console.log(`Thinking: all of max_tokens went on thinking at ${level}, asking again at ${lower}.`);
        level = lower;
    }
}
