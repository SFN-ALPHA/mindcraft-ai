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
