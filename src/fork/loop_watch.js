// Names what held the event loop. A held loop cannot log, answer a keep-alive or say what it is doing, so a
// worker thread (loop_watch_worker.js) listens for a heartbeat from this one and, when it stops, reads this
// thread's stack through an inspector session. No port is opened, and no session exists while the loop is healthy.
//
// Only JavaScript can be stopped to be read: a thread inside a native call (a synchronous file or database call)
// is said to be there, without a stack, unless it comes out while the capture is still waiting.

import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

export const DEFAULTS = Object.freeze({ enabled: true, held_ms: 3000 });

const LEAST_HELD_MS = 300; // less than this is ordinary work
const BEAT_MS = 250;

/** The profile's loop_watch block, with its defaults, and a sentence for each value that could not be used. */
export function loopWatchConfig(block) {
    const config = { ...DEFAULTS };
    const problems = [];
    if (block === undefined || block === null) return { config, problems };
    if (typeof block !== 'object' || Array.isArray(block))
        return { config, problems: ['loop_watch must be an object, so the defaults are used.'] };
    if (typeof block.enabled === 'boolean') config.enabled = block.enabled;
    else if (block.enabled !== undefined) problems.push('loop_watch.enabled must be true or false, so it is on.');
    if (block.held_ms !== undefined) {
        if (Number.isFinite(block.held_ms) && block.held_ms >= LEAST_HELD_MS) config.held_ms = block.held_ms;
        else problems.push(`loop_watch.held_ms must be a number of at least ${LEAST_HELD_MS}, so it is ${DEFAULTS.held_ms}.`);
    }
    return { config, problems };
}

/**
 * Starts watching this thread. It never throws, and neither the timer nor the worker keeps the process alive.
 * @param {object} [block] - the profile's loop_watch block.
 * @param {object} [options]
 * @param {URL} [options.worker_url] - for tests.
 * @returns {{ready: Promise<boolean>, stop: () => void}|null} null if it is off or could not start. ready says
 * whether the worker came up.
 */
export function startLoopWatch(block, { worker_url = new URL('./loop_watch_worker.js', import.meta.url) } = {}) {
    const { config, problems } = loopWatchConfig(block);
    for (const problem of problems) console.warn(`Loop watch: ${problem}`);
    if (!config.enabled) return null;

    let warned = false;
    let stopped = false;
    const failed = why => {
        if (warned || stopped) return;
        warned = true;
        console.warn(`Loop watch: its thread ${why}, so a held event loop will not be explained.`);
    };

    try {
        const beat_ms = Math.min(BEAT_MS, config.held_ms / 4);
        // the heartbeat is a counter in shared memory, so the worker can read it at the moment it stops this thread
        const beats = new Int32Array(new SharedArrayBuffer(4));
        const worker = new Worker(worker_url, {
            workerData: {
                beats,
                held_ms: config.held_ms,
                beat_ms,
                root: fileURLToPath(new URL('../../', import.meta.url)),
                own_url: import.meta.url,
            },
        });
        const ready = new Promise(resolve => {
            worker.once('message', () => { resolve(true); worker.unref(); });
            worker.once('exit', () => resolve(false));
        });
        worker.on('error', error => failed(`failed (${error.message})`));
        worker.on('exit', code => failed(`stopped with code ${code}`));
        worker.unref(); // after the listeners: listening for messages refs it again

        // how long the loop was away is this thread's own to tell, whether or not the worker is alive
        let last = performance.now();
        const look = () => {
            const now = performance.now();
            const held = now - last;
            last = now;
            if (held >= config.held_ms) console.warn(`Loop held: it was held for ${(held / 1000).toFixed(1)} s.`);
        };
        const timer = setInterval(() => {
            Atomics.add(beats, 0, 1); // before anything is said, so a pause in there is seen to be late
            look();
        }, beat_ms);
        timer.unref();
        process.on('exit', look); // what runs straight after a hold may end the process before the timer does

        return {
            ready,
            stop: () => {
                stopped = true;
                clearInterval(timer);
                process.off('exit', look);
                worker.terminate();
            },
        };
    } catch (error) {
        failed(`could not be started (${error.message})`);
        return null;
    }
}
