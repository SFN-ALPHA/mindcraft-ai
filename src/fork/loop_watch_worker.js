// The thread of loop_watch.js: it notices that the main thread's heartbeat has stopped, reads that thread's
// stack and writes it to stderr.

import { writeSync } from 'node:fs';
import inspector from 'node:inspector';
import { performance } from 'node:perf_hooks';
import { relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';

const { beats, held_ms, beat_ms, root, own_url } = workerData;

const CAPTURE_LIMIT_MS = 2000;
const BETWEEN_HOLDS_MS = 60000; // a bot that stutters must not spend its time paused
const FRAMES = 25;
const FRAMES_A_LINE = 5;
// how long a hold has lasted at each capture of it, three at most
const MARKS = [held_ms, ...[10000, 30000].filter(mark => mark > held_ms)];

// straight to the descriptor: process.stderr of a worker is carried by the main thread, which is held
function say(line) {
    for (let tries = 0; tries < 50; tries++) {
        try {
            writeSync(2, `${line}\n`);
            return;
        } catch (error) {
            if (error.code !== 'EAGAIN') return;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
    }
}

function place({ url, location }) {
    if (!url) return 'generated code';
    const line = location.lineNumber + 1;
    if (!url.startsWith('file:')) return `${url}:${line}`;
    let path = fileURLToPath(url);
    const inside = relative(root, path);
    if (!inside.startsWith(`..${sep}`)) path = inside;
    const dependency = path.split(sep).includes('node_modules') ? 'dependency ' : '';
    return `${dependency}${path}:${line}`;
}

/**
 * The main thread's call frames, null if it could not be stopped in time, or none if its heartbeat had moved on by
 * the time it was: what held the loop has gone then, and what runs now would be blamed for it. Whatever happens the session is
 * disconnected, which resumes a paused thread: a bot left paused is worse than an unexplained hold.
 */
function capture(beat) {
    return new Promise(resolve => {
        let session = null;
        let timer = null;
        let done = false;
        const scripts = new Map(); // a frame need not carry its script's URL
        const finish = frames => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            try { session?.disconnect(); } catch { /* never connected */ }
            resolve(frames);
        };
        // posting to a session that was given up on throws, and an answer can still come in after that
        const post = (method, then) => {
            if (done) return;
            session.post(method, error => error ? finish(null) : then());
        };
        try {
            session = new inspector.Session();
            session.connectToMainThread();
            timer = setTimeout(() => finish(null), CAPTURE_LIMIT_MS);
            session.on('Debugger.scriptParsed', ({ params }) => scripts.set(params.scriptId, params.url));
            session.once('Debugger.paused', ({ params }) => {
                let frames = params.callFrames.slice(0, FRAMES).map(frame =>
                    ({ ...frame, url: frame.url || scripts.get(frame.location.scriptId) || '' }));
                if (Atomics.load(beats, 0) !== beat || frames.some(frame => frame.url === own_url)) frames = [];
                post('Debugger.resume', () => post('Debugger.disable', () => finish(frames)));
            });
            post('Debugger.enable', () => post('Debugger.pause', () => {}));
        } catch (error) {
            say(`Loop held: the stack could not be read (${error.message}).`);
            finish(null);
        }
    });
}

function report(held, frames) {
    const head = `Loop held: ${(held / 1000).toFixed(1)} s`;
    if (!frames) {
        say(`${head} and going. No stack could be read: it is likely inside a native call, such as a synchronous file or database call, or the machine is very busy.`);
        return;
    }
    if (!frames.length) {
        say(`${head}, and it came back before its stack could be read.`);
        return;
    }
    const names = frames.map(frame => `${frame.functionName || '(anonymous)'} (${place(frame)})`);
    for (let i = 0; i < names.length; i += FRAMES_A_LINE) {
        const part = names.slice(i, i + FRAMES_A_LINE).join(' < ');
        say(i === 0 ? `${head} and going. On the stack: ${part}` : `Loop held:     < ${part}`);
    }
}

let seen = Atomics.load(beats, 0);
let last_beat = performance.now();
let last_check = last_beat;
let last_capture = -Infinity;
let taken = 0; // marks of this hold already dealt with
let busy = false;

setInterval(async () => {
    const now = performance.now();
    // if this thread was not run either (the whole machine stalled), the main thread is given a turn to beat first
    const late = now - last_check > held_ms / 2;
    last_check = now;
    const beat = Atomics.load(beats, 0);
    if (beat !== seen) {
        seen = beat;
        last_beat = now;
        taken = 0;
    }
    if (late || busy) return;
    const held = now - last_beat;
    const due = MARKS.filter(mark => held >= mark).length;
    if (due <= taken || (taken === 0 && now - last_capture < BETWEEN_HOLDS_MS)) return;
    taken = due;
    last_capture = now;
    busy = true;
    try {
        report(held, await capture(beat));
    } catch (error) {
        say(`Loop held: the stack could not be read (${error.message}).`);
    } finally {
        busy = false;
    }
}, beat_ms);

parentPort.postMessage('ready');
