// A command picked in the MindServer page reaches the agent over its socket as the operator's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Server } from 'socket.io';
import { Agent } from '../../src/agent/agent.js';
import { serverProxy } from '../../src/agent/mindserver_proxy.js';
import { Access } from '../../src/jarvis/access/service.js';

for (const method of ['log', 'warn', 'error']) console[method] = () => {};

test('a command from the page runs with an owner\'s rights', async (t) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'mindcraft-access-page-'));
    const http = createServer();
    const server = new Server(http);
    const connected = new Promise(resolve => server.on('connection', (socket) => {
        socket.on('get-settings', (name, answer) => answer({ settings: { only_chat_with: ['Steve'], language: 'en' } }));
        resolve(socket);
    }));
    await new Promise(resolve => http.listen(0, resolve));
    t.after(async () => {
        serverProxy.socket.off('disconnect'); // it would end the process
        serverProxy.socket.close();
        await server.close();
        rmSync(dir, { recursive: true, force: true });
    });
    await serverProxy.connect('Jarvis', http.address().port);
    const page = await connected;

    const agent = new Agent();
    Object.assign(agent, { name: 'Jarvis', bot: { players: {}, whisper() {}, modes: { behavior_log: '' } }, shut_up: false });
    agent.access = Access.start(agent, { dir });
    serverProxy.setAgent(agent);

    const answer = await page.timeout(3000).emitWithAck('run-command', 'ADMIN', { name: 'allowUser', params: { name: 'Alex' } });
    assert.match(answer.result, /^Alex is a guest/);
});
