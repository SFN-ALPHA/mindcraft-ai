# Patrols and search patterns

The owner asked on 2027-01-01 for the bot to patrol an area in different search patterns, to explore it or to guard it. This is the design of Milestone 9. Routes and the walk are built (see the end); the explore and guard purposes are not.

**One idea covers both uses: a route worked out by code over an area and walked as a job, which reports what it sees.** The model picks the area, the pattern and the purpose from what the owner says; code makes the route and walks it, since steering step by step would take a model turn for every few blocks. What to do about a sighting is the model's decision, within what the owner allowed: the walk hands it the sighting and the tools, not a fixed reaction. Only what must be instant (defending itself, breaking off when hurt) is code.

## Where

- A zone from the base book ("patrol the farm"), a radius around a place or a player ("search 60 blocks around here"), or a box.
- Code turns the area into cells the bot can stand in. Unreachable cells are noted, not retried for ever. Protected zones are walked through but never dug; a guest's errand cannot start a patrol.

## Patterns

| Pattern | What it does | Good for |
| --- | --- | --- |
| Perimeter | Walks the edge, inside or outside, one way or back and forth | Guarding a base or a field |
| Lawnmower | Parallel lanes across the area, spaced by how far the bot sees | Searching every part of an area once |
| Spiral | Outward from a point, or inward to it | Looking for something near a known spot |
| Waypoints | Named places in an order, or the shortest round through them | Checking the farm, the storage room and the gate |
| Random | Random reachable points, weighted to where it has been least | A guard an observer cannot time |
| Frontier | Goes to the nearest edge of what it has not yet seen | Exploring new ground and caves |

The lane spacing, the height it keeps to (surface, or a cave level), day or night, and whether it lights the way come from the purpose, with sensible defaults.

## Purposes

- **Explore.** Records what it sees as it goes: biomes, structures (a village, a portal, a spawner), ore at the surface, water, caves, chests. Each becomes a place in the base book or a memory with a position, and at the end it gives a short account: what was found and where, what could not be reached, what is worth a second look. Frontier and lawnmower suit it.
- **Guard.** Walks a perimeter or random rounds and watches for what the owner named: hostile mobs, a player who is not an owner or a guest, a broken block in a zone that has a snapshot, crops ready, an animal out of its pen. What it does about each is set beforehand and is the owner's choice: only report, fight what attacks, or drive off hostiles inside the zone. It never attacks a player.
- **Search.** Looks for one thing (a block, a mob, a lost item, a player) and stops at the first find or lists all.

## Working with the owner

- **A plan first.** "A perimeter of the farm is 96 blocks, about two minutes a round. I will fight what attacks me and report anything else. Shall I keep at it until told, or for a set time?"
- **It is a job.** It records where it has got to, so eating, sleeping, a fight, a request from the owner or a restart interrupts it and it takes it up again (addition B in the roadmap). "Stop" ends it; "what have you found?" answers from the record without ending it.
- **It looks after itself.** It breaks off when health, food or tools run low or night falls on an exploring job, goes home, says why, and offers to go on.
- **It reports without flooding.** One line on a find worth telling, a summary at the end or at each round, and the rest kept for when the owner asks.
- **Standing patrols** ("walk the perimeter every night") are standing orders (addition G): approved, listed and revocable.

## What it needs in code, in order

1. Cells and reachability for an area; the route makers for each pattern, as pure functions with unit tests.
2. A patrol job that walks a route with the existing travel code, survives interruption and keeps a record.
3. What was seen: the watchers for explore, guard and search, writing to the base book and to memory.
4. The commands (`!patrol`, `!explore`, `!searchArea`, with a pattern and a purpose), who may run them, and the plan-first answer.
5. In-world tests on a built fixture: every cell of a small area is visited by lawnmower; a perimeter round returns to its start; a planted mob and a planted block are found and reported; a patrol resumes after an interruption.

## Routes

Step 1 above is built, in `src/fork/patrol/`, as logic with no game in it. A route maker answers with a route as data and one line to tell the owner before walking. Nothing throws: a failure is `{ ok: false, error }` with a sentence.

**The ground comes first.** `buildArea(area, standAt, { start, limit })` takes a box or a centre and radius (a disc), and `standAt(x, z, nearY)`, which gives the height the bot can stand at in a column, or null. It answers with the cells the bot can walk to *and back from*, by steps of at most one block up or three down, and a diagonal only where both ways round the corner are open. Other standable ground is listed in `pockets` with its size; `oneWay` marks ground the bot could drop into and not get out of. An area over 250,000 columns is refused.

**Every maker takes that ground and a few options**, and answers `{ waypoints, length, seconds, roundsPerHour, closed, skipped, summary }`. Waypoints are cells, one at each turn and at least every 5 blocks (`every`); walking them in order is the whole route, and a closed round ends where it began. `speed` sets the time estimate (4.3 blocks a second). `makeRoute(ground, pattern, options)` picks the maker by name.

| Maker | Options | The route |
| --- | --- | --- |
| `perimeter` | `margin` (1), `clockwise`, `backAndForth`, `from` | Round the outer edge, that many blocks in. Holes inside (a lake) are not edges |
| `lawnmower` | `sight` (8), `from` | Lanes that far apart along the longer side, turn and turn about, joined by the shortest way |
| `spiral` | `centre`, `spacing` (8), `inward` | Square turns out to the edges of the area, or in from them |
| `waypointRound` (`waypoints`) | `points`, `order` (`shortest` or `given`), `closed`, `from` | Through the named places. A place more than 3 blocks from walkable ground is skipped |
| `randomRoute` (`random`) | `seed` (needed), `count` (10), `apart` (8), `coverage` | Random points, more often where it has been least. The same seed gives the same route |
| `frontier` | `coverage`, `count` (3), `sight` (8), `from` | To the nearest edge of what has not been seen, then the next ones. `done` when nothing is left |

**What has been seen** is a separate record (`coverage.js`): `createCoverage`, `markSeen(record, point, radius)` as the bot goes, `shareSeen`, `describeUnseen` ("50% seen. Not yet: the south side, about 300 blocks."), and `saveCoverage` / `loadCoverage` as plain JSON of run lengths.

**Interruptions.** `resumeIndex(route, position, { passed })` gives the next waypoint to walk to. With `passed`, the count already reached, it looks only a few ahead, so a bot that went home to eat does not jump over half the route. `reroute(ground, route, index, { from })` leaves out a blocked waypoint, links the rest again and says so; blocked cells stay blocked in the new route.

**Limits.** A column has one height, so caves, bridges and upper floors are not covered: one level at a time, as `standAt` chooses. A route stays inside its area, even if the only way between two parts leads outside. Sight is a circle on the map and takes no account of walls. Lawnmower lanes do not add a detour for ground hidden behind an obstacle.

## As built

A route is walked as a job, with a record, a plain watcher and three commands. The walk only reports: what to do about a sighting is the model's decision, and self-defence is upstream's modes.

**The ground** (`ground.js`) is read from the loaded world: the height nearest the one asked for (16 up or down) with a solid floor and two open blocks. Water, lava, fire, cactus and the like are never stood in or on, nor is the top of a fence, wall or door. Wooden doors and fence gates count as open, iron doors as shut. Columns in unloaded chunks are counted and said.

**The walk** (`walk.js`) goes waypoint by waypoint with `walkCarefully` (`src/fork/walk.js`, shared with the chest room): no digging, no placing, no towers, no trampling, and doors and gates are opened. A waypoint it cannot reach that way is skipped, and ground that can only be reached by digging or building is a pocket, which the answer counts. At each one reached it marks what is seen, looks for what was asked and saves the record. A waypoint not reached in two tries is left out, the route is linked again past it, and later rounds of that patrol do not try it. Four in a row end the walk: something has the bot stuck. It also ends when the rounds or minutes are used up, at a first new sighting with `stop_on_find`, and on an interrupt. A frontier patrol goes on until nothing new can be seen, whatever `rounds` says.

**The watcher** (`watch.js`) takes a comma list of `hostiles`, `players` and block or mob names, within `sight` blocks. A sighting is `{ what, count, at, when }`. The same thing within 5 blocks, or the same mob anywhere, stays one sighting. At most 200 are kept.

**The record** (`record.js`) is `bots/<name>/patrol.json`, one per bot, written beside and renamed over.

**The commands** (`commands/patrol.js`). The area is a zone or place name from the base book, `here`, or `x,z`; all but a zone need a `radius` of 1 to 128.

| Command | Params, in order |
| --- | --- |
| `patrolPlan` (looks only) | `area`, `pattern`, `radius`, `margin`, `sight`, `points` |
| `patrol` | `area`, `pattern`, `radius`, `watch`, `rounds`, `minutes`, `stop_on_find`, `margin`, `sight`, `points`, `fresh` |
| `patrolStatus` | `page` |

`sight` is both how far it watches and how far apart lanes and turns are (8). A guest may plan and ask, not patrol. Calling `patrol` again for the same area and pattern goes on with a patrol that did not finish, with its coverage and sightings; `fresh` true starts over, and so does any call once it has finished. `rounds` counts the whole patrol, `minutes` one call.

**Known limits**

- A mode that takes over (self-defence, unstuck) ends the walk; it is not taken up by itself. The record holds where it was, and the model has to call `patrol` again.
- The ground is read once at the start of a call. Columns not loaded then stay off the route even as the bot comes near, and a large area may need the bot in its middle.
- The walk to an area the bot is outside of, and has not loaded, is upstream's `goToPosition`, as `goTo` would walk it: it may dig through unprotected ground. Nothing on the route does.
- The careful walk does not free the bot from a cobweb or gravel, nor swim up for air, as `goToPosition` does. A bot outside a closed fence cannot get in, and the patrol ends as stuck.
- Ground shut off after the route was made is still thought walkable, so a long new fence can end the walk as stuck.
- Things are looked for at waypoints, up to 5 blocks apart, through walls and underground alike: a named block under the floor is reported.
- A random plan shows a sample: the walk draws its own points.
- One level at a time, as in Routes: no caves, bridges or upper floors.

**Left out**: writing finds into the base book or memory, standing (scheduled) patrols, fighting rules, breaking off when hurt, hungry or at night, lighting the way, following a player as the centre, and caves.
