# Thinking depth

How deep the model thinks follows the task, the bot says so while a long think runs, and a long answer is kept in notes while the chat gets a short form. It is on only when the profile has a `thinking` block. The code is in `src/fork/thinking/`.

## Levels

The request fields of each are in the profile, so they can be tuned without code.

| Level | Fields | Use |
| --- | --- | --- |
| `quick` | `reasoning_effort: low`, `thinking_budget_tokens: 0`, `max_tokens: 600` | the short form of a long answer |
| `normal` | `reasoning_effort: low`, `thinking_budget_tokens: 400`, `max_tokens: 2000` | ordinary turns, memory summaries |
| `deep` | `reasoning_effort: high`, `thinking_budget_tokens: 4000`, `max_tokens: 8000` | planning, evaluating, writing programs |
| `deepest` | `reasoning_effort: xhigh`, `thinking_budget_tokens: 12000`, `max_tokens: 18000` | asked for in words, or `!think` twice |

## Which level

`depthFor` in `depth.js`, first rule that holds. Rules 2 to 6 apply to conversation and code writing only.

1. A guest's turn is never above `normal`.
2. The owner's words ask for depth ("think hard", "take your time"): `deepest`. Or for speed ("quick", "don't overthink", "short answer"): `normal`, and `!think` then answers that it is keeping it short. Small talk ("I think", "you decide") matches nothing.
3. The owner's words are a planning or judging request (`DEEP_WORDS`): `deep`.
4. The call reads the result of a planning command (`THINK_AFTER`): `deep`.
5. The model used `!think`: `deep`, or `deepest` the second time in a turn.
6. Two commands in a row failed: `deep`.
7. Otherwise the purpose's level.

## What is said

- `say.start` once, before a `deep` or `deepest` request on a person's turn.
- `say.long` once, when a call has run `long_after_seconds` with nothing said in the turn.
- Every `still_every_seconds` a `say.still` line, five at most per call. The owner also hears the last whole sentence of the thinking (`share_thoughts`).
- `say.lost` when all allowed tokens went on thinking, also a level lower.
- `say.tidy` to an owner whose turn has to wait for the memory summary, which happens only at the bound (see [model-latency.md](model-latency.md)). A memory call says no other line.
- A turn nobody asked for says none of these.
- A deep turn is asked to write in full and end with a `SAY:` line, and only that line is whispered. A reply over `chat_chars` with no such line is summed up with one `quick` call. The full text goes into the history and the notes, and the whisper ends "Details in thought N."
- A guest hears replies as before, and nothing of theirs is kept.
- Text ahead of a command that answers at once is normally neither said nor kept. On an owner's turn a long one, or one with a `SAY:` line, is treated as above.
- All chat and whispers go out paced, in order: six at once, then one every 1.1 s (`src/fork/chat.js`), or the server would kick the bot for spam. Whispers that are waiting for one player are sent as one where they fit in a packet, so the answers do not fall far behind when much is said.

A newer question, `!stop`, `!endGoal` or `!stfu` closes the request that is running, which frees the model's single slot.

## Keeping the model loaded

The model is held loaded while an owner is in the game, and only then: the model host unloads it after 600 s without a request, and the first answer after that took 29 s (measured 2027-01-01). The code is `warm.js`.

- `keep_warm_seconds` is the quiet time, counted from the end of the last model request, after which a ping is sent. 0, the default, is off; Jarvis has 480.
- A ping is sent only if an owner is in the game (a guest does not count), no model call is in flight and the bot is connected. An owner who joins after a quiet spell gets one at once.
- A ping is the last conversation request's system prompt and turns, so the server keeps the cache the next turn needs, plus a request for a single dot, at `quick` with `max_tokens: 2`. Before the first conversation it is the system prompt alone, if the profile has `conversing_context`, and nothing otherwise.
- The answer is thrown away. Nothing is said, remembered or logged as a conversation.
- Any real request closes a ping that is in flight. A failed ping is logged and the next comes a full interval later.
- The 2-token limit relies on the `lmstudio` backend, the one that hands its request to the levels.

## Commands

The owner's only: `!think(about)`, `!thoughts` (the newest 10), `!thought(number)` (up to 3000 characters). The newest 30 thoughts are kept in `bots/<name>/thoughts/<world>.json`.

## Measured on the model host, 2027-01-01

A planning question ("place 10 double chests in a 9x7 room"), about 48 tokens a second, one generation slot.

| Request fields | Seconds | Completion tokens |
| --- | --- | --- |
| `reasoning_effort: none` | 7 (0.5 for "say hello") | 241 |
| `low` | 65 and 82 (3 for "say hello") | 2562 and 3900 |
| `low`, budget 200 | 10 | 428 |
| `low`, budget 600 | 17 to 20 | 762 |
| `high`, budget 3000 | 47 | 2243 |
| `high` | 38, and once 80 with all 3000 `max_tokens` on thinking and no answer | 1735, 3000 |

Accepted `reasoning_effort` values are `none`, `low`, `high` and `xhigh`; `medium`, `minimal` and `chat_template_kwargs.enable_thinking` are errors.

### A change of `reasoning_effort` makes the server read the prompt again

Measured the same day with a 11,700-token system prompt. The server writes the effort at the start of the prompt, so each value is a prompt of its own:

| Request | Prompt tokens read | Seconds before the first word |
| --- | --- | --- |
| `low` after `low`, any budget, also 0 | 4 to 250 | under 3 |
| `none` after `low`, first time | all 11,783 | 22 |
| `high` after `low`, first time | all 11,878 | 23 |
| back to a value used before with this prompt | about 70 | 2 |

So the first release, with `none` for the short form and `low` for the answer, paid a whole reading for each: a greeting took 61 seconds and its short form another 34. The rules that follow:

- `quick` and `normal` use one effort and differ only in the budget, which is not written into the prompt. A budget of 0 gives no thinking at all.
- `deep` and `deepest` use `high` and `xhigh`. Their first use after the model was loaded, or after the system prompt changed, costs one reading of the prompt; the bot has said "Let me think about that" by then. Going back and forth afterwards is cheap, while the server still holds each reading.
- The keep-warm request is a `quick` one, so it renews the reading that ordinary turns use.
