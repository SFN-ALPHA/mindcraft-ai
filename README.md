# mindcraft-ai: a Mindcraft fork for one long-lived helper

This is a fork of [Mindcraft](https://github.com/mindcraft-bots/mindcraft), which lets a language model play Minecraft. The fork turns it towards one job: a dependable helper that lives on a private survival server for months, runs on a local model, remembers, looks after a base and takes orders from its owner.

**Status: under active development, not yet run on a live server.** The bot plays on local test servers, including Minecraft 26.4. Long-term memory and installation have had a short rehearsal with a real local model. Base protection and access control have been tested only with a scripted stand-in model. Dedicated farming, storage and building commands are not built.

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

## What it adds

| Addition | State |
| --- | --- |
| Playing on Minecraft 26.4, and staying up | Works on test servers |
| Faster turns on a local model | Measured with a real model |
| Long-term memory | Works in tests; tried briefly with a real model |
| Structure templates (capture and compare) | Tested with a scripted model only |
| Base book and block protection | Tested with a scripted model only |
| Owner and guests | Tested with a scripted model only |
| Deployment on a Linux container | Rehearsed against a test server |

### It joins a current server and stays up

The Mineflayer version used here speaks Minecraft up to 26.1. To join a newer server, the bot goes through [ViaProxy](https://github.com/ViaVersion/ViaProxy), a separate program that translates between an older client and a newer server.

Making that work meant several fixes: sending a packet that newer servers require from every client, reading the `minecraft_version` setting that upstream ignored, and correcting two faults in how upstream spaces out movement packets. With those faults a server could refuse or silently ignore the bot's clicks on blocks.

The bot also restarts itself after a failure, with a growing delay, where upstream gives up on an agent that exits within ten seconds (which is what a restarting server causes). Installs are reproducible: versions are locked, and a patch that does not apply fails the install.

A bridge has costs: blocks and items newer than 26.1 reach the bot as older look-alikes. Details are in [server-bridge.md](docs/design/server-bridge.md).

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

**Structure templates** record a build block by block, then describe it or compare it with the world to find what is missing or changed. The bot cannot yet build from one. See [structures.md](docs/design/structures.md).

### Who it listens to

Only the owner is heard: other players' messages never reach the model. The owner can let a guest in for a limited time. By design, a guest may ask for simple chores and items, but cannot change memory, zones or access, run generated code, take from chests or interrupt the owner's work. See [access.md](docs/design/access.md).

Before you rely on it:

- **Try it on a throwaway server before trusting it with guests.** It has been through three rounds of review and fixes, each of which found ways around it, but it has not yet met a real model or real players. What is known to remain is listed in [access.md](docs/design/access.md).
- **It is off until you name an owner.** With `only_chat_with` empty, everyone is heard.
- **Names come from the chat line.** Use a server in online mode (Mojang verifies each player). Servers that add ranks or team prefixes to names will leave even the owner unheard.

### It deploys without Docker

[`deploy/`](deploy/README.md) installs the bot in a plain Linux container under systemd, with separate users for the bot and ViaProxy, example outbound firewall rules, and a one-command rollback.

## Not built yet

In rough order: storage and farming commands ([plan](docs/farming-and-storage-plan.md)), building from templates, chest sorting, mining inside a marked zone, exploring, and [travel through Nether portals](docs/design/travel.md). Also proposed: behaviour tests against the real model, jobs that resume after an interruption, and a report when the owner logs in. See the [roadmap](docs/roadmap.md).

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

> **Warning:** Mindcraft can let a model write and run code on your computer. This is off by default (`allow_insecure_coding`). Leave it off on any server you do not fully control.

## Tests

None of the tests needs a language model or an API key. There are about 500 unit tests (`npm test`) and about 80 in-world scenarios (`npm run test:agent`), which use a scripted model in a real Minecraft server. Current results are in [status.md](docs/status.md).

**The in-world tests need operator rights and build in the world. Run them only against a throwaway server.** See [tests/README.md](tests/README.md).

## Where things are

The fork's own code is in `src/fork/`. The rest of `src/` is upstream's, with small hooks marked `// fork:`. Every upstream file that was changed or removed is listed with its reason in [`fork/deviations.json`](fork/deviations.json), and a test fails if one is missing. If you want to borrow a piece, start with [architecture.md](docs/architecture.md).

| Path | What |
| --- | --- |
| `src/fork/memory/` | Long-term memory |
| `src/fork/base/` | Base book and block guard |
| `src/fork/access/` | Owner and guests |
| `src/fork/templates/` | Structure templates |
| `src/fork/commands/` | The commands this fork adds |
| `profiles/`, `settings.js` | The bot's profile and settings |
| `deploy/` | Install, deploy and rollback |
| `tests/` | Unit tests, in-world tests and upstream's challenge courses |
| `docs/` | [Status](docs/status.md), [architecture](docs/architecture.md), [roadmap](docs/roadmap.md), [designs](docs/design/), [backlog](docs/backlog.md) |

## Credit and licence

Mindcraft is by Kolby Nottingham, its development team and many contributors; [upstream's repository](https://github.com/mindcraft-bots/mindcraft) names them and says how to cite the paper. If you want a platform for trying models and multiple agents, use theirs. This fork keeps the MIT licence; see [LICENSE](LICENSE).
