// Walking that leaves the world as it is, for what walks about on its own account: the chest room and patrols.

import pf from 'mineflayer-pathfinder';

// neither moved nor arrived for this long, and it is not going to
const STALL_MS = 15_000;

// Not goToPosition, which digs or builds a way when there is none: doors and ladders are the pathfinder's, everything
// else stays as it is.
export async function walkCarefully(bot, goal) {
    const movements = new pf.Movements(bot);
    movements.canDig = false;
    movements.allow1by1towers = false;
    movements.scafoldingBlocks = [];
    movements.neverTrample = true;
    const before = bot.pathfinder.movements;
    let last = bot.entity.position.clone();
    let since = Date.now();
    const watch = setInterval(() => {
        if (bot.entity.position.distanceTo(last) > 1) {
            last = bot.entity.position.clone();
            since = Date.now();
        }
        if (bot.interrupt_code || Date.now() - since > STALL_MS) bot.pathfinder.setGoal(null);
    }, 200);
    try {
        bot.pathfinder.setMovements(movements);
        let closest = Infinity;
        while (!bot.interrupt_code) {
            try {
                await bot.pathfinder.goto(goal);
                return true;
            } catch (err) {
                bot.pathfinder.setGoal(null);
                // a long way is searched a piece at a time: go on while each piece gets nearer
                const left = goal.heuristic(bot.entity.position.floored());
                if (err.name !== 'Timeout' || left >= closest - 2) return false;
                closest = left;
            }
        }
        return false;
    } finally {
        clearInterval(watch);
        bot.pathfinder.setMovements(before);
    }
}
