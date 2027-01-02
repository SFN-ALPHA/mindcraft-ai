import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../deploy/viaproxy-watch.sh', import.meta.url));
const HZ = 100;

// A fake /proc with one ViaProxy process, and stubs for the commands the script calls
function world(t) {
    const root = mkdtempSync(join(tmpdir(), 'viaproxy-watch-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const stub = (name, body) => writeFileSync(join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    stub('getconf', `echo ${HZ}`);
    stub('systemctl', `if [ "$1" = show ]; then cat "${root}/mainpid"; else echo "$*" >>"${root}/calls"; fi`);
    stub('pgrep', `exit "$(cat "${root}/pgrep")"`);

    const w = {
        pid: 100,
        now: 1000,
        // tid -> { name, ticks }
        threads: new Map([[100, { name: 'java', ticks: 5 }], [101, { name: 'ForkJoinPool-1', ticks: 50 }]]),
        agent(running) { writeFileSync(join(root, 'pgrep'), running ? '0' : '1'); },
        mainPid(pid) { writeFileSync(join(root, 'mainpid'), `${pid}\n`); },
        // lets time pass, each thread in `busy` using that share of a core, and runs one check
        check({ seconds = 60, busy = {} } = {}) {
            w.now += seconds;
            for (const [tid, share] of Object.entries(busy)) w.threads.get(Number(tid)).ticks += Math.round(share * seconds * HZ);
            rmSync(join(root, 'proc'), { recursive: true, force: true });
            for (const [tid, { name, ticks }] of w.threads) {
                const folder = join(root, 'proc', String(w.pid), 'task', String(tid));
                mkdirSync(folder, { recursive: true });
                // state and ten more fields, then utime and stime
                const before = 'R 1 1 1 0 -1 0 0 0 0 0';
                writeFileSync(join(folder, 'stat'), `${tid} (${name}) ${before} ${ticks - 2} 2 0 0 20 0 30 0 1\n`);
            }
            writeFileSync(join(root, 'proc', 'uptime'), `${w.now.toFixed(2)} 0.00\n`);
            const run = spawnSync('bash', [script], {
                encoding: 'utf8',
                env: { PATH: `${bin}:${process.env.PATH}`, VIAPROXY_WATCH_PROC_ROOT: root, VIAPROXY_WATCH_RUN_ROOT: root },
            });
            assert.equal(run.status, 0, run.stderr);
            assert.equal(run.stderr, '');
            return run.stdout;
        },
        calls() { return existsSync(join(root, 'calls')) ? readFileSync(join(root, 'calls'), 'utf8') : ''; },
        hasState() { return existsSync(join(root, 'run', 'viaproxy-watch', 'state')); },
    };
    w.mainPid(w.pid);
    w.agent(false);
    return w;
}

const spin = { busy: { 101: 0.97 } };
const restarted = 'restart viaproxy.service\n';

test('the first run stores a sample and does nothing', (t) => {
    const w = world(t);
    assert.equal(w.check(), '');
    assert.ok(w.hasState());
    assert.equal(w.calls(), '');
});

test('a thread busy for one or two checks is left alone', (t) => {
    const w = world(t);
    w.check();
    assert.equal(w.check(spin), '');
    assert.equal(w.check(spin), '');
    assert.equal(w.calls(), '');
});

test('three busy checks with the bot out of the game restart the bridge', (t) => {
    const w = world(t);
    w.check();
    w.check(spin);
    w.check(spin);
    const out = w.check(spin);
    assert.match(out, /thread 101 \(ForkJoinPool-1\) has used a whole core for 180 s/);
    assert.match(out, /restarting viaproxy\.service/);
    assert.equal(w.calls(), restarted);
});

test('with the bot in the game the restart waits, and says so once in ten minutes', (t) => {
    const w = world(t);
    w.agent(true);
    w.check();
    w.check(spin);
    w.check(spin);
    const out = w.check(spin);
    assert.match(out, /thread 101 .* for 180 s\n.*will be restarted once it leaves/);
    for (let i = 0; i < 9; i++) assert.equal(w.check(spin), '');
    assert.match(w.check(spin), /for 780 s\n.*once it leaves/);
    assert.equal(w.calls(), '');

    w.agent(false);
    assert.match(w.check(spin), /restarting/);
    assert.equal(w.calls(), restarted);
});

test('a thread that calms down starts counting again', (t) => {
    const w = world(t);
    w.check();
    w.check(spin);
    w.check(spin);
    w.check({ busy: { 101: 0.5 } });
    w.check(spin);
    w.check(spin);
    assert.equal(w.calls(), '');
    w.check(spin);
    assert.equal(w.calls(), restarted);
});

test('another main process starts afresh', (t) => {
    const w = world(t);
    w.check();
    w.check(spin);
    w.check(spin);
    w.pid = 200;
    w.mainPid(200);
    assert.equal(w.check(spin), '');
    w.check(spin);
    w.check(spin);
    assert.equal(w.calls(), '');
    w.check(spin);
    assert.equal(w.calls(), restarted);
});

test('no main process clears the state', (t) => {
    const w = world(t);
    w.check();
    w.mainPid(0);
    assert.equal(w.check(), '');
    assert.ok(!w.hasState());
    assert.equal(w.calls(), '');
});

test('a thread name with spaces and parentheses is read whole', (t) => {
    const w = world(t);
    w.threads.get(101).name = 'a) R 9 (b c';
    w.check();
    w.check(spin);
    w.check(spin);
    assert.match(w.check(spin), /thread 101 \(a\) R 9 \(b c\) has used/);
    assert.equal(w.calls(), restarted);
});

test('a check too soon after the last is ignored', (t) => {
    const w = world(t);
    w.check();
    w.check(spin);
    w.check(spin);
    assert.equal(w.check({ seconds: 10, ...spin }), '');
    assert.equal(w.calls(), '');
    // measured from the sample before the ignored one
    assert.match(w.check({ seconds: 50, ...spin }), /for 180 s/);
    assert.equal(w.calls(), restarted);
});
