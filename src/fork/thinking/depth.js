// How deep a model call thinks, from plain signals. Code only picks a sensible start: the model can ask for more with
// !think, and the owner in words. See docs/design/thinking.md.

export const LEVELS = ['quick', 'normal', 'deep', 'deepest'];

// the owner asks for depth outright
export const DEEPEST_WORDS = ['think hard', 'think carefully', 'take your time', 'think deeply', 'really think about',
    'really think this through'];

// the owner asks for speed. Not "just", which is in every other sentence
export const SPEED_WORDS = ['quick', 'quickly', "don't overthink", 'short answer'];

// what planning and judging requests tend to say. A hint, not the decision: the model can still ask with !think. A word
// that turns up in small talk ("I think", "you decide", "it did not work out") is only here as part of a request
export const DEEP_WORDS = ['plan', 'design', 'layout', 'lay out', 'organise', 'organize', 'strategy',
    'think about', 'think through', 'think it over', 'think of a way', 'figure out',
    'work out how', 'work out what', 'work out where', 'work out which', 'work out a', 'work out the',
    'how should', 'how would', "what's the best", 'best way', 'compare', 'evaluate', 'review', 'assess',
    'what went wrong', 'why did it fail', 'why did that fail', 'recommend',
    'suggest a', 'suggest how', 'suggest where', 'suggest something', 'do you suggest',
    'decide which', 'decide how', 'decide where', 'decide what', 'help me decide',
    'optimise', 'optimize', 'estimate'];

// commands whose result is a plan or an analysis to be judged. Names only: a command that is not there never matches
export const THINK_AFTER = ['!materialsPlan', '!planStore', '!planFetch', '!planTidy', '!planMove', '!storageOverview',
    '!suggestLabels', '!auditStorage', '!surveyRoom'];

// whole words, in any case, and a phrase's words may have any space between them
const matcher = (words) => new RegExp(`(?<![\\w'])(?:${words.map(word => word.replaceAll(' ', '\\s+')).join('|')})(?![\\w'])`, 'i');
const ASKS_DEEPEST = matcher(DEEPEST_WORDS);
const ASKS_SPEED = matcher(SPEED_WORDS);
const ASKS_DEEP = matcher(DEEP_WORDS);

const spoken = (words) => String(words ?? '').replaceAll('’', "'");

/** True if the words ask for a quick answer, and not outright for a long think as well. */
export function asksSpeed(words) {
    return ASKS_SPEED.test(spoken(words)) && !ASKS_DEEPEST.test(spoken(words));
}

// how a command's result says that it did not work
const FAILED = /^(?:refused\b|could not\b|couldn't\b|cannot\b|can't\b|failed\b|error\b|invalid\b|unable\b|!?\w+ is not a command)|THREW ERROR|CHECK FAILED|Code lint error/i;

/** True if a command's result is an error or a refusal. */
export function failed(result) {
    return FAILED.test(String(result ?? '').replace(/^\s*Action output:\s*/i, '').trim());
}

function rules({ purpose, who, words, after, asked, asks, failures }, purposes) {
    const usual = { level: purposes[purpose] ?? 'normal', why: `the usual for ${purpose}` };
    // a memory summary or the chat's short form is the same job whatever the turn is about
    if (purpose !== 'conversation' && purpose !== 'coding') return usual;
    if (who === 'owner') {
        const text = spoken(words);
        if (ASKS_DEEPEST.test(text)) return { level: 'deepest', why: 'asked to think hard' };
        if (ASKS_SPEED.test(text)) return { level: 'normal', why: 'asked to be quick' };
        if (ASKS_DEEP.test(text)) return { level: 'deep', why: 'a planning or judging request' };
    }
    if (THINK_AFTER.includes(after)) return { level: 'deep', why: `reads the result of ${after}` };
    if (asked) return asks > 1 ? { level: 'deepest', why: 'asked twice with !think' } : { level: 'deep', why: 'asked with !think' };
    if (failures >= 2) return { level: 'deep', why: 'two commands in a row failed' };
    return usual;
}

/**
 * The level of one model call.
 * @param {Object} call - purpose: conversation, coding, memory or summary; who the turn answers: 'owner', 'guest' or
 *     'nobody'; words: their latest; after: the command whose result this call reads; asked: !think was used for this
 *     call, and asks: how often in the turn; failures: commands in a row that failed in the turn.
 * @param {Object<string, string>} purposes - the level of each purpose, from the profile.
 * @returns {{level: string, why: string}}
 */
export function depthFor(call, purposes) {
    const chosen = rules(call, purposes);
    // the model has one slot, which a guest must not hold for minutes
    if (call.who === 'guest' && LEVELS.indexOf(chosen.level) > LEVELS.indexOf('normal'))
        return { level: 'normal', why: `a guest's turn, capped from ${chosen.level}` };
    return chosen;
}
