#!/usr/bin/env node
// Measures how long one model turn takes against an OpenAI-compatible server (llama-server behind a
// proxy), so the bot's prompt layout and reasoning settings can be tuned from numbers.
import http from 'node:http';
import https from 'node:https';
import process from 'node:process';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
// neither file needs a package, so this still runs without an install
import { withContext } from '../src/jarvis/prompt_layout.js';
import { strictFormat } from '../src/utils/text.js';

const USAGE = `Usage: node tools/model-latency.js <scenario> --url URL [options]

Scenarios:
  turn        --runs streamed requests in a row, same system prompt (first, then warm)
  cache       changing text at the end of the system prompt (stable-first) or at the start (volatile-first)
  contended   a normal request sent while a long background request is running
  chat        a growing conversation of --runs turns, with a changing block at the start of the system prompt
              (context-first), at its end (context-in-system) or after the conversation (context-last)

Options:
  --url URL               API base, like http://HOST:8080/v1 (required)
  --model NAME            default qwen4-35b-a3b
  --runs N                samples per label, default 3 (chat: turns per layout, default 4)
  --max-tokens N          default 200
  --prompt-tokens N       approximate size of the system prompt, default 6000
  --background-tokens N   max_tokens of the background request (contended), default 800
  --body JSON             extra fields for every request body, e.g. '{"reasoning_effort":"low"}'
  --timeout SECONDS       per request, default 1800
  --status-url URL        print this JSON before and after the run
  --json                  print one JSON object instead of the table
  --help                  show this text

Times are in milliseconds. Exit code: 0 if any sample succeeded, 1 if none did, 2 for bad usage.`;

const SCENARIOS = ['turn', 'cache', 'contended', 'chat'];
const CHAT_LAYOUTS = ['context-first', 'context-in-system', 'context-last'];
const REPLY_CHARS = 200;
const FALLBACK_REPLY = 'Right away, sir.';
const CHARS_PER_TOKEN = 4;
const USER_MESSAGES = [
    'What should we do next?',
    'Can you come over here?',
    'How much wood do we have?',
    'Is it safe to sleep now?',
    'What can you see around you?',
];
const NUMERIC_FIELDS = [
    'ttfb_ms', 'first_reasoning_ms', 'first_content_ms', 'total_ms', 'reasoning_chars', 'content_chars',
    'cache_n', 'prompt_n', 'prompt_ms', 'predicted_n', 'predicted_ms', 'tokens_per_second',
];

// ---- prompts ----

export function buildPrompt(tokens) {
    const length = tokens * CHARS_PER_TOKEN;
    let text = '';
    // numbered lines, so the text is not one short loop the server could treat specially
    for (let i = 1; text.length < length; i++)
        text += `Rule ${i}: when the player asks for help, look around, check the inventory, and answer briefly.\n`;
    return text.slice(0, length);
}

export function buildSystemPrompt(tokens, variant, counter) {
    const fixed = buildPrompt(tokens);
    if (!variant) return fixed;
    // the counter leads the changing part, so two of these differ from the first few tokens on
    const changing = buildContext(counter);
    return variant === 'volatile-first' ? changing + fixed : fixed + '\n' + changing;
}

// the part of a bot's prompt that changes every turn
export function buildContext(counter) {
    return `Turn ${counter}. Stats: health ${counter % 20 + 1}/20, hunger ${counter % 17 + 1}/20, position x=${counter % 997}.\n`;
}

// The messages of one chat turn. history is the conversation so far and user the new message.
export function buildChatMessages(layout, fixed, context, history, user) {
    const turns = [...history, { role: 'user', content: user }];
    if (layout === 'context-last')
        // as the bot sends conversing_context to lmstudio: merged into the last user message
        return [{ role: 'system', content: fixed }, ...strictFormat(withContext(turns, context))];
    const system = layout === 'context-first' ? context + fixed : fixed + '\n' + context;
    return [{ role: 'system', content: system }, ...turns];
}

// ---- transport ----

// Global fetch gives up after 300 s without headers or data, which a busy GPU can exceed.
// node:http has no such limit, so only our own signal ends a request.
export function httpFetch(url, { method = 'GET', headers = {}, body, signal } = {}) {
    return new Promise((resolve, reject) => {
        const target = new URL(url);
        const lib = target.protocol === 'https:' ? https : http;
        const req = lib.request(target, { method, headers, signal, agent: false }, res => {
            resolve({
                status: res.statusCode,
                ok: res.statusCode >= 200 && res.statusCode < 300,
                body: res,
                async text() {
                    let text = '';
                    res.setEncoding('utf8');
                    for await (const chunk of res) text += chunk;
                    return text;
                },
            });
        });
        req.on('error', reject);
        req.end(body);
    });
}

// Takes byte chunks cut anywhere; calls onData with each parsed `data:` object and onDone at [DONE].
export function createSseParser(onData, onDone = () => {}) {
    const decoder = new TextDecoder();
    let buffer = '';
    const line = text => {
        if (!text.startsWith('data:')) return;
        const payload = text.slice(5).trim();
        if (payload === '[DONE]') return onDone();
        let data;
        try {
            data = JSON.parse(payload);
        } catch {
            return;
        }
        onData(data);
    };
    return {
        push(chunk) {
            buffer += decoder.decode(chunk, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop();
            lines.forEach(line);
        },
        end() {
            line(buffer + decoder.decode());
            buffer = '';
        },
    };
}

// ---- measuring ----

const round = value => value === null ? null : Math.round(value * 10) / 10;
const errorText = error => error.cause?.code || error.code || error.message;

export async function measureSample({ fetch = httpFetch, now = () => performance.now(), url, body, label, timeoutMs, onContent }) {
    const sample = { label, ok: false, error: null, http_status: null };
    for (const field of NUMERIC_FIELDS) sample[field] = null;
    sample.reasoning_chars = 0;
    sample.content_chars = 0;

    const signal = AbortSignal.timeout(timeoutMs);
    const start = now();
    const elapsed = () => round(now() - start);
    let timings = {};
    let usage = {};
    let finished = false;
    let streamError = null;

    const parser = createSseParser(data => {
        if (data.error) streamError = data.error.message || JSON.stringify(data.error);
        if (data.timings) timings = data.timings;
        if (data.usage) usage = data.usage;
        const choice = data.choices?.[0];
        if (choice?.finish_reason) finished = true;
        const reasoning = choice?.delta?.reasoning_content;
        const content = choice?.delta?.content;
        if (reasoning) {
            sample.first_reasoning_ms ??= elapsed();
            sample.reasoning_chars += reasoning.length;
        }
        if (content) {
            sample.first_content_ms ??= elapsed();
            sample.content_chars += content.length;
            onContent?.(content);
        }
    }, () => finished = true);

    try {
        const response = await fetch(`${url.replace(/\/+$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
        });
        sample.http_status = response.status;
        sample.ttfb_ms = elapsed();
        if (!response.ok) {
            const text = (await response.text()).replace(/\s+/g, ' ').trim();
            sample.error = `HTTP ${response.status} ${text.slice(0, 120)}`.trim();
        } else {
            for await (const chunk of response.body) parser.push(chunk);
            parser.end();
            if (streamError) sample.error = streamError;
            else if (!finished) sample.error = 'stream ended early';
            else sample.ok = true;
        }
    } catch (error) {
        sample.error = signal.aborted ? `timeout after ${timeoutMs / 1000} s` : errorText(error);
    }
    sample.total_ms = elapsed();

    for (const field of ['cache_n', 'prompt_n', 'prompt_ms', 'predicted_n', 'predicted_ms'])
        sample[field] = timings[field] ?? null;
    sample.predicted_n ??= usage.completion_tokens ?? null;
    sample.prompt_tokens = usage.prompt_tokens ?? null;
    if (sample.predicted_n !== null && sample.predicted_ms > 0)
        sample.tokens_per_second = round(sample.predicted_n / sample.predicted_ms * 1000);
    return sample;
}

// ---- scenarios ----

export async function runScenario(scenario, options, { fetch, now, delayMs = 500, nonce = Date.now() % 1000000 } = {}) {
    const samples = [];
    const send = (label, messages, maxTokens = options.maxTokens, onContent) => measureSample({
        fetch, now, label, onContent,
        url: options.url,
        timeoutMs: options.timeout * 1000,
        body: {
            model: options.model,
            max_tokens: maxTokens,
            ...options.body,
            messages,
            stream: true,
        },
    });
    const request = (label, system, user, maxTokens) =>
        send(label, [{ role: 'system', content: system }, { role: 'user', content: user }], maxTokens);
    const userMessage = i => USER_MESSAGES[i % USER_MESSAGES.length];
    // starts from the clock so a previous invocation's prompts are not sitting in the server's cache
    let counter = nonce;

    if (scenario === 'chat') {
        const fixed = buildPrompt(options.promptTokens);
        for (const [index, layout] of CHAT_LAYOUTS.entries()) {
            const history = [];
            // seeds far apart, so no layout finds the previous one's changing block in the cache
            counter = nonce + index * 10007;
            for (let i = 0; i < options.runs; i++) {
                const user = userMessage(i);
                let reply = '';
                const sample = await send(layout, buildChatMessages(layout, fixed, buildContext(++counter), history, user),
                    options.maxTokens, content => reply += content);
                samples.push({ ...sample, turn: i + 1 });
                history.push({ role: 'user', content: user },
                    { role: 'assistant', content: reply.slice(0, REPLY_CHARS).trim() || FALLBACK_REPLY });
            }
        }
        return samples;
    }

    for (let i = 0; i < options.runs; i++) {
        if (scenario === 'turn') {
            samples.push(await request(i === 0 ? 'first' : 'warm', buildPrompt(options.promptTokens), userMessage(i)));
        } else if (scenario === 'cache') {
            for (const variant of ['stable-first', 'volatile-first']) {
                const system = () => buildSystemPrompt(options.promptTokens, variant, ++counter);
                // With one slot, the other variant's prompt would otherwise be what is cached, and
                // neither layout could reuse anything. This unrecorded turn puts the same layout there.
                await request('prime', system(), USER_MESSAGES[0]);
                samples.push(await request(variant, system(), USER_MESSAGES[0]));
            }
        } else {
            let running = true;
            const background = request('background', 'You are a storyteller.',
                'Tell a very long and detailed story about a journey across the world.', options.backgroundTokens)
                .finally(() => running = false);
            await new Promise(resolve => setTimeout(resolve, delayMs));
            const overlapped = running;
            const measured = request('contended', buildPrompt(options.promptTokens), userMessage(i));
            const [first, second] = await Promise.all([background, measured]);
            second.overlapped = overlapped;
            samples.push(first, second);
        }
    }
    return samples;
}

// ---- reporting ----

export function median(values) {
    const sorted = values.filter(v => v !== null && v !== undefined).sort((a, b) => a - b);
    if (sorted.length === 0) return null;
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function summarize(scenario, samples) {
    const labels = {};
    for (const label of new Set(samples.map(s => s.label))) {
        // a chat layout's first turn has nothing cached to resume from, so it says nothing about the layout
        const all = samples.filter(s => s.label === label && !(scenario === 'chat' && s.turn === 1));
        const good = all.filter(s => s.ok);
        labels[label] = { count: all.length, ok: good.length };
        for (const field of NUMERIC_FIELDS) labels[label][field] = round(median(good.map(s => s[field])));
    }
    const summary = { labels };
    if (scenario === 'cache') {
        const difference = field => {
            const volatile = labels['volatile-first']?.[field] ?? null;
            const stable = labels['stable-first']?.[field] ?? null;
            return volatile === null || stable === null ? null : round(volatile - stable);
        };
        summary.difference = { first_content_ms: difference('first_content_ms'), prompt_ms: difference('prompt_ms') };
    }
    if (scenario === 'chat') {
        const compare = field => Object.fromEntries(CHAT_LAYOUTS.map(layout => [layout, labels[layout]?.[field] ?? null]));
        summary.comparison = { prompt_ms: compare('prompt_ms'), first_content_ms: compare('first_content_ms') };
    }
    return summary;
}

const COLUMNS = [
    ['label', 'label', 17], ['ok', 'ok', 6], ['http', 'http_status', 4], ['ttfb', 'ttfb_ms', 8],
    ['reason', 'first_reasoning_ms', 8], ['content', 'first_content_ms', 8], ['total', 'total_ms', 8],
    ['r_chars', 'reasoning_chars', 7], ['c_chars', 'content_chars', 7], ['cache_n', 'cache_n', 7],
    ['prompt_n', 'prompt_n', 8], ['prompt_ms', 'prompt_ms', 9], ['pred_n', 'predicted_n', 6],
    ['pred_ms', 'predicted_ms', 8], ['tok/s', 'tokens_per_second', 6],
];

export function formatTable(samples, summary) {
    const row = (values, tail) => COLUMNS.map(([, , width], i) => {
        const text = String(values[i] ?? '-');
        return i === 0 ? text.padEnd(width) : text.padStart(width);
    }).join(' ') + (tail ? '  ' + tail : '');
    const cells = (source, ok) => COLUMNS.map(([, key]) => key === 'ok' ? ok : source[key]);

    const lines = [row(COLUMNS.map(([title]) => title))];
    for (const s of samples)
        lines.push(row(cells(s, s.ok ? 'ok' : 'FAIL'), s.error ?? (s.overlapped === false ? 'background had already finished' : '')));
    lines.push(`medians of successful samples${summary.comparison ? ', without each layout\'s first turn' : ''}:`);
    for (const [label, m] of Object.entries(summary.labels))
        lines.push(row(cells({ ...m, label }, `${m.ok}/${m.count}`)));
    if (summary.difference) {
        const show = value => value === null ? 'n/a' : `${value} ms`;
        lines.push(`volatile-first minus stable-first (medians): first_content_ms ${show(summary.difference.first_content_ms)}, prompt_ms ${show(summary.difference.prompt_ms)}`);
    }
    if (summary.comparison) {
        const show = values => Object.entries(values).map(([layout, value]) => `${layout} ${value === null ? 'n/a' : `${value} ms`}`).join(', ');
        lines.push(`chat medians after the first turn: prompt_ms ${show(summary.comparison.prompt_ms)}; first_content_ms ${show(summary.comparison.first_content_ms)}`);
    }
    return lines.join('\n');
}

// ---- command line ----

export function parseCli(argv) {
    const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
            url: { type: 'string' },
            model: { type: 'string', default: 'qwen4-35b-a3b' },
            runs: { type: 'string' },
            'max-tokens': { type: 'string', default: '200' },
            'prompt-tokens': { type: 'string', default: '6000' },
            'background-tokens': { type: 'string', default: '800' },
            body: { type: 'string', default: '{}' },
            timeout: { type: 'string', default: '1800' },
            'status-url': { type: 'string' },
            json: { type: 'boolean', default: false },
            help: { type: 'boolean', default: false },
        },
    });
    if (values.help) return { help: true };

    const [scenario, ...rest] = positionals;
    if (!SCENARIOS.includes(scenario) || rest.length) throw new Error(`expected one scenario: ${SCENARIOS.join(', ')}`);
    values.runs ??= scenario === 'chat' ? '4' : '3';
    if (!/^https?:\/\//.test(values.url ?? '') || !URL.canParse(values.url)) throw new Error('--url must be an http(s) URL');
    const number = (name, integer = true) => {
        const value = Number(values[name]);
        if (!(value > 0) || (integer && !Number.isInteger(value))) throw new Error(`--${name} must be a positive ${integer ? 'integer' : 'number'}`);
        return value;
    };
    let body;
    try {
        body = JSON.parse(values.body);
    } catch {
        throw new Error('--body is not valid JSON');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new Error('--body must be a JSON object');

    return {
        scenario,
        json: values.json,
        options: {
            url: values.url,
            model: values.model,
            runs: number('runs'),
            maxTokens: number('max-tokens'),
            promptTokens: number('prompt-tokens'),
            backgroundTokens: number('background-tokens'),
            body,
            timeout: number('timeout', false),
            statusUrl: values['status-url'] ?? null,
        },
    };
}

export async function fetchStatus(url, { fetch = httpFetch, timeoutMs = 5000 } = {}) {
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        const text = await response.text();
        if (!response.ok) return `unavailable (HTTP ${response.status})`;
        return JSON.stringify(JSON.parse(text));
    } catch (error) {
        return `unavailable (${errorText(error)})`;
    }
}

export async function main(argv, { out = console.log, err = console.error, ...deps } = {}) {
    let cli;
    try {
        cli = parseCli(argv);
    } catch (error) {
        err(`${error.message}\n\n${USAGE}`);
        return 2;
    }
    if (cli.help) {
        out(USAGE);
        return 0;
    }
    const { scenario, options, json } = cli;
    const status = async when => {
        if (!options.statusUrl) return;
        // stderr under --json keeps stdout a single object
        (json ? err : out)(`status ${when}: ${await fetchStatus(options.statusUrl)}`);
    };

    await status('before');
    const samples = await runScenario(scenario, options, deps);
    const summary = summarize(scenario, samples);
    out(json ? JSON.stringify({ scenario, options, samples, summary }) : formatTable(samples, summary));
    await status('after');
    return samples.some(s => s.ok) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).then(
        code => process.exitCode = code,
        error => {
            console.error(error);
            process.exitCode = 1;
        });
}
