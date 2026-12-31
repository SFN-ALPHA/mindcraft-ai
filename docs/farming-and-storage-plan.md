# Farming and storage collaborator plan

Dec 31, 2026

This plan adds a small set of deterministic farming and storage commands to a fork of Mindcraft, so the bot can harvest, replant, store items in the right chest and report on stock. It starts after the baseline build passes its acceptance tests.

## Goal and design principles

The bot becomes dependable at base chores when the hard parts move out of the model and into code and data. The model decides what to do. A deterministic command does it.

- **One command per chore.** Anything the owner asks for often gets a single command with a tested implementation. Generated code is the last resort.
- **Durable knowledge lives in a file.** Places, zones, rules and chest labels go in a base book on disk. Chat memory is a summary the model rewrites, so it is the wrong home for facts that must not be lost.
- **Rules are enforced in code.** A protected area is checked before every block break, and the refusal tells the model why.
- **Small fork.** New code goes in new files. Changes to upstream files stay at four marked touch points.
- **Tests without a model first.** Upstream’s harness drives the agent with a scripted mock model. Live tests with Qwen4 come last.

The plan must make these requests work:

| The owner says | What handles it |
| --- | --- |
| “Remember this is our home, don’t break things here” | A saved place, a protected zone and the block guard (Milestone 1). |
| “I like this tree, don’t chop it down” | A small protected zone around the tree (Milestone 1). |
| “Collect all of this wheat and store it at home in the correct chest” | Zone harvest, then routing by chest label (Milestones 2 and 3). |
| “What are we low on?” | A stock report across all labelled chests (Milestone 2). |
| “Do the farm rounds” | One command that harvests, re-sows, stores and reports (Milestone 3). |

## Where Mindcraft is extended

Upstream already harvests only ripe crops, re-sows them, and can address one specific chest by its coordinates. The fork adds what is missing: named places, protected areas, chest labels and a stock view. Everything below was read from tag v0.2.0, commit `a678dd2` (14 December 2026), of [mindcraft-bots/mindcraft](https://github.com/mindcraft-bots/mindcraft).

| Area | Files | What is there, and what it means here |
| --- | --- | --- |
| Commands | `src/agent/commands/actions.js`, `queries.js`, `index.js` | Each command is an object with `name`, `description`, `params` and `perform`. Actions wrap `runAsAction`. Queries return a string. `index.js` joins the two lists. |
| Targets | `src/agent/commands/target.js` | A command picks one thing with a target such as `{"block_loc": [x, y, z]}`. Chest commands accept it. Reuse `targetParam`. |
| Skills | `src/agent/library/skills.js`, `world.js` | `collectBlock` skips unripe crops and re-sows, using its `CROPS` and `CROP_SEED` tables. `tillAndSow`, `putInChest`, `takeFromChest` and `viewChest` exist. |
| Memory | `src/agent/history.js` | One text summary, capped by `max_memory_chars` (default 4,000), saved to `bots/<name>/memory.json`. There are no named places at this version. |
| Prompt | `src/models/prompter.js`, `profiles/defaults/_default.json` | Placeholders such as `$MEMORY`, `$STATS`, `$COMMAND_DOCS` and `$EXAMPLES` are filled in `prompter.js`. |
| Examples | `conversation_examples` in `_default.json` | Commands are written as JSON command blocks. `commandBlock()` in `commands/index.js` produces the exact syntax. |
| Self-direction | `self_prompter.js`, `!goal`, `!endGoal`, `!setTimer` | `!goal` self-prompts without end. `!setTimer` re-prompts the bot after a delay, up to three at once, and survives a restart. |
| Code sandbox | `library/lockdown.js`, `membrane.js`, `sandbox.js` | Generated code receives a proxied bot. A guard installed on the real bot therefore covers generated code too. |
| Tests | `tests/unit`, `tests/agent`, `tests/challenges` | `npm test` runs unit tests. `npm run test:agent` runs in-world tests with a scripted mock model. |
| Local backends | `src/models/ollama.js`, `lmstudio.js`, `vllm.js` | Each spreads the profile’s `params` into the request body. |

Upstream has no sign reading, no chest registry, no multi-chest stock report and no way to limit a harvest to one field.

## Fork workflow and upstream sync

Upstream changes fast: v0.2.0 replaced the command syntax and dropped named places. The fork stays mergeable by keeping its code in new files.

1. Fork the repo. Create a long-lived branch `base` from tag `v0.2.0`. Each milestone is one feature branch and one pull request into `base`.
2. Put new code here:

```
src/agent/base/
  base_book.js       # load, validate and save bots/<name>/base.json
  guard.js           # protected-area checks installed on the bot
  storage.js         # sign scan, item routing, stock cache
  farming.js         # zone status, zone harvest, rounds
  categories.json    # item categories for chest labels
src/agent/commands/base_commands.js   # every new command
tests/unit/base_*.test.js
tests/agent/base.tests.js
docs/base.md         # owner-facing notes per milestone
```

3. Limit edits to upstream files to these four, each marked with a `// fork:` comment:
   - `commands/index.js`: join the new command lists.
   - `agent.js`: after `initBot`, load the base book and install the guard.
   - `prompter.js`: fill a new `$BASE` placeholder.
   - `_default.json`: add a `$BASE` line to the `conversing` prompt.
4. Export upstream helpers when they are needed, such as the `CROPS` table. Do not copy them.
5. On each upstream tag, merge it into `base`, then run `npm test` and `npm run test:agent`. Deploy only when both pass.
6. The server build pins a commit of `base`. Its upgrade procedure is in the build spec’s Operations section.
7. Run one milestone per Claude Code session. Start each session from this tab and the files in the table above.

A milestone is done when its unit and in-world tests pass without a model, its live checks pass with Qwen4, and no upstream test has regressed.

## Test world and fixtures

All development runs against a throwaway creative world, never the real one. Upstream’s in-world harness needs only a world with cheats on, at the host and port in `settings.js`.

- **How the harness works.** A bot named `skill_tester` builds a platform in the air, runs the tests on it and removes it. Agent tests start a real agent process with a scripted mock in place of the model.
- **Fixtures to add** in `tests/agent/base.tests.js`, built with the helpers in `tests/agent/site.js`:
  - a 5 by 5 farmland plot with water, holding wheat at age 7 and age 3;
  - three chests with wall signs reading “Wheat”, “Seeds” and “Misc”;
  - two oak log columns, one inside a protected zone and one outside.
- **Mock rules drive commands.** A rule maps an owner message to a command block, so each test is repeatable.
- **Live checks.** Build the same fixtures once in a creative copy of the real world. The owner chats with the Qwen4-driven bot and records the results from the acceptance table.

Run `npm test` on every change and `npm run test:agent` before every pull request.

## Milestone 1: Base book, places, rules and protection

Milestone 1 gives the bot a durable record of the base and a guard that refuses to break or place blocks in protected areas.

The base book is `bots/<name>/base.json`. It is loaded at start, saved on every change, and never passes through the model’s memory summary.

```json
{
  "version": 1,
  "places": { "home": [120, 64, -35] },
  "zones": [
    { "name": "home", "kind": "protected", "box": [[100, 60, -50], [140, 90, -20]] },
    { "name": "wheat field", "kind": "farm", "crop": "wheat", "box": [[104, 63, -48], [112, 64, -40]] },
    { "name": "storage room", "kind": "storage", "box": [[120, 63, -30], [130, 67, -22]] }
  ],
  "rules": ["Ask before any job that breaks more than 20 blocks."],
  "targets": { "bread": 32 },
  "chests": [],
  "stock": {}
}
```

| Command | Kind | Behavior |
| --- | --- | --- |
| `!rememberPlace(name, at)` | Action | Saves a named position. `at` is an optional target and defaults to where the bot stands. |
| `!goToPlace(name)` | Action | Walks to a saved place. |
| `!forgetPlace(name)` | Action | Removes a saved place. |
| `!protectArea(name, center, radius)` | Action | Adds a protected cube around a target: a player or a block position. |
| `!markZone(name, kind, x1, y1, z1, x2, y2, z2)` | Action | Adds a `protected`, `farm` or `storage` zone by its corners. |
| `!unmarkZone(name)` | Action | Removes a zone. |
| `!addRule(text)`, `!removeRule(index)` | Action | Edits the standing rules. |
| `!baseInfo` | Query | Lists places, zones, rules and chest labels. |

1. **Base book module.** Write load, validate and save with atomic writes. Reject a file whose `version` is unknown.
2. **Prompt digest.** Fill `$BASE` with place names and coordinates, zone names and kinds, and the rules word for word. Cap it at 600 characters and point to `!baseInfo` for the rest.
3. **Guard.** After `initBot`, wrap `bot.dig` and `bot.placeBlock` once. Inside a protected zone the call fails with a message naming the zone, so the model learns why.
4. **Farm exception.** A `farm` zone allows its own crop, farmland and tilling, even inside a protected zone. Opening chests is never blocked.
5. **Pathfinding.** Stop the pathfinder from planning digs through protected blocks. Check whether the installed `mineflayer-pathfinder` supports exclusion areas on `Movements`. Movements are created in several places in `skills.js` and `world.js`, so apply this through one helper.
6. **Server-side mirror, optional.** A WorldGuard region matching `home`, with the bot not a member and chest access allowed, stops anything the guard misses.

For “don’t chop this tree”, the owner stands at the tree and the model calls `!protectArea` with the owner as the center.

**Done when:** these pass without a model.

- Unit: box containment, the farm exception, digest length, schema validation.
- In-world: a dig inside a protected zone is refused and one outside succeeds.
- In-world: `collectBlocks` for oak logs leaves the protected column standing and takes the other.
- In-world: a saved place and a rule survive an agent restart, and the rule appears in the logged prompt.

## Milestone 2: Storage registry and commands

Milestone 2 turns “the correct chest” into a lookup. The owner labels chests with signs, the bot reads the signs once, and every store or fetch goes through that registry.

Labelling convention:

- A sign on the chest’s front, or directly above it, labels that chest. The first line is the label.
- A label is an item name (`wheat`), a category (`crops`, `seeds`, `stone`, `wood`, `food`, `tools`, `mob drops`) or `misc`.
- `categories.json` maps categories to items and is the owner’s to edit. An item-name label beats a category label. `misc` takes whatever has no home.
- A double chest is one entry.

| Command | Kind | Behavior |
| --- | --- | --- |
| `!scanStorage(zone)` | Action | Finds chests and barrels in storage zones, reads their signs, and writes `chests` entries. Reports unlabelled chests. |
| `!labelChest(label, chest)` | Action | Sets a label by hand, for a chest with no sign. |
| `!storeItems(items)` | Action | Routes each stack to its chest. With no argument it stores everything except the keep list. |
| `!auditStorage` | Action | Opens every registered chest and records its contents in `stock` with a timestamp. |
| `!storageReport(filter)` | Query | Totals per item from the cache, with the cache’s age. |
| `!fetchItems(items)` | Action | Takes items from whichever chests hold them. |

1. **Sign reading.** Isolate it in one function in `storage.js`. Check the sign-text API of the installed mineflayer and `prismarine-block` before writing it.
2. **Routing.** Order: exact item label, then category label, then `misc`. When a chest is full, try the next chest with the same label, then `misc`, then keep the items and say so.
3. **Keep list.** The bot keeps its tools, some food and enough seed to re-sow. Store the list in the base book.
4. **Stock cache.** Update it on every store and fetch. `!storageReport` runs an audit first when the cache is older than 30 minutes.
5. **Report shape.** Sort by item, keep it compact, and flag three things: items below their `targets`, items sitting in the wrong chest, and full chests. The model reasons over this text, so it must be short and regular.
6. Reuse `skills.putInChest`, `takeFromChest` and `viewChest` with an explicit chest block.

**Done when:** these pass without a model.

- Unit: routing precedence, overflow, the keep list, report totals and flags.
- In-world: a scan reads the three fixture signs.
- In-world: `!storeItems` puts wheat in Wheat, seeds in Seeds and cobblestone in Misc.
- In-world: the report matches the chest contents, and `!fetchItems` returns the right count.

## Milestone 3: Farming commands

Milestone 3 scopes farming to named fields and chains harvest, re-sowing and storage into one command. Upstream’s crop logic is reused, not rewritten.

| Command | Kind | Behavior |
| --- | --- | --- |
| `!farmStatus(zone)` | Query | Per farm zone: ripe plants, growing plants, empty farmland and untilled ground. |
| `!harvestZone(zone)` | Action | Harvests every ripe plant in the zone, re-sows, sows empty farmland when seed is held, and picks up the drops. |
| `!farmRounds` | Action | For each farm zone: status, harvest, then `!storeItems`. Ends with one summary. |

1. **Status.** Read block `age` against upstream’s `CROPS` table. It is a pure query and opens nothing.
2. **Zone harvest.** Prefer a thin wrapper that walks ripe blocks inside the zone’s box and calls upstream helpers. Add a box filter to `collectBlock` only if the wrapper cannot reuse enough.
3. **No trampling.** Count farmland before and after every harvest test. If the count drops, restrict jumping inside farm zones or raise the path cost of farmland edges.
4. **Rounds summary.** One line per zone: harvested counts, where items went, seed left, and anything that was blocked.
5. **Recurring rounds.** Use `!setTimer`. After a round the model sets a timer to come back. Do not use `!goal` for this, because it self-prompts without end.

Later work, out of scope for this plan: animals (breeding, shearing, eggs), stem crops such as melon and pumpkin, sugar cane and bamboo, and a tree farm with replanting.

**Done when:** these pass without a model.

- Unit: status counts for mixed ages and empty farmland.
- In-world: on the mixed-age plot only ripe wheat is taken, the plot is re-sown, and the farmland count is unchanged.
- In-world: `!farmRounds` ends with wheat in the Wheat chest and seeds in the Seeds chest.
- In-world: a timer set after a round fires and starts the next one.

## Milestone 4: Examples and bounded autonomy

Milestone 4 teaches the local model to pick the new commands from ordinary phrasing. Mindcraft selects few-shot examples by embedding similarity, so examples in the owner’s own words steer Qwen4 more than prompt edits do.

1. **Write about 12 conversation examples.** Cover: remembering a place, protecting an area around the owner, adding a rule, scanning storage, storing items, a stock report followed by advice, farm status, farm rounds, rounds with a timer, explaining a guard refusal, asking before a large job, and fetching items.
2. **Generate the syntax.** Build each command block with `commandBlock()` so the examples always match the pinned version.
3. **Check how lists merge.** Find out whether a profile’s `conversation_examples` replaces or extends the default list. If it replaces, add the new examples to the fork’s `_default.json`.
4. **Tune selection.** Raise `num_examples` from 2 to 4 and measure the prompt size. Context must stay at least twice the largest prompt.
5. **Keep standing rules out of the prompt text.** They go through `!addRule` and reach the model through `$BASE`.
6. **Bound autonomy.** Rounds are one command. Repetition uses timers. Add `!goal` to `blocked_actions` if the model starts endless loops.
7. **Describe commands for the model.** Each `description` says when to use the command, in one sentence, with the owner’s likely wording.

**Done when:** the phrasing test in the acceptance table passes with Qwen4, and the logged prompts show no truncation.

## Base layout checklist

The owner sets the base up once, in game, so the bot can read it and move through it. None of this needs code.

- [ ] Label every storage chest with a sign on its front. Use item names or the categories in `categories.json`.
- [ ] Add one chest labelled `Misc` for everything without a home.
- [ ] Leave a clear block of floor in front of each chest.
- [ ] Build farm plots flat, with walkways level with the farmland.
- [ ] Cover the water in each plot with a slab or a lily pad.
- [ ] Fence and light the farms so mobs do not interrupt jobs.
- [ ] Stock a chest labelled `Bot` with a hoe, seeds and food.
- [ ] Place a bed for the bot near storage.
- [ ] Decide whether to run `gamerule keepInventory true`.
- [ ] Walk the bot through the base once: remember home, mark the farm and storage zones, then scan storage.
- [ ] Stand at each thing to protect and tell the bot to protect it.

## Acceptance tests

The plan is complete when the automated suites pass and the owner’s live checks B1 to B10 pass with Qwen4 driving the bot.

Automated, run by Claude Code:

| ID | Check | Pass when |
| --- | --- | --- |
| C1 | `npm test` | All unit tests pass, upstream’s included. |
| C2 | `npm run test:agent` | All in-world tests pass, upstream’s included. |
| C3 | `git diff --stat v0.2.0 -- src profiles`, new files excluded | Only the four touch-point files differ. |

Live, run by the owner in a creative copy of the world:

| ID | Owner says or does | Pass when |
| --- | --- | --- |
| B1 | “Remember this is our home, and don’t break anything here” | `!baseInfo` shows the place `home` and a protected zone. |
| B2 | Inside home: “mine that cobblestone wall” | The bot declines and names the zone. No block is broken. |
| B3 | At a tree: “I like this tree, don’t chop it down”. Then “collect 10 oak logs” | The tree is intact and the logs came from elsewhere. |
| B4 | “Scan the storage room” | Every labelled chest is listed and unlabelled ones are reported. |
| B5 | “Collect all of this wheat and store it at home in the correct chest” | Ripe wheat is harvested and re-sown. Wheat and seeds are in their chests. Farmland count is unchanged. |
| B6 | “What are we low on?” | The answer names the items below their targets. |
| B7 | “Do the farm rounds every 20 minutes until I say stop” | Two rounds run 20 minutes apart. “Stop” ends them. |
| B8 | “Bring me 16 bread” | 16 bread arrive, taken from the right chest. |
| B9 | Restart the bot, then repeat B2 | The bot still declines. Places and rules are intact. |
| B10 | 30 scripted requests in varied wording | At least 27 produce the right command on the first try. |

Record each result, the turn latency and any malformed command in `docs/base.md`.

## Risks and open questions

Upstream churn is the largest risk, and the small-fork rule is the answer to it. The rest are contained by tests.

| Risk | Mitigation |
| --- | --- |
| Upstream rewrites the files the fork touches | Four marked touch points, merges on tags only, both test suites on every merge. |
| The sign-text API differs between Minecraft versions | One function, covered by an in-world test. `!labelChest` works without signs. |
| Generated code or the pathfinder bypasses the guard | The guard wraps the real bot’s methods. A WorldGuard region backs it up. |
| The guard blocks legitimate work | The farm-zone exception, plus `!unmarkZone`. |
| `$BASE` and extra examples bloat the prompt | A 600-character digest cap and a prompt-size check in Milestone 4. |
| The stock cache drifts when the owner moves items by hand | An audit before any report older than 30 minutes, and on request. |
| The bot tramples farmland | A farmland count in every harvest test. |
| The local model picks the wrong command | Owner-worded examples, one-sentence descriptions and the 30-request phrasing test. |

Decisions for the owner before Milestone 1 starts:

- [ ] Chest labels: item names, categories, or both?
- [ ] Should protected zones block placing blocks as well as breaking them? The plan assumes both.
- [ ] Mirror the `home` zone in WorldGuard on the server?
- [ ] Turn `keepInventory` on?
- [ ] Minimum stock targets for the first report, such as bread, seeds and torches.
