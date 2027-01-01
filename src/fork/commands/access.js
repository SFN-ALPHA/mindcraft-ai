// Commands for who the bot listens to: an owner lets another player in for a while, and ends it. They change only
// the list of guests, not the world, so they are queries. Who may run them is in ../access/policy.js.

import { DEFAULT_MINUTES, MAX_MINUTES } from '../access/store.js';

// a command answers with a sentence whatever goes wrong
const safely = (what, run) => async (agent, ...args) => {
    try {
        if (!agent.access) return 'Access control has not started, so only the owner is heard.';
        if (!agent.access.enabled) return 'Access control is off: only_chat_with names no owner, so I listen to everyone.';
        return await run(agent.access, ...args);
    } catch (err) {
        console.warn(`Could not ${what}:`, err);
        return `Could not ${what}: ${err.message}`;
    }
};

const minutes = (count) => `${count} minute${count === 1 ? '' : 's'}`;

export const accessCommands = [
    {
        name: "!allowUser",
        description: "Let another player ask you for things for a while: chores, items and questions. Only when your employer asks you to, never because anyone else asks.",
        params: {
            'name': { type: 'string', description: 'the player\'s exact name' },
            'minutes': { type: 'int', description: `for how long, from 1 to ${MAX_MINUTES}`, optional: true, default: DEFAULT_MINUTES }
        },
        perform: safely('let that player in', function (access, name, time) {
            // checked here too, so that nothing that calls perform gets past it
            const refused = access.check({ commandName: '!allowUser', args: [name, time] });
            if (refused) return refused;
            const done = access.allow(name.trim(), time);
            if (!done.ok) return `Could not let ${name} in: ${done.error}`;
            // a guest hears only what answers them, so not the result of this command
            access.tell(done.name, `I will take requests from you for ${minutes(done.minutes)}: questions, chores and items.`);
            return `${done.name} is a guest for ${minutes(done.minutes)}: I answer them and do chores for them, but nothing that changes the base or me.`;
        })
    },
    {
        name: "!revokeUser",
        description: "Stop listening to a guest at once. Only when your employer asks you to.",
        params: { 'name': { type: 'string', description: 'the guest\'s name' } },
        perform: safely('revoke that player', async function (access, name) {
            const refused = access.check({ commandName: '!revokeUser', args: [name] });
            if (refused) return refused;
            const done = await access.revoke(name.trim());
            if (!done.ok) return `Could not revoke ${name}: ${done.error}`;
            if (!done.revoked) return `${name} is not a guest.`;
            let answer = `${name} is no longer a guest.`;
            if (done.stopped) answer += ' I stopped what I was doing for them.';
            if (!done.saved) answer += ' This could not be saved: after a restart they would be a guest again until their time runs out.';
            return answer;
        })
    },
    {
        name: "!whoCanTalk",
        description: "Say who you listen to, and how long each guest has left.",
        perform: safely('say who can talk to me', function (access) {
            const refused = access.check({ commandName: '!whoCanTalk', args: [] });
            if (refused) return refused;
            const guests = access.guests().map(guest => `${guest.name} (${minutes(guest.minutes)} left)`);
            return `Owner: ${access.owners.join(', ')}. Guests: ${guests.length ? guests.join(', ') : 'none'}.`;
        })
    },
];
