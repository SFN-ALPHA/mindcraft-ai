# Model host and turn latency

Qwen4 (`qwen4-35b-a3b`, 131,072-token context) runs under llama.cpp's `llama-server`, behind a GPU-arbiter proxy that shares one RTX 3080 with a speech-to-text service and a video transcoder. Addresses are kept in the deployed config, not in this repository.

How the bot connects:

- **Backend.** The proxy serves the OpenAI-compatible routes. Use the `lmstudio` backend with a custom `url`: it passes the profile's `params` into the request, strips think tags and supports embeddings. The `vllm` backend ignores `params` and has no embeddings, so the plan document's claim that each local backend passes `params` is wrong for it.
- **Network.** The proxy only accepts allowlisted IPs. The bot's container needs a fixed IP, added to the nftables allowlist on the model host.

What this host means for the bot, in order of impact:

1. **Cold starts.** The model unloads after 600 seconds idle so the transcoder can use the GPU. A request then waits for the transcoder to drain (up to 1,800 seconds) or behind the speech-to-text service (up to 300 seconds). Without a countermeasure, the bot can go silent for minutes.
   - Warm the model when the owner joins the server, and keep it warm while the owner is online. The owner approved this. A guest who talks to the bot while the owner is offline may wait for a cold start.
   - Have code acknowledge a slow reply in chat ("one moment") so silence is never ambiguous.
   - Run recurring chores from a scheduler in code, not from model timers, so routine farm rounds do not evict the transcoder. This replaces the `!setTimer` approach in plan Milestone 3, step 5.
2. **One generation slot, shared.** Other clients use the same slot. The bot queues behind them, and their requests evict its cached prompt.
3. **Prompt order.** Upstream's `conversing` prompt puts memory, stats and inventory before the command docs. Those change every turn, so llama.cpp cannot reuse the cached prefix and reprocesses the command docs each time. Reorder the prompt: stable text first, changing text last.
4. **Reasoning effort.** The server default is `high`. Set a lower value per request through the profile's `params` if turn latency is too long.
5. **Embeddings.** Untested. The server loads one model at a time, so a separate embedding model would evict the chat model. If the chat model cannot serve embeddings, run a small CPU embedding model in the bot's container. Until then upstream falls back to word overlap.

## Measured on 2026-12-31

From the container, with `tools/model-latency.js`, a 6,300-token prompt and short answers. Two or three samples each, so treat them as sizes, not precise figures.

| Situation | Time to first answer text | Total |
| --- | --- | --- |
| Cold start: model unloaded, transcoder idle | 17 s | 19 s |
| Warm, prompt fully cached, reasoning `high` (server default) | 4.5 s | 6 s |
| Warm, prompt fully cached, reasoning `low` | 2.4 s | 4 s |
| Warm, prompt fully cached, reasoning `none` | 0.3 s | 2 to 4.5 s |
| Warm, changing text at the end of the system prompt | 9 s | 12 s |
| Warm, changing text at the start of the system prompt (upstream's layout) | 15.5 s | 20 s |
| Sent while another client holds the slot (an 800-token reply) | 26 s | 27 s |

What the numbers say:

- **Loading is quick; prompt evaluation is not.** The model loads in about 3 seconds when the transcoder is idle. Evaluating 6,300 uncached prompt tokens takes about 11.7 seconds (about 535 tokens a second). Generation runs at about 44 tokens a second.
- **Prompt layout is the largest lever.** With the changing text first, the whole prompt is re-evaluated every turn. With it last, the server reused 4,256 of 6,300 tokens and re-evaluated 2,048 (3.6 seconds), not just the few that changed: its cache seems to resume only from checkpoints. With an identical system prompt it reused all but 15 tokens (0.3 seconds). So the bot's system prompt should be identical from turn to turn, with stats and inventory moved out of it, into the latest message. How the growing conversation interacts with the checkpoints is still to be measured, in Milestone 5.
- **Reasoning costs about 4 seconds a turn at `high`.** `reasoning_effort` is accepted per request with `high`, `low` and `none`; `minimal` is refused, and `chat_template_kwargs.enable_thinking` returns an error. Start the bot's chat at `low` and compare command accuracy against `none` in Milestone 5.
- **Contention is real.** A turn sent behind another client's request waited for all of it, then lost part of its cache.
- These runs displaced the transcoder once (its preemption count went from 1 to 2).

## Prompt layout, measured over a growing conversation

`tools/model-latency.js chat`, four turns per layout, reasoning `low`, medians after each layout's first turn:

| Where the changing text goes | Prompt tokens re-evaluated | Prompt time | First answer text | Total |
| --- | --- | --- | --- | --- |
| Start of the system prompt (upstream) | 6,435 of 6,435 | 13.8 s | 17.2 s | 20.7 s |
| End of the system prompt | 2,118 | 5.2 s | 8.3 s | 12.0 s |
| After the conversation (`conversing_context`) | 130 | 3.6 s | 5.0 s | 7.5 s |

- The server reuses the cache up to the last message of the previous request, as guessed. The bot's profile now uses `conversing_context`.
- **Open question for the model host:** with only 130 new tokens the server still spends about 3.5 seconds before generating, where a repeated identical prompt took 0.3 seconds. That looks like a fixed cost each time the conversation advances, perhaps saving a context checkpoint. It is worth a look at the llama-server settings on the model host; it is the largest remaining part of a warm turn.
- A memory summary or a code-generation request between two chat turns will still evict the chat prompt from the single slot.

## The memory summary is written in quiet moments

Measured on the live bot on 2027-01-01: about every 22 messages the owner's message waited 34 seconds, with nothing said, while the model rewrote the memory summary. The model server has one slot, so the summary cannot run beside the answer either. So `src/fork/history_compaction.js` now writes it later:

- **The turn goes on at once.** A summary starts 3 seconds after the latest turn or request, and only while nobody is being answered and no code is being written.
- **Nothing is ever in neither place.** The old turns stay in the conversation, and so in the prompt, until the new summary is there. Then those entries are removed and the summary is replaced in the same step, so `memory.json` always holds a matching pair. One cut off by a restart is written again.
- **It gives way.** Any request somebody waits for aborts it. An aborted, failed or empty summary changes nothing and is tried again.
- **It has a bound.** At `max_messages + 15` turns the summary is waited for, gives way to nothing, and an owner hears `say.tidy`. If it fails there, every turn is kept and it is not waited for again until 15 more have come.
- **Without a `thinking` block** nothing can be aborted: the summary still starts only after the answer, and may hold the next message up.

Not measured yet: how often a dropped summary happens in real use, and whether one that was dropped has already pushed the conversation out of the server's prompt cache. A summary that lands changes the prompt, so the turn after it reads the prompt again, as before.
