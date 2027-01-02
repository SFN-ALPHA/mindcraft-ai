// The process that loop_watch.test.js watches: it starts the watchdog and holds its own event loop in the way
// the first argument names.

import { execFileSync } from 'node:child_process';
import { writeSync } from 'node:fs';
import inspector from 'node:inspector';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { startLoopWatch } from '../../../src/fork/loop_watch.js';

// the default length leaves time for a capture on a busy machine
function spinForTheTest(ms = 3800) { const end = Date.now() + ms; while (Date.now() < end); }
// longer than a capture waits; waiting for a child is a native call that nothing can interrupt
function sleepNativelyForTheTest() { execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 4500)']); }

const mode = process.argv[2];
const options = mode === 'broken' ? { worker_url: new URL('./no_such_worker.js', import.meta.url) } : {};
// a busy machine can leave a process unrun for most of a second, which a shorter threshold would take for a hold
const watch = startLoopWatch({ held_ms: 1000 }, options);
const alive = setInterval(() => {}, 1000);

async function run() {
    if (mode !== 'healthy') {
        await watch.ready;
        const hold = mode === 'native' ? sleepNativelyForTheTest : spinForTheTest;
        for (let i = 0; i < (mode === 'twice' ? 2 : 1); i++) {
            await sleep(300);
            hold(i ? 1500 : undefined); // a second hold is not captured, so it need not be long
            writeSync(2, 'hold over\n');
        }
    }
    await sleep(500);
    writeSync(2, `port: ${inspector.url() ?? 'none'}\n`);
    clearInterval(alive);
}

run().catch(error => {
    console.error(error);
    process.exit(1);
});
