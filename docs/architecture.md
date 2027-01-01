# Architecture

This is a fork of Mindcraft `v0.2.0`. A Node.js program connects a Minecraft client, built on the [Mineflayer](https://github.com/PrismarineJS/mineflayer) library, to a language model. Players talk to the bot in game chat. The model answers and acts by writing commands, and JavaScript functions carry them out.

Three things to know first:

- `main.js` starts one web server process, and each bot runs in a child process of it.
- A turn goes `src/agent/agent.js` → `src/models/prompter.js` → the model → `src/agent/commands/index.js` → `src/agent/library/`.
- What the fork added under `src/` is in `src/fork/`. Upstream files reach it through small hooks marked `// fork:`.

## 1. Processes

```
main.js  (MindServer: web page, agent registry, process control)
  ├── src/process/init_agent.js  (agent process: one bot)  ──► Minecraft server
  └── src/process/init_agent.js  (one per profile)         ──► Minecraft server
```

**`main.js`** sets the working folder to the project folder (`src/utils/project_dir.js`), applies environment and command-line overrides to `settings.js`, starts the MindServer, and creates one agent for each entry in `settings.profiles` (or `--profiles`).

**The MindServer** is `src/mindcraft/mindserver.js`, an Express and socket.io server in the same process as `main.js`. `src/mindcraft/mindcraft.js` is its interface for creating, starting and stopping agents. It serves the web page in `src/mindcraft/public/`, keeps the list of agents and their settings, relays messages between bots, records what bots say (`src/mindcraft/firehose.js`) and saves and loads sessions (`src/mindcraft/sessions.js`). It listens on `localhost` only and has no login.

**Agent processes** are spawned by `AgentProcess` in `src/process/agent_process.js`. `src/process/init_agent.js` connects to the MindServer over socket.io, fetches its settings, creates an `Agent` and starts it. `src/agent/mindserver_proxy.js` is the agent's end of the connection: the page sends messages, commands and state requests through it, and the agent sends its chat output back. An agent that loses the connection exits.

**When an agent process exits:**

- Exit code 0, signal `SIGINT`, or a stop that was asked for: it stays stopped.
- Anything else, including a kick or a lost Minecraft connection: it is restarted with its saved history and prompted that it was restarted.
- A process that ran for at least 10 seconds restarts at once. Quicker exits wait 5 seconds, then 10, 20 and so on up to 300, and never give up (`restartDelay` in `src/fork/restart_policy.js`).

## 2. One turn, end to end

```mermaid
flowchart TD
    A[Chat or whisper in game] --> B[agent.js: filter and gather]
    B -->|typed !command| F[commands: run it]
    B --> C[history.js: add turn]
    C --> D[prompter.js: build prompt]
    D --> E[models: call the LLM]
    E -->|command block| F
    E -->|plain reply| H[Say it in chat]
    F --> I[library: skills and world]
    F -->|result| C
```

### The message arrives

`Agent` in `src/agent/agent.js` listens for `whisper` and `chat` events once the bot has spawned. It ignores its own messages, other bots' chat, and, if `only_chat_with` is set, everyone not on that list. Open chat is also ignored while another agent is in the game.

A message that contains a command typed the old way, such as `!stats`, runs that command directly without the model. Other messages are collected for `listen_cooldown` milliseconds (`gatherMessage`) and then go to `handleMessage`, which runs the loop below.

### History

`History.add` in `src/agent/history.js` appends a turn with role `user`, `assistant` or `system`. When there are `max_messages` turns, the oldest three quarters are removed, the model rewrites the summary in `history.memory` to include them, and the removed turns are appended to a file under `histories/`. `History.save` writes the summary and the remaining turns to `memory.json`. A guest's entries are marked as theirs, and a prompt for a guest holds those alone, with no summary or goal ([design/access.md](design/access.md)).

### The prompt

`Prompter.promptConvo` in `src/models/prompter.js` takes the profile's `conversing` text, fills in the placeholders (`replaceStrings`) and sends it as the system prompt with the turns.

| Placeholder | Filled with |
| --- | --- |
| `$NAME`, `$OWNER` | The bot's name; the first entry of `only_chat_with` |
| `$STATS`, `$INVENTORY`, `$ACTION` | Output of the stats, entities and nearby-blocks queries; the inventory; the running action |
| `$COMMAND_DOCS`, `$CODE_DOCS` | Documentation generated from the command list; the skill functions relevant to a coding task |
| `$EXAMPLES` | The `num_examples` profile examples closest to the conversation |
| `$MEMORY`, `$RECALL` | The rolling summary; what long-term memory has to say |
| `$SELF_PROMPT` | The current goal, if there is one |
| `$CONVO`, `$TO_SUMMARIZE`, `$MAX_MEMORY_CHARS` | Used mainly by the summarising prompt |

A **profile** is a JSON file that names the model and holds the prompts, examples and mode switches. The example one is `profiles/jarvis.json`, with placeholders where the account name and hosts go. Keys a profile leaves out come from `profiles/defaults/`: the file named by `base_profile`, over `profiles/defaults/_default.json` (`src/utils/profiles.js`). A key in the profile replaces the default whole; there is no deep merge.

### The model call

`src/models/_model_map.js` loads the classes in `src/models/` and picks one by the profile's `model.api` (or the model name). Each has `sendRequest(turns, systemMessage)`. The example profile uses `src/models/lmstudio.js`, an OpenAI-compatible client that passes the profile's `params` through. If a newer message arrives while the model is writing, `promptConvo` discards the old answer.

### Commands

The model runs a command by ending its reply with a code block labelled `command`:

```command
{"name": "collectBlocks", "params": {"type": "oak_log", "num": 10}}
```

`parseCommandBlock` in `src/agent/commands/index.js` finds the block and `buildCommand` checks the parameters against the command's definition. A bad command is returned to the model as a `system` turn so it can try again. `executeCommand` calls the command's `perform` function. There are two kinds:

- **Queries** (`src/agent/commands/queries.js`) read something and return text.
- **Actions** (`src/agent/commands/actions.js`) change the world. They run through `ActionManager` (`src/agent/action_manager.js`), one at a time; starting one interrupts the current one.

The result is added to history as a `system` turn and the model is asked again. The loop ends on a reply without a command, on a command that returns nothing, or on the `max_commands` limit.

The reply goes out through `routeResponse` and `openChat`: as whispers to the `only_chat_with` players if that list is set, and to a guest only when it answers them; otherwise as open chat.

What is said of a reply is decided in `src/fork/chat.js`:

- A long whisper is split at spaces into parts that each fit one chat message.
- A reply with a command written as a tool call (`<tool_call>`, `<function=`) and no command block is not said. The model is told to write the command block, and asked again.
- Text before a command that answers at once (queries, and the memory, base book, template and access commands) is neither said nor kept in history: the model states the outcome in its next reply. If that reply is empty, the first line of the command's result is said instead. The `*used ...*` note is still shown. Text before an action, `goToPlace` included, is said, as an acknowledgement. It is also said when the turn gets no next reply, as for a player's message while a goal runs.

### Skills

`src/agent/library/skills.js` holds the things the bot can do (moving, digging, placing, crafting, fighting) and `src/agent/library/world.js` the things it can find out. Actions and generated code call both. A function's `/** ... **/` comment is the documentation the model is shown when it writes code.

### Other sources of behaviour

- **Generated code.** With `allow_insecure_coding` on, `!newAction` has `src/agent/coder.js` ask the model for JavaScript, lint it and run it in a sandbox (`src/agent/library/sandbox.js`, with `lockdown.js` and `membrane.js` beside it), with up to five attempts. The code is kept under `action-code/`. A program that ran must log `CHECK PASSED:` or `CHECK FAILED:` after reading its result back: a failed check is another attempt, and a missing one is asked for once (`src/fork/code_check.js`). What the conversing model is told carries the output of every program that ran, and says so when the check failed or was never made.
- **Self-prompter.** `!goal` starts a loop in `src/agent/self_prompter.js` that keeps prompting the model with the goal. It stops after three replies in a row without a command.
- **Modes.** `src/agent/modes.js` holds behaviours that run without the model (self-preservation, self-defence, collecting items and others), checked about every 300 ms; some interrupt a running action. Faster reflexes are in `src/agent/reflexes.js`. What they did reaches the model as a behaviour log with the next message.

## 3. What the fork added

`src/fork/` holds all the fork's code under `src/`. These are all the hooks in upstream source (`git grep -n "// fork" -- src main.js settings.js`):

| Upstream file | What the hook does | Calls into |
| --- | --- | --- |
| `settings.js` | Adds the settings `world` and `long_term_memory` | read by `src/fork/memory/service.js` |
| `src/agent/agent.js` | Opens long-term memory, the base book and access control at start; installs the block guard when the bot is made; tells the model once about a recovery or failed backup; records whose turn it is (`current_speaker`, `current_turn`); hears only owners and guests, by the name the chat line gives; whispers a guest the answers to them; makes a guest's message wait for an answer being written; lets a guest's turn go past one answer while a goal runs; leaves weapon names out of death messages | `src/fork/memory/service.js`, `src/fork/base/book.js`, `src/fork/base/guard.js`, `src/fork/access/service.js`, `src/fork/access/death.js` |
| `src/agent/coder.js` | Holds a program that ran to checking its result, and reports every program that ran | `src/fork/code_check.js` |
| `src/agent/commands/index.js` | Appends the fork's commands to the command list; checks every command against what a guest may run before it runs, and records who an action it starts is for | `src/fork/commands/index.js`, `src/fork/access/service.js` |
| `src/agent/library/skills.js` | `collectBlock` says when it left blocks alone because a protected zone keeps them; walks and `useDoor` know iron doors | `src/fork/base/guard.js`, `src/fork/doors.js` |
| `src/agent/mindserver_proxy.js` | A command picked in the web page is marked as the operator's, with an owner's rights | `src/agent/agent.js` (`runUserCommand`) |
| `src/agent/self_prompter.js` | A goal whose step was refused because of a guest's words waits for an owner | `src/fork/access/service.js` |
| `src/agent/history.js` | Archives every turn; replaces `memory.json` whole (write, sync, rename); marks a guest's entries, and gives a guest's prompt those alone | `src/fork/memory/service.js` (through `agent.memory`), `src/fork/access/service.js` (through `agent.access`) |
| `src/models/prompter.js` | Sends `conversing_context` after the turns; warns about changing placeholders left in `conversing`; adds `$OWNER`, `$BASE` and `$RECALL`; leaves `$MEMORY` and `$SELF_PROMPT` empty for a guest | `src/fork/prompt_layout.js`, `src/fork/base/book.js`, `src/fork/access/service.js` |
| `src/process/agent_process.js` | Delays restarts after quick exits and cancels a pending one on stop or manual start | `src/fork/restart_policy.js` |
| `src/utils/mcdata.js` | Reads `minecraft_version` when the bot is made; sends end-of-tick packets; throttles movement packets without holding back a teleport's answer | `src/fork/tick_end.js`, `src/fork/position_throttle.js` |

Not every change outside `src/` has a marker. The full list of changed upstream files is `fork/deviations.json`.

### Doors, and iron doors: `src/fork/doors.js`

The pathfinder (its patch, `patches/`) opens on its way every door, fence gate and trapdoor a hand can open, wooden or copper. It knows them by name: the package's own list of interactable blocks is older than many of them. The `door_closing` mode shuts them behind the bot, and when idle shuts any left open within 10 blocks. A hand does not move an iron door, so `ironDoorMoves` teaches every pathfinder `Movements` that a step through one is possible only with a control on the side the bot comes from. A button or lever is looked for up to two blocks out and to either side of the door, only when a search meets an iron door. The path's step carries the control, and the patched pathfinder has `useControl` press it and wait for the door before walking on. A pressure plate in front of the door is planned by the patch itself.

A control that did not open the door is left alone for a minute (a lever is put back). A lever that did is left switched, and the bot says so. Nothing is dug or placed for this, so a guest's errand may do it. Iron trapdoors are not handled. No walk digs an iron door; one with no control is a wall, and a walk that may dig can still dig round it.

### Prompt layout: `src/fork/prompt_layout.js`

A model server such as llama.cpp can reuse its work on the part of a prompt that has not changed. A profile may therefore put everything that changes each turn (state, inventory, examples, recall, goal) in `conversing_context`. `withContext` adds it as a last `system` turn after the conversation, so the system prompt stays identical between turns until the rolling summary in `$MEMORY` is rewritten, or left out for a guest. Measurements are in [design/model-latency.md](design/model-latency.md).

### Long-term memory: `src/fork/memory/`

- `store.js` (`MemoryStore`) is the SQLite database: memories, the conversation archive, a job log, search, backups and recovery. Beside it, `schema.js` holds the migrations, `rank.js` the ranking, and `sqlite.js` is the only file that imports `node:sqlite`.
- `embedder.js` calls an Ollama-compatible embedding endpoint, and `embed_fill.js` fills in missing vectors. The profile's `memory_embedding` configures it; without one, recall uses words and places.
- `service.js` (`AgentMemory`) is what the agent owns, as `agent.memory`. Its methods do not throw: if memory fails, the bot carries on without it. `archiveTurn` records turns, and `recallFor` returns the text for `$RECALL`: pinned memories and those that bear on the last thing a player said (`recall.js`). It waits at most 1.5 seconds for an embedding.
- The `world` setting names the world a run is in. Places, events and anything with a position belong to that world, as do archived turns; other memories hold in every world.

The design, including parts not built yet, is in [design/memory.md](design/memory.md).

### The base book and the block guard: `src/fork/base/`

- `book.js` (`BaseBook`, `agent.base`) keeps named places, zones and standing rules in one JSON file per world, `bots/<name>/base/<world>.json`. It may be edited by hand: it is read again before every change, replaced whole on every save, and never written over when it can't be understood. `digest` is what `$BASE` puts in the prompt.
- `zones.js` is the pure part of the guard: which zones hold a position, and whether a block may be dug or placed there, with the exceptions for the work of a farm, lumber, mine or build zone.
- `guard.js` (`installGuard`) wraps the bot's own block-changing functions (`dig`, the placing functions, tools and buckets used on blocks), so that commands, skills, plugins and generated code are all bound, and filters the pathfinder's moves so that no step digs or places in a protected zone. A book that can't be read protects everything.

See [design/base-book.md](design/base-book.md) and [design/guard.md](design/guard.md).

### Access control: `src/fork/access/`

- `service.js` (`Access`, `agent.access`) decides who is heard, whose turn a command belongs to, and whether it may run. Owners are the names in `only_chat_with`; with none, it is off and upstream's behaviour stands.
- `store.js` keeps the guests and their expiry in `bots/<name>/access.json`. `policy.js` classifies every command as allowed for guests or not; one that is missing is refused for guests, and a unit test fails until it is classified.
- `work.js` records who asked for the running action, so that a guest cannot stop the owner's work and a revoke stops only the guest's.
- The check sits in `executeCommand`, which every command passes.

See [design/access.md](design/access.md).

### Commands: `src/fork/commands/`

`memory.js` defines `!remember`, `!recall`, `!forget` and `!pin`. `templates.js` defines `!captureTemplate`, `!listTemplates`, `!describeTemplate`, `!compareTemplate` and `!deleteTemplate`. `base.js` defines `!rememberPlace`, `!goToPlace`, `!forgetPlace`, `!protectArea`, `!markZone`, `!allowArea`, `!unmarkZone`, `!addRule`, `!removeRule`, `!setSource`, `!removeSource`, `!sources`, `!permissionsAt` and `!baseInfo`. `access.js` defines `!allowUser`, `!revokeUser` and `!whoCanTalk`. `index.js` joins them into `forkCommands`. All of them are treated as queries.

### Structure templates: `src/fork/templates/`

A template is a build recorded block by block, relative to its lowest corner. `template.js` has the pure functions that capture, describe and compare one; `library.js` saves them as JSON files and validates names before they reach a path. Building from a template is not implemented. See [design/structures.md](design/structures.md).

### End-of-tick packets: `src/fork/tick_end.js`

Mineflayer does not send the `tick_end` packet. Servers from 26.2 kick a client that sends two positions without one between them. `sendTickEnds` adds the packet when the protocol in use has it.

### The position throttle: `src/fork/position_throttle.js`

Upstream holds back a movement packet that follows another within 50 ms. Its own version could drop the packet that answers a teleport, and behind the bridge a server from 26.3 on then ignores the bot's movement and its clicks on blocks. This one never holds a teleport's answer, and of the packets it holds the newest wins. See [design/server-bridge.md](design/server-bridge.md).

### Restart policy: `src/fork/restart_policy.js`

The delay rule in section 1, kept free of timers and I/O so that it can be tested alone.

## 4. Settings and files

### How settings reach an agent

1. `settings.js` holds the defaults.
2. `main.js` overrides them from environment variables (`SETTINGS_JSON`, a JSON object, can set any of them; a few have variables of their own) and from `--profiles`.
3. `createAgent` copies them, with the parsed profile, into the MindServer's registry.
4. The agent process asks for them and stores them in `src/agent/settings.js`.

Code that runs in an agent process imports `src/agent/settings.js`, not the root `settings.js`.

The web page knows only the settings listed in `src/mindcraft/public/settings_spec.json`. `world` and `long_term_memory` are not listed, and the MindServer drops unlisted keys when the page creates an agent (the page's "apply settings" sends only listed ones too). Such an agent has no `world`, so it runs without long-term memory.

API keys come from `keys.json` in the project folder, or else from environment variables of the same name (`src/utils/keys.js`). The memory embedder's key is `EMBEDDING_API_KEY` unless `memory_embedding.key_name` says otherwise. Never commit keys.

### Files written at run time

Each bot writes under `bots/<name>/`:

| Path under `bots/<name>/` | Holds |
| --- | --- |
| `memory.json` | The rolling summary, the turns in context, the goal and timers |
| `histories/` | Turns that have left the context |
| `memory.db` (with `-wal` and `-shm`) | Long-term memory |
| `backups/` | Daily database backups (14 days kept) and copies made before a migration |
| `templates/` | Structure templates |
| `base/<world>.json` | The base book of each world |
| `access.json` | The guests the owner has let in, and until when |
| `action-code/` | Generated code |
| `logs/` | Every prompt and answer, when `log_all_prompts` is on |
| `screenshots/` | Images taken for the vision model |
| `output.log` | The agent process's console output, appended across restarts |
| `last_profile.json` | The profile as merged with its defaults |

The MindServer writes `bots/firehose.jsonl` and saved sessions under `sessions/`. A session holds a plain copy of each bot's folder, and loading it makes `bots/<name>/` match the copy, long-term memory and backups included.

**Two processes must never open one memory database file.** Do not run two agents with the same name from the same folder, and do not open a live `memory.db` with another program. Opening a store can move a damaged file aside and restore a backup over it.

## 5. Tests and checks

| Kind | Where | What it needs | Run |
| --- | --- | --- | --- |
| Unit | `tests/unit/` | Nothing | `npm test` |
| In-world | `tests/agent/` | A Minecraft test world with cheats; uses the scripted model in `src/models/mock.js` | `npm run test:agent` |
| Challenges | `tests/challenges/` | A Paper server with RCON | `npm run challenge` |

Details are in [tests/README.md](../tests/README.md). The in-world tests build in the world, so never point them at a real server. `npm run check` runs the unit tests and lints the files the fork added; CI (`.github/workflows/ci.yml`) runs it. On a workstation without the dependencies, `tools/check.sh` runs the same checks in the test container and adds shellcheck.

**Fork deviations.** Changing, deleting or renaming a file that exists upstream requires an entry with a reason in `fork/deviations.json`, so that an upstream merge knows where to expect conflicts. `tests/unit/fork_deviations.test.js` fails on a missing or stale entry. New files need none.

## 6. Where to make a change

| I want to... | Look at or add |
| --- | --- |
| Add a command | A new object in `src/fork/commands/` (a new file is added to its `index.js`), with unit tests, and a line in `POLICY` in `src/fork/access/policy.js` saying whether a guest may run it. Its docs reach the model automatically. Fork commands count as queries: one that moves the bot must run through `agent.actions.runAction`, and `isAction` in `src/agent/commands/index.js` will not know it is an action |
| Add a prompt placeholder | `replaceStrings` in `src/models/prompter.js`, above the `$RECALL` block, which stays last. If it changes between turns, add it to `PER_TURN` in `src/fork/prompt_layout.js` and use it in `conversing_context` |
| Change how the bot talks | `profiles/jarvis.json`; see [design/persona.md](design/persona.md) |
| Remember a new kind of thing | `KINDS` in `src/fork/memory/store.js` and the `kind` description in `src/fork/commands/memory.js`. If it has a location, also look at `PLACED_KINDS` and `VISIBLE` in the store. A new table or column is a new migration at the end of `MIGRATIONS` in `src/fork/memory/schema.js`; never edit a released one |
| Change how the bot moves or builds | Upstream `src/agent/library/skills.js` (also `src/agent/library/world.js` and `src/agent/modes.js`). Mark the change `// fork:` and add a deviation entry |
| Add a setting | `settings.js`, and `src/mindcraft/public/settings_spec.json` or the web page will drop it. Read it from `src/agent/settings.js`. If a wrong value could do harm in deployment, check it in `deploy/check-settings.cjs`. Add deviation entries |
| Support another model backend | A class in `src/models/` with a static `prefix` |

## Deployment

The bot runs in a dedicated Linux container under systemd, without Docker. ViaProxy, as a second service, translates between the bot's client version and the newer Minecraft server. `deploy/deploy.sh` pushes a git ref to the container, builds a release and restarts the bot. Addresses and keys live in the container's own config, not in this repository. See [deploy/README.md](../deploy/README.md).

## Design pages

- [design/memory.md](design/memory.md): what long-term memory keeps, how it saves and recalls, and how it is kept safe.
- [design/structures.md](design/structures.md): remembering structures as templates and building from them.
- [design/base-book.md](design/base-book.md): the book of places, zones and standing rules.
- [design/guard.md](design/guard.md): what is refused inside a protected zone, and what is not covered.
- [design/access.md](design/access.md): owners, guests, and where each rule is enforced.
- [design/server-bridge.md](design/server-bridge.md): joining a newer server through ViaProxy.
- [design/model-latency.md](design/model-latency.md): the model host, measured turn times and the prompt layout.
- [design/persona.md](design/persona.md): how the example persona speaks and behaves.
- [design/travel.md](design/travel.md): a design for travel between dimensions; not built.
- [roadmap.md](roadmap.md): decisions, fork policy and milestones.
