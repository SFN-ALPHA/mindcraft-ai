# mindcraft-ai

**A long-lived AI helper for a Minecraft survival world.** It joins your server as a player, takes orders from you in chat, remembers what you tell it, looks after your base, and runs on a model you host yourself.

It is a fork of [Mindcraft](https://github.com/mindcraft-bots/mindcraft), narrowed from a research platform for many models and many bots into one dependable companion for one owner.

> **Status:** in daily use on a private family server (Minecraft 26.4, a local 35B-class model) since January 2027, and under active development. Expect it to change.

```text
you   This spot is home. Keep everything around it safe.
bot   Saved as "home", sir, and the ground around it is protected. I will not dig or build there.

you   Let Alex ask you for things for an hour.
bot   Alex may make requests for the next 60 minutes, sir.

you   Where did I say the iron was?
bot   East of the second ladder in the mine, sir. You told me on Tuesday.
```

*An illustration. The butler is one persona, defined in a profile you can rewrite.*

## In action

![A small oak hut with a door and a window, and the bot standing beside it](docs/images/design-hut.png)

**A hut the bot designed and built.** The design was drawn with the template commands (`!newTemplate`, `!templateSet`, `!templateLayer`) and checked with `!checkTemplate`. `!findSite` found ground where it fits, and one `!repairBuild` built it in survival: 81 of 81 blocks.

| Before | After |
| --- | --- |
| ![A house with a corner torn out and a crater in front of it](docs/images/repair-before.png) | ![The same house whole again, and the crater filled](docs/images/repair-after.png) |

**A repair.** A corner of the house is gone and there is a crater at its door. The bot tells which build this is from one wall block (`!identifyBuild`) and lists what the repair takes (`!repairPlan`). `!repairBuild` puts back the wall, the corner post and the roof, and says which planks it still lacks. It fills the crater only once it is told to.

<sub>Drawn from the local test world by [`tools/shots/make.sh`](tools/shots/make.sh), which runs the in-world tests for these two jobs and renders what stands there afterwards. The commands are the bot's real ones, called by the test and not chosen by a model. The flat ground is staged, and the figure marks where the bot stood.</sub>

## What it does

### Working today

| | |
| --- | --- |
| **Plays on current servers** | Joins Minecraft 26.4 through a [ViaProxy](https://github.com/ViaVersion/ViaProxy) bridge, and reconnects by itself after a crash or a server restart. |
| **Answers fast on local hardware** | Prompts are laid out so a local model server reuses what it has already read: about 7 seconds a turn where it was 20, on one consumer GPU. |
| **Remembers** | A long-term store of facts, preferences, places and events, recalled by keyword, by meaning and by distance from where it stands. Backed up daily, and never deleted on the model's say-so. |
| **Knows your base** | Named places, zones and standing rules, kept per world in a file you can read and edit. |
| **Moves between your worlds** | Memory, base book, storage record and conversation are kept apart for each world. One command on the deploy side moves the bot to another of your servers and undoes itself if the bot does not come up there. |
| **Protects what you built** | Inside a protected zone it cannot dig or place a block: not by command, not by skill, not by code it wrote itself. |
| **Listens only to you** | Other players never reach the model. You can let a guest in for a while, in plain words. A guest gets simple chores and items, hears only their own answers, and learns nothing of your conversations. |
| **Gets through doors** | Opens and shuts every door, gate and trapdoor on its way, and works an iron door by its button, lever or plate. |
| **Checks its own programs** | Where you let it write code, each program must verify its result in the world and report pass or fail. |
| **Records builds** | Captures a structure as a template, then describes it or compares it with the world to show what changed. |
| **Learns a build with you** | Point at it and it tells the build from its surroundings, asks about what is unclear ("the oak beside the east wall: part of it?"), reads the result back and saves on your yes. |
| **Thinks as hard as the task needs** | Briefly for chores, deeply for plans. It says "Let me think about that" when it takes long, keeps a long plan in its notes while the chat gets the short version, and drops a thought when you say stop. |
| **Works where you allow** | Inside protected ground you can open an area for felling, mining or building, and name where materials come from ("wood from the east forest"). It can be asked what it may do at any spot. |
| **Keeps your chests in order** | A record of every chest: what is in it, its label read from a sign or an item frame, and the layout of a chest room of a hundred chests. It stores, fetches and tidies across all of them, shows a plan before it carries one out, and moves exactly the item meant: an enchanted pickaxe is never taken for a plain one. |
| **Knows the game's buildings** | The game's own structures, some 1,400 of them, can be imported as templates. It tells which one a building is, however it is turned, and what it is made of. |
| **Repairs a damaged build** | Lists what a repair takes (ground to fill, blocks to put back with their facing, materials), carries it out with what it has, and says what it still lacks. For what is too high to reach it pillars up on a few blocks of dirt and takes them down again. It notices a crater beside the building and asks before levelling it. |
| **Builds a copy on a new site** | Asked for a copy of a build it knows, it finds ground near you where it fits (clear, level, dry, not protected), shows the plan and the materials, and builds it from nothing in one go: a small village house in about a minute, a two-storey one in five. |
| **Designs and alters builds** | Draws a new building layer by layer, or changes a copy of one it knows: other materials, another floor, wider, turned. After every change it checks the design for mistakes (half a door, sand with nothing under it, a torch with no wall) and says which blocks it cannot place yet. Then it builds the design like any other template. |
| **Cleans up after itself** | The dirt pillar it stood on and the walls it shut itself in with during a fight are on record, and come down again: at once, or at the next quiet moment, also after a restart. |
| **Plans its supplies** | Asked what a job takes, it works it out down to raw materials, tools and fuel, and says where each comes from: what it carries, then your chests, then the places you named. Give it a list of items or a saved template. Told to go ahead, it carries the plan out as one job: takes from the chests, sets down its crafting table or furnace, crafts and smelts, and reports each step. It digs and chops only when you say so. |
| **Patrols and searches** | Walks an area by its perimeter, in lanes, in a spiral, by named stops, at random or towards what it has not yet seen, and reports the mobs, players or blocks you asked it to watch for. It shows the plan first, never digs or tramples on the way, and takes a stopped patrol up where it left off. |
| **Is there when you are** | Optionally the bot joins when an owner joins and leaves a few minutes after the last owner has gone, by asking the server who is online. |
| **Deploys without Docker** | Install, deploy and one-command rollback for a plain Linux container under systemd. |

### In progress

| | |
| --- | --- |
| **Jobs that survive an interruption** | A supply run or a build that is taken up where it stopped after a restart or a new order. Today such a job starts over from what the bot carries and what stands in the world. |
| **Keeping what a patrol finds** | Writing finds into the base book and the memory, and patrols that run on a schedule. |

### Planned

Farming as a standing job · a report when you log in · travel through the Nether.

The day's exact state is in [docs/status.md](docs/status.md); the plan is in [docs/roadmap.md](docs/roadmap.md).

## How it works

In the diagrams, teal is what this fork added, grey is Mindcraft's own code, orange is a safety check made in code, green is a record on disk, and blue is outside the program.

### The whole system

The bot is one more player on your server. It runs in a container of its own, reaches the server through a bridge that translates between game versions, and sends its prompts to a model you host.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart LR
    you([You, in the game])
    server[(Your Minecraft<br/>server, 26.4)]

    subgraph box[One Linux container, no Docker]
        direction LR
        bridge[ViaProxy bridge<br/>26.1 to the bot,<br/>26.4 to the server]
        parent[Parent process<br/>sees who is online,<br/>starts and stops the bot]
        agent[Agent process<br/>the player in the game]
        records[(Records on disk<br/>one set per world)]
        parent --> agent
        bridge <--> agent
        agent <--> records
    end

    model{{Your model server<br/>a local LLM}}
    embed{{Embedding server<br/>optional}}

    you <-- chat --> server
    server <--> bridge
    agent <-- prompt and reply --> model
    agent -. recall by meaning .-> embed

    classDef fork fill:#0b7285,stroke:#08545f,color:#fff
    classDef upstream fill:#5c6670,stroke:#3f474e,color:#fff
    classDef data fill:#2b7a4b,stroke:#1d5534,color:#fff
    classDef outside fill:#4c5bb5,stroke:#37438a,color:#fff
    classDef safety fill:#b4540a,stroke:#7f3a05,color:#fff
    class parent,agent fork
    class bridge upstream
    class records data
    class you,server,model,embed outside
    style box fill:transparent,stroke:#8b949e,stroke-dasharray:5 4
```

### One request, start to finish

```mermaid
sequenceDiagram
    autonumber
    actor You
    participant Gate as Access control
    participant Prompt as Prompt and<br/>thinking depth
    participant LLM as Language model
    participant Cmd as Commands<br/>and tools
    participant Guard as Block guard
    participant World as Minecraft world

    You->>Gate: "Fix the house by the river."
    Note over Gate: A stranger's line stops here.<br/>It never reaches the model.
    Gate->>Prompt: the owner's turn
    Note over Prompt: Adds the base book, what memory recalls,<br/>and how hard to think about this
    Prompt->>LLM: prompt
    Prompt-->>You: "Let me think about that, sir."
    loop Until a reply has no command
        LLM->>Cmd: a command, such as !repairPlan
        Cmd->>Gate: May this speaker run it?
        Cmd->>Guard: dig, place
        Guard->>World: only where the zones allow
        World-->>Cmd: what came of it
        Cmd-->>LLM: the result, as short text
    end
    LLM-->>You: The answer: short in chat, the full plan in its notes
```

Three ideas shape it.

**The model decides; code guarantees.** The model chooses what to do and how to say it. Who may give orders, and where blocks may be broken, are checked in ordinary code at the point where the action happens. A prompt can be talked around; these cannot.

**Tools, not scripts.** A feature is a way for the model to *find out* (what is in this chest, what stands on this site), a small way to *act* that reports exactly what came of it, and *knowledge that lasts*. Code takes over only where a chain of model turns cannot do the job: precision, speed, a search, or safety. Plans made by code come back as text that you or the model can change before anything happens.

**Knowledge outlasts the conversation.** What you said last month, where things are, what is in the chests and what the rules are live in records on disk, not in a chat window that scrolls away.

### A job, chained from tools

No command repairs "the house by the river". The model works the job out from small tools, each of which answers in text it can read, and it can stop, ask you or change the plan between any two of them.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart TB
    ask([You: fix the house by the river])
    know[(Templates, storage record,<br/>base book, memory)]

    subgraph find[Find out: each answers in short text]
        direction LR
        a1[!pointedAt<br/>which block<br/>you mean] --> a2[!identifyBuild<br/>which template,<br/>turned which way] --> a3[!repairPlan<br/>ground to fill,<br/>blocks to set] --> a4[!materialsPlan<br/>what it takes,<br/>from which chest]
    end

    subgraph act[Act, then check: each reports what came of it]
        direction LR
        b1[!getMaterials<br/>take, craft, smelt] --> b2[!repairBuild<br/>set each block,<br/>facing as recorded] --> b3[!repairPlan again<br/>is anything<br/>still missing?]
    end

    done([Tells you what was done and what it still lacks])

    ask --> find
    know <-.-> find
    find -- a plan you can change --> act
    act -- nothing it can still do --> done
    act -. missing: plan again .-> find

    classDef fork fill:#0b7285,stroke:#08545f,color:#fff
    classDef upstream fill:#5c6670,stroke:#3f474e,color:#fff
    classDef data fill:#2b7a4b,stroke:#1d5534,color:#fff
    classDef outside fill:#4c5bb5,stroke:#37438a,color:#fff
    classDef safety fill:#b4540a,stroke:#7f3a05,color:#fff
    class a1,a2,a3,a4,b1,b2,b3 fork
    class know data
    class ask,done outside
    style find fill:transparent,stroke:#8b949e
    style act fill:transparent,stroke:#8b949e
```

### What it knows

Each world has its own records, so moving the bot to another server does not mix up two bases. What is true everywhere goes with it.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart TB
    subgraph per[Kept apart for each world]
        direction LR
        base[(Base book<br/>places, zones,<br/>rules, sources)]
        store[(Storage record<br/>chests, labels,<br/>counts)]
        placed[(Memories with a place<br/>events, locations,<br/>past conversation)]
        hist[(The conversation<br/>summary, goal,<br/>long thoughts)]
    end
    subgraph all[The same in every world]
        direction LR
        facts[(Facts and<br/>preferences)]
        tpl[(Templates<br/>captured, learned,<br/>imported, designed)]
        guests[(Guest list)]
    end

    prompt[Every prompt]
    tools[Commands and tools]
    guard[Block guard]
    access[Access control]

    base --> prompt
    placed --> prompt
    hist --> prompt
    facts --> prompt
    base --> guard
    guests --> access
    tools <--> store
    tools <--> tpl
    tools <--> base

    classDef fork fill:#0b7285,stroke:#08545f,color:#fff
    classDef upstream fill:#5c6670,stroke:#3f474e,color:#fff
    classDef data fill:#2b7a4b,stroke:#1d5534,color:#fff
    classDef outside fill:#4c5bb5,stroke:#37438a,color:#fff
    classDef safety fill:#b4540a,stroke:#7f3a05,color:#fff
    class base,store,placed,hist,facts,tpl,guests data
    class prompt,tools fork
    class guard,access safety
    style per fill:transparent,stroke:#8b949e
    style all fill:transparent,stroke:#8b949e
```

## Quick start

You need Node.js 22.5 or later, a Minecraft Java server (start with one you can throw away) and a model endpoint. The example profile expects an OpenAI-compatible server on your network.

1. **Install.** Clone the repository and run `npm ci`. Some dependencies need native build libraries; [deploy/README.md](deploy/README.md) lists them for Linux.
2. **Describe the bot** in [`profiles/jarvis.json`](profiles/jarvis.json):
   - `BOT_ACCOUNT_NAME`: its Minecraft name. On an online-mode server this must match its account exactly.
   - `MODEL_HOST`: your model server, and the name of a model it serves. The `thinking` block sets how hard the model thinks for chores and for plans; remove it if your server does not accept `reasoning_effort` and `thinking_budget_tokens`.
   - `EMBED_HOST`: an Ollama-compatible embedding server, for recall by meaning. Or remove `memory_embedding`; recall then goes by words and places.
3. **Point it at your world** in [`settings.js`](settings.js): the server's `host` and `port`, and your own Minecraft name in `only_chat_with`.
4. **Run** `node main.js`.

| If… | Then… |
| --- | --- |
| Your server is newer than 26.1 | Put ViaProxy in front of it, point `host` and `port` at ViaProxy and set `minecraft_version` to `26.1`. There is an [example configuration](deploy/config/viaproxy.yml.example). |
| Your server is 26.1 or older, in online mode | No bridge is needed: set `auth` to `microsoft` in `settings.js`. |
| Nobody hears the bot's whispers | The server is insisting on signed commands, which the bridge cannot sign. See "Chat signing" in [deploy/README.md](deploy/README.md). |
| You use a hosted model | Keys go in `keys.json` (copy [`keys.example.json`](keys.example.json)). Upstream's provider backends are all still here; [upstream's README](https://github.com/mindcraft-bots/mindcraft/blob/v0.2.0/README.md) explains their profiles. |
| You want it to run for months | Use the [deploy kit](deploy/README.md): separate users, an outbound firewall, systemd units and rollback. |

## Before you rely on it

- **Name an owner.** Access control is off until `only_chat_with` holds your name. With it empty, the bot listens to everyone.
- **Use online mode.** The bot trusts the name on a chat line, so the server must verify accounts. Plugins that add ranks or prefixes to names will leave even the owner unheard.
- **Keep ViaProxy on `127.0.0.1`.** Anyone who can reach it joins as the bot.
- **Code generation is off by default.** Switched on (`allow_insecure_coding`), the model writes and runs JavaScript on your machine. Leave it off on any server you do not fully control.
- **The block guard covers the bot's own digging and placing**, not every consequence: flowing water, explosions and item frames are outside it. The full list is in [guard.md](docs/design/guard.md).
- **Try guests on a throwaway server first.** Access control has been reviewed and rehearsed, and it is young. What is known to remain is listed in [access.md](docs/design/access.md).

## Documentation

| | |
| --- | --- |
| [Status](docs/status.md) | What works today, what is next |
| [Roadmap](docs/roadmap.md) | The plan, in order |
| [Architecture](docs/architecture.md) | How the program is put together, and where to start if you want to borrow a piece |
| [Designs](docs/design/) | One document per feature: [memory](docs/design/memory.md), [base book](docs/design/base-book.md), [block guard](docs/design/guard.md), [access](docs/design/access.md), [storage](docs/design/storage.md), [supply](docs/design/supply.md), [structures](docs/design/structures.md), [patrol](docs/design/patrol.md), [server bridge](docs/design/server-bridge.md), [model latency](docs/design/model-latency.md) |
| [Deploying](deploy/README.md) | Installing in a container, deploying a release, rolling back |
| [Tests](tests/README.md) | About 1,250 unit tests and 150 in-world scenarios; none needs a model or an API key |

> The in-world tests need operator rights and build in the world. Run them only against a throwaway server.

## Repository layout

| Path | What |
| --- | --- |
| `src/fork/` | Everything this fork added: `memory/`, `base/`, `access/`, `storage/`, `supply/`, `patrol/`, `presence/`, `templates/`, `build/`, `thinking/`, `commands/` |
| `src/` (the rest) | Upstream's code, with small hooks marked `// fork:` |
| `fork/deviations.json` | Every upstream file changed or removed, with the reason. A test fails if one is missing |
| `profiles/`, `settings.js` | The bot's persona, model and settings |
| `deploy/` | Install, deploy and rollback |
| `tests/` | Unit tests, in-world tests and upstream's challenge courses |
| `tools/` | The checks, the importer for the game's structures, and the tool that draws this page's pictures |
| `docs/` | Status, roadmap, architecture and designs |

## Built on Mindcraft

[Mindcraft](https://github.com/mindcraft-bots/mindcraft), by Kolby Nottingham, its development team and many contributors, connects language models to Minecraft through [Mineflayer](https://github.com/PrismarineJS/mineflayer). Everything this bot can do with its body starts with their work: the skills, the command system, the model backends and the agent loop. Their research on agents working together is [Collaborating Action by Action](https://arxiv.org/abs/2504.17950). If you want a platform for trying models and multiple agents, use theirs.

Upstream's code is all still here and still does the work it did. The fork's code sits beside it in `src/fork/` and reaches it through small marked hooks, so every layer of Mindcraft has gained something without being rewritten:

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart TB
    subgraph L1[Processes]
        direction LR
        f1[Presence: in the game only while you are<br/>Restarts that back off, a watchdog for a stuck loop] -. hooks into .-> u1[MindServer and<br/>agent processes]
    end
    subgraph L2[The agent and the model]
        direction LR
        f2[Access control, long-term memory, base book<br/>Thinking depth, a prompt the model server can reuse] -. hooks into .-> u2[Agent loop, history, modes<br/>Prompter and model backends]
    end
    subgraph L3[Commands and skills]
        direction LR
        f3[Some 80 commands: storage, supply, templates, patrol<br/>Exact placing, doors, checks on generated code] -. hooks into .-> u3[Command system, code sandbox<br/>Skills: move, dig, place, craft, fight]
    end
    subgraph L4[The game client]
        direction LR
        f4[Block guard around every dig and place<br/>Fixes for servers newer than the client] -. wraps .-> u4[Mineflayer and<br/>its pathfinder]
    end
    L1 --> L2 --> L3 --> L4

    classDef fork fill:#0b7285,stroke:#08545f,color:#fff
    classDef upstream fill:#5c6670,stroke:#3f474e,color:#fff
    classDef data fill:#2b7a4b,stroke:#1d5534,color:#fff
    classDef outside fill:#4c5bb5,stroke:#37438a,color:#fff
    classDef safety fill:#b4540a,stroke:#7f3a05,color:#fff
    class u1,u2,u3,u4 upstream
    class f1,f2,f3 fork
    class f4 safety
    style L1 fill:transparent,stroke:#8b949e
    style L2 fill:transparent,stroke:#8b949e
    style L3 fill:transparent,stroke:#8b949e
    style L4 fill:transparent,stroke:#8b949e
```

This fork starts at upstream [`v0.2.0`](https://github.com/mindcraft-bots/mindcraft/tree/v0.2.0) and departs from it on purpose and for good, recording each departure. It keeps the MIT licence; see [LICENSE](LICENSE).
