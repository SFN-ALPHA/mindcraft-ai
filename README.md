# mindcraft-ai: a Mindcraft fork for one long-lived helper

This is a fork of [Mindcraft](https://github.com/mindcraft-bots/mindcraft), which lets a language model play Minecraft. The fork turns it towards one job: a dependable helper that lives on a private survival server for months, runs on a local model, remembers, looks after a base and takes orders from its owner.

**Status: under active development, and live on one private family server since January 2027.** There the bot signs in with its own account, hears only its owner, follows, fetches, remembers, keeps out of protected ground and answers by whisper, on a local 35B-class model. Storage, supply, patrol and building from templates are being built now: the table below says how far each is. It is one person's helper, changed daily; expect rough edges.

## Mindcraft, the project underneath

Mindcraft connects language models to Minecraft through [Mineflayer](https://github.com/PrismarineJS/mineflayer), a JavaScript library that lets a program join a server as a player. A bot chats with the people in the game and acts by writing commands: go there, collect wood, craft a pickaxe. With code generation switched on, it can also write and run its own JavaScript.

It is a broad and generous platform:

- It works with many hosted and local model providers, each bot described by a JSON file called a profile.
- Several bots can play in one world and message each other.
- It comes with a large set of skills (moving, mining, building, crafting, fighting), automatic behaviours such as self-defence that need no model, a web page to manage bots, and optional vision and speech.
- Its authors published research on agents working together, [Collaborating Action by Action](https://arxiv.org/abs/2504.17950). The benchmark from that paper is in upstream's release [v0.1.4](https://github.com/mindcraft-bots/mindcraft/tree/v0.1.4).

Everything the bot here can do with its body starts with their work. This fork begins at upstream [`v0.2.0`](https://github.com/mindcraft-bots/mindcraft/tree/v0.2.0).

## What this fork is for

Upstream is a platform for many models and experiments. A helper that shares your world for months needs something narrower, and that leads to three rules:

1. **Reliability before breadth.** It should stay connected, come back after a failure, and answer soon enough to be worth asking.
2. **Rules are enforced in code.** A prompt can be talked around. Who may give orders and where blocks may be broken are checked at the point where the action happens.
3. **Memory outlasts the conversation.** What you told it last month should still be there.

The model chooses what to do and how to say it. What must be dependable is ordinary code. This is a permanent fork that departs from upstream on purpose, and it records each departure.

### Tools, not scripts

The aim is an agent: the model solves the owner's problem with the tools and the knowledge it has. So a new feature is built in this order:

1. **A way to find out**: a command that reads the world or the bot's records and answers in short, regular text.
2. **A way to act**: a small command that does one thing and says exactly what came of it, so the model can chain it and recover when a step fails.
3. **Knowledge that lasts**: the base book, the storage record, templates, memory.
4. **A coded skill only where the outcome needs it**: precision (turning a stair the right way), speed (a reply takes seconds, so forty steps cannot each be a turn), a search (a route, a plan over a hundred chests) or safety. Such a skill shows its plan as text the model and the owner can change, and reports what it did.

No command hard-codes one scenario, and safety is never a tool the model may skip.

## What it adds

| Addition | State |
| --- | --- |
| Playing on Minecraft 26.4, and staying up | Live |
| Faster turns on a local model | Measured with a real model; live |
| Long-term memory | Live |
| Base book and block protection | Live; rehearsed with the real model |
| Owner and guests | Live; rehearsed with the real model and two players |
| What is said in chat, and to whom | Live |
| Doors, gates and iron doors | Live |
| Programs the bot writes, held to checking their result | Live, by the owner's choice; off by default |
| Storage: chests, labels, large chest rooms | The record, the plans and reading chests are merged; the commands are in review |
| Supply: what a job needs and where it comes from | The materials plan is built as logic; zones and commands in work |
| Patrol and exploring | Route patterns built as logic; nothing walks them yet |
| Structure templates | Capture and compare work; learning a build with the owner is built as logic; building a copy is not built |
| Thinking depth that follows the task | In work |
| Deployment on a Linux container | Live |

"Built as logic" means the part with no game in it is written and unit-tested, and the commands that use it in the world are not merged yet.

### It joins a current server and stays up

The Mineflayer version used here speaks Minecraft up to 26.1. To join a newer server, the bot goes through [ViaProxy](https://github.com/ViaVersion/ViaProxy), a separate program that translates between an older client and a newer server.

Making that work meant several fixes: sending a packet that newer servers require from every client, reading the `minecraft_version` setting that upstream ignored, and correcting two faults in how upstream spaces out movement packets. With those faults a server could refuse or silently ignore the bot's clicks on blocks.

The bot also restarts itself after a failure, with a growing delay, where upstream gives up on an agent that exits within ten seconds (which is what a restarting server causes). Installs are reproducible: versions are locked, and a patch that does not apply fails the install.

A bridge has costs: blocks and items newer than 26.1 reach the bot as older look-alikes, and ViaProxy signs chat but not commands, so a server that insists on signed commands never delivers the bot's whispers (the fix is two settings, under "Chat signing" in [deploy/README.md](deploy/README.md)). Details are in [server-bridge.md](docs/design/server-bridge.md).

### It answers faster on a local model

A local model server can skip re-reading the start of a prompt if it has not changed. Upstream puts the text that changes every turn, such as position and inventory, near the start of the system prompt (the standing instructions sent with each request). A profile here can keep that part identical and send the changing text after the conversation.

On one shared consumer GPU with a 35B-class model, a warm turn went from about 20 seconds to about 7. The [measurements](docs/design/model-latency.md) can be repeated on your own setup with `tools/model-latency.js`.

### It remembers

Upstream keeps one text summary of about 4,000 characters, which the model rewrites as the conversation grows. The fork adds a store in a single SQLite file:

- It keeps notes, facts, preferences, events and places, plus an archive of every conversation turn.
- It recalls by keywords, by meaning (if you run an embedding model, which turns text into vectors) and by distance from where the bot stands.
- Places and events belong to the world where they happened. Preferences and facts about people apply everywhere.
- Nothing is deleted on the model's say-so. The file is backed up daily, and a damaged one is repaired or restored.

The bot has `!remember`, `!recall`, `!forget` and `!pin`, and relevant memories are added to its prompt each turn. Pulling lasting facts out of conversations without being asked is designed but not built. See [memory.md](docs/design/memory.md).

### It looks after a base

The **base book** holds named places, zones and standing rules, exactly as given, in one file per world that you can edit by hand. See [base-book.md](docs/design/base-book.md).

The **block guard** stops the bot from digging or placing blocks inside a protected zone, whether the model asks with a command or writes code to do it. Route planning goes around those blocks, farm zones still let their crop be worked, and if the base book cannot be read, everything is protected. It governs the bot's own digging and placing, not every consequence: flowing water, explosions and damage to item frames or minecarts are outside it. The full list is in [guard.md](docs/design/guard.md).

**Structure templates** record a build block by block, then describe it or compare it with the world to find what is missing or changed. The bot cannot yet build from one.

**Learning a build with the owner** is built as logic and is getting its commands now. From one block pointed at, or two corners, code sorts what it sees into the build, the surroundings and the doubts (a tree beside the wall, a path, a stone foundation, a cellar), finds the ground level, rooms, storeys, entrances and the front, and turns each doubt into one question with its own suggestion: "There is an oak tree two blocks from the east wall. Part of the build? I would leave it out." It reads the result back, and saves only on a yes. Building a copy will work the same way: survey the site, ask before clearing or levelling anything, show a plan, then build and check layer by layer. See [structures.md](docs/design/structures.md).

### It gets through doors

Upstream's route planner carries an old list of doors, so most of today's doors (every copper one, among others) were walls to it. Here every door, trapdoor and fence gate is recognised by its name, opened on the way and shut behind the bot. An iron door is passed by its button, lever or pressure plate, there and back, including out of a room the bot was shut into.

### It knows the chests

The **storage record** keeps, per world, every chest the bot has seen: where it is, what was in it when last opened, and what it is for. See [storage.md](docs/design/storage.md).

- **Labels are read from the world**: a sign on the front, or an item in a frame on the front. A framed item stands for its contents the way a person would mean it: an oak log over a chest of mixed logs means wood, not only oak.
- **An unlabelled chest is judged by what is in it.** Code looks for the pattern (one item, one category, a theme) and proposes a label; where a chest is a jumble it says so, and the bot asks the owner what to do.
- **A room of a hundred chests is read in sections** (walls, rows, levels), with the organising scheme of each section, so the model gets an overview it can hold and can ask for one section at a time.
- **Plans over many chests are made by code and returned as text**: where to put what the bot carries, where to fetch a list of items from, how to tidy a room. The model or the owner can change a plan before it is run.

The record, the plans and the reading of chests are merged. The commands and the plan runner are written, and a review found two ways they could mishandle items (two items of one name but different enchantments, and an interrupted run), so they are being fixed before they go live.

### It works out what a job needs

In work; the design is [supply.md](docs/design/supply.md). Two ideas:

- **Permission and sources in the base book.** At home nothing is touched unless it was allowed. Inside the protected base, smaller zones say what may be done: a `lumber` zone (its trees, replanted), a `mine` zone (natural stone and ore in its box), a `build` zone. And the book records where a resource comes from: "wood: the east forest", "stone: the mine".
- **The materials plan** (built as logic). For a list of wants, say ten chests, it works down through recipes and smelting to raw materials, including the crafting table, furnace, fuel and the tool each raw material needs, and checks every level against what the bot carries, the storage record and the sources. The answer is numbered steps: take from this chest, gather that from there, craft, smelt. What it cannot get is listed, not hidden.

### It patrols and explores

In work; the design is [patrol.md](docs/design/patrol.md). Built as logic: the ground of an area the bot can walk to and back from, and six ways over it (the perimeter, lawnmower lanes, a spiral, a round of named places, random points that favour where it has been least, and the edge of what it has not yet seen), each with its length and time said before it sets out, a record of what has been seen, and picking a walk up again after an interruption. Nothing walks these routes yet.

### Who it listens to, and who hears it

Only the owner is heard: other players' messages never reach the model. The owner can let a guest in for a limited time, in plain words, and end it the same way. By design, a guest may ask for simple chores and items, but cannot change memory, zones or access, run generated code, take from chests or interrupt the owner's work. See [access.md](docs/design/access.md).

The bot answers by whisper, and privacy runs both ways:

- **A guest hears only the answers to their own requests**, never what the bot tells the owner.
- **A guest's turn is answered from a prompt that holds only their own exchanges**: no memory summary, no goal, none of the owner's conversation. The model cannot leak what it was never shown.

**What is said is tidied in code.** A long reply is cut at spaces. Words the model writes before a command that answers at once are held back, so the first thing heard is the outcome and not a promise; if the model then says nothing, the command's own result is said. A command written in the wrong syntax is not read out: it is asked for again.

Before you rely on it:

- **Try it on a throwaway server before trusting it with guests.** It has been through several rounds of review and fixes, each of which found ways around it, and a rehearsal with the real model and two players, but it is young. What is known to remain is listed in [access.md](docs/design/access.md).
- **It is off until you name an owner.** With `only_chat_with` empty, everyone is heard.
- **Names come from the chat line.** Use a server in online mode (Mojang verifies each player). Servers that add ranks or team prefixes to names will leave even the owner unheard.

### It writes programs, and is held to checking them

Mindcraft can let the model write and run JavaScript for what no command does. That is off by default here too. Switched on, the fork adds three things: the program runs under the block guard like everything else; a guest can never start one; and **a program must check its own result and say so** (`CHECK PASSED: …` or `CHECK FAILED: …`, from reading the world back, not from assuming). One that does not check is asked to, and one whose check fails is sent back with what it found.

### It deploys without Docker

[`deploy/`](deploy/README.md) installs the bot in a plain Linux container under systemd, with separate users for the bot and ViaProxy, example outbound firewall rules, and a one-command rollback.

## Not built yet

Besides what the table marks as in work: building from templates, farming as a standing job, jobs that resume after an interruption, a report when the owner logs in, vision (the renderer does not know current blocks), and [travel through Nether portals](docs/design/travel.md). See the [roadmap](docs/roadmap.md) and, for the day's state, [status.md](docs/status.md).

## Getting started

You need:

- Node.js 22.5 or later (tested on Node 22).
- A Minecraft Java server. Start with one you can throw away.
- A model endpoint. The example profile expects an OpenAI-compatible server on your network.

Then:

1. Clone this repository and run `npm ci`. Some dependencies need native build libraries; [deploy/README.md](deploy/README.md) lists them for Linux.
2. Edit [`profiles/jarvis.json`](profiles/jarvis.json), an example persona profile: a dry, butler-like character.
   - `BOT_ACCOUNT_NAME`: the bot's Minecraft name. On an online-mode server it must match its account exactly.
   - `MODEL_HOST`: your model server. Also set the model name to one it serves, and drop `reasoning_effort` if it does not accept it.
   - `EMBED_HOST`: an Ollama-compatible embedding server. Or remove `memory_embedding`; recall then uses words and places.
3. Edit [`settings.js`](settings.js): the server's `host` and `port`, and your Minecraft name in `only_chat_with`. Set `load_memory` to `true` to carry the conversation over when you stop the bot and start it again.
4. Run `node main.js`.

API keys for hosted providers go in `keys.json` (copy [`keys.example.json`](keys.example.json)). An embedding server that needs a key reads `EMBEDDING_API_KEY` from the same file.

**A server newer than 26.1** needs ViaProxy in front of it. Point `host` and `port` at ViaProxy and set `minecraft_version` to `26.1`. Make ViaProxy listen on `127.0.0.1` only, because anyone who can reach it joins as the bot. There is an [example configuration](deploy/config/viaproxy.yml.example). For a server of 26.1 or older with online mode, set `auth` to `microsoft`.

**Other model providers.** Upstream's backends are still in `src/models/`, but this fork removed upstream's example profiles. [Upstream's README](https://github.com/mindcraft-bots/mindcraft/blob/v0.2.0/README.md) explains how to configure them.

**Nobody hears the bot's whispers?** A server with `enforce-secure-profile=true` drops them when the bot comes through ViaProxy. See "Chat signing" in [deploy/README.md](deploy/README.md).

> **Warning:** Mindcraft can let a model write and run code on your computer. This is off by default (`allow_insecure_coding`). Leave it off on any server you do not fully control.

## Tests

None of the tests needs a language model or an API key. There are about 700 unit tests (`npm test`) and about 100 in-world scenarios (`npm run test:agent`), which use a scripted model in a real Minecraft server. Current results are in [status.md](docs/status.md).

**The in-world tests need operator rights and build in the world. Run them only against a throwaway server.** See [tests/README.md](tests/README.md).

## Where things are

The fork's own code is in `src/fork/`. The rest of `src/` is upstream's, with small hooks marked `// fork:`. Every upstream file that was changed or removed is listed with its reason in [`fork/deviations.json`](fork/deviations.json), and a test fails if one is missing. If you want to borrow a piece, start with [architecture.md](docs/architecture.md).

| Path | What |
| --- | --- |
| `src/fork/memory/` | Long-term memory |
| `src/fork/base/` | Base book and block guard |
| `src/fork/access/` | Owner and guests |
| `src/fork/templates/` | Structure templates, and telling a build from its surroundings |
| `src/fork/storage/` | The storage record, labels, large rooms, plans, and reading chests |
| `src/fork/supply/` | The materials plan |
| `src/fork/patrol/` | Areas, route patterns and what has been seen |
| `src/fork/doors.js`, `chat.js`, `code_check.js` | Iron doors; what is said; programs checking their result |
| `src/fork/commands/` | The commands this fork adds |
| `profiles/`, `settings.js` | The bot's profile and settings |
| `deploy/` | Install, deploy and rollback |
| `tests/` | Unit tests, in-world tests and upstream's challenge courses |
| `docs/` | [Status](docs/status.md), [architecture](docs/architecture.md), [roadmap](docs/roadmap.md), [designs](docs/design/), [backlog](docs/backlog.md) |

## Credit and licence

Mindcraft is by Kolby Nottingham, its development team and many contributors; [upstream's repository](https://github.com/mindcraft-bots/mindcraft) names them and says how to cite the paper. If you want a platform for trying models and multiple agents, use theirs. This fork keeps the MIT licence; see [LICENSE](LICENSE).
