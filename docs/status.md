# Status

Each working session starts from this file and updates it at the end. The plan is in [roadmap.md](roadmap.md), the designs are in [design/](design/), and small known issues are in [backlog.md](backlog.md).

Last updated 2027-01-01.

## Where things stand

**The bot went live on the owner's server on 2027-01-01**: signed in, heard, obeyed and answered there. Milestone 0 (foundations) is done. Milestone 1 (base book, protection, access) is built. Milestone 2 (memory) is partly built.

| Area | State |
| --- | --- |
| Install | mineflayer pinned to 4.39.0, lockfile tracked, a patch that does not apply fails the install |
| Version bridge | The bot plays on Paper 26.4 through ViaProxy. See [design/server-bridge.md](design/server-bridge.md). The answer to a teleport is never held back by the movement throttle; before that fix a 26.4 server could ignore the bot's clicks on blocks. A click never overtakes a held movement packet |
| Restarts | An agent that exits quickly is retried after 5, 10, 20 … up to 300 seconds, forever |
| Prompt layout | `conversing_context` keeps the system prompt identical between turns. A warm turn went from about 20 seconds to about 7. See [design/model-latency.md](design/model-latency.md) |
| Persona | `profiles/jarvis.json`, approved by the owner. Revised after the rehearsals: a reply that ends in a command does not claim its outcome, the outcome is reported when the command answers, passing events are not saved as memories, and the base book as shown outranks the conversation |
| What is said in chat | A long reply is split at spaces. Text the model writes before a command that answers at once is not said or kept, so the first thing heard is the outcome; if the model then says nothing, the command's own result is whispered. A command written in the model's tool-call format is not whispered, and the model is asked again |
| Deploy kit | `deploy/`: install, deploy and rollback scripts, hardened systemd units, egress firewall, ViaProxy guard; the profile the bot runs is built at each start from the release's profile and the install's own values. Installed in the container and rehearsed against a local test server with the real model |
| Layout | Everything the fork added under `src/` is in `src/fork/`; unused upstream files (Docker, the Python wrapper, example profiles) are removed; the package is `mindcraft-ai` 0.1.0; `tools/check.sh` runs every check; [architecture.md](architecture.md) explains how the program is put together |
| Base book | Named places, zones and standing rules per world, nine commands, a digest in the prompt (`$BASE`). See [design/base-book.md](design/base-book.md) |
| Block guard | Nothing is dug or placed inside a protected zone, by command, skill, plugin or generated code; a farm zone lets its crop be worked; the pathfinder plans around protected blocks; an unreadable base book protects everything. See [design/guard.md](design/guard.md) |
| Access | Only the owner is heard; guests by `!allowUser` for a time, `!revokeUser`, `!whoCanTalk`; every command classified and checked where it runs. A guest is whispered only the answers to them, and a guest's prompt holds only their own exchanges: no summary, no goal, nothing of the owner's conversation. Reviewed three times; all three rounds of fixes are merged (see "Known problems"). See [design/access.md](design/access.md) |
| Structure templates | Capture, list, describe, compare and delete. Merged, with unit and in-world tests |
| Memory store | `src/fork/memory/`: built, reviewed twice, merged |
| Memory in the bot | Every conversation turn is archived; `!remember`, `!recall`, `!forget` and `!pin`; a memory has a position only when the command gives one, and only the owner's turn can pin; relevant and pinned memories are put in the prompt each turn (`$RECALL`); `memory.json` is saved atomically. Merged, with unit and in-world tests. Rehearsed in the container with the real model and the real embedding endpoint: asked to remember two things, it saved both, and after a change of subject answered a question about one from memory |
| Embeddings | A client for an Ollama-compatible endpoint and a fill-in function, merged. Checked against the owner's cluster from the container: bge-m3, 1,024 dimensions, about 40 ms a call when warm |
| Tests | Unit: 590 tests, 588 pass, 2 skipped. In-world: 83 of 83 directly on Paper 26.1.2 and 83 of 83 through the bridge on Paper 26.4 in the last full run. One combat test has failed once after the test before it and passes alone (see the backlog). CI on GitHub runs the unit tests and the lint on every push |

## Next

1. **In hand:** biome names behind the bridge, iron doors, and the storage registry (Milestone 3, first of three jobs).
2. **Iron doors**: the bot opens wooden doors, gates and trapdoors on its way and shuts them; a door worked by a button, lever or plate it cannot pass yet. Asked for by the owner on the first day.
3. **Milestone 3** (storage), and the proposed additions in [roadmap.md](roadmap.md) (behaviour tests with the real model, resumable jobs, a report at login and others), in the order the owner picks.

## Known problems

- **The owner's order to let a player in was refused when it arrived while the bot was still answering something else** ("did not name Alex in what they just said"). Found on 2027-01-01 in the rehearsal with the real model; the in-world tests use a scripted model that answers at once and never produced this timing. Fixed: a change of who is heard now goes by the owner's own words, whichever turn carries them out, for two minutes; a revoke is final for everything said before it; an order is used up by the first grant it leads to. Reviewed twice, and confirmed with the real model on 2027-01-01: an order sent while the bot was answering another question was carried out, and so was one followed by a second line before its answer. See [design/access.md](design/access.md).
- **Rehearsed with the real model on 2027-01-01**, in the container against the local test server, with two test players talking in chat: the owner was heard, the bot protected an area when asked in plain words and then refused to dig inside it, let a guest in, answered the guest, refused the guest's requests to remove the zone and to change its memory, revoked the guest and was then silent to them. A reply takes 10 to 25 seconds. One flaw in the persona prompt made it end most replies with the stop command; that is fixed. Smaller observations are in [backlog.md](backlog.md).
- **Rehearsed again the same day for how the bot answers.** It used to answer before its command had answered and then answer again, and once said a zone was removed without running any command, because the earlier conversation said so. After the persona revisions it says "Right away, sir.", runs the command and reports what came of it, and it removed the zone when asked. A scripted model cannot show any of this: only a rehearsal with the real model does.
- **First day on the real server, 2027-01-01.** Two things no test had shown: nobody heard the bot's whispers, because the server wanted the whisper command signed and the bridge signs only chat (fixed by the server setting above); and a bare greeting got no answer, because the prompt let the bot stay silent when it had nothing to do (fixed: the owner is always answered). Still to check: the bot named a Nether biome while standing in the overworld, so biome names may be mistranslated behind the bridge.
- **Access control: the four blocking findings of the third review are fixed**, and the third round of fixes is merged. What remains open is in [design/access.md](design/access.md), under "Accepted trade-offs, and what is not covered".
- The placements that were sometimes refused had two causes in the movement throttle, both fixed: the answer to a teleport could be dropped, and a click could overtake a movement packet that was being held. The second also happened without the bridge.

## Waiting on the owner

- Confirm the multi-world proposal in [design/memory.md](design/memory.md).
- Guest limits as built, each one line in the policy table to change: a guest can ask for chores, moving, crafting and items the bot carries; cannot take from chests or furnaces, trade, build or dig, gather anything but natural blocks, use long-term memory, or change zones, rules, places, memory or access. Guests hear only the answers to them while their grant lasts.
- Milestone order. Proposed as in the roadmap's table.
- The farming and storage plan's own decisions, with proposed answers: chest labels use both item names and categories; protected zones block placing as well as breaking; `keepInventory` on; stock targets are the owner's to pick.

## State of the container

Live since 2027-01-01:

- The bot's service and ViaProxy run against the owner's server, with the bot's Microsoft account signed in to ViaProxy. The world's name in the settings is fixed now: it cannot be changed without moving that world's memories.
- The server runs with `enforce-secure-profile=false` and ViaProxy with `chat-signing: false`, or nobody hears the bot's whispers: see "Chat signing" in [deploy/README.md](../deploy/README.md).
- The rehearsal versions of the three changed config files (firewall, ViaProxy, settings) are kept beside them in the container, and the rehearsals' memories in `rehearsal-…` folders beside the bot's folder. The private notes list them.
- **A rehearsal with the real model now needs those three files switched back, which takes the bot off the owner's server.** Arrange it with the owner, or set up a second bot service for rehearsals (in the backlog).
- The two test servers run as services, bound to localhost, with their own ViaProxy. The in-world tests need operator rights and build in the world, so they run only against these, never against a real server.
- Talking to the running bot for a test: `node tests/talk.js <bot name> "<text>" --from <owner name> --quiet 30`. On the live bot this speaks as the owner in the owner's world.

## Branches

- `develop` is the working branch and the only one pushed: a clean history on top of upstream `v0.2.0`. The owner allows a push after each merged job once the checks pass and the unpushed commits have been scanned for private details.
- The earlier local history (`base`) was deleted with the owner's agreement; a bundle of it is kept in the ignored `private/` folder and must never be pushed.
- Private details (addresses, host names, keys) stay out of tracked files. They live in the git-ignored `private/` folder and in `~/.config/mindcraft-ai/`.
