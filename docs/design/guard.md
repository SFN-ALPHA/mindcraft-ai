# The block guard

The owner marks zones. Inside a `protected` zone the bot can neither break nor place a block, whatever the model asks for and whatever code it writes. The check is in code, in `src/jarvis/base/guard.js`; the rules are the pure functions in `zones.js`. A refusal is an error that names the position and the zone, so the model learns why.

## What is guarded

`installGuard(bot, getZones)` wraps the bot's own functions, once. The zones are read at every check. Mineflayer adds its functions a tick after the bot is made, so the wrapping waits for that. Skills, plugins (collect block, pathfinder, crafting) and generated code all call these same functions; generated code can replace one on the bot but cannot get at the function underneath.

| Function | Judged |
| --- | --- |
| `dig` | The block dug, and the other half of a door, bed or tall plant |
| `placeBlock`, `_placeBlockWithOptions`, `_genericPlace`, `placeEntity`, `_placeEntityWithOptions` | Where the new block appears: the clicked block plus the face, and the clicked block itself if the new one would take its place. Also the upper half of a door or tall plant, every side of a bed, and the way down for sand and other falling blocks |
| `activateBlock` | Only with an item that changes or adds a block (a block, bucket, seed, hoe, axe, shovel, fire, bone meal, dye and so on). Opening chests and doors and working switches is never refused |
| `activateItem`, `consume` | Only buckets, lily pads and frogspawn: every block on the line of sight. `consume` is included because it sends the use itself |

A dimension that is not known counts every zone. A position that is not a whole block is refused while anything is protected.

## Farms

A `farm` zone is an exception to protection, and protects nothing by itself. Inside it the bot may dig the farm's crop (any crop if none is named), sow it, grow it with bone meal, and till soil to farmland. It may not dig the farmland up, clear weeds, or place water. The crops are those of `collectBlock`: wheat, carrots, potatoes, beetroots, nether wart and cocoa. A farm naming anything else (sugar cane, pumpkins) opens nothing. `storage` zones protect nothing.

## The pathfinder

Without this a walk would plan through a wall and fail at the refusal. Two methods of the pathfinder's `Movements` class are wrapped, so every instance is covered, however it reaches the pathfinder:

- `exclusionBreak`, which `safeToBreak` asks: skills and the collect plugin skip protected blocks, but take a farm's crops.
- `getNeighbors`: a step that would dig or place in a protected zone, farm or not, or land on farmland there, is no step. `exclusionAreasPlace` is not used, as it only adds to a step's cost.

Walking through a protected zone and opening its doors is allowed. `collectBlock` says how many blocks it left for a zone.

## Not covered

- Chat commands: `/setblock` and `/fill`, which `skills.js` uses in cheat mode, and `runCommand`. The production bot is not an operator.
- What follows from an allowed change: water or lava flowing in, fire spreading, explosions (TNT, a bed in the Nether), pistons and other redstone, trees and bone meal on grass growing in, and what falls or drops off when its support outside the zone is dug.
- Trampling farmland other than by a pathfinder step: skills that steer the bot themselves.
- Entities: breaking an item frame, painting, armor stand or minecart by attacking it.
- Changes that are uses of a block: sign text (`updateSign`), putting things in or taking them from a flower pot, composter, jukebox or lectern by hand, harvesting berries by hand.
- A zone added in the middle of a walk: the pathfinder's next search sees it, and a step already planned ends at the refusal.
- Code written to deceive the guard rather than to build: a block object whose position changes between two reads.

## What it costs the bot

Reflexes are bound too. Inside a protected zone the bot cannot dig itself in, pillar up, or pour water to put out a fire.

## When the base book can't be read

The guard gets its zones from the base book (`guardZones`, one frozen list that is made again only when the book changes, since a path search asks at every block). If the book's file is there but can't be understood, its zones are unknown, so the whole world counts as protected until the file is repaired: the bot digs and places nothing, and its prompt says why. With no `world` setting there is no book and nothing is protected.
