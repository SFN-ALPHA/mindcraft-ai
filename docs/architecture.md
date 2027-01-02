# Architecture

This is a fork of Mindcraft `v0.2.0`. A Node.js program connects a Minecraft client, built on the [Mineflayer](https://github.com/PrismarineJS/mineflayer) library, to a language model. Players talk to the bot in game chat. The model answers and acts by writing commands, and JavaScript functions carry them out.

Three things to know first:

- `main.js` starts one web server process, and each bot runs in a child process of it.
- A turn goes `src/agent/agent.js` → `src/models/prompter.js` → the model → `src/agent/commands/index.js` → `src/agent/library/`.
- What the fork added under `src/` is in `src/fork/`. Upstream files reach it through small hooks marked `// fork:`.

## 1. Processes

In the diagrams, grey is upstream's code, teal is the fork's, orange is a safety check made in code, and blue is outside the program.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart LR
    main[main.js<br/>MindServer: web page,<br/>agent registry, process control]
    pres[Presence watch<br/>src/fork/presence/]
    a1[init_agent.js<br/>agent process: one bot]
    a2[init_agent.js<br/>one per profile]
    mc[(Minecraft server)]
    pres -- start, stop --> main
    main -- spawns --> a1
    main -- spawns --> a2
    a1 <--> mc
    a2 <--> mc
    pres -. status ping:<br/>who is online? .-> mc

    classDef fork fill:#0b7285,stroke:#08545f,color:#fff
    classDef upstream fill:#5c6670,stroke:#3f474e,color:#fff
    classDef data fill:#2b7a4b,stroke:#1d5534,color:#fff
    classDef outside fill:#4c5bb5,stroke:#37438a,color:#fff
    classDef safety fill:#b4540a,stroke:#7f3a05,color:#fff
    class main,a1,a2 upstream
    class pres fork
    class mc outside
```

**`main.js`** sets the working folder to the project folder (`src/utils/project_dir.js`), applies environment and command-line overrides to `settings.js`, starts the MindServer, and creates one agent for each entry in `settings.profiles` (or `--profiles`).

**The MindServer** is `src/mindcraft/mindserver.js`, an Express and socket.io server in the same process as `main.js`. `src/mindcraft/mindcraft.js` is its interface for creating, starting and stopping agents. It serves the web page in `src/mindcraft/public/`, keeps the list of agents and their settings, relays messages between bots, records what bots say (`src/mindcraft/firehose.js`) and saves and loads sessions (`src/mindcraft/sessions.js`). It listens on `localhost` only and has no login.

**Agent processes** are spawned by `AgentProcess` in `src/process/agent_process.js`. `src/process/init_agent.js` connects to the MindServer over socket.io, fetches its settings, creates an `Agent` and starts it. `src/agent/mindserver_proxy.js` is the agent's end of the connection: the page sends messages, commands and state requests through it, and the agent sends its chat output back. An agent that loses the connection exits.

**When an agent process exits:**

- Exit code 0, signal `SIGINT`, or a stop that was asked for: it stays stopped.
- Anything else, including a kick or a lost Minecraft connection: it is restarted with its saved history and prompted that it was restarted.
- A process that ran for at least 10 seconds restarts at once. Quicker exits wait 5 seconds, then 10, 20 and so on up to 300, and never give up (`restartDelay` in `src/fork/restart_policy.js`).

With presence on (`src/fork/presence/`, off by default), an agent's life looks like this. Without it, the agent starts with the service and never waits.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Waiting: service starts
    Waiting --> InGame: an owner joins
    InGame --> Waiting: no owner for 180 s
    InGame --> Restarting: crash, kick or lost connection
    Restarting --> InGame: at once, or after 5 to 300 s
    InGame --> Stopped: a stop was asked for
    Stopped --> InGame: an owner joins, or a start from the web page
    Waiting: Waiting, out of the game
    InGame: In the game
    Restarting: Waiting to restart
    Stopped: Stopped
```

## 2. One turn, end to end

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart TD
    A([Chat or whisper in game]) --> AC{Access: is this<br/>speaker heard?}
    AC -- yes --> B[agent.js: filter and gather]
    B --> C[history.js: add turn]
    C --> D[prompter.js: build prompt]
    D --> E[models: call the LLM]
    E -->|command block| P{Access: may this<br/>speaker run it?}
    P -- yes --> F[commands: run it]
    F --> I[library: skills and world]
    I --> G{Block guard: may a<br/>block change here?}
    G -- yes --> W[(Minecraft world)]
    AC -- no --> X([Ignored])
    R[Recall, base book,<br/>thinking depth, prompt layout] --> D
    E -->|plain reply| H[chat.js: pace it, say it]
    F -.->|result, or the refusal| C
    B -.->|typed !command| P

    classDef fork fill:#0b7285,stroke:#08545f,color:#fff
    classDef upstream fill:#5c6670,stroke:#3f474e,color:#fff
    classDef data fill:#2b7a4b,stroke:#1d5534,color:#fff
    classDef outside fill:#4c5bb5,stroke:#37438a,color:#fff
    classDef safety fill:#b4540a,stroke:#7f3a05,color:#fff
    class B,C,D,E,F,I upstream
    class R,H fork
    class AC,P,G safety
    class A,X,W outside
```

### The message arrives

`Agent` in `src/agent/agent.js` listens for `whisper` and `chat` events once the bot has spawned. It ignores its own messages, other bots' chat, and, if `only_chat_with` is set, everyone not on that list. Open chat is also ignored while another agent is in the game.

A message that contains a command typed the old way, such as `!stats`, runs that command directly without the model. Other messages are collected for `listen_cooldown` milliseconds (`gatherMessage`) and then go to `handleMessage`, which runs the loop below.

### History

`History.add` in `src/agent/history.js` appends a turn with role `user`, `assistant` or `system`. When there are `max_messages` turns, the model rewrites the summary in `history.memory` to include the oldest three quarters, in a quiet moment after the answer (`src/fork/history_compaction.js`): until it has, they stay in the conversation, and then they are removed and appended to a file under `histories/`. A request somebody waits for aborts it; only at `max_messages + 15` turns is it waited for. `History.save` writes the summary and the remaining turns to the world's `history/<world>.json` (`memory.json` without a world; `src/fork/world_files.js`). A guest's entries are marked as theirs, and a prompt for a guest holds those alone, with no summary or goal ([design/access.md](design/access.md)).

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
- Text before a command that answers at once (queries, and the memory, base book, template and access commands) is neither said nor kept in history: the model states the outcome in its next reply. If that reply is empty, the first line of the command's result is said instead. The `*used ...*` note is still shown. Text before an action, `goToPlace` and the storage runs included, is said, as an acknowledgement. It is also said when the turn gets no next reply, as for a player's message while a goal runs.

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
| `src/agent/agent.js` | Opens long-term memory, the base book, the storage registry and access control at start; installs the block guard when the bot is made and has the registry watch the chests that are closed; keeps meals out of a window that is in use; tells the model once about a recovery or failed backup; records whose turn it is (`current_speaker`, `current_turn`); hears only owners and guests, by the name the chat line gives; whispers a guest the answers to them; makes a guest's message wait for an answer being written; lets a guest's turn go past one answer while a goal runs; leaves weapon names out of death messages; paces chat and whispers; holds back the text ahead of a command that answers at once, and asks again for a command written as a tool call; gives each turn a thinking depth, and starts keeping the model loaded | `src/fork/memory/service.js`, `src/fork/base/book.js`, `src/fork/base/guard.js`, `src/fork/storage/service.js`, `src/fork/hands.js`, `src/fork/access/service.js`, `src/fork/access/death.js`, `src/fork/chat.js`, `src/fork/thinking/service.js` |
| `src/agent/action_manager.js` | A stop can be told to end one action only, so that it does not end the next; each action's time limit starts clean | Nothing: the fix is in the file |
| `src/agent/combat.js` | A passing blow draws no weapon while a window is open or on its way | `src/fork/hands.js` |
| `src/agent/coder.js` | Holds a program that ran to checking its result, and reports every program that ran | `src/fork/code_check.js` |
| `src/agent/commands/index.js` | Appends the fork's commands to the command list; checks every command against what a guest may run before it runs, and records who an action it starts is for; `isAction` counts the fork's commands that move the bot; item counts may name one kind of an item as `name#tag` | `src/fork/commands/index.js`, `src/fork/access/service.js` |
| `src/agent/library/skills.js` | `collectBlock` says when it left blocks alone because a protected zone keeps them; walks and `useDoor` know iron doors; copper chests count as chests; a barrel opens with a block on it; `openChest` takes a walk of the caller's own; a fight goes on when no weapon can be drawn because a window is in use; a smelt is waited for while the furnace is getting on with it | `src/fork/base/guard.js`, `src/fork/doors.js`, `src/fork/storage/containers.js`, `src/fork/hands.js` |
| `src/agent/library/world.js` | Names the biome from the list the server sends | `src/fork/biomes.js` |
| `src/agent/commands/target.js` | The chest commands take a copper chest | `src/fork/storage/containers.js` |
| `src/agent/mindserver_proxy.js` | A command picked in the web page is marked as the operator's, with an owner's rights | `src/agent/agent.js` (`runUserCommand`) |
| `src/agent/self_prompter.js` | A goal whose step was refused because of a guest's words waits for an owner | `src/fork/access/service.js` |
| `src/agent/history.js` | Archives every turn; replaces `memory.json` whole (write, sync, rename); marks a guest's entries, and gives a guest's prompt those alone; has the summary written when the model is not needed | `src/fork/memory/service.js` (through `agent.memory`), `src/fork/access/service.js` (through `agent.access`), `src/fork/history_compaction.js` |
| `src/models/prompter.js` | Sends `conversing_context` after the turns; warns about changing placeholders left in `conversing`; adds `$OWNER`, `$BASE` and `$RECALL`; leaves `$MEMORY` and `$SELF_PROMPT` empty for a guest; gives each model call a thinking depth, which a newer message or a stop aborts | `src/fork/prompt_layout.js`, `src/fork/base/book.js`, `src/fork/access/service.js`, `src/fork/thinking/service.js` |
| `src/models/lmstudio.js` | With a `thinking` block in the profile, streams the request at the depth of the call | `src/fork/thinking/service.js` |
| `src/process/agent_process.js` | Delays restarts after quick exits and cancels a pending one on stop or manual start | `src/fork/restart_policy.js` |
| `src/utils/mcdata.js` | Reads `minecraft_version` when the bot is made; sends end-of-tick packets; throttles movement packets without holding back a teleport's answer; loads the armor manager so that a refused equip is not left unhandled | `src/fork/tick_end.js`, `src/fork/position_throttle.js`, `src/fork/hands.js` |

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

- `book.js` (`BaseBook`, `agent.base`) keeps named places, zones, standing rules and sources (which place or zone a resource comes from) in one JSON file per world, `bots/<name>/base/<world>.json`. It may be edited by hand: it is read again before every change, replaced whole on every save, and never written over when it can't be understood. `digest` is what `$BASE` puts in the prompt.
- `zones.js` is the pure part of the guard: which zones hold a position, and whether a block may be dug or placed there. `farm`, `lumber`, `mine` and `build` zones are work areas: inside protected ground each allows its own work and no more, so that the base can stay protected and still be lived in.
- `guard.js` (`installGuard`) wraps the bot's own block-changing functions (`dig`, the placing functions, tools and buckets used on blocks), so that commands, skills, plugins and generated code are all bound, and filters the pathfinder's moves so that no step digs or places in a protected zone. A book that can't be read protects everything.
- Zone or not, no path digs through a block that holds things (`HOLDS_THINGS` in `guard.js`: chests, barrels, furnaces, hoppers and the like), because what is in it would lie on the floor.

See [design/base-book.md](design/base-book.md) and [design/guard.md](design/guard.md). Work areas and sources are described in [design/supply.md](design/supply.md).

### Access control: `src/fork/access/`

- `service.js` (`Access`, `agent.access`) decides who is heard, whose turn a command belongs to, and whether it may run. Owners are the names in `only_chat_with`; with none, it is off and upstream's behaviour stands.
- `store.js` keeps the guests and their expiry in `bots/<name>/access.json`. `policy.js` classifies every command as allowed for guests or not; one that is missing is refused for guests, and a unit test fails until it is classified.
- `work.js` records who asked for the running action, so that a guest cannot stop the owner's work and a revoke stops only the guest's.
- The check sits in `executeCommand`, which every command passes.

See [design/access.md](design/access.md).

### Commands: `src/fork/commands/`

`memory.js` defines `!remember`, `!recall`, `!forget` and `!pin`. `templates.js` defines `!captureTemplate`, `!listTemplates`, `!describeTemplate`, `!compareTemplate` and `!deleteTemplate`. `template_edit.js` defines the commands that design and change a template, and `!checkTemplate`. `base.js` defines `!rememberPlace`, `!goToPlace`, `!forgetPlace`, `!protectArea`, `!markZone`, `!allowArea`, `!unmarkZone`, `!addRule`, `!removeRule`, `!setSource`, `!removeSource`, `!sources`, `!permissionsAt` and `!baseInfo`. `access.js` defines `!allowUser`, `!revokeUser` and `!whoCanTalk`. `build.js` defines `!placeExact`, `!identifyBuild`, `!findSite`, `!repairPlan` and `!repairBuild`. `study.js` defines `!pointedAt`, `!studyBuild`, `!studyBox`, `!studyAnswer`, `!studyInfo`, `!studySave` and `!studyCancel`. `thinking.js` defines `!think`, `!thoughts` and `!thought`. `storage.js` defines the chest room's commands, listed in [design/storage.md](design/storage.md#the-commands). `index.js` joins them into `forkCommands`. They are treated as queries, except those named in `SLOW_FORK_COMMANDS` (`src/fork/chat.js`), which move the bot and count as actions.

### Structure templates: `src/fork/templates/`

A template is a build recorded block by block, relative to its lowest corner. The bot can capture one, learn one with the owner, import the game's own, design or change one, and work out what a damaged building needs; `src/fork/build/` does the placing. Apart from the files on disk, all of this is pure: the world is only read through a `readBlock` function.

- **Record and compare.** `template.js` captures, describes and compares a template. `library.js` saves them as JSON files and validates names before they reach a path.
- **Learning a build with the owner.** A box in the world holds ground and trees besides the build, and only the owner knows what belongs. `analyse.js` sorts the blocks into built, surroundings and in doubt, using `natural.js` (which blocks occur by themselves) and `scene.js` (clumps, ground, enclosed space, trees). `doubts.js` turns the doubts into a few questions and applies the answers. `readback.js` says what will be saved and keeps the facts a copy will need. `study.js` holds the one study in memory between turns. The command refuses the model's save until the owner has spoken since the read back.
- **The game's own structures.** `jar.js` finds the structure files in a server jar and `structure_nbt.js` turns one into a template. `tools/import-structures.js` is the tool. The files are Mojang's: nothing read from a jar, converted or not, is added to this repository.
- **Repair.** `fit.js` says which template a damaged build is and how it is turned (`rotate.js` does the quarter turns). `repair.js` lists the ground to fill, the blocks to place in a buildable order, the materials, and what differs and is left alone.
- **Designing and changing.** `edit.js` holds the edits (a box, a layer from rows of symbols, one block for another, the size, a turn) and the check for mistakes; each returns a new template with counts of what changed. The check asks `build/placement.js` what the builder cannot place, so there is one decision, not two tables. The commands are in `commands/template_edit.js`.

See [design/structures.md](design/structures.md).

### Thinking depth and chat pacing: `src/fork/thinking/`, `src/fork/chat.js`

A reply takes seconds and a plan can take much longer, so the depth of thought follows the task. It is on only when the profile has a `thinking` block, which also holds each level's request fields.

- `depth.js` (pure) picks `quick`, `normal`, `deep` or `deepest` from plain signals: the owner's words, the command just run, `!think`, and failures. A guest never gets more than `normal`.
- `request.js` streams the request, so that the thinking can be followed and an answer nobody will read can be cut off. That frees the model's single slot.
- `service.js` (`Thinking`, `prompter.thinking`) ties these to turns: it says that a long think is running, sends only the short form of a long answer to the chat, and aborts on a newer message or a stop. `text.js` (pure) cuts that short form.
- `notes.js` keeps the full text, which `!thoughts` and `!thought` read back.
- `warm.js` pings the model while an owner is in the game, because a server that unloads an idle model makes the next answer slow.
- `chat.js` queues all chat and whispers: six at once, then one every 1.1 seconds, or the server kicks the bot for spam. Whispers waiting for one player share a packet where they fit.

See [design/thinking.md](design/thinking.md).

### Storage: `src/fork/storage/`

The record of the chest room: which chests there are, how they are labelled, what was in them at the last count, and what should be kept in stock. Where an item goes is decided by rules in code, not by the model.

- `registry.js` (`StorageRegistry`, `agent.storage`) keeps one JSON file per world, with the same habits as the base book. `service.js` opens it for the agent and records every registered chest that is closed, whatever opened it.
- `labels.js` says what a word on a sign or in a request means, from `categories.json` and `themes.json`. `meaning.js` says what a chest's label means: an item in a frame is judged against what was counted.
- `plans.js` picks where items go and come from. `moves.js` plans the walks to count, tidy and move. Plans change nothing.
- `room.js` divides a large room into sections by where the chests are. `patterns.js` suggests what an unlabelled chest is for.
- `report.js` and `overview.js` put the record into short text.
- `containers.js` is the one definition of which blocks are chests and barrels.
- `world.js` finds containers and their labels, counts them, and opens them to move items. It neither digs nor places.
- `stacks.js` moves exact stacks, slot by slot, on all a stack carries, and counts nothing as moved until the server has sent the window back. `carry.js` walks a plan or an audit over many chests and remembers what is carried for it.
- `src/fork/hands.js` keeps equipping, dropping and eating out of a window that is in use, since mineflayer would send those clicks into it.

See [design/storage.md](design/storage.md).

### Supply: `src/fork/supply/`

What it takes to end up with a list of items: the steps in order, what comes out of which chest, what to gather and where, and what is missing. The planner only proposes; `!materialsPlan` shows the plan and `!getMaterials` carries it out.

- `materials.js` (`materialsPlan`, `progress`) makes the plan, and `order.js` puts its steps in the order they can be done.
- `recipes.js` reads recipes and drops from the `minecraft-data` instance it is given, and holds what that lacks (furnace recipes, fuel values).
- `plan_text.js` writes the plan as short numbered lines.
- `run.js` is the job's loop: it does the first step of the plan, plans again from what is carried, and judges each step by the inventory. What does the steps is handed in, so the loop needs no game; the real actions are in `commands/supply.js`.

See [design/supply.md](design/supply.md).

### Patrol: `src/fork/patrol/`

Routes over an area, worked out by code because steering step by step would take a model turn every few blocks. The routes are pure logic; a job walks them and reports what it sees, and the model decides what to do about it. The commands are in `src/fork/commands/patrol.js`.

- `area.js` turns an area into the cells the bot can walk to and back from, and finds paths between them. The world reaches it only as a `standAt` function.
- `routes.js` makes one route per pattern (perimeter, lawnmower, spiral, waypoint round, random, frontier), with a line to tell the owner.
- `coverage.js` records what of an area has been seen, and turns it into plain data for saving.
- `ground.js` reads the `standAt` function from the loaded world. `walk.js` walks a route, `watch.js` says what was seen at a point, and `record.js` keeps the one record per bot that a later call goes on from.
- The route is walked with `walkCarefully` of `src/fork/walk.js`, shared with the chest room, which neither digs, places nor tramples.

See [design/patrol.md](design/patrol.md).

### End-of-tick packets: `src/fork/tick_end.js`

Mineflayer does not send the `tick_end` packet. Servers from 26.2 kick a client that sends two positions without one between them. `sendTickEnds` adds the packet when the protocol in use has it.

### The position throttle: `src/fork/position_throttle.js`

Upstream holds back a movement packet that follows another within 50 ms. Its own version could drop the packet that answers a teleport, and behind the bridge a server from 26.3 on then ignores the bot's movement and its clicks on blocks. This one never holds a teleport's answer, and of the packets it holds the newest wins. See [design/server-bridge.md](design/server-bridge.md).

### Restart policy: `src/fork/restart_policy.js`

The delay rule in section 1, kept free of timers and I/O so that it can be tested alone.

### The loop watchdog: `src/fork/loop_watch.js`

A held event loop answers nothing: the server times the bot out, and nothing in the log says what ran. The agent process counts a heartbeat every 250 ms where a worker thread (`loop_watch_worker.js`) can read it. When none has come for `held_ms`, the worker attaches an inspector session to the main thread, pauses it, reads the stack and resumes, then writes `Loop held:` lines to stderr. It does so again at 10 s and 30 s of the same hold, and starts on a new hold at most once a minute. When the loop is back, the main thread says how long it was held. A thread inside a native call cannot be paused, so it gets a line without a stack, as does a capture that a busy machine did not finish in 2 s. No session exists while the loop is healthy, and no port is opened. The profile's block is `loop_watch: { "enabled": true, "held_ms": 3000 }`, on by default.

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
| `history/<world>.json` | The rolling summary, the turns in context, the goal and timers of each world; `memory.json` without a world |
| `scaffold/<world>.json`, `patrol/<world>.json` | The temporary blocks and the patrol of each world ([design/memory.md](design/memory.md#more-than-one-world)) |
| `histories/` | Turns that have left the context |
| `memory.db` (with `-wal` and `-shm`) | Long-term memory |
| `backups/` | Daily database backups (14 days kept) and copies made before a migration |
| `templates/` | Structure templates, captured, studied or imported. Deleted ones go to `templates/.trash/` |
| `base/<world>.json` | The base book of each world |
| `thoughts/<world>.json` | The newest 30 long thoughts of each world |
| `storage/<world>.json` | The storage record of each world |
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
| Add a command | A new object in `src/fork/commands/` (a new file is added to its `index.js`), with unit tests, and a line in `POLICY` in `src/fork/access/policy.js` saying whether a guest may run it. Its docs reach the model automatically. A fork command that moves the bot must run through `agent.actions.runAction` and be named in `SLOW_FORK_COMMANDS` in `src/fork/chat.js`, which `isAction` reads; the others count as queries |
| Add a prompt placeholder | `replaceStrings` in `src/models/prompter.js`, above the `$RECALL` block, which stays last. If it changes between turns, add it to `PER_TURN` in `src/fork/prompt_layout.js` and use it in `conversing_context` |
| Change how the bot talks | `profiles/jarvis.json`; see [design/persona.md](design/persona.md) |
| Change how deep the model thinks | The `thinking` block of the profile for the request fields; the word lists and `THINK_AFTER` in `src/fork/thinking/depth.js` for which level |
| Change what counts as part of a build | `src/fork/templates/natural.js` |
| Remember a new kind of thing | `KINDS` in `src/fork/memory/store.js` and the `kind` description in `src/fork/commands/memory.js`. If it has a location, also look at `PLACED_KINDS` and `VISIBLE` in the store. A new table or column is a new migration at the end of `MIGRATIONS` in `src/fork/memory/schema.js`; never edit a released one |
| Change how the bot moves or builds | Upstream `src/agent/library/skills.js` (also `src/agent/library/world.js` and `src/agent/modes.js`). Mark the change `// fork:` and add a deviation entry |
| Add a setting | `settings.js`, and `src/mindcraft/public/settings_spec.json` or the web page will drop it. Read it from `src/agent/settings.js`. If a wrong value could do harm in deployment, check it in `deploy/check-settings.cjs`. Add deviation entries |
| Support another model backend | A class in `src/models/` with a static `prefix`. Thinking depth works only where the class hands its request to `currentCall`, as `lmstudio.js` does |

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
- [design/thinking.md](design/thinking.md): how deep the model thinks, what is said meanwhile, and keeping it loaded.
- [design/storage.md](design/storage.md): the record of the chest room and its rules.
- [design/supply.md](design/supply.md): work areas, sources and the materials plan.
- [design/patrol.md](design/patrol.md): patrol and search routes.
- [design/travel.md](design/travel.md): a design for travel between dimensions; not built.
- [roadmap.md](roadmap.md): decisions, fork policy and milestones.
