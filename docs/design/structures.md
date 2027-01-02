# Structure memory and building

The owner asked on 2026-12-31 that the bot remember where things are and what structures look like, block by block and relative to each other, so that it can build from templates, change them on request, and design new things.

What the audit found at `v0.2.0`:

- **Memory is one text summary.** `history.js` keeps a summary of about 4,000 characters that the model rewrites every 22 or so messages. Nothing spatial survives except what the model happens to write there. The raw turns are saved under `bots/<name>/histories/` and never read back. There are no saved places and no templates.
- **Reading a build exists, storing one does not.** `world.scanBlocks` describes a box as text: a count per block and a top-down map of each layer, with how each block is turned. It is reachable only from generated code, not as a command, and its output is not kept.
- **Placing is one block at a time.** `skills.placeBlock` and `skills.fillBlocks` work in survival, but a block's facing can be set exactly only with cheats. In survival it follows from where the bot stands and which face it clicks.
- **No template, schematic or blueprint code** anywhere in the repo.

The design:

- **Templates on disk.** `bots/<name>/templates/<name>.json` holds a build as a size, a palette of block states, and the blocks relative to one corner, with a materials count and where it was captured. Like the base book, it never passes through the model's memory summary.
- **Capture and describe (Milestone 2).**
  - `!captureTemplate(name, corners or zone)` reads a build into a template.
  - `!listTemplates` and `!describeTemplate(name)` give the model the size, the materials and the layer maps, in the text form `scanBlocks` already prints.
  - Marking a zone can also snapshot it, so the bot knows what the base is supposed to look like.
- **Build (Milestone 5).** `!buildTemplate(name, at, facing)` is deterministic code, not generated code. It:
  - checks the site against protected zones;
  - works out the materials and fetches what is missing from storage;
  - builds layer by layer, reads each layer back and corrects mistakes;
  - records progress, so a restart or a death resumes the job.
- **Change on request (Milestone 5).** `!editTemplate` applies operations in code: swap a material, stretch or shorten along an axis, add a floor, mirror, turn, hollow. The model chooses the operations; code does the geometry.
- **Design (Milestone 5).** `!designTemplate(name, description)` has the model write a small build as a palette and layer maps, the same text form it reads. Code checks it (sizes agree, blocks exist, doors have both halves) before saving it as a template. A profile can point this one step at a stronger model than the one used for chat.
- **Repair (Milestone 5).** `!repairZone(zone)` compares a zone with its snapshot and puts back what is missing, for example after a creeper.
- **Import.** Schematic files dropped into a folder become templates, so designs made elsewhere can be built.

## Learning and building a template with the owner

The owner asked on 2027-01-01 that learning a build and building a copy be intelligent, meticulous and collaborative: the bot tells the build from its surroundings, asks when it is unsure, and asks before it changes the ground. The rule for all of it: **code finds the facts and the doubts, the model puts them to the owner as questions, and nothing is saved, cleared or built until the owner has agreed.**

**Learning a build** (`!captureTemplate` today takes a box and records everything in it):

- **Build or surroundings.** Code sorts every block in the box into three heaps:
  - *Built*: blocks that do not occur by themselves (planks, glass, stairs, doors, lanterns, wool), and whatever is joined to them above the ground.
  - *Surroundings*: terrain that continues past the box at the same level (grass, dirt, stone, sand, water), and trees and plants that stand apart from the build.
  - *In doubt*: natural blocks inside or against the build. A stone foundation, a dirt path, a garden tree, a pond, a cellar dug into the hill, farmland.
- **Questions, few and exact.** Each doubt becomes one question with a place and a count: "There is an oak tree two blocks from the east wall. Part of it?" "The floor stands on 14 stone blocks below ground level. Keep them as a foundation?" Doubts of one kind are asked together, and there is a cap, so a big build does not become an interrogation.
- **The box.** The owner can point at the build and say "learn this house". Code grows the box from one built block to everything joined to it and says what it found; the owner corrects it ("the shed too", "not the fence").
- **Front, entrance and ground.** Code proposes them: the side with the door, or the side the owner stands at; the doorstep as the point the build is placed by; the level of the floor against the ground outside. The bot says what it took and asks only if two answers are likely.
- **Read back before saving.** Size, storeys, the main materials with counts, the front, the entrances, what was left out as surroundings. The owner says yes, or corrects, and only then is it saved. What was asked and answered is kept with the template.
- **What it holds.** The template also records chests, beds, crops and light sources by what they are for, and what was inside or under it that was left out, so a copy can be fitted into new ground.

**Building a copy** (`!buildTemplate`, Milestone 5):

- **The site.** The owner shows the spot and the way the front looks ("here, door towards the lake"), or the bot proposes one: the front towards the owner, the doorstep where they stand. Code checks the footprint and the room above it: how level the ground is, what stands in the way, water, protected zones, other builds, and whether the door would open onto a wall or a drop.
- **Ask before changing the ground.** The bot never clears or levels on its own. It says what is needed in numbers and waits: "The ground rises 3 blocks across the footprint. I would remove 85 blocks and fill 40 to level 14 by 11. Shall I, or would you rather I set it into the slope?" Trees, and anything somebody built, are named one by one.
- **A plan first.** Footprint, height, which way it faces, the materials needed against what is in storage and in its pockets, what is missing and what could stand in for it, and how long it expects to take. It builds on a go-ahead (addition E in the roadmap).
- **Meticulous work.** Layer by layer from the ground; blocks that hang on others (doors, torches, beds, rails, redstone) last; every layer read back and corrected; stairs, slabs, logs and doors turned as in the template when it is turned or mirrored; scaffolding taken down; the copy compared with the template at the end, and any difference reported.
- **Talking while working.** It reports at natural points (foundation down, walls up, roof on), stops and asks when something unexpected is in the way or a material runs out, and can be told to pause, change a material or move the site. Progress is recorded, so a restart or a death resumes the job.

What this needs in code, in the order to build it: the three heaps and the doubts (capture); the front, doorstep and ground level in the template format; the read-back and the confirm step; the site survey; the plan; then the builder itself.

Risks to settle in the Milestone 5 plan:

- **Facing in survival.** Stairs, slabs, logs, doors and trapdoors must be placed from the right spot and checked afterwards. This is the hard engineering part and needs its own in-world tests.
- **Reach and scaffolding.** Tall builds need temporary blocks that are removed afterwards.
- **Design quality depends on the model.** Reading, editing and building templates are code and will be dependable. Inventing a good-looking new build from a sentence is the model's part, and a local model will be modest at it; the checks keep bad designs from being built, and a stronger design model is the lever.

## How a build is told from its surroundings

A block is built if it does not occur by itself. A block that does occur by itself is built only when it stands above the ground and is clearly part of the build; otherwise it is surroundings if it is ordinary ground, and a question for the owner if it is not. The analysis is in `src/fork/templates/` (`natural.js`, `scene.js`, `analyse.js`, `doubts.js`, `readback.js`) and reads the world only through a function, so it is tested without a game.

**What occurs by itself** is decided by block name alone. The list is `natural.js`, the one place to extend it: add a name to its group, or a pattern. A name that is on no list counts as built.

| Group | What is in it |
| --- | --- |
| soil | grass block, dirt, rooted dirt, podzol, mycelium, mud, moss, nylium, soul sand and soil |
| loose | sand, red sand, gravel, coarse dirt, clay, snow blocks, dirt path |
| rock | stone, granite, diorite, andesite, deepslate, tuff, calcite, sandstone, terracotta, netherrack, basalt, blackstone, end stone, obsidian, bedrock, ice, glowstone, shroomlight, ores, infested blocks, corals and a few more |
| trunk | every `_log` that is not stripped, nether stems, mushroom stems, mangrove roots |
| foliage | every `_leaves`, mushroom caps |
| plant | grasses, ferns, flowers, saplings, vines, water plants, cactus, sugar cane, bamboo, pumpkins, melons, snow layers |
| farm | farmland and crops |
| liquid | water, lava, bubble columns |

So cobblestone, planks, glass, stripped logs, `_wood` blocks, smooth and cut stone, torches, beds and chests are all built.

**The ground** is the most common surface height just outside the box. A difference of two blocks or more is reported as uneven. A block in the ground is *ordinary* when at least 15% of the ground beside it at that height is the same; soils count as one, and so do the mixed underground rocks.

**Natural blocks above the ground** are judged as connected groups of one material:

1. A group that goes on past the box is terrain.
2. A group resting on or under built blocks is built.
3. Rock or logs three or more high, or touching built blocks from two sides, are built. This is what makes a stone tower a build.
4. Anything else within three blocks of the walls is a question; further away it is surroundings.

**Trees** are logs with natural leaves, at least as many leaves as logs. Leaves placed by hand are never a tree. A tree whose trunk is within four blocks of the walls is a question.

**The questions**, most important first. Doubts of one kind are one question; at most six are asked and the rest take their default.

| Kind | What it is | Assumed |
| --- | --- | --- |
| cellar | space shut in below the ground under the build, with the built blocks in it | keep |
| foundation | ground under the build that is not ordinary there | keep |
| apart | built things near a build that was pointed at, not joined to it | leave out |
| farm | farmland and crops | keep if within three blocks |
| tree | a tree close to the walls | leave out |
| hedge | leaves placed by hand | keep |
| ground | natural blocks inside or against it that are not clearly part of it | keep rock and logs, leave out soil and loose |
| path | gravel, sand or coarse dirt leading to the door, or any dirt path nearby | leave out |
| pond | water that does not run on past the box | leave out, keep if above ground |
| patch | other unusual blocks in the ground beside it | leave out |
| plants | flowers and other plants close by; tufts of grass are never asked about | keep if inside or touching |

**Inside, entrances and the front.** A space is shut in when the outside air cannot reach it, with doors and doorways (one or two wide, two high, under a lintel) taken as closed. An entrance is a door, gate or doorway with the outside on one side only. The front is the side with the widest entrance; when two sides are equal it is unclear, and the side the owner stands at settles it. The anchor of a copy is the doorstep.

**Pointing at a build** instead of giving corners grows the build from one block through built blocks that touch by a face or an edge. Natural rock and logs above the ground are taken as walls. It stops at 6,000 blocks and says so.

**Where it will be wrong**, and the owner has to correct it:

- A wall of the same material as a hill it touches is read as the hill.
- A house built into rock, or against a long stone wall, can grow past the cap when pointed at.
- A hut of dirt or sand with no made block in it is not recognised as a build.
- A room with a hole in it (a window without glass and with no sill, a broken roof) is not seen as shut in, and a cellar open to the sky is not seen as a cellar.
- A build that is joined to another by a fence or a made path is taken as one with it.

### The commands

One build is studied at a time. The study is held in memory, and is dropped when another starts, when it is saved, on `!studyCancel` and after 30 minutes without use.

| Command | What it does |
| --- | --- |
| `!pointedAt(player)` | names the block a player is looking at; for anything pointed at, not only builds |
| `!studyBuild(x, y, z)` | grows the build from one block, and says what it found and what it would ask |
| `!studyBox(x1, y1, z1, x2, y2, z2)` | the same from two corners |
| `!studyAnswer(answers)` | takes answers like `tree=no, front=south` and reads the build back |
| `!studyInfo` | the questions, the answers so far and the read back |
| `!studySave(name, replace)` | saves the template with the facts a copy needs |
| `!studyCancel` | drops the study |

**The owner's yes is checked in code.** A save is refused until the read back has been given as it now stands, and the model's turn is refused until an owner has said something sent after that. It does not judge whether what he said was a yes. A command the owner types himself needs no more than the read back. With access control off only the read back is asked for.

## The game's own structures

Village houses and other generated buildings come from structure files inside the server jar, so the original of a damaged one exists. `tools/import-structures.js` turns those files into templates of a bot:

```
node tools/import-structures.js --jar cache/mojang_<version>.jar --match village/plains/houses --bot NAME
```

- **The whole set.** `--match structure/` imports everything the jar has: 1,443 templates from a 26.4 jar, about 3 MB. They are village pieces of five kinds with their zombie and street variants, pillager outposts, shipwrecks, ruined portals, igloos, ocean ruins, bastions, end cities, ancient cities, trial chambers, trail ruins, woodland mansion rooms and fossils. With all of them loaded, telling which one a building is takes 1 to 3 seconds. `!listTemplates` lists them by group, and with a word, such as `shipwreck`, one by one.
- **What the jar does not have.** Desert pyramids, jungle temples, witch huts, strongholds, mineshafts, nether fortresses and ocean monuments are made by code and have no file. The bot can learn one from an intact example in the world, like any build of the owner's. A village, a bastion or an ancient city is put together from many files, so a house or a room is recognised, not the whole.
- **In a deployed install** the import runs as the bot's user from the release folder, so that the templates land with the bot's other records: `sudo -u <bot user> node tools/import-structures.js --jar <server folder>/cache/mojang_<version>.jar --match structure/ --bot <bot name> --replace`. The bot need not be restarted.
- **They stay out of the repository.** The files are Mojang's. Nothing taken from a jar, converted or not, is committed, not even as a test fixture. The templates land in `bots/<name>/templates/`, which git ignores.
- **Two forms of the palette.** Up to 26.1.2 a palette entry has `Name` and `Properties`, from 26.4 `id` and `properties`; both are read. A file in a form that is not known is counted as one that could not be read, with the reason, and no template is written from it.
- **`structure_void`** is a palette entry that means "whatever is there": a position the file does not list, or lists as structure void. It is not built, not counted as a material and not compared. A jigsaw block is imported as the block it turns into.
- **Turning.** `rotate.js` turns a template by quarter turns, clockwise from above, with its signs and learned facts. A block is turned by the properties that name a direction, so no list of block names is needed.
- **Aged blocks.** The game changes some blocks as it places a structure, such as cobblestone to mossy cobblestone. The import does not guess at this. `sameKind` in `structure_nbt.js` says which blocks stand for each other, for the comparison to use.

## Finding the reference and listing a repair

Given a damaged building and a library of templates, `fit.js` says which one it is and how it lies, and `repair.js` lists what a repair has to do. Both are pure and change nothing in the world. `!identifyBuild` and `!repairPlan` are their commands, and `!repairBuild` carries a plan out ([building.md](building.md)).

**Matching a block.** Only the properties the template lists count, so a fence listed without sides matches any fence. Properties that change with use are skipped, and so are those the game works out from the neighbours (a stair's shape, the sides of fences, walls and panes, `snowy`, `in_wall`, a chest's type), because damage changes them and a builder cannot choose them.

| Class | Meaning |
| --- | --- |
| same | the block the template wants |
| kin | one that stands for it, such as mossy cobblestone for cobblestone; not a fault |
| turned | the right block, set another way |
| missing | air is there, or something that flows, falls or grows in by itself: water, snow, plants, leaves, and soil or loose ground such as dirt, sand and gravel |
| other | another block is there, including stone, logs and cobblestone, which do not get there by themselves |
| extra | a built block where the template has air |
| free | the template says "whatever is there", or wants air and no built block is there |
| unloaded | too far away to read |

**Scoring a placement** (a turn and the lowest corner). Each block of the building that matches counts 1, ground and plants 0.1, because they say little about which building it is. `other` costs 3 times that weight, `turned` and `extra` 2, and each built block of the box that lies outside the placement 0.5. A missing block costs only 0.05, which breaks ties and no more: a damaged building has much missing. Every offset up to two blocks beyond the box is tried, the offsets where the rarest blocks line up first, and one that cannot come within 15 of the best is dropped early.

**What is refused.** A fit is not named when less than 25% of the template stands, when fewer than 12 of its blocks match (half of a smaller template), when more than 4 blocks and more than 15% of the matched ones contradict it, or when it accounts for less than 40% of the built blocks standing there. The refusal says which.

**Too close to call.** Two placements that expect different blocks, explain what stands about equally well and have about the same share of it standing are both returned, with where they differ and in what, so the model can ask the owner or look closer. This also covers one house at two turns when the part that told them apart is gone.

**The repair plan** holds:

- `ground`: what is missing under the footprint and one block around it (`around`, more only on the owner's word), each column down to something firm, at most 8 blocks. It takes what lies at that depth in the land a little further out, with dirt instead of grass under the house and snow where snow lies around. It is filled first.
- `hollow`: ground further out that lies hollow, such as a crater, or nothing. It is not part of the repair (below).
- `place`: every missing block with its turned entry. Everything that stands by itself comes first, from the bottom layer up, with fences, walls and panes after the other blocks of their layer. Then what needs a neighbour (doors, beds, torches, ladders, carpets, rails, signs, plants), again from the bottom up. `clear` names what has to be dug out first.
- `replace`: blocks that are `other` or `turned`.
- `extra` and `debris`: built blocks, and natural ones above ground, where the template has air.
- `materials`: items for `place`, a door or a bed being one, and separately for `ground`.
- `text`: the same in at most 1,500 characters, with what is unsure.

**Never without the owner's word:** nothing in `replace` is changed, since the owner may have changed the house on purpose, and nothing in `extra` is removed.

**A hollow** is found as water would find it. The height of the ground is read column by column out to 11 blocks from the footprint, and each column is given the height water would stand at before it ran off, with the border of that area open and the building a wall (a priority flood, lowest first). A column where that is above the ground, by at least 1, is part of a hollow, and it is filled to that height. A slope, a cliff and a ravine drain and come out as nothing, whatever the land around does, and each hollow has its own height.

**The level of the land**, for the ring that is filled anyway, is the commonest height 2 to 4 blocks out, read with the hollows filled: a crater that takes most of that ring can not drag it down, and higher land further off can not raise it. A column of the ring that is part of a hollow is filled as high as the hollow, up to the floor of the building.

It is reported when it comes within 3 blocks of the footprint, unless it is one block of one column, out to 8 blocks: which sides, how many columns, how deep, how many blocks of what, and water or lava in it. Water between farmland is a channel, not a hollow. The plan's text words it as a question for the owner and names the `around` that takes all of it. With a larger `around` the cells out to there are `ground` cells like the others. Only hollows that come beside the building are filled, never another dip or a pond that happens to be in range, and the farthest cells come first in each layer, so that what a call leaves undone still lies beside the building and is found by the next.

**Where it falls short.** Water finds only what is closed. A crater dug into a slope holds water only up to its lower rim, so the part above stays a notch in the slope; one that opens into lower ground is not a hollow at all, and neither is one that reaches the border of the area looked at. Small natural dips beside a building are hollows too and are asked about. A build whose blocks all stood in the part that is gone (a farm, an animal pen) leaves nothing to tell it by. Templates are compared one by one, so a damaged build that no template holds is refused, not completed.

