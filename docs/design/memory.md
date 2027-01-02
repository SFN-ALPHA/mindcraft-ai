# Memory backend

The owner asked on 2026-12-31 for a robust, large memory that the bot saves to and recalls from. This is the design for Milestone 2.

## What is kept where

| Store | Holds | Form |
| --- | --- | --- |
| Memory database | Notes, facts and preferences; every conversation turn; a log of every job; points of interest | One SQLite file, `bots/<name>/memory.db` |
| Base book | Places, zones, rules, access grants, chest labels | `bots/<name>/base.json`, as in the plan |
| Templates | Structures as relative blocks | `bots/<name>/templates/*.json` |
| Rolling summary | The model's own short summary and the turns still in context | `bots/<name>/history/<world>.json` ([one for each world](#more-than-one-world); `memory.json`, upstream's file, when no world is named), now written atomically |

The base book and the templates stay as files, because the owner may want to read or edit them. Their entries are also indexed in the database, so one recall finds everything.

## Why SQLite

- **No new dependency.** Node 22 ships `node:sqlite`. Checked in the container: SQLite 3.54.1 with full-text search (FTS5, with word stemming), a spatial index (R-tree), binary columns and an online backup function. It is marked experimental in Node 22, so the fork reaches it through one small adapter file.
- **Crash-safe.** Write-ahead logging and transactions: a crash or a power cut loses at most the last write, never the file.
- **Large.** Years of play is tens of megabytes. Upstream's history files are rewritten whole on every append, which gets slower as they grow and can be cut off mid-write.

## What a memory is

Each row has: the text; a kind (note, fact, preference, event, place); tags; who said it and when; where the bot was (dimension and position); how it got there (the owner asked, the bot chose, or extracted automatically); how often and how recently it was recalled; and an embedding when one is available. Nothing is hard-deleted on the model's say-so: a forgotten or corrected memory is marked and kept, and only the owner can purge.

## Saving

- **Asked.** "Remember that..." becomes `!remember(text, kind, where)`. These rank highest. A memory has a position only when `where` gives one: `here`, or the thing's coordinates in the bot's dimension.
- **Always.** Every turn and every job result is archived as it happens, with time and position. This costs nothing and needs no decision by the model.
- **Extracted.** When old turns leave the context, the model is asked for the durable facts in them as well as for its summary. Code checks each fact, merges it with a near-duplicate if one exists, and files it as automatic, which ranks below what the owner asked for. This step comes last, after the rest is proven.

## Recalling

- **Automatic, every turn.** Code searches for memories related to the latest message and puts the best few in the per-turn part of the prompt. The bot remembers without having to decide to look.
- **On request.** `!recall(query, kind, when, near)` searches deeper, including the conversation archive: "what did I ask you to build last week", "what is near here".
- **Pinned.** A short list of memories the owner pins is always in the prompt. `!pin` pins and unpins only on the owner's turn, never on the bot's own or the system's, and at most eight are pinned.
- **How results are ranked.** Three searches are merged: keywords (full-text), meaning (embeddings) and place (distance), weighted by recency and by who saved it. Keyword and place search work with no embedding model at all, so recall never depends on the GPU.

## Embeddings

Meaning-based search needs an embedding model, and the model host loads one model at a time.

- **Tested on 2026-12-31:** the model host answers `/v1/embeddings` with "This server does not support embeddings", so the chat model cannot supply them.
- **Decision:** the owner's inference cluster serves embeddings with bge-m3. Its router speaks Ollama's API: `POST /api/embed` takes a list of texts and returns one vector each, with a bearer key. Checked on 2026-12-31 from the bot's container: 1,024-dimension normalised vectors, about 2.4 seconds when the model has to load and about 40 milliseconds after.
- **What the code needs (step 2b):** a small embedding client for the memory store (batches, a timeout, and a failure that degrades recall to keywords instead of breaking a turn), with the key read from `keys.json` as `EMBEDDING_API_KEY`. Upstream's `ollama` backend sends no key, so it gets a marked hook to send one; upstream's example selection and skill-doc selection, which today fall back to word overlap, then get real embeddings from the same endpoint.
- **Fallback if the cluster is not suitable:** a small embedding model on the container's CPU, served by llama.cpp on localhost as a third service.
- **Without it,** keyword and place search still work. Recall degrades; it does not stop.

Vectors are stored with the name of the model that made them, so changing models later means re-embedding in the background, not losing anything.

## Keeping it safe

- A quick integrity check at every start. A damaged file is moved aside and the newest backup restored.
- A daily online backup inside `bots/<name>/backups/`, keeping two weeks. The container's own daily backup covers the rest.
- Numbered schema migrations, each applied in one transaction.
- An export to plain JSON lines, so the memory is never locked into one format.

## Build order

| Step | What | Agent |
| --- | --- | --- |
| 2a | The store: schema, migrations, save, the searches and their merge, backup and integrity. Pure code with unit tests on temporary files. **Done** | `coder-critical`, then `reviewer` |
| 2b | Embeddings: the provider choice above, and background fill-in | `coder` |
| 2c | Wiring: archive turns and jobs, atomic `memory.json`, automatic recall in the prompt, and the `!remember`, `!recall`, `!forget`, `!pin` commands, with in-world tests | `coder-deep` |
| 2d | Structure memory: capture and describe templates (**done**), zone snapshots (with Milestone 1's zones) | `coder-deep` |
| 2e | Fact extraction when turns leave the context | `coder-deep`, after live use |

2a and 2d are independent and can run together. 2b and 2c follow 2a.

## More than one world

The owner asked on 2026-12-31 whether the bot's memory is tied to one world, since the bot may also be wanted in a creative world.

**As built.** The world is the `world` setting. An install is moved from world to world by changing it together with the server it connects to ([deploy/README.md](../../deploy/README.md#moving-the-bot-to-another-world)).

Per world, under `bots/<name>/`:

| Path | Holds |
| --- | --- |
| `history/<world>.json` | The rolling summary, the turns in context, the goal and timers |
| `scaffold/<world>.json` | The temporary blocks (scaffold and shelter) still to be taken down |
| `patrol/<world>.json` | The patrol, which can be gone on with |
| `base/<world>.json`, `storage/<world>.json`, `thoughts/<world>.json` | The base book, the storage record, the long thoughts |

`memory.db` is one file whose rows are tagged with their world (below).

The first three were single files (`memory.json`, `scaffold.json`, `patrol.json`) and still are when no world is named. `src/fork/world_files.js` has the one rule:

- At a start with a world named, a single file is renamed to that world's, if the world has none yet. A rename is all or nothing; nothing is copied or deleted. All three go at the start, not when first used, so that a later world cannot get one.
- A file written with a world named says which in its `world` field. A single file that names another world, or cannot be read, is left where it is and not loaded.
- A file that cannot be renamed is used where it is, and the rename is tried again.
- A temporary block also carries its world. One that names another world is not offered, not dug and not struck off, wherever its file lies.

The history page reads every world's turns; the file written last counts as what is in context.

Shared between worlds, under `bots/<name>/`:

- `templates/`, on purpose: a build designed in one world can be built in another.
- `histories/`, the turns that have left the context, which the history page reads. Nothing puts them back into a prompt.
- `access.json`: a guest let in stays let in until their time is up, also after a move.
- `action-code/`, `logs/`, `screenshots/`, `output.log`, `last_profile.json`, `backups/`.

A saved session is a copy of the whole folder, so loading one puts every world's records back to what they were at the save.

An agent without the setting uses the single files, and does not see the per-world ones. That includes one set up or changed on the web page, which does not send `world`.

**The design.** The store implements the first three points; the instance-per-world services are not built, and the owner has not yet confirmed that part:

- **One bot, one memory, every row tagged with its world.** Memories, conversation turns and jobs get a `world` column. Places, events, jobs and anything with a position belong to a world; preferences and facts about people have no world and apply everywhere. The schema has not shipped, so this goes into version 1 with no migration.
- **Recall is scoped in code.** A search returns the current world's rows and the world-less ones. Another world's rows come back only when asked for, labelled with their world, and never as a place to walk to.
- **Templates are shared.** A build designed in the creative world can be built in the survival world. The base book, zones and zone snapshots are per world.
- **The world is a name in the instance's config**, not detected: the bot only ever sees ViaProxy on localhost.
- **Running it.** One container. A systemd instance per world (`jarvis@<world>`, each with its own config and ViaProxy target), set to conflict so that only one runs: one account, one model slot, and one process on the memory file at a time.
- **Not separate containers or separate memories:** that would split what the bot knows about the owner and lose the shared templates.
