// A build being learnt with the owner: the one study a bot holds between turns, and what it says about it. The
// analysis is kept in memory only. No game in here: the world is read through the readBlock of the analysis, and the
// template is written by the caller.

import { applyAnswers, questionsFor } from './doubts.js';
import { a, plain, SIDES } from './analyse.js';
import { keptFacts, readBack, selectedReader } from './readback.js';
import { captureTemplate, formatEntry, materialsFor } from './template.js';

export const STUDY_MS = 30 * 60 * 1000;
export const MAX_STUDY_ANSWER = 1500;

const NONE = 'No build is being studied. studyBuild or studyBox starts one.';
const YES = ['yes', 'keep', 'include', 'true'];
const NO = ['no', 'leave', 'exclude', 'false'];

const short = (answer) => answer === 'include' ? 'keep' : 'leave out';
const at = (p) => `${p.x}, ${p.y}, ${p.z}`;

// every question, those left unasked too: they can be answered and they take their suggestion
function allQuestions(analysis) {
    const { questions, rest } = questionsFor(analysis);
    return [...questions, ...(rest?.questions ?? [])];
}

const answeredParts = (question, answers) => question.parts.filter(p => answers[p.id] ?? answers[question.kind]);

// the questions the owner has not settled, with what is done about them then
function onSuggestion(study) {
    return allQuestions(study.analysis).flatMap(question => {
        const count = answeredParts(question, study.answers).length;
        if (count === question.parts.length) return [];
        return [`${question.id} (${count > 0 ? 'the rest: ' : ''}${short(question.default)})`];
    });
}

function builtWords(analysis, kinds) {
    const palette = [...analysis.built].map(position => analysis.cells.get(position)).filter(Boolean)
        .map(c => formatEntry(c.name, c.properties));
    const { items } = materialsFor({ palette, blocks: palette.map((entry, i) => [1, i]) });
    const names = Object.keys(items).sort((p, q) => items[q] - items[p] || p.localeCompare(q));
    if (names.length === 0) return 'Nothing in it is certainly built.';
    const more = names.length > kinds ? ` and ${names.length - kinds} more kinds` : '';
    return `Taken as the build: ${names.slice(0, kinds).map(name => `${items[name]} ${plain(name)}`).join(', ')}${more}.`;
}

function frontLine({ front, entrances }) {
    const ways = entrances.slice(0, 3).map(e => `${a(e.type === 'doorway' ? 'open doorway' : plain(e.name))} on the ${e.side} side at ${at(e)}`);
    const way = ways.length > 0 ? `Entrance: ${ways.join(', ')}.` : 'I see no door or doorway.';
    if (!front.side) return `Front: I can't tell, ask which side it is. ${way}`;
    if (front.clear) return `Front: ${front.side}. ${way}`;
    const others = front.candidates.filter(side => side !== front.side);
    return `Front: ${front.side}, I think${others.length > 0 ? `, or ${others.join(' or ')}` : ''}: ask. ${way}`;
}

function questionLines(analysis) {
    const { questions, rest } = questionsFor(analysis);
    if (questions.length === 0) return ['No doubts about what belongs to it.'];
    const lines = ['Questions:', ...questions.map((q, i) => {
        const parts = q.parts.length > 1 && q.parts.length <= 4
            ? ` (${q.parts.map(p => `${p.id} ${p.where}`).join(', ')})` : '';
        return `${i + 1}. ${q.id}${parts}: ${q.text}`;
    })];
    if (rest) lines.push(`${rest.text} (ids: ${rest.kinds.join(', ')})`);
    return lines;
}

// the answer to a new study, within the limit: the lists give way first, and the way to go on is always said
function openingText(analysis, what) {
    const first = questionsFor(analysis).questions[0];
    const next = first
        ? `Ask these in your own words, a few at a time. Give the answers to studyAnswer, like "${first.id}=${first.default === 'include' ? 'yes' : 'no'}", then studySave once the owner agrees to the read back.`
        : 'Get the read back with studyInfo, say it to the owner, and studySave once the owner agrees.';
    const text = (kinds, notes) => [what, builtWords(analysis, kinds), frontLine(analysis), ...notes, ...questionLines(analysis)].join('\n');
    const notes = [...analysis.warnings, ...(analysis.grown ? [analysis.grown.note] : [])];
    const room = MAX_STUDY_ANSWER - next.length - 1;
    let body = text(5, notes);
    if (body.length > room) body = text(3, analysis.warnings);
    if (body.length > room) body = `${body.slice(0, room - 40)}... (studyInfo lists all questions)`;
    return `${body}\n${next}`;
}

// answers as the model writes them, like "tree=no, front=south", added to those given before
function parseAnswers(text, analysis, answers, front) {
    const questions = allQuestions(analysis);
    const ids = new Map(questions.flatMap(q => [[q.id, q], ...q.parts.map(p => [p.id, null])]));
    const result = { answers: { ...answers }, front, problems: [], taken: 0 };
    const known = questions.map(q => q.parts.length > 1 ? `${q.id} (${q.parts.map(p => p.id).join(', ')})` : q.id);
    const existing = `The ids are: ${[...known, 'front'].join(', ')}.`;
    for (const piece of String(text).split(/[,;\n]/).map(s => s.trim()).filter(Boolean)) {
        const [id, value, ...extra] = piece.split(/[=:]/).map(s => s.trim().toLowerCase());
        if (!value || extra.length > 0) {
            result.problems.push(`I could not read "${piece}", write it as id=yes or id=no.`);
        } else if (id === 'front') {
            if (Object.hasOwn(SIDES, value)) {
                result.front = value;
                result.taken++;
            } else result.problems.push(`The front must be north, east, south or west, not "${value}".`);
        } else if (!ids.has(id)) {
            result.problems.push(`There is no question "${id}". ${existing}`);
        } else if (!YES.includes(value) && !NO.includes(value)) {
            result.problems.push(`The answer to "${id}" must be yes or no, not "${value}".`);
        } else {
            // an answer for a whole kind replaces what was said of its parts before
            for (const part of ids.get(id)?.parts ?? []) delete result.answers[part.id];
            result.answers[id] = YES.includes(value) ? 'include' : 'exclude';
            result.taken++;
        }
    }
    return result;
}

/** The one study of a bot. It is forgotten after STUDY_MS without use. */
export class StudyDesk {
    constructor({ now = Date.now } = {}) {
        this.now = now;
        this.study = null;
    }

    current() {
        if (this.study && this.now() - this.study.used > STUDY_MS) this.study = null;
        if (this.study) this.study.used = this.now();
        return this.study;
    }

    /**
     * Starts a study of an analysis, dropping any other, and says what was found and what is in doubt.
     * @param {Object} analysis - from analyseSeed or analyseBox. A failed one leaves the study there was.
     * @param {Object} about
     * @param {string} about.by - who asked for it.
     * @param {string} about.dimension
     * @param {{x,y,z}} [about.seed] - the block it was grown from.
     */
    open(analysis, { by, dimension, seed }) {
        if (!analysis.ok) return analysis.error;
        this.study = { analysis, by, dimension, answers: {}, front: undefined, shown: null, used: this.now() };
        const chosen = applyAnswers(analysis);
        const box = analysis.grown?.box ?? (chosen.ok ? chosen.selection.box : analysis.box);
        const size = (axis) => box.max[axis] - box.min[axis] + 1;
        const from = seed ? `Studied from the block at ${at(seed)}` : 'Studied the box';
        return openingText(analysis, `${from}: the build is ${size('x')} by ${size('z')} and ${size('y')} high (x by z), from ${at(box.min)} to ${at(box.max)}.`);
    }

    selection() {
        const { analysis, answers, front } = this.study;
        return applyAnswers(analysis, answers, { front });
    }

    // the read back, noting where in the talk it was first said as it stands now: a yes has to come after that
    readBack(selection, mark) {
        const text = readBack(selection);
        if (mark !== undefined && this.study.shown?.text !== text) this.study.shown = { text, mark };
        return text;
    }

    /** @param {number} [mark] - where the talk is now, left out when the owner will not be told. */
    answer(answers, { mark } = {}) {
        const study = this.current();
        if (!study) return NONE;
        const parsed = parseAnswers(answers, study.analysis, study.answers, study.front);
        const before = { answers: study.answers, front: study.front };
        study.answers = parsed.answers;
        study.front = parsed.front;
        const chosen = this.selection();
        if (!chosen.ok) {
            Object.assign(study, before);
            return [...parsed.problems, chosen.error].join('\n');
        }
        const open = onSuggestion(study);
        return [
            ...parsed.problems,
            this.readBack(chosen.selection, mark),
            open.length > 0 ? `Still on my suggestion: ${open.join(', ')}.` : '',
            'Say this to the owner. On a yes, use studySave; for a change, studyAnswer again.',
        ].filter(Boolean).join('\n');
    }

    info({ mark } = {}) {
        const study = this.current();
        if (!study) return 'No build is being studied.';
        const { analysis, answers } = study;
        const chosen = this.selection();
        const box = chosen.ok ? chosen.selection.box : analysis.box;
        const lines = [`Studying a build for ${study.by}, from ${at(box.min)} to ${at(box.max)}.`];
        for (const q of allQuestions(analysis)) {
            const said = answeredParts(q, answers).map(p => `${q.parts.length > 1 ? `${p.id} ` : ''}${(answers[p.id] ?? answers[q.kind]) === 'include' ? 'yes' : 'no'}`);
            const open = q.parts.length - said.length;
            const state = [
                said.length > 0 ? `answered ${said.join(', ')}` : '',
                open > 0 ? `${said.length > 0 ? 'the rest' : ''} not answered, I would ${short(q.default)}`.trim() : '',
            ].filter(Boolean).join('; ');
            lines.push(`- ${q.id}, ${q.what}: ${state}.`);
        }
        if (study.front) lines.push(`- front: answered ${study.front}.`);
        const questions = lines.join('\n');
        const back = chosen.ok ? this.readBack(chosen.selection, mark) : chosen.error;
        const room = MAX_STUDY_ANSWER - back.length - 1;
        return `${questions.length > room ? `${questions.slice(0, room - 3)}...` : questions}\n${back}`;
    }

    cancel() {
        if (!this.current()) return 'No build is being studied.';
        this.study = null;
        return 'Dropped the study. Nothing was saved.';
    }

    /**
     * Saves what was agreed as a template.
     * @param {string} name
     * @param {Object} how
     * @param {string} how.dimension - the one the bot is in.
     * @param {(item: string) => boolean} how.itemExists
     * @param {(mark: number) => boolean} [how.agreed] - whether the owner has spoken since the mark.
     * @param {(template: Object) => Object} how.write - stores it and returns it as stored. It may throw.
     * @returns {string | {saved: Object, suggested: string[], changed: number}} a refusal, or what was saved.
     */
    save(name, { dimension, itemExists, agreed = () => true, write }) {
        const study = this.current();
        if (!study) return NONE;
        if (study.dimension !== dimension)
            return `I studied that build in ${study.dimension} and I am in ${dimension}. Go there and save it then.`;
        const chosen = this.selection();
        if (!chosen.ok) return chosen.error;
        const { selection } = chosen;
        if (!study.shown || study.shown.text !== readBack(selection))
            return 'Not saved: the owner has not heard what I would save. Get the read back with studyInfo, say it, and save on a yes.';
        if (!agreed(study.shown.mark))
            return 'Not saved: the owner has said nothing since the read back. Say it to the owner, wait for a yes, then use studySave again.';

        const template = captureTemplate(selectedReader(selection), selection.box.min, selection.box.max, { name, dimension, itemExists });
        if (template.error) return `${template.error} The study is kept.`;
        template.learned = keptFacts(selection);
        const { readBlock, cells } = study.analysis;
        const changed = [...selection.include].map(position => cells.get(position)).filter(Boolean)
            .filter(c => readBlock(c.x, c.y, c.z)?.name !== c.name).length;
        const saved = write(template);
        const suggested = onSuggestion(study);
        this.study = null;
        return { saved, suggested, changed };
    }
}
