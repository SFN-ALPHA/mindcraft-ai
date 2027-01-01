// When an agent process that crashed is started again. No timers or I/O here: AgentProcess does the waiting.

export const MIN_UPTIME_MS = 10000; // a run at least this long was a working one, not part of a crash loop
export const BASE_DELAY_MS = 5000;
export const MAX_DELAY_MS = 300000;

/**
 * For a crash after ran_ms, following fast_exits quick exits in a row: how long to wait before the restart, and the
 * new count. It never says to give up: a Minecraft server that is restarting can be away for any length of time.
 */
export function restartDelay(ran_ms, fast_exits) {
    if (ran_ms >= MIN_UPTIME_MS) return { delay_ms: 0, fast_exits: 0 };
    const count = fast_exits + 1;
    return { delay_ms: Math.min(BASE_DELAY_MS * 2 ** (count - 1), MAX_DELAY_MS), fast_exits: count };
}
