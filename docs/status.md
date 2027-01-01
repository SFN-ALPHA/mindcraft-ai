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
| Memory store | `src/jarvis/memory/`: built, reviewed twice, merged |
| Memory in the bot | Every conversation turn is archived; `!remember`, `!recall`, `!forget` and `!pin`; relevant and pinned memories are put in the prompt each turn (`$RECALL`); `memory.json` is saved atomically. Merged, with unit and in-world tests. Rehearsed in the container with the real model and the real embedding endpoint: asked to remember two things, he saved both, and after a change of subject answered a question about one from memory |
| Embeddings | A client for an Ollama-compatible endpoint and a fill-in function, merged. Checked against the owner's cluster from the container: bge-m3, 1,024 dimensions, about 40 ms a call when warm |
| Tests | Unit: 301 tests, 299 pass, 2 skipped. In-world: 70 of 70, both directly on Paper 26.1.2 and through the bridge on Paper 26.4 |

## Next

1. **Tidy the package**, if the owner agrees: package identity, one folder for the fork's code, removing unused upstream files, an architecture page, a project CLAUDE.md, one check command.
2. **Milestone 1**: the base book, protected zones, and owner-only listening with temporary guests.
3. **Go live**, once the bot's account is signed in: see "State of the container".

## Waiting on the owner

- The one-time Microsoft sign-in for the bot's account in ViaProxy. The steps are in [deploy/README.md](../deploy/README.md). After it: point ViaProxy at the real server, deploy, and check that chat is signed.
- Whether `develop` may be pushed after each merged and tested job without asking each time, and whether to delete the old local `base` branch (see below).
- Confirm the multi-world proposal in [design/memory.md](design/memory.md).
- Guest limits. Proposed: a guest can ask for chores, items and information, but cannot change zones, rules, places, access or memory, and cannot trigger generated code.
- Default guest duration. Proposed: 60 minutes, capped at 24 hours.
- Milestone order. Proposed as in the roadmap's table.
- The farming and storage plan's own decisions, with proposed answers: chest labels use both item names and categories; protected zones block placing as well as breaking; `keepInventory` on; stock targets are the owner's to pick.

## State of the container

Left from the rehearsals; all of it changes at the first production deploy:

- The bot's service is stopped. ViaProxy's config points at the local test server with no account sign-in.
- The settings say `"world": "rehearsal"`. Set the real world's name before going live; it can never be changed afterwards without moving that world's memories.
- The bot's profile in the container was built by hand from `profiles/jarvis.json` with the placeholders filled in. Rebuild it whenever the repo's profile changes.
- The memories, backups and conversation history made during the rehearsal were moved out of the bot's folder into a `rehearsal-…` folder beside it, so production starts with an empty memory.
- The two test servers run as services, bound to localhost. The in-world tests need operator rights and build in the world, so they run only against these, never against a real server.
- Talking to the running bot for a test: `node tests/talk.js <bot name> "<text>" --from <owner name> --quiet 30`. A shorter quiet window returns before the model answers.

## Branches

- `develop` is the working branch: a clean history on top of upstream `v0.2.0`, safe to publish. It was pushed once, with the owner's approval; later commits are local until he approves the next push.
- `base` is the earlier local history. Older versions of its documents contain private details, so it must never be pushed. It is kept only until the owner decides to delete it.
- Private details (addresses, host names, keys) stay out of tracked files. They live in the git-ignored `private/` folder and in `~/.config/jarvis/`.
