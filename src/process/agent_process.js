import { spawn } from 'child_process';
import { createWriteStream, mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import { logoutAgent } from '../mindcraft/mindserver.js';
import { restartDelay } from '../jarvis/restart_policy.js'; // fork: quick exits are retried, not given up on

const init_agent_path = fileURLToPath(new URL('./init_agent.js', import.meta.url));

export class AgentProcess {
    // fork: spawn_process is a parameter so that tests can drive the restarts without real processes
    constructor(name, port, spawn_process = spawn) {
        this.name = name;
        this.port = port;
        this.spawn_process = spawn_process;
        this.fast_exits = 0; // fork: quick exits in a row, which set how long the next restart waits
        this.restart_timer = null; // fork: the restart being waited for, if any
    }

    // fork: a restart that is being waited for must not happen after the agent was stopped or started by other means
    cancelRestart() {
        clearTimeout(this.restart_timer);
        this.restart_timer = null;
    }

    /** What a restart prompts the agent with: what was set for the next one (restart_message), once, or that it was restarted. */
    takeRestartMessage() {
        const message = this.restart_message || 'Agent process restarted.';
        this.restart_message = null;
        return message;
    }

    start(load_memory=false, init_message=null, note=null) {
        this.cancelRestart(); // fork: or a second process would be started when the wait ends
        this.running = true;

        let args = [init_agent_path, this.name];
        args.push('-n', this.name);
        if (load_memory)
            args.push('-l', load_memory);
        if (init_message)
            args.push('-m', init_message);
        if (note)
            args.push('-q', note);
        args.push('-p', this.port);

        // what the agent prints goes to this console as before, and is added to bots/<name>/output.log, which is
        // never cut short or written over here: each start and each exit gets a line of its own in it
        const agentProcess = this.spawn_process(process.execPath, args, { stdio: ['inherit', 'pipe', 'pipe'] });
        let output = null;
        try {
            mkdirSync(`./bots/${this.name}`, { recursive: true });
            output = createWriteStream(`./bots/${this.name}/output.log`, { flags: 'a' });
            output.on('error', () => { output = null; });
            output.write(`\n---- ${new Date().toISOString()} started ----\n`);
        } catch { output = null; }
        agentProcess.stdout.on('data', (data) => { process.stdout.write(data); output?.write(data); });
        agentProcess.stderr.on('data', (data) => { process.stderr.write(data); output?.write(data); });
        
        const started = Date.now();
        agentProcess.on('exit', (code, signal) => {
            console.log(`Agent process exited with code ${code} and signal ${signal}`);
            output?.end(`---- ${new Date().toISOString()} exited with code ${code} and signal ${signal} ----\n`);
            this.running = false;
            logoutAgent(this.name);
            
            // fork: stop_requested, because a stopped process can still exit with an error of its own
            if (code !== 0 && signal !== 'SIGINT' && !agentProcess.stop_requested) {
                // fork: a quick exit (the Minecraft server is down, say) is waited out, not given up on
                const ran_ms = Date.now() - started;
                const { delay_ms, fast_exits } = restartDelay(ran_ms, this.fast_exits);
                this.fast_exits = fast_exits;
                const restart = () => {
                    console.log('Restarting agent...');
                    this.start(true, this.takeRestartMessage());
                };
                if (delay_ms === 0) return restart();
                console.error(`Agent process exited after ${Math.round(ran_ms / 1000)}s. Restart ${fast_exits} in ${delay_ms / 1000}s.`);
                this.restart_timer = setTimeout(restart, delay_ms);
            }
        });
    
        agentProcess.on('error', (err) => {
            console.error('Agent process error:', err);
        });

        this.process = agentProcess;
    }

    stop() {
        this.cancelRestart(); // fork: a stopped agent that is waiting to retry is not running, but must stay stopped
        if (!this.running) return;
        this.process.stop_requested = true; // fork: see the exit handler
        this.process.kill('SIGINT');
    }

    /** Stops the process and waits until it is gone, for at most this long. */
    async stopAndWait(ms = 5000) {
        this.cancelRestart(); // fork: as in stop(), which is not reached when nothing is running
        if (!this.running) return;
        await new Promise(resolve => {
            const timer = setTimeout(resolve, ms);
            this.process.once('exit', () => { clearTimeout(timer); resolve(); });
            this.stop();
        });
    }

    forceRestart() {
        this.fast_exits = 0; // fork: asked for by hand, so the waits begin again from the shortest
        if (this.running && this.process && !this.process.killed) {
            console.log(`Agent process for ${this.name} is still running. Attempting to force restart.`);
            
            const restartTimeout = setTimeout(() => {
                console.warn(`Agent ${this.name} did not stop in time. It might be stuck.`);
            }, 5000); // 5 seconds to exit

            this.process.once('exit', () => {
                 clearTimeout(restartTimeout);
                 console.log(`Stopped hanging agent ${this.name}. Now restarting.`);
                 this.start(true, this.takeRestartMessage());
            });
            this.stop(); // sends SIGINT
        } else {
             this.start(true, this.takeRestartMessage());
        }
    }
}