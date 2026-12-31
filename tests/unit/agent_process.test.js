// The restarts of AgentProcess: when a new process is spawned after one exits, and what cancels a waiting restart.
// The processes are stand-ins and the clock is mocked.

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import os from 'os';
import path from 'path';
import process from 'process';
import { AgentProcess } from '../../src/process/agent_process.js';

// each start writes ./bots/<name>/output.log: in a folder of this test's own
process.chdir(mkdtempSync(path.join(os.tmpdir(), 'mindcraft-process-')));
for (const method of ['log', 'warn', 'error']) console[method] = () => {};

let children, agent;

function fakeSpawn(command, args) {
    const child = Object.assign(new EventEmitter(), {
        args, killed: false, stdout: new EventEmitter(), stderr: new EventEmitter(),
        kill() { this.killed = true; },
    });
    children.push(child);
    return child;
}
const exit = (code = 1, signal = null) => children.at(-1).emit('exit', code, signal);

beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    children = [];
    agent = new AgentProcess('andy', 8080, fakeSpawn);
    agent.start();
});
afterEach(() => mock.timers.reset());

test('a clean exit and an interrupt are not restarted', () => {
    exit(0);
    agent.start();
    exit(null, 'SIGINT');
    mock.timers.tick(3600000);
    assert.equal(children.length, 2);
});

test('a crash after 10 s restarts at once, with memory and the restart message', () => {
    agent.restart_message = 'You were moved.';
    mock.timers.tick(10000);
    exit();
    assert.equal(children.length, 2);
    const args = children[1].args;
    assert.equal(args[args.indexOf('-l') + 1], true);
    assert.equal(args[args.indexOf('-m') + 1], 'You were moved.');
});

test('quick exits are retried after growing waits, and a working run resets them', () => {
    for (const seconds of [5, 10, 20]) {
        const count = children.length;
        exit();
        mock.timers.tick(seconds * 1000 - 1);
        assert.equal(children.length, count);
        mock.timers.tick(1);
        assert.equal(children.length, count + 1);
    }
    mock.timers.tick(10000);
    exit(); // at once
    exit(); // and quick again: the shortest wait
    mock.timers.tick(5000);
    assert.equal(children.length, 6);
});

test('stop cancels a waiting restart', () => {
    exit();
    agent.stop();
    mock.timers.tick(3600000);
    assert.equal(children.length, 1);
});

test('stopAndWait cancels a waiting restart', async () => {
    exit();
    await agent.stopAndWait();
    mock.timers.tick(3600000);
    assert.equal(children.length, 1);
});

test('forceRestart starts now, once, and the waits begin again', () => {
    exit();
    mock.timers.tick(5000);
    exit();
    agent.forceRestart();
    assert.equal(children.length, 3);
    mock.timers.tick(3600000);
    assert.equal(children.length, 3);
    exit(); // quick again: the shortest wait, not the third
    mock.timers.tick(5000);
    assert.equal(children.length, 4);
});

test('a stopped process that exits with an error stays stopped', () => {
    agent.stop();
    exit(1);
    mock.timers.tick(3600000);
    assert.equal(children.length, 1);
});

test('forceRestart of a running agent starts one new process when the old one is gone', () => {
    agent.forceRestart();
    exit(1);
    mock.timers.tick(3600000);
    assert.equal(children.length, 2);
});
