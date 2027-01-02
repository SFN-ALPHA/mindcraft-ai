// The agent process's side of being stopped. Without this the interrupt that AgentProcess.stop() sends ends it on
// the spot: the server is left to time the bot out, and the memory database is not closed. History needs no saving
// here: it is saved with every turn.

import process from 'node:process';
import { presenceConfig } from './policy.js';

const QUIT_MS = 2000; // for the server to take the goodbye, well inside gate.js's KILL_AFTER_MS

export function installCleanStop(agent, settings, { target = process, quit_ms = QUIT_MS } = {}) {
    if (!presenceConfig(settings.profile?.presence).config.enabled) return;
    let stopping = false;
    // on, not once: a second interrupt must not end the process before it is done
    target.on('SIGINT', () => {
        if (stopping) return;
        stopping = true;
        agent._disconnectHandled = true; // or the end of the connection is taken for a crash
        try { agent.memory?.close(); } catch (err) { console.error('Could not close the memory:', err); }
        if (!agent.bot) return target.exit(0);
        try {
            agent.bot.once('end', () => target.exit(0));
            agent.bot.quit();
        } catch {
            return target.exit(0);
        }
        setTimeout(() => target.exit(0), quit_ms);
    });
}
