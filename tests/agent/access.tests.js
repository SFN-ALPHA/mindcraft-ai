// Tests of who the bot listens to, in a real world. The test agent's owners are 'tester' (the MindServer's messages
// from the harness) and the test bot. Alex is a second bot that joins the world and whispers, as a player would.

import assert from 'node:assert/strict';
import { initBot } from '../../src/utils/mcdata.js';
import { sleep, waitFor } from './site.js';
import { commandBlock } from '../../src/agent/commands/index.js';

async function joinAs(name) {
    const bot = initBot(name);
    bot.heard = [];
    bot.on('whisper', (from, message) => bot.heard.push(`${from}: ${message}`));
    await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`${name} could not join within 30 seconds`)), 30000);
        bot.once('spawn', () => { clearTimeout(timeout); resolve(); });
        bot.once('kicked', (reason) => reject(new Error(`Kicked while joining: ${JSON.stringify(reason)}`)));
        bot.once('error', reject);
    });
    await sleep(1000);
    return bot;
}

export const tests = [
    {
        name: 'access: a guest is heard for as long as the owner lets them in, within a guest\'s limits',
        rules: () => [
            { match: 'are you there', respond: 'I am here.' },
            { match: 'keep this in mind', respond: commandBlock('remember', { text: 'Alex was here' }) },
            { match: 'Refused: Alex is a guest', respond: 'Only my owner can ask me that.' },
        ],
        run: async ({ agent, bot, readLog }) => {
            // a grant outlives the agent process, so one left by an earlier run is ended first
            agent.command('!revokeUser("Alex")');
            await agent.expectOutput(/Alex (is no longer|is not) a guest/);
            const alex = await joinAs('Alex');
            const whisper = (message) => alex.whisper(agent.name, `${message} ${agent.tag}`);
            const heard = (pattern) => waitFor(() => alex.heard.find(line => pattern.test(line)), 20000, `Alex to be told ${pattern}`);
            const ignored = async () => {
                agent.outputs.length = 0;
                const from = readLog().length;
                whisper('are you there?');
                await sleep(3000);
                assert.equal(agent.outputs.length, 0, `it answered: ${agent.outputs.join(', ')}`);
                assert.ok(!/received message from Alex/.test(readLog().substring(from)), 'the message reached the agent');
            };
            try {
                await ignored();

                agent.command('!allowUser("Alex", 5)');
                await agent.expectOutput(/Alex is a guest for 5 minutes/);
                whisper('are you there?');
                await heard(/I am here/);

                // open chat arrives as another kind of line than a whisper, and the sender is read from it too
                alex.heard.length = 0;
                alex.chat(`are you there? ${agent.tag}`);
                await heard(/I am here/);

                // as does the owner's own whisper: the test bot is an owner
                agent.outputs.length = 0;
                bot.whisper(agent.name, `are you there? ${agent.tag}`);
                await agent.expectOutput(/I am here/);

                whisper('keep this in mind');
                await heard(/Only my owner can ask me that/);
                assert.ok(agent.outputs.some(output => /Only my owner/.test(output)));
                assert.match(readLog(), /Access: !remember for Alex was refused/);

                agent.command('!revokeUser("Alex")');
                await agent.expectOutput(/Alex is no longer a guest/);
                await ignored();
            } finally {
                agent.command('!revokeUser("Alex")');
                await sleep(500);
                alex.quit();
            }
        }
    },
    {
        name: 'access: a guest is told they were let in, and hears their own answers and none of the owner\'s',
        rules: () => [
            { match: 'what is in the book', respond: 'The book holds the plans.' },
            { match: 'are you there', respond: 'I am here.' },
        ],
        run: async ({ agent, bot }) => {
            agent.command('!revokeUser("Alex")');
            await agent.expectOutput(/Alex (is no longer|is not) a guest/);
            const alex = await joinAs('Alex');
            // the test bot is an owner, so what it is whispered is what an owner hears
            const owner_heard = [];
            const hear = (from, message) => owner_heard.push(message);
            bot.on('whisper', hear);
            const heard = (lines, pattern) => waitFor(() => lines.find(line => pattern.test(line)), 20000, `a whisper of ${pattern}`);
            try {
                agent.command('!allowUser("Alex", 5)');
                await heard(alex.heard, /I will take requests from you for 5 minutes/);
                bot.whisper(agent.name, `what is in the book? ${agent.tag}`);
                await heard(owner_heard, /holds the plans/);
                // whispers arrive in the order they were sent, so the owner's answer would be here by now
                alex.whisper(agent.name, `are you there? ${agent.tag}`);
                await heard(alex.heard, /I am here/);
                await heard(owner_heard, /I am here/);
                assert.ok(!alex.heard.some(line => /holds the plans/.test(line)), `Alex heard: ${alex.heard.join(' | ')}`);
            } finally {
                bot.removeListener('whisper', hear);
                agent.command('!revokeUser("Alex")');
                await sleep(500);
                alex.quit();
            }
        }
    },
    {
        name: 'access: a guest who speaks during the owner\'s task is answered, and gets none of the owner\'s rights',
        rules: () => [
            { match: 'mind the shop', respond: commandBlock('stay', { seconds: 8 }) },
            { match: 'are you there', respond: 'I am here.' },
            { match: 'Stayed for', respond: commandBlock('remember', { text: 'the shop was quiet' }) },
            { match: 'Refused: Alex, a guest, has spoken', respond: 'Please say that again.' },
        ],
        run: async ({ agent, readLog }) => {
            agent.command('!allowUser("Alex", 5)');
            await agent.expectOutput(/Alex is a guest for 5 minutes/);
            const alex = await joinAs('Alex');
            try {
                agent.say('mind the shop');
                await agent.untilAction('action:stay');
                alex.whisper(agent.name, `are you there? ${agent.tag}`);
                await waitFor(() => alex.heard.find(line => /I am here/.test(line)), 20000, 'Alex to be answered');
                await agent.expectOutput(/Please say that again/, 40000);
                assert.match(readLog(), /Access: !remember for tester was refused/);
            } finally {
                agent.command('!revokeUser("Alex")');
                await sleep(500);
                alex.quit();
            }
        }
    },
    {
        // the mock model answers at once, so the thrown-away answer of a slow one is stood in for by an answer that only
        // says yes: either way it is the turn already under way that has to act on the order
        name: 'access: the owner\'s order to let a player in holds when a turn already under way carries it out',
        rules: () => [
            { match: 'mind the counter', respond: commandBlock('stay', { seconds: 6 }) },
            { match: 'let Alex ask', respond: 'Certainly.' },
            { match: 'Stayed for', respond: commandBlock('allowUser', { name: 'Alex', minutes: 5 }) },
            { match: 'Alex is a guest for', respond: 'Alex may come in.' },
        ],
        run: async ({ agent, readLog }) => {
            agent.command('!revokeUser("Alex")');
            await agent.expectOutput(/Alex (is no longer|is not) a guest/);
            try {
                agent.say('mind the counter');
                await agent.untilAction('action:stay');
                agent.say('let Alex ask you things for 5 minutes');
                await agent.expectOutput(/Certainly/);
                await agent.expectOutput(/Alex may come in/, 40000);
                assert.match(readLog(), /Agent executed: !allowUser and got: Alex is a guest for 5 minutes/);
                agent.command('!whoCanTalk');
                await agent.expectOutput(/Guests: Alex/);
            } finally {
                agent.command('!revokeUser("Alex")');
                await sleep(500);
            }
        }
    },
    {
        name: 'access: sent to a place under solid ground, it digs no way down for a guest, and does for the owner',
        gamemode: 'survival',
        rules: ({ at }) => {
            // in the middle of the rock put under the platform
            const { x, y, z } = at(7, -10, 7);
            return [{ match: 'go down there', respond: commandBlock('goTo', { target: { block_loc: [x, y, z] }, closeness: 1 }) }];
        },
        run: async ({ agent, block, fill, command, teleport, readLog }) => {
            const opened = () => {
                let cells = 0;
                for (let x = 4; x <= 10; x++)
                    for (let z = 4; z <= 10; z++)
                        for (let y = -14; y <= -1; y++) if (block(x, y, z)?.name === 'air') cells++;
                return cells;
            };
            const errands = () => readLog().split('Agent executed: !goTo').length - 1;
            let alex = null;
            try {
                await fill(4, -14, 4, 10, -2, 10, 'stone');
                await teleport(7, 0, 7, agent.name);
                await command(`/give ${agent.name} iron_pickaxe`);
                agent.command('!allowUser("Alex", 5)');
                await agent.expectOutput(/Alex is a guest for 5 minutes/);
                alex = await joinAs('Alex');
                assert.equal(opened(), 0, 'the rock is whole to begin with');

                alex.whisper(agent.name, `go down there ${agent.tag}`);
                await waitFor(() => errands() === 1, 60000, 'the guest\'s errand to end');
                assert.equal(opened(), 0, 'no way was dug for the guest');

                agent.say('go down there');
                await waitFor(() => opened() > 3, 60000, 'a way to be dug for the owner');
            } finally {
                agent.command('!stop');
                agent.command('!revokeUser("Alex")');
                await sleep(1000);
                alex?.quit();
                await teleport(2, 0, 2, agent.name);
                await fill(4, -14, 4, 10, -2, 10, 'air');
            }
        }
    },
];
