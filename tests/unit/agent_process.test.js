// The restarts of AgentProcess: when a new process is spawned after one exits, and what cancels a waiting restart.
// Then what presence does to it (src/fork/presence), and the process's own clean stop.
// The processes are stand-ins and the clock is mocked.

import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { mkdtempSync } from 'fs';
import os from 'os';
import path from 'path';
import process from 'process';
import { setImmediate } from 'timers';
import { AgentProcess } from '../../src/process/agent_process.js';
import { watchPresence } from '../../src/fork/presence/gate.js';
import { installCleanStop } from '../../src/fork/presence/clean_stop.js';

// each start writes ./bots/<name>/output.log: in a folder of this test's own
process.chdir(mkdtempSync(path.join(os.tmpdir(), 'mindcraft-process-')));
for (const method of ['log', 'warn', 'error']) console[method] = () => {};

let children, agent;

function fakeSpawn(command, args) {
    const child = Object.assign(new EventEmitter(), {
        args, killed: false, signals: [], stdout: new EventEmitter(), stderr: new EventEmitter(),
        kill(signal) { this.killed = true; this.signals.push(signal); },
    });
    children.push(child);
    return child;
}
const exit = (code = 1, signal = null) => children.at(-1).emit('exit', code, signal);

beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'] });
    children = [];
    agent = new AgentProcess('andy', 8080, fakeSpawn);
    agent.start();
});
afterEach(() => {
    // presence remembers a process until it is gone, so none is left over for the next test
    for (const child of children) if (!child.gone) leave(child);
    mock.timers.reset();
});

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

// --- presence: the processes it starts and stops -----------------------------------------------------------------

const flush = () => new Promise(setImmediate);
const FIRST = [false, 'hello', null];
let gate, online;
const status = () => ({ players: { online: online.length, sample: online.map(name => ({ name, id: `id-${name}` })) } });

// an agent that presence looks after, not yet started: the looks at the server are the test's to make
async function watched(first = FIRST, there = []) {
    children = [];
    online = there;
    agent = new AgentProcess('TestBot', 8080, fakeSpawn);
    const settings = { host: '127.0.0.1', port: 25565, only_chat_with: ['Steve'], init_message: null,
        profile: { presence: { enabled: true, check_seconds: 100000 } } };
    gate = watchPresence(agent, settings, first, { ping: () => Promise.resolve(status()), log: { log() {}, warn() {}, error() {} } });
    await flush();
}
async function sees(...names) {
    online = names;
    await gate.watch.check();
}
// 180 s with no owner there
async function ownerLeaves() {
    await sees('TestBot');
    mock.timers.tick(180000);
    await sees('TestBot');
}
const alive = () => children.filter(child => !child.gone).length;
const leave = (child, code = 0, signal = null) => { child.gone = true; child.emit('exit', code, signal); };

test('presence: the first start waits for an owner, and has the arguments of a start', async () => {
    await watched();
    await sees('Alex');
    assert.equal(children.length, 0);
    await sees('Alex', 'Steve');
    assert.equal(children.length, 1);
    assert.ok(children[0].args.includes('hello'));
    assert.ok(!children[0].args.includes('-l'));
});

test('presence: an owner back before the old process has exited gets one new process, after the exit', async () => {
    await watched();
    await sees('Steve');
    await ownerLeaves();
    assert.deepEqual(children[0].signals, ['SIGINT']);
    await sees('Steve');
    await sees('Steve');
    await sees('TestBot');
    await sees('Steve');
    assert.equal(children.length, 1);
    leave(children[0]);
    assert.equal(children.length, 2);
    // with memory, and without the first start's prompt
    assert.equal(children[1].args[children[1].args.indexOf('-l') + 1], true);
    assert.ok(!children[1].args.includes('-m'));
    mock.timers.tick(3600000);
    assert.equal(children.length, 2);
    assert.deepEqual(children[1].signals, []);
});

test('presence: an owner who is gone again before the exit calls the waiting start off', async () => {
    await watched();
    await sees('Steve');
    await ownerLeaves();
    await sees('Steve');
    await ownerLeaves();
    leave(children[0]);
    mock.timers.tick(3600000);
    assert.equal(children.length, 1);
});

test('presence: a crash restart that is being waited for does not happen after the owner left', async () => {
    await watched();
    await sees('Steve');
    await sees();
    mock.timers.tick(179000);
    leave(children[0], 1); // ran long: restarted at once
    mock.timers.tick(1000);
    leave(children[1], 1); // quick: a restart is waited for
    assert.ok(agent.restart_timer);
    await sees();
    mock.timers.tick(3600000);
    assert.equal(children.length, 2);
});

test('presence: an agent that the crash policy is about to restart is not started a second time', async () => {
    await watched();
    await sees('Steve');
    leave(children[0], 1);
    await sees();
    await sees('Steve');
    gate.up();
    assert.equal(children.length, 1);
    mock.timers.tick(5000);
    assert.equal(children.length, 2);
    mock.timers.tick(3600000);
    assert.equal(alive(), 1);
    assert.equal(children.length, 2);
});

test('presence: a start by hand while the old process is still leaving waits for it', async () => {
    await watched();
    await sees('Steve');
    await ownerLeaves();
    gate.startByHand();
    gate.startByHand();
    assert.equal(children.length, 1);
    leave(children[0]);
    assert.equal(children.length, 2);
    // and it is kept for the grace time
    await sees();
    mock.timers.tick(179000);
    await sees();
    assert.deepEqual(children[1].signals, []);
    mock.timers.tick(1000);
    await sees();
    assert.deepEqual(children[1].signals, ['SIGINT']);
});

test('presence: a start by hand of a running agent restarts it, one process after the other', async () => {
    await watched();
    await sees('Steve');
    gate.startByHand();
    assert.deepEqual(children[0].signals, ['SIGINT']);
    assert.equal(children.length, 1);
    leave(children[0]);
    assert.equal(children.length, 2);
});

test('presence: a start by hand before any owner came starts it then', async () => {
    await watched();
    await sees();
    gate.startByHand();
    assert.equal(children.length, 1);
    await sees('Steve');
    assert.equal(children.length, 1);
});

test('presence: a restart by hand gets the grace time, and starts nothing by itself', async () => {
    await watched();
    await sees('Steve');
    await sees();
    mock.timers.tick(170000);
    await sees();
    gate.restartedByHand();
    await sees();
    mock.timers.tick(20000);
    await sees();
    assert.deepEqual(children[0].signals, []);
});

test('presence: stopped by hand it stays stopped until an owner arrives, even one back before the exit', async () => {
    await watched();
    await sees('Steve');
    gate.stopByHand();
    assert.deepEqual(children[0].signals, ['SIGINT']);
    await sees('Steve');
    leave(children[0]);
    await sees('Steve');
    assert.equal(children.length, 1);
    await sees();
    await sees('Steve');
    assert.equal(children.length, 2);
});

test('presence: an agent saved as stopped starts when an owner arrives, not because one is there', async () => {
    await watched(null, ['Steve']);
    await sees('Steve');
    assert.equal(children.length, 0);
    await sees();
    await sees('Steve');
    assert.equal(children.length, 1);
});

test('presence: a process that does not stop is killed, and the next one waits until it is gone', async () => {
    await watched();
    await sees('Steve');
    await ownerLeaves();
    await sees('Steve');
    mock.timers.tick(3999);
    assert.deepEqual(children[0].signals, ['SIGINT']);
    mock.timers.tick(1);
    assert.deepEqual(children[0].signals, ['SIGINT', 'SIGKILL']);
    assert.equal(children.length, 1);
    leave(children[0], null, 'SIGKILL');
    assert.equal(children.length, 2);
});

test('presence: a process that stops in time is not killed', async () => {
    await watched();
    await sees('Steve');
    gate.stopByHand();
    leave(children[0]);
    mock.timers.tick(3600000);
    assert.deepEqual(children[0].signals, ['SIGINT']);
});

test('presence: a destroyed agent is stopped and not started again', async () => {
    await watched();
    await sees('Steve');
    await ownerLeaves();
    await sees('Steve'); // a start is waiting
    gate.close();
    leave(children[0]);
    await sees('Steve');
    mock.timers.tick(3600000);
    assert.equal(children.length, 1);
});

test('presence: an agent destroyed and made again waits for the old process to be gone', async () => {
    await watched();
    await sees('Steve');
    const old = children[0];
    gate.close();
    await watched(FIRST, ['Steve']);
    assert.equal(children.length, 0);
    leave(old);
    assert.equal(children.length, 1);
});

// --- the process's side of a stop --------------------------------------------------------------------------------

const ON = { profile: { presence: { enabled: true } } };
function childSide(bot = true) {
    const done = [];
    const target = Object.assign(new EventEmitter(), { exit: code => done.push(`exit ${code}`) });
    const agentSide = { memory: { close: () => done.push('memory closed') } };
    if (bot) agentSide.bot = Object.assign(new EventEmitter(), { quit: () => done.push('quit') });
    return { done, target, agent: agentSide };
}

test('clean stop: an interrupt closes the memory, leaves the game and exits', () => {
    const { done, target, agent: side } = childSide();
    installCleanStop(side, ON, { target });
    target.emit('SIGINT');
    target.emit('SIGINT');
    assert.deepEqual(done, ['memory closed', 'quit']);
    assert.equal(side._disconnectHandled, true);
    side.bot.emit('end');
    assert.deepEqual(done, ['memory closed', 'quit', 'exit 0']);
});

test('clean stop: a server that does not close the connection is not waited for', () => {
    const { done, target, agent: side } = childSide();
    installCleanStop(side, ON, { target });
    target.emit('SIGINT');
    mock.timers.tick(2000);
    assert.deepEqual(done, ['memory closed', 'quit', 'exit 0']);
});

test('clean stop: before there is a bot it exits at once', () => {
    const { done, target, agent: side } = childSide(false);
    installCleanStop(side, ON, { target });
    target.emit('SIGINT');
    assert.deepEqual(done, ['memory closed', 'exit 0']);
});

test('clean stop: with presence off the interrupt is left as it was', () => {
    const { target, agent: side } = childSide();
    installCleanStop(side, { profile: {} }, { target });
    assert.equal(target.listenerCount('SIGINT'), 0);
});
