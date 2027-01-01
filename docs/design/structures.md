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

Risks to settle in the Milestone 5 plan:

- **Facing in survival.** Stairs, slabs, logs, doors and trapdoors must be placed from the right spot and checked afterwards. This is the hard engineering part and needs its own in-world tests.
- **Reach and scaffolding.** Tall builds need temporary blocks that are removed afterwards.
- **Design quality depends on the model.** Reading, editing and building templates are code and will be dependable. Inventing a good-looking new build from a sentence is the model's part, and a local model will be modest at it; the checks keep bad designs from being built, and a stronger design model is the lever.
