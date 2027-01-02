# Roadmap

Where the project stands today is in [status.md](status.md). The designs are in [design/](design/), small known issues in [backlog.md](backlog.md), and the detailed farming and storage design in [farming-and-storage-plan.md](farming-and-storage-plan.md); where that plan and this file disagree, this file wins.

The fork starts from upstream Mindcraft `v0.2.0` (commit `a678dd2`).

## Decisions

- **One bot.** One bot for one owner.
- **Deployment.** A dedicated unprivileged LXC container, run by systemd. No Docker. See [deploy/README.md](../deploy/README.md).
- **Persona.** The bot behaves like a capable butler in the manner of the assistant in Iron Man: semi-formal, a little sarcastic, and always working for its employer. See [design/persona.md](design/persona.md).
- **Access.** The bot listens only to the owner. The owner can grant another player access for a limited time by telling the bot in chat, and can revoke it. The checks are in code, not in the prompt.
- **Target server.** A private family survival server on Paper 26.4, standard Minecraft with no plugins, in online mode with a whitelist. The world is backed up. So chat senders are verified by the server, and the bot's own guard is the only protection against its mistakes; the backup is the rollback.
- **Account.** The server keeps online mode. The bot has its own Microsoft account with a Minecraft Java licence. See [design/server-bridge.md](design/server-bridge.md).
- **Model.** A local model served by llama.cpp on one shared GPU. The bot may keep the model loaded while the owner is online. See [design/model-latency.md](design/model-latency.md).
- **Worlds.** One bot and one memory across several worlds, with every memory tagged by its world. See [design/memory.md](design/memory.md).
- **Fork.** This is a permanent custom fork. It may change upstream files where that clearly improves the bot. See the fork policy.

## Fork policy

Upstream moves fast: 112 commits in the 60 days before `v0.2.0`, most of them in movement, combat and survival. That work is worth keeping access to, so the fork deviates on purpose, not everywhere.

- **Files we own.** The small files where our needs differ from upstream's: message handling and access in `agent.js`, memory in `history.js`, process restarts in `agent_process.js`, prompts and profiles, `prompter.js`, the command index and `settings.js`. Change them freely.
- **Files we follow.** The physical-skill layer: `skills.js`, `world.js`, `modes.js`, `combat.js`, `reflexes.js` and the `patches/` folder. Change them only through small hooks marked `// fork:`, so upstream's fixes still merge.
- **New code goes in new files**, under `src/fork/`: `src/fork/memory/`, `src/fork/templates/`, and later `src/fork/base/`. New commands join upstream's list through one hook, `src/fork/commands/index.js`.
- **Every changed upstream file is listed** in `fork/deviations.json` with its reason. A test fails when a changed file is missing from the list.
- **Upstream sync is a choice per release.** Review each upstream tag and merge it when it brings something we want. Both test suites must pass before a deploy.

## Milestones

| # | Milestone | What it delivers | Status |
| --- | --- | --- | --- |
| 0 | Foundations | `upstream` remote and `v0.2.0` tag; a first install with dependencies pinned to the versions the patches target (npm's newest minecraft-data is 3.120.0, the patch targets 3.97.0), then a committed lockfile; Node 22; the two test servers; both upstream suites passing on each, with bridge defects listed; the LXC container running ViaProxy and the unmodified bot against the local model; turn latency measured cold, warm and contended; restart fix; deploy and rollback procedure; CI | Done, except the bot account's sign-in |
| 1 | Base book, protection and access | Plan Milestone 1, plus owner-only listening with temporary guests | Built and tested; not yet tried with the real model. The optional server-side mirror (a WorldGuard region) is not set up |
| 2 | Memory | A dated journal, recall over the journal and saved histories, resumable jobs, safe writes of `memory.json`; and structure memory: capture a build as a template and describe it. See [design/structures.md](design/structures.md) | Store, template capture, the turn archive, the memory commands and recall built and merged. The job log, zone snapshots and fact extraction are not built |
| 3 | Storage | Plan Milestone 2 | Built and live: the chest record, labels, the chest room, plans to store, fetch, move and tidy, and exact-item moves. See [design/storage.md](design/storage.md). Left: upstream's `!putInChest` and `!takeFromChest` still move by type |
| 3b | Supply | Zones that allow work inside the protected base (a tree farm, a mine, a building site), where each resource comes from, a materials plan that breaks a job down against the chests and the sources, and fitting out a room (measure, propose, place) | Designed in [design/supply.md](design/supply.md). Built: work zones, sources and `!materialsPlan`. Left: carrying a plan out as one job, the tree farm and the mine as working zones, and fitting out a room |
| 4 | Farming | Plan Milestone 3 | Not started |
| 5 | Building from templates | Build a template anywhere, turned or mirrored, with materials from storage; edit templates on request; design new ones; repair a build from its snapshot; the skill book | Designed as a collaboration with the owner in [design/structures.md](design/structures.md). Built: learning a build with the owner, importing the game's structures, telling which template a build is, the repair plan and the repair with exact placing and scaffolding. Left: building a template on a new site, editing templates and designing new ones |
| 6 | Examples and bounded autonomy | Plan Milestone 4, with the persona prompt and examples tuned for the local model | Not started |
| 7 | Chest room organizing | `!sortStorage`: move misplaced items to their chest and merge partial stacks | Covered by Milestone 3: `!planTidy` and `!planMove` plan it and `!runStoragePlan` carries it out |
| 8 | Mining zones | A `mine` zone kind and `!mineZone`, which never leaves its box | Not planned in detail |
| 9 | Exploring, patrolling and mapping | Patrol or search an area in a pattern worked out by code (perimeter, lanes, spiral, waypoints, random, frontier), to explore, guard or find something; what is found is saved as places and memories; map drawing depends on the server type | Designed in [design/patrol.md](design/patrol.md). Built: the six patterns, the walk as a job with a record, sightings and the three commands. Left: saving finds as places and memories, standing patrols, caves, maps |
| 10 | Travel and the Nether | `!goToPlace`: go to a remembered place, through a remembered portal when it is in another dimension. See [design/travel.md](design/travel.md). Needs places from Milestones 1 and 2 | Not planned in detail |

Milestones 5 and 7 to 10 each get their own plan document when we reach them.

### How features are built

Stated by the owner on 2027-01-01: the aim is agentic capability. The bot solves problems with the tools and knowledge it has, so the fork builds tools for the world, not hard-coded skills, unless an outcome needs special coding. The rule is in [CLAUDE.md](../CLAUDE.md), "What to build: tools, not scripts". What it means for the milestones:

- **Storage:** the model gets ways to look (find the chests, read a chest, the stock record) and small ways to act (put in this chest, take from that one, label it), and the knowledge (labels, targets, what belongs where). Code offers a plan for a big store or fetch run as text; the model or the owner can change it, and one command carries a plan out because forty turns would take a quarter of an hour.
- **Templates:** code measures and sorts (what is built, what is in doubt, what stands on a site); the model asks and decides with the owner. The builder is a coded skill, because turning blocks the right way in survival needs it.
- **Patrols:** code makes and walks the route and reports what it sees; what to do about a sighting is the model's decision within what the owner allowed, not a table in code.
- **Generated code** (`!newAction`) is the most general tool: the model writes a short program from the skills. It runs in a sandbox and under the block guard, and is switched off in the deployed settings until the owner decides.

### Proposed additions

The milestones above are about what the bot can do. These are about how it works with its owner: carrying work across interruptions, learning without being told, and speaking up. Proposed, in the order they would be built after the first production run and Milestone 1; none is planned in detail, and the owner sets the order.

| # | Addition | What it delivers | Needs |
| --- | --- | --- | --- |
| A | Behaviour tests with the real model | Scripted conversations run against the real model and scored by code: did it save the memory, answer from it, refuse a guest, stay in character. Run nightly and after every prompt or model change. The in-world tests use a scripted model, so nothing catches the real one getting worse | The model host free at night |
| B | Jobs that survive interruption | A long task is recorded as a job with its progress, resumes after a restart, a death or another request, and the bot says where it got to. The store's job log exists and nothing calls it yet | Milestone 2's store |
| C | A report at login | When the owner joins: what was done in the meantime, what went wrong, what needs a decision | B, and the turn archive |
| D | Memory without being asked | When turns leave the context, the model is asked for the lasting facts in them; code checks and files them below what the owner said. The same for lessons from failures: where it died and why. Designed in [design/memory.md](design/memory.md) as "Extracted" | A, to measure what it saves |
| E | Plan first on big requests | For a large build the bot answers with a footprint, a list of materials and what storage lacks, and waits for a go-ahead | Milestones 3 and 5 |
| F | Commands that always parse | The model server restricts the output to the command schema, so a malformed command cannot be written | A check that the model host's proxy passes the option through |
| G | Standing orders | "Check the farm every morning", "tell me when iron is below a stack". Each is approved by the owner, listed and revocable, and runs inside the bounds of Milestone 6 | B, Milestone 6 |
| H | Sight | Upstream's vision module sends screenshots to a model, so the bot can look at a build and comment. Depends on a model that accepts images | A check of the available models |
| I | Reaching the bot from outside the game | Ask how things are from a phone or a browser | A login in front of the MindServer page, which has none |

Left out on purpose: a second worker bot (the model host serves one request at a time) and voice input.

## Planned changes to upstream files

Changes already made are listed with their reasons in `fork/deviations.json`. Still planned:

| File | Change | Milestone |
| --- | --- | --- |
| `src/agent/agent.js` | Install the base layer after `initBot`; owner and guest check on incoming messages; open and close the memory store | 1, 2 |
| `src/models/prompter.js`, `profiles/defaults/_default.json` | The `$BASE` digest and recalled memories; later the persona prompt and examples | 1, 2, 5 |
| `src/agent/history.js` | Atomic save of `memory.json`; archive and recall hooks | 2 |

## Corrections to the farming and storage plan

- **Small-fork rule.** Replaced by the fork policy above. Acceptance check C3 becomes "every changed upstream file is in `fork/deviations.json`".
- **Pathfinding guard (Milestone 1, step 5).** `new pf.Movements(bot)` appears about 30 times in `skills.js` and `world.js`. Wrap the pathfinder's break and place exclusion checks once in `guard.js` instead of routing every site through a helper. `collectBlock` already filters candidates through `movements.safeToBreak`. To confirm once dependencies are installed.
- **Trampling (Milestone 3, step 3).** Upstream's pathfinder patch already charges a cost for landing on farmland. Verify it with the farmland count; do not rebuild it.
- **Examples (Milestone 4, step 3).** A profile's `conversation_examples` replaces the default list. New examples go in the fork's `_default.json`.
- **Timers.** They are saved with the memory, and `settings.js` ships `load_memory: false`. The deployed config sets it to `true`.
