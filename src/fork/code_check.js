// A program the bot writes has to read its result back and log CHECK PASSED or CHECK FAILED. The prompt asks for
// it, but a local model does not always follow its prompt, so the coder holds it to that with these.

// each program's output is already capped at 2000 characters; this leaves room for a few programs and their code
export const MAX_SUMMARY_CHARS = 6000;
export const UNCHECKED = 'The program did not check its result.';

/** The first CHECK FAILED and CHECK PASSED lines of what a program logged, or null for either. */
export function findCheck(output) {
    const lines = output.split('\n');
    const find = (mark) => lines.find(line => line.includes(mark))?.trim() ?? null;
    return { failed: find('CHECK FAILED:'), passed: find('CHECK PASSED:') };
}

export function fixMessage(line, output) {
    return `Code Output:\n${output}\nYOUR PROGRAM'S CHECK FAILED: ${line}\n`
        + 'The task is not done. Write a program that puts right what differs, not the whole task again. '
        + 'End it by reading the result back and logging \'CHECK PASSED:\' or \'CHECK FAILED:\'.';
}

export function verifyMessage(output) {
    return `Code Output:\n${output}\nThe program did not check its result. Write a SHORT program that only reads `
        + 'the result back from the world or the inventory, without doing the task again, and logs one line '
        + 'starting \'CHECK PASSED:\' or \'CHECK FAILED:\' that says what was asked, what you found and what differs.';
}

/** What is known after the programs of one request for code. */
export function newCheck() {
    return { reports: [], failed: null, unchecked: false, asked: false };
}

/**
 * Takes in a program that ran to its end.
 * @param {string} report - the program and its output, as the conversation will see them.
 * @param {string} raw - everything it logged. The shortened output may have lost the CHECK line.
 * @param {string} output - the shortened output, to quote back to the model.
 * @returns the new state, and the message that asks for another program, or null when there is nothing to ask.
 */
export function afterRun(check, report, raw, output) {
    const next = { ...check, reports: [...check.reports, report], unchecked: false };
    const { failed, passed } = findCheck(raw);
    if (failed)
        return { check: { ...next, failed }, message: fixMessage(failed, output) };
    if (passed)
        return { check: { ...next, failed: null }, message: null };
    // an earlier failure stands until a check says otherwise
    next.unchecked = true;
    if (check.asked)
        return { check: next, message: null };
    return { check: { ...next, asked: true }, message: verifyMessage(output) };
}

/** Takes in a program that threw. A failure it had found before that still counts. */
export function afterError(check, report, raw) {
    const { failed } = findCheck(raw);
    return { ...check, reports: [...check.reports, report], failed: failed ?? check.failed };
}

/** Keeps the start and the end of a long summary. */
function shorten(text) {
    if (text.length <= MAX_SUMMARY_CHARS) return text;
    const gap = '\n(...skipping the middle...)\n';
    const head = Math.floor(MAX_SUMMARY_CHARS / 4);
    return text.slice(0, head) + gap + text.slice(text.length - (MAX_SUMMARY_CHARS - head - gap.length));
}

/**
 * What the conversing model is told. The verdict comes last, so that it does not report a success that was not one.
 * @param {string} gaveUp - why no further program was run, if the coder gave up.
 */
export function finalSummary(check, gaveUp = '') {
    if (check.reports.length === 0) return gaveUp;
    const verdict = [];
    if (check.failed)
        verdict.push(`The check failed, so the task is not done: ${check.failed}`);
    if (check.unchecked)
        verdict.push(UNCHECKED);
    if (gaveUp && verdict.length === 0)
        verdict.push(gaveUp);
    return shorten([...check.reports, ...verdict].join('\n'));
}
