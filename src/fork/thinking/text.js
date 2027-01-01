// What of a long thought or a long answer is fit for the chat. All pure.

const COMMAND = /![A-Za-z]\w*\s*\(/;

/** Markdown taken off, on one line. */
export function plain(text) {
    return String(text)
        .replace(/```[\s\S]*?(?:```|$)/g, ' ')
        .replace(/^\s*(?:[-*+>]|#{1,6}|\d+[.)])\s+/gm, '')
        .replace(/[*`#|]|(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])/g, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/** Cut at a space to at most `limit` characters. */
export function clip(text, limit) {
    if (text.length <= limit) return text;
    const cut = text.lastIndexOf(' ', limit - 3);
    return text.substring(0, cut > 0 ? cut : limit - 3).trimEnd() + '...';
}

export function firstSentence(text, limit) {
    const line = plain(text);
    return clip(/^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line, limit);
}

/**
 * The last complete sentence of the thinking so far that can be said in passing, or null.
 * @param {string} thought
 * @param {Set<string>} [said] - sentences already said, which are passed over.
 */
export function clipThought(thought, said = new Set()) {
    const lines = String(thought).replace(/```[\s\S]*?(?:```|$)/g, '\n').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
        const sentences = plain(lines[i]).match(/[^.!?]+(?:[.!?](?!\s|$)[^.!?]*)*[.!?](?=\s|$)/g) ?? [];
        for (let j = sentences.length - 1; j >= 0; j--) {
            const sentence = sentences[j].trim();
            if (sentence.length >= 20 && sentence.length <= 110 && /^[A-Z0-9"']/.test(sentence)
                && !COMMAND.test(sentence) && !/[{}<>]/.test(sentence) && !said.has(sentence))
                return sentence;
        }
    }
    return null;
}

/**
 * Takes the line that starts with SAY: out of a reply.
 * @returns {{said: string|null, rest: string}} said: what that line holds, or null with none; rest: all the others.
 */
export function splitSay(reply) {
    const lines = String(reply).split('\n');
    const marker = /^[\s*_>-]*SAY:[\s*_]*/;
    const at = lines.findLastIndex(line => marker.test(line));
    if (at < 0) return { said: null, rest: String(reply).trim() };
    let said = lines[at].replace(marker, '').trim();
    let end = at + 1;
    // a marker on a line of its own says what follows it
    while (!said && end < lines.length) said = lines[end++].trim();
    const rest = [...lines.slice(0, at), ...lines.slice(end)].join('\n').trim();
    return { said: plain(said) || null, rest };
}
