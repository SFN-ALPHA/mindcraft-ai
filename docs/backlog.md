# Backlog

Small known issues and decisions that do not belong to a milestone yet. Move an item into a milestone's plan when it is picked up, and delete it when it is done.

## Bot

- Every 22 messages or so the history is compacted, now in quiet moments (see design/model-latency.md). Still to be seen live: whether a brisk conversation drops the summary so often ("Memory summary dropped" in the journal) that the turns reach the bound and the owner waits after all, and what a dropped summary does to the model server's prompt cache.
- Temporary blocks: the shelter's walls and scaffolding are on record, but not bridges, the pathfinder's towers or other blocks upstream's skills place, and what a shelter dug into the ground is not filled in again. Walls put up before the record (four dirt blocks in a doorway, seen on the owner's server on 2027-01-01) have to be removed by hand.
- Scaffolding: the middle of a wide roof stays out of reach, since the bot does not step from its pillar onto the roof or pillar up inside; a cell with no walkable column costs about 20 s of path search; cobblestone dug without a pickaxe does not come back and the answer does not say so.
- The owner's servers run Paper 26.4.1 since 2027-01-02; the bridge test server is still 26.4 (same protocol number, 775). Update it when convenient.
- A chest command asked for fewer of an item than the bot holds in unlike kinds moves none and asks for `name#tag`. To be seen: whether the model copes with that, or whether a plain name should mean the plain kind.
- Patrol: the first walk to an area the bot is outside of is upstream's travel and may dig; a patrol ended by self-defence is not taken up again by itself; a wall put up after the route was made can end the walk as stuck; walking through a door on patrol is not tested in the world; named blocks are seen through walls.
- Presence: a changed setting takes effect only when the agent is made again; `systemctl stop` still ends the bot without a clean close of the memory; an owner who has server listings switched off in the game's options is not seen.
- `!materialsPlan`: a blast furnace or smoker near the bot does not count as a station; a typed (not model-made) call can give items only.
- When a prompt overflows and is retried, the context block can be sent twice (`lmstudio.js`, `text.js`).
- A spawn failure that exits with code 0 is not retried.
- In the deploy rehearsal the bot tried `!newAction` to dig to the surface, found it disabled and said so. Milestone 1's commands should cover such basics, so it does not need generated code for them.
- Template materials: `redstone_wire`, `tripwire`, crops and potted plants are listed as "not items"; a wheat crop counts as wheat, not seeds; candles, sea pickles and snow layers count as one whatever their number. Fix before building from templates.
- Seen in the rehearsal with the real model on 2027-01-01, none of it blocking:
  - At every start the journal has `Error getting server ... Expected 26.1, but found 26.4` (upstream's status ping sees the server behind the bridge) and three times `Error with embedding model, using word-overlap instead` (upstream picks examples and skills with an embedding model the profile does not name). Both are harmless and hide real errors. The second could use the embedding server that memory uses.
- The model sometimes answers from what its prompt holds where a command would check it ("Only you, sir" with no `!whoCanTalk`). Right so far; a behaviour test with the real model should watch for it.
- `Access.said` takes what a guest's turn adds for the page operator's words if the page ran a command under that guest's name meanwhile, which lifts the guest's hold early. Pass the turn to `said`, as `mark` gets it.
- A typed `!lookAt` from a guest with no earlier exchanges sends the vision model the image alone. And `strictFormat` turns an image that follows a user or system entry into `[object Object]` (upstream; vision is off in the deployed settings).
- When a prompt is too long, `lmstudio.js` drops the first turn and retries; on a guest's turn that can be their question.
- Vision is off in the deployed settings, and `!lookAt` then only answers "Vision is disabled". Turning it on needs a renderer that knows the game version (prismarine-viewer's textures stop at 1.21.4) and a model served with image input (the bot's is not). Until then, hide `!lookAt` with `blocked_actions` so the model reads the surroundings with `!nearbyBlocks` and `!entities` at once.
- A second bot service for rehearsals with the real model, on the test servers, so that a rehearsal does not take the live bot off the owner's server. It needs its own name, folder and MindServer port, and the model serves one request at a time.
- ViaProxy could sign the whisper command with a plugin (it has the account's chat session and signs chat already). Then the server could enforce signed chat again. Only the real server can test it.
- The bot made up a detail on its first day ("just south of the base", with no base recorded). The prompt could say that an empty base book means no base is known yet.
- Doors, left after the door work: iron trapdoors are not handled; double iron doors and slow redstone doors are untested; a button round a corner is pressed without checking it is in sight; diagonal, jump and drop moves still take a closed hand door for free space, so a follow can stick in one until the stuck helper opens it; `useDoor` on a hand door still walks forward blindly and has no in-world test.
- When idle, the `door_closing` mode shuts every open door within 10 blocks, also one somebody left open on purpose. If the owner wants open doors left alone, limit it to doors the bot opened.
- Tests that fail when the container is busy: the timing tests "an owner is answered within two answers however fast a guest talks" in `tests/unit/access_agent.test.js` the tidy timing test and "a hall of 150 chests is described, searched and planned in short answers, quickly" in `tests/unit/storage_room.test.js`, "one fit is quick, and so is a library of 300" in `tests/unit/template_fit.test.js`, and in-world tests that wait for a teleport or a `/setblock`. They pass alone. A full in-world run is only a verdict when no other test run is going in the container.
- "bot histories are read a page at a time" in `tests/unit/sessions.test.js` races with the 60 ms autosave and fails now and then. Make the test wait for the save instead of a fixed time.
- Chat pacing (`src/fork/chat.js`): lines still waiting are lost when the bot exits, `!stfu` does not empty the queue, and `Access.tell` and the message on a clean kill go round it.
- Shulker boxes are not read or recorded as containers.
- `analyse.js` counts a tree that reaches more than 3 blocks past the walls only in part, so keeping the tree in a learnt build saves part of it.
- Inside a `mine` zone the bot may mine ore and stone but the pathfinder may not yet dig its way through.
- `!describeTemplate` with a `layer` prints the map whatever its width. Cap it, so a wide layer cannot flood a small model's context.
- Sign text is captured into templates but has not been read from a real sign in an in-world test. It is not shown to the model, and should stay out of prompts unless treated as untrusted text.

## Web UI

- The MindServer listens on localhost only and has no login. Reach it by SSH tunnel (`-L 8080:localhost:8080`) and close the tunnel afterwards; never expose it.
- It accepts WebSocket connections from any web page origin. Add an origin check.
- It has no stop button for an agent that is waiting to retry.

## Memory in the bot

- A memory's position cannot be changed after it is saved (it must be forgotten and saved again), and `!remember`'s `where` cannot name another dimension.
- Stopping the service does not close the memory store cleanly (a WAL file is left). Nothing is lost, since the WAL is replayed at the next start, but the bot should close the store on SIGTERM.
- The first recall after the embedding model has been idle waits 1.5 seconds, gets no vector in time and falls back to keywords; the request still warms the model for the next turn.
- `!forget` hides a memory but not the conversation in which it was said; `!recall` can still show that under past conversations. Decide whether forgetting should also hide the turns.
- Anyone listed in `only_chat_with` counts as the owner for a memory's source, and `$OWNER` is the first entry. Revisit when guest grants arrive in Milestone 1: a guest must not write owner-grade memories.
- Agents created from the web page have `world` and `long_term_memory` stripped by `settings_spec.json`, so their memory is off. Agents started by `main.js` are not affected.
- **Saving a session copies a live memory database as plain files.** `syncDir` in `src/mindcraft/sessions.js` copies the whole bot folder, `memory.db` and its WAL included, while the bot has it open, and loading a session puts that copy back over the current memory and its backups. Leave the database and `backups/` out of sessions, or copy it through the store's backup.
- With `only_chat_with` empty nobody counts as an owner, so nothing can be pinned. Fine for this deployment, which always sets it.
- No test covers the recovery notice or the `current_speaker` paths in `agent.js`, or the `world` check in `deploy/check-settings.cjs`.
- Upstream's example selection and skill-doc selection still use word overlap; they could use the memory embedder.
- `!recall` shows where the bot stood when a memory was saved, which is not always where the thing is.
- The in-world tests leave `bots/test_agent/memory.db` in the test machine's checkout copy.

## Access

- When a goal is held because a guest spoke and the owner is away, the notice is whispered once, possibly to nobody. Keep it for when the owner next speaks.
- On a server that puts a rank or team prefix on names, nobody is heard, the owner included, because a sender's name must match the chat line exactly. Support a configured name format if such a server is ever used.
- For guests, `!collectBlocks` refuses some ordinary blocks (cobblestone, sandstone, terracotta, obsidian, moss). Widen the list if it gets in the way.

## Memory store

- `open` checks the live file with `quick_check`. A lost write that leaves the row count unchanged passes it; the daily backup's full check is the backstop, so a failed backup must be reported loudly by the calling code.
- Two processes must never open one memory file: recovery takes no lock before it swaps files. The services for different worlds must be set to conflict.
- The index repair uses `writable_schema`. A newer Node may turn on SQLite's defensive mode, which blocks it; recovery would then fall back to the backup, and a test would fail.
- Backup cost at real size is unmeasured: the full check runs on the main thread.

## Deploy and tools

- Releases that failed and were never rolled back are not pruned.
- An in-world run at another height (`--y 225`) that is cut off leaves its platform above the main test site, where the next full run takes it for the surface. The runner clears a leftover platform only at its own height: it should look above and below as well.
- `tools/remote-test.sh` runs the bot as the admin user, so do not test code generation that way.
- The in-world test "gets out of sight of a blaze that hits it from far off, when idle" failed once in a full run with "it answered a blaze that had not hurt it": the fight of the test before it was still being reported. It passes alone, 4 of 4. Make it wait for the earlier fight to be over instead of a fixed time.
- Every worktree that runs tests leaves a copy of itself with its own `node_modules` in the container's dev folder, about 1 GB each. Twelve were removed by hand on 2027-01-01. `tools/remote-test.sh` should remove the copies of worktrees that no longer exist.
- `lint:fork` covers `.js` and `.mjs` only, so the `.cjs` files in `deploy/` are not linted.
- `patch-package` warns at every install that the minecraft-data patch was written for 3.97.0 and is applied to 3.120.0. It applies, and this is upstream's state; regenerate the patch to silence it.

## Decisions for later

- **Code generation.** `!newAction` is off by default. Decide in Milestone 9 whether to turn it on inside the container.
- **Models per role.** A profile accepts separate `code_model` and `vision_model` entries, so chat can stay local while code generation or design uses a stronger model.
- **Lint.** `eslint src` reports 171 errors on unmodified upstream code. The lint gate covers the fork's own files only.

- Designing templates, open: `!findSite` and `!repairPlan` do not say which blocks of a template will be left out (the check and `!repairBuild` do); the "cannot place" line names the block only, so a refusal caused by a state, like three candles in one cell, reads as the block; the check does not cover trapdoors, vines, bells, flower pots or wall hanging signs; swapping a wood takes one `!templateReplace` per block kind; eight more command descriptions are in the prompt, not yet measured.
- `!getMaterials`, open: gathering has not run in the game, does not walk to a named source first and digs within the skill's own range; a craft that mixes wood species and a smelt the upstream skill does not know (stone to smooth stone) stop the job with the skill's words; a wanted furnace is left standing without a pickaxe; with `gather` off the job stops at the first gather step even when a later craft does not need it; a stale chest count, a stop during the job and a station that cannot be set down are covered by fakes only.
- The bridge watch writes systemd's start and finish lines to the journal once a minute. Its own findings are the lines with `viaproxy-watch:`.
- `world.sh`, open: a real switch has not been run in the container yet; success means the services are up, not that the bot has joined (a bot that is not on the new server's list of allowed players loops inside an active service); `switch` checks the loaded rules only, so a rule added by hand and not written to the file is lost at reboot; the dated copies are never removed; `world.sh` and `deploy.sh` do not lock each other out.
