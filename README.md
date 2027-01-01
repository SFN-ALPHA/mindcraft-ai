# Jarvis: a Mindcraft fork for one long-lived household bot

This is a fork of [Mindcraft](https://github.com/mindcraft-bots/mindcraft) (`v0.2.0`), the project that lets a language model play Minecraft through [Mineflayer](https://prismarinejs.github.io/mineflayer/#/).

Upstream is built for experiments: start a bot, give it a goal, watch what it does. This fork is built for one bot, called Jarvis, that lives on a private family survival server for months. He runs on a local model, does chores, and is meant to remember the world he works in and the people he works for.

For installing and configuring Mindcraft in general (models, profiles, settings), see [upstream's README](https://github.com/mindcraft-bots/mindcraft/blob/v0.2.0/README.md). This page covers what the fork changes; upstream's example profiles for other model providers are not kept here, so take them from upstream.

> [!CAUTION]
> Mindcraft can let a language model write and run code on your computer. Code generation is off by default; leave it off on any server you do not fully control. This fork is a personal project under active development: expect things to change.

## What the fork adds

Each item says whether it works today. "Works" means merged, with tests that pass; anything else is marked.

### It runs on a current server, and stays up

- **Plays on Minecraft 26.4.** The pinned Mineflayer speaks up to 26.1. The bot joins newer servers through [ViaProxy](https://github.com/ViaVersion/ViaProxy), and the fork fixes the two things that stopped that from working: servers from 26.2 on kick a client that never sends the end-of-tick packet, and upstream ignored the `minecraft_version` setting. *Works.* See [docs/design/server-bridge.md](docs/design/server-bridge.md).
- **Keeps its clicks.** Upstream throttles movement packets and could drop the one that answers a teleport. Behind the bridge a server from 26.3 on then ignores the bot's movement and every click on a block, without logging anything. The answer to a teleport is now never held back, and a click never overtakes a movement packet that is being held, which made the server refuse a block placed where the bot had just stood. *Works.*
- **Comes back after a failure.** Upstream gives up on an agent that exits within ten seconds, which is exactly what a restarting Minecraft server causes. The fork retries with a growing delay, forever. *Works.*
- **Installs the same way every time.** Dependencies are pinned to the versions the patches target, the lockfile is tracked, and a patch that fails to apply fails the install. Upstream's install could silently leave Mineflayer unpatched. *Works.*

### It answers faster on a local model

A local model re-reads the whole prompt whenever its beginning changes, and upstream puts the text that changes every turn (position, inventory, nearby blocks) at the beginning. A profile here can set `conversing_context`: the system prompt then stays identical from turn to turn, and the changing text is sent after the conversation. On one shared consumer GPU with a 35B-class model, a warm turn went from about 20 seconds to about 7. *Works.* The measurements are in [docs/design/model-latency.md](docs/design/model-latency.md), and `tools/model-latency.js` repeats them on your own model host.

### It remembers what things look like

Jarvis can capture a build as a **template**: every block and its exact state, relative to one corner, saved as a small JSON file with the list of materials it takes.

- `!captureTemplate`, `!listTemplates`, `!describeTemplate`, `!compareTemplate`, `!deleteTemplate`. *Works.*
- Comparing a template with the world shows what is missing, extra or wrong, which is the basis for repairing damage.
- Building a template somewhere else, turning or mirroring it, editing it on request and designing new ones are planned. See [docs/design/structures.md](docs/design/structures.md).

### It gets a real long-term memory

Upstream's memory is one text summary of about 4,000 characters that the model rewrites every twenty or so messages. Nothing else survives.

The fork adds a memory store in a single SQLite file, using Node's built-in `node:sqlite` and no new dependencies:

- **What it keeps:** memories (notes, facts, preferences, events, places), every conversation turn, and a log of jobs so that an interrupted job can be resumed.
- **How it recalls:** keyword search, all-words search, meaning (embeddings) and distance from where the bot stands, merged into one ranking and weighted by who said it, whether it is pinned and how old it is. Keyword and place search need no embedding model.
- **More than one world:** places, events and jobs belong to the world they happened in; preferences and facts about people apply everywhere. The store enforces this, so coordinates from one world are never offered in another.
- **Hard to lose:** nothing is deleted on the model's say-so; forgotten and corrected memories are kept. Backups are checked before they count, a damaged file is repaired on a copy or restored from backup, and a crash halfway through a repair is finished at the next start.

The bot archives every conversation turn, saves and looks things up with `!remember`, `!recall`, `!forget` and `!pin`, and gets its pinned memories and the ones that bear on the conversation put into its prompt each turn. *Works in tests; not yet tried at length with a real model.* See [docs/design/memory.md](docs/design/memory.md).

### It keeps a book of the base, and protects it

- **The base book:** named places, zones and standing rules, exactly as given, one hand-editable file per world. Nine commands edit and show it, and a short digest is in the prompt, with the rules word for word. *Works.* See [docs/design/base-book.md](docs/design/base-book.md).
- **The block guard:** inside a protected zone the bot cannot dig or place, whether the model asks with a command or writes code for it, because the bot's own block-changing functions are wrapped. A farm zone lets its own crop be harvested and sown. The pathfinder plans around protected blocks. If the book cannot be read, everything is protected until it is repaired. *Works.* See [docs/design/guard.md](docs/design/guard.md).

### It listens to its owner

- **Only the owner is heard.** Anyone else's chat, whispers and typed commands never reach the model. A sender's name is taken from the chat line and must match exactly.
- **Guests by the owner's word:** `!allowUser` lets a named player in for a limited time and `!revokeUser` ends it, and the model can grant access only to a player the owner named in the message it is answering.
- **Limits enforced where commands run:** every command is classified, and one that is not is refused for guests. A guest can ask for chores and items, but cannot change zones, rules, places, memory or access, run generated code, take from chests, or stop the owner's work.

*Works in tests. It has been reviewed three times for ways around it; the fixes from the third review are not in yet (see [docs/status.md](docs/status.md)), and it has not been tried with a real model.* See [docs/design/access.md](docs/design/access.md).

### It has a character

`profiles/jarvis.json` is a butler in the manner of the Iron Man character: semi-formal, dry, and working for his employer. *Works.* See [docs/design/persona.md](docs/design/persona.md).

### It deploys without Docker

`deploy/` installs the bot in a plain Linux container under systemd. *Works, and has been rehearsed end to end against a local test server.*

- The bot and ViaProxy run as separate users that cannot log in; the bot cannot change its own code or read ViaProxy's account token.
- An egress firewall lets the bot reach the model host and nothing else.
- ViaProxy must listen on localhost only, and a guard refuses to start it otherwise: anyone who could reach it could join the server as the bot.
- Releases are built side by side. A deploy reports whether the bot actually reached the game, and one command goes back to the previous release.

See [deploy/README.md](deploy/README.md).

## Planned

In rough order. The full list, with what each milestone delivers, is in [docs/roadmap.md](docs/roadmap.md).

- **Storage and farming:** deterministic commands to harvest, replant and put items in the right chest. See [docs/farming-and-storage-plan.md](docs/farming-and-storage-plan.md).
- **Building from templates,** with materials fetched from storage.
- **Chest-room sorting, mining inside a marked zone, exploring and mapping.**
- **Travel through Nether portals** to remembered places. See [docs/design/travel.md](docs/design/travel.md).
- **Working with its owner:** behaviour tests against the real model, jobs that survive interruption, a report at login, memory saved without being asked. Proposed in the roadmap.

## How it is built

- **Code does what must be dependable; the model chooses.** Farming a field, building a template or refusing a guest is code. Deciding what to do next and how to say it is the model.
- **Rules are enforced in code.** A prompt can be talked around. Who may give orders, where blocks may be broken, and which world a memory belongs to are checked where the action happens.
- **The fork deviates on purpose.** Upstream's physical-skill layer (movement, combat, survival) is followed and changed only through small marked hooks. Every changed upstream file is listed with its reason in `fork/deviations.json`, and a test fails if one is missing.

## Tests

None of them needs a language model or an API key.

| What | Count | Run with |
| --- | --- | --- |
| Unit tests | 474 | `npm test` |
| In-world tests, on Paper 26.1.2 directly and on Paper 26.4 through ViaProxy | 79 scenarios | `npm run test:agent` |

The in-world tests need operator rights and build in the world. Run them only against a throwaway server, never a world you care about. `tools/remote-test.sh` runs either suite on a separate test machine; see the comments at its top.

`npm run check` runs the unit tests and lints the fork's own files; `tools/check.sh` does both on the test machine and adds shellcheck (`--in-world` adds the in-world suites).

## Getting started

1. Node 22 (22.5 or newer, for the built-in SQLite; tested on 22.24). Java is needed only for ViaProxy and for test servers.
2. `npm ci`
3. In `profiles/jarvis.json`, replace the placeholders: `BOT_ACCOUNT_NAME` with the bot's account name, and `MODEL_HOST` and `EMBED_HOST` with where your model and embedding servers are (remove `memory_embedding` to run without embeddings). Copy `keys.example.json` to `keys.json` if your model needs a key.
4. In `settings.js`, set the server's `host` and `port`, and put your own Minecraft name in `only_chat_with`.
5. `node main.js`

To join a server newer than 26.1, run ViaProxy in front of it and set `minecraft_version` to `26.1`; [deploy/README.md](deploy/README.md) has a working configuration.

## Where things are

`src/jarvis/` holds everything the fork added under `src/`; the rest of `src/` is upstream's, with small `// fork:` hooks.

| Path | What |
| --- | --- |
| `docs/status.md` | What is done, what is next |
| `docs/architecture.md` | How the program is put together, and where to make a change |
| `docs/roadmap.md`, `docs/design/` | The plan and the designs |
| `docs/backlog.md` | Small known issues |
| `src/jarvis/memory/` | The memory store |
| `src/jarvis/templates/` | Structure templates |
| `src/jarvis/base/` | The base book and the block guard |
| `src/jarvis/access/` | Who the bot listens to, and what a guest may run |
| `src/jarvis/commands/` | The commands this fork adds |
| `deploy/` | Install, deploy and rollback for a systemd container |
| `tools/` | Remote test runner, model latency tool |
| `fork/deviations.json` | Every upstream file the fork changed, and why |

## Credits and licence

Mindcraft is by Kolby Nottingham and its contributors. This fork keeps its MIT licence; see [LICENSE](LICENSE).
