# Status

Each working session starts from this file and updates it at the end. The plan is in [roadmap.md](roadmap.md), the designs are in [design/](design/), and small known issues are in [backlog.md](backlog.md).

Last updated 2026-12-31.

## Where things stand

Milestone 0 (foundations) is done except for the bot account's sign-in. Milestone 2 (memory) is partly built ahead of Milestone 1.

| Area | State |
| --- | --- |
| Install | mineflayer pinned to 4.39.0, lockfile tracked, a patch that does not apply fails the install |
| Version bridge | The bot plays on Paper 26.4 through ViaProxy. See [design/server-bridge.md](design/server-bridge.md) |
| Restarts | An agent that exits quickly is retried after 5, 10, 20 … up to 300 seconds, forever |
| Prompt layout | `conversing_context` keeps the system prompt identical between turns. A warm turn went from about 20 seconds to about 7. See [design/model-latency.md](design/model-latency.md) |
| Persona | `profiles/jarvis.json`, approved by the owner |
| Deploy kit | `deploy/`: install, deploy and rollback scripts, hardened systemd units, egress firewall, ViaProxy guard. Installed in the container and rehearsed against a local test server with the real model |
| Structure templates | Capture, list, describe, compare and delete. Merged, with unit and in-world tests |
| Memory store | `src/agent/memory/`: built, reviewed twice, merged. **The bot does not use it yet** |
| Tests | Unit: 248 tests, 246 pass, 2 skipped. In-world: 69 of 69, both directly on Paper 26.1.2 and through the bridge on Paper 26.4 |

## Next

1. **Wire the memory store into the bot** (roadmap step 2c): archive conversation turns, save `memory.json` atomically, recall into the prompt each turn, and the `!remember`, `!recall`, `!forget` and `!pin` commands. The bot must be given a world name from its first run; see "More than one world" in [design/memory.md](design/memory.md).
2. **Embeddings** (step 2b). The owner's cluster serves bge-m3; the container has the key and a firewall rule for it, and a call from the bot's user works. The code that uses it is not written. See "Embeddings" in [design/memory.md](design/memory.md).
3. **Milestone 1**: the base book, protected zones, and owner-only listening with temporary guests.

## Waiting on the owner

- The one-time Microsoft sign-in for the bot's account in ViaProxy. The steps are in [deploy/README.md](../deploy/README.md). After it: point ViaProxy at the real server, deploy, and check that chat is signed.
- Confirm the multi-world proposal in [design/memory.md](design/memory.md).
- Guest limits. Proposed: a guest can ask for chores, items and information, but cannot change zones, rules, places, access or memory, and cannot trigger generated code.
- Default guest duration. Proposed: 60 minutes, capped at 24 hours.
- Milestone order. Proposed as in the roadmap's table.
- The farming and storage plan's own decisions, with proposed answers: chest labels use both item names and categories; protected zones block placing as well as breaking; `keepInventory` on; stock targets are the owner's to pick.

## State of the container

- The deployed bot is stopped, and ViaProxy's config still points at the local test server with no account sign-in, from the rehearsal. Both change at the first production deploy.
- The two test servers run as services, bound to localhost. The in-world tests need operator rights and build in the world, so they run only against these, never against a real server.
- Talking to the running bot for a test: `node tests/talk.js <bot name> "<text>" --from <owner name> --quiet 30`. A shorter quiet window returns before the model answers.
