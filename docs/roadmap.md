# Jarvis roadmap

Where the project stands today is in [status.md](status.md). The designs are in [design/](design/), small known issues in [backlog.md](backlog.md), and the detailed farming and storage design in [farming-and-storage-plan.md](farming-and-storage-plan.md); where that plan and this file disagree, this file wins.

The fork starts from upstream Mindcraft `v0.2.0` (commit `a678dd2`).

## Decisions

- **Name.** The bot is called Jarvis. There is one bot.
- **Deployment.** A dedicated unprivileged LXC container, run by systemd. No Docker. See [deploy/README.md](../deploy/README.md).
- **Persona.** Jarvis behaves like a capable butler in the manner of the Iron Man character: semi-formal, a little sarcastic, and always working for his employer. See [design/persona.md](design/persona.md).
- **Access.** Jarvis listens only to the owner. The owner can grant another player access for a limited time by telling Jarvis in chat, and can revoke it. The checks are in code, not in the prompt.
- **Target server.** A private family survival server on Paper 26.4, standard Minecraft with no plugins, in online mode with a whitelist. The world is backed up. So chat senders are verified by the server, and Jarvis's own guard is the only protection against his mistakes; the backup is the rollback.
- **Account.** The server keeps online mode. Jarvis has his own Microsoft account with a Minecraft Java licence. See [design/server-bridge.md](design/server-bridge.md).
- **Model.** A local model served by llama.cpp on one shared GPU. Jarvis may keep the model loaded while the owner is online. See [design/model-latency.md](design/model-latency.md).
- **Worlds.** One Jarvis and one memory across several worlds, with every memory tagged by its world. See [design/memory.md](design/memory.md).
- **Fork.** This is a permanent custom fork. It may change upstream files where that clearly improves Jarvis. See the fork policy.

## Fork policy

Upstream moves fast: 112 commits in the 60 days before `v0.2.0`, most of them in movement, combat and survival. That work is worth keeping access to, so the fork deviates on purpose, not everywhere.

- **Files we own.** The small files where our needs differ from upstream's: message handling and access in `agent.js`, memory in `history.js`, process restarts in `agent_process.js`, prompts and profiles, `prompter.js`, the command index and `settings.js`. Change them freely.
- **Files we follow.** The physical-skill layer: `skills.js`, `world.js`, `modes.js`, `combat.js`, `reflexes.js` and the `patches/` folder. Change them only through small hooks marked `// fork:`, so upstream's fixes still merge.
- **New code goes in new files**, under `src/jarvis/`: `src/jarvis/memory/`, `src/jarvis/templates/`, and later `src/jarvis/base/`. New commands join upstream's list through one hook, `src/jarvis/commands/index.js`.
- **Every changed upstream file is listed** in `fork/deviations.json` with its reason. A test fails when a changed file is missing from the list.
- **Upstream sync is a choice per release.** Review each upstream tag and merge it when it brings something we want. Both test suites must pass before a deploy.

## Milestones

| # | Milestone | What it delivers | Status |
| --- | --- | --- | --- |
| 0 | Foundations | `upstream` remote and `v0.2.0` tag; a first install with dependencies pinned to the versions the patches target (npm's newest minecraft-data is 3.120.0, the patch targets 3.97.0), then a committed lockfile; Node 22; the two test servers; both upstream suites passing on each, with bridge defects listed; the LXC container running ViaProxy and the unmodified bot against the local model; turn latency measured cold, warm and contended; restart fix; deploy and rollback procedure; CI | Done, except the bot account's sign-in |
| 1 | Base book, protection and access | Plan Milestone 1, plus owner-only listening with temporary guests | Not started |
| 2 | Memory | A dated journal, recall over the journal and saved histories, resumable jobs, safe writes of `memory.json`; and structure memory: capture a build as a template and describe it. See [design/structures.md](design/structures.md) | Store and template capture built; wiring into the bot is next |
| 3 | Storage | Plan Milestone 2 | Not started |
| 4 | Farming | Plan Milestone 3 | Not started |
| 5 | Building from templates | Build a template anywhere, turned or mirrored, with materials from storage; edit templates on request; design new ones; repair a build from its snapshot; the skill book | Not planned in detail |
| 6 | Examples and bounded autonomy | Plan Milestone 4, with the Jarvis prompt and examples tuned for the local model | Not started |
| 7 | Chest room organizing | `!sortStorage`: move misplaced items to their chest and merge partial stacks | Not planned in detail |
| 8 | Mining zones | A `mine` zone kind and `!mineZone`, which never leaves its box | Not planned in detail |
| 9 | Exploring and mapping | `!explore` and points of interest saved as places; map drawing depends on the server type | Not planned in detail |
| 10 | Travel and the Nether | `!goToPlace`: go to a remembered place, through a remembered portal when it is in another dimension. See [design/travel.md](design/travel.md). Needs places from Milestones 1 and 2 | Not planned in detail |

Milestones 5 and 7 to 10 each get their own plan document when we reach them.

## Planned changes to upstream files

Changes already made are listed with their reasons in `fork/deviations.json`. Still planned:

| File | Change | Milestone |
| --- | --- | --- |
| `src/agent/agent.js` | Install the base layer after `initBot`; owner and guest check on incoming messages; open and close the memory store | 1, 2 |
| `src/models/prompter.js`, `profiles/defaults/_default.json` | The `$BASE` digest and recalled memories; later the Jarvis prompt and examples | 1, 2, 5 |
| `src/agent/history.js` | Atomic save of `memory.json`; archive and recall hooks | 2 |

## Corrections to the farming and storage plan

- **Small-fork rule.** Replaced by the fork policy above. Acceptance check C3 becomes "every changed upstream file is in `fork/deviations.json`".
- **Pathfinding guard (Milestone 1, step 5).** `new pf.Movements(bot)` appears about 30 times in `skills.js` and `world.js`. Wrap the pathfinder's break and place exclusion checks once in `guard.js` instead of routing every site through a helper. `collectBlock` already filters candidates through `movements.safeToBreak`. To confirm once dependencies are installed.
- **Trampling (Milestone 3, step 3).** Upstream's pathfinder patch already charges a cost for landing on farmland. Verify it with the farmland count; do not rebuild it.
- **Examples (Milestone 4, step 3).** A profile's `conversation_examples` replaces the default list. New examples go in the fork's `_default.json`.
- **Timers.** They are saved with the memory, and `settings.js` ships `load_memory: false`. The deployed config sets it to `true`.
