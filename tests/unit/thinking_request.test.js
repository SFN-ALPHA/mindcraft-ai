// The streamed request, through the LM Studio backend, against a small server in the shape of llama.cpp's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { LMStudio } from '../../src/models/lmstudio.js';
import { Thinking } from '../../src/fork/thinking/service.js';

const quiet = { log() {}, warn() {} };
const turns = () => [{ role: 'user', content: 'Steve: plan it' }, { role: 'assistant', content: 'Yes.' }, { role: 'user', content: 'Steve: go' }];

// answers each request with the next of these: [reasoning, content, finish], or 'hang' to start and never end
async function serve(t, answers) {
    const bodies = [];
    let closed;
    const hung = new Promise(resolve => { closed = resolve; });
    const server = createServer((req, res) => {
        let body = '';
        req.on('data', piece => { body += piece; });
        req.on('end', () => {
            bodies.push(JSON.parse(body));
            const answer = answers[Math.min(bodies.length, answers.length) - 1];
            res.writeHead(200, { 'content-type': 'text/event-stream' });
            const send = (delta, finish_reason = null) =>
                res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
            if (answer === 'hang') {
                res.on('close', closed);
                send({ reasoning_content: 'I am thinking.' });
                return;
            }
            const [reasoning, content, finish = 'stop'] = answer;
            if (reasoning) send({ reasoning_content: reasoning });
            if (content) send({ content });
            send({}, finish);
            res.end('data: [DONE]\n\n');
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const model = new LMStudio('m', `http://127.0.0.1:${server.address().port}/v1`, { temperature: 0.5 });
    const thinking = new Thinking({ profile: { thinking: {} }, agent: { routeResponse() {} } }, { log: quiet });
    return { model, thinking, bodies, hung };
}

test('the level goes in the request, and only the answer comes back', async t => {
    const { model, thinking, bodies } = await serve(t, [['Let me see.', 'Two rows.']]);
    const call = thinking.call('coding', undefined);
    assert.equal(await call.run(() => model.sendRequest(turns(), 'system')), 'Two rows.');
    assert.equal(call.thought, 'Let me see.');
    const [body] = bodies;
    assert.equal(body.stream, true);
    assert.equal(body.temperature, 0.5);
    assert.equal(body.reasoning_effort, 'high');
    assert.equal(body.thinking_budget_tokens, 4000);
    assert.equal(body.max_tokens, 8000);
});

test('tokens spent on thinking alone: asked once more a level lower, with the whole history', async t => {
    const { model, thinking, bodies } = await serve(t, [['Hm.', '', 'length'], ['Hm.', 'Done.']]);
    assert.equal(await thinking.call('coding', undefined).run(() => model.sendRequest(turns(), 'system')), 'Done.');
    assert.deepEqual(bodies.map(body => body.max_tokens), [8000, 2000]);
    assert.equal(bodies[1].messages.length, bodies[0].messages.length);
});

test('it gives up after the second time, and keeps a cut answer', async t => {
    const empty = await serve(t, [['Hm.', '', 'length']]);
    assert.match(await empty.thinking.call('conversation', undefined).run(() => empty.model.sendRequest(turns(), 's')), /ran out of room/);
    assert.equal(empty.bodies.length, 2);
    const cut = await serve(t, [['Hm.', 'Half a', 'length']]);
    assert.equal(await cut.thinking.call('conversation', undefined).run(() => cut.model.sendRequest(turns(), 's')), 'Half a');
    assert.equal(cut.bodies.length, 1);
});

for (const [name, end] of [['a newer question', thinking => thinking.call('conversation', undefined)], ['a stop', thinking => thinking.interrupt()]]) {
    test(`${name} closes the connection, and the answer is empty`, async t => {
        const { model, thinking, hung } = await serve(t, ['hang']);
        const call = thinking.call('conversation', undefined);
        const answer = call.run(() => model.sendRequest(turns(), 'system'));
        while (!call.thought) await new Promise(resolve => setTimeout(resolve, 5));
        end(thinking);
        assert.equal(await answer, '');
        await hung;
    });
}

test('a stop before the request is sent sends none', async t => {
    const { model, thinking, bodies } = await serve(t, [['', 'Late.']]);
    const call = thinking.call('conversation', undefined);
    thinking.interrupt();
    assert.equal(await call.run(() => model.sendRequest(turns(), 'system')), '');
    assert.equal(bodies.length, 0);
});

test('with no thinking block nothing changes', () => {
    const thinking = new Thinking({ profile: {}, agent: {} });
    const call = thinking.call('conversation');
    assert.equal(call.context(null), null);
    assert.equal(thinking.turn('Steve', 'owner', 'plan').chat('x'.repeat(900)), 'x'.repeat(900));
});
