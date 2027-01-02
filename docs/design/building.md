# Building by hand

`!placeExact` puts one block into one cell in exactly the asked state, reads it back and says what came of it. The code is `src/fork/build/`: `placement.js` chooses the click (pure), `place.js` does it.

A placement is a click on a face of a neighbouring block. The server makes the new block's state from four things: the face clicked, the point on that face, the way the player looks, and the item held. The look is the one of the last movement packet, so the bot turns, waits three ticks, then clicks.

## How each kind takes its state

| Blocks | Rule |
| --- | --- |
| Stairs | `facing` is where the placer looks. `half`: a floor gives bottom, a ceiling top, and on a side face the height of the click decides |
| Slabs | `type` as the stair's half. A double slab is two placements: the second is a click on the free face of the first |
| Trapdoors | On a side face they face out of that face and take the half from the click height. On a floor or ceiling they face the placer |
| Logs, hay, basalt, chains (`axis`) | The axis of the face clicked |
| Doors | `facing` is where the placer looks. Needs a block below. The hinge: a door beside it or more full blocks on one side decide; only between equals does the half of the floor cell that is clicked |
| Beds | The head goes where the placer looks; the foot is the cell clicked into |
| Wall torches, ladders | Out of the wall that is clicked |
| Torches | Stand when the floor is clicked |
| Lanterns | Hang when a ceiling is clicked, stand on a floor |
| Levers, buttons, grindstones | On a wall they face out of it. On a floor or ceiling they face where the placer looks |
| Furnaces, chests, lectern, stonecutter, loom, glazed terracotta, pumpkins, repeaters, comparators, bee hives | Face the placer |
| Campfires, fence gates | Face where the placer looks |
| Anvils | Face a quarter turn right of where the placer looks |
| Barrels, dispensers, droppers, pistons | Face back along the line of sight, up and down included |
| Observers | Face along the line of sight |
| Hoppers | Point into the block clicked; down when that is a floor or ceiling |
| End rods, lightning rods, amethyst, shulker boxes | Point out of the face clicked |
| Everything else | Only the cell matters |

A neighbour that a click would open or work (a chest, a door, a lever) is clicked while sneaking, and only when there is no other.

## What is read back

Only what was asked for. Left out are the properties that change by themselves (`IGNORED_PROPERTIES` of `templates/template.js`) and those a block takes from its neighbours: a stair's `shape`, a chest's `type`, the sides of fences, panes and walls, `snowy`, `in_wall`.

A wrong result is dug out, its drop picked up, and the next way tried, three attempts at most. A block that the tools in hand can not get back is left where it is, and said. One that drops something else, like a campfire or an ender chest, is paid for: the next try takes another, and the answer says what it cost.

The first try is not always right. Now and then the server judges a click by the look of the placement before, though the packet with the new one went out 100 ms ahead of the click. It has been seen direct and, more often, through the version bridge, a few in a hundred. The same placements of the in-world tests need the second try run after run, yet probes that alternated looks, waited longer or teleported first never caused it: the cause is not known. The read-back is what makes this safe. A bot that repairs with stone blocks needs a pickaxe, or a wrong one has to stay.

## What is refused

- Nothing to click: the answer names what would have to stand first. No support is put up for a block to hang on.
- Another block in the cell, unless `replace` is asked for.
- A hinge the neighbours decide the other way.
- A block that would fall or can not stay: sand and anvils without a block below, carpets, plates, snow.
- The item is not carried.
- The block guard's refusal, passed on as it comes. In cheat mode `/setblock` goes past the guard, so the protected zones are asked first, and a protected cell is refused even inside a work area that allows placing but not digging.

## Not covered

Answered with "I can not place ... exactly yet": signs, banners, heads, rails, vines and lichen, scaffolding, redstone wire, tripwire, crops, fluids, bells, and any property the table above does not steer, such as a repeater's delay, a comparator's subtract mode, or more than one candle or snow layer.

## Finding out what a repair takes

Two queries, both in `src/fork/commands/build.js`, change nothing. They give the model the reference that a damaged build lacks; how the fit and the plan work is in [structures.md](structures.md).

| Command | Takes | Answers |
| --- | --- | --- |
| `!identifyBuild` | a block on or in the building, or two corners (`x2`, `y2`, `z2`) | the template, how it is turned, its lowest corner, how much of it stands, the rival when it is close, and the words to give `!repairPlan`; at most 700 characters |
| `!repairPlan` | template, turns (0 to 3), lowest corner | the summary of the plan: ground to fill, blocks to put back, what differs, then how to go on |
| `!repairPlan` with `part` and `page` | `ground`, `place` or `replace` | 12 cells a page as `x y z entry`, in plan order, each ready for `!placeExact` |
| `!repairPlan` with `around` | 1 to 8, how far out the ground is levelled; 1 unless the owner said yes | the plan with the hollow out to there as ground |

From a block, the box is the one `!studyBuild` would grow (`growBox`). A spot in a room or beside a wall counts as the nearest built block within 4. Damage can split a building, so when that box is smaller than the template found, or nothing fits in it, the wider box that a study looks at is tried too; its result counts only if it still holds the spot.

The templates are the bot's own: imported from the game (`tools/import-structures.js`) or learnt with `!studyBuild`. What carries a plan out is `!repairBuild`, below.

In the cell lists, grass is listed as dirt, which is what can be carried; the upper half of a door and the head of a bed are left out, since they come with the other half; and a cell that says something is there needs `replace` true. The plan is made anew at every call, so placed cells drop out: after placing a page, ask for page 1 again.

An example exchange:

```
owner:  that house got blown up, can you fix it?
bot:    pointedAt  ->  Steve is looking at oak_planks at 104, 66, -210, 5 blocks away from them.
        identifyBuild 104 66 -210
           ->  This is vanilla_plains_small_house_1 turned half round at (101, 64, -214): 71% of it stands,
               0 blocks contradict it. For what a repair takes, use repairPlan with name
               "vanilla_plains_small_house_1", turns 2, x 101, y 64, z -214.
        repairPlan vanilla_plains_small_house_1 2 101 64 -214
           ->  ... First the ground, missing in 9 columns ... To put back: 18 oak planks, 4 oak log ...
        (tells him what it takes)
owner:  go ahead
bot:    repairBuild vanilla_plains_small_house_1 2 101 64 -214
           ->  Repairing vanilla_plains_small_house_1: set 22 of 31 cells.
               Lacking the item: 9 cells at (103, 67, -213), ...
               Still lacking: 9 oak_planks.
               Fetch or craft what is lacking, then call repairBuild again.
```

## Carrying a plan out

`!repairBuild(name, turns, x, y, z, limit, replace, around, scaffold)` is an action; the work is in `build/repair_run.js`. It makes the plan anew from the world and keeps nothing, so a call after an interrupt, a restart or a fetching trip goes on where the world stands. Guests may not run it.

1. The ground cells, then, with `replace`, the blocks that differ, then the missing blocks, each in plan order and each by `placeExact`. Grass and path are placed as dirt; a door or bed is one cell.
2. It uses what the bot carries. A cell whose item is missing is passed over, and the rest goes on.
3. A block in the way is dug only where it is debris the plan lists to clear. A block that differs from the template is touched only with `replace`, which stands for the owner's word; that includes the other half of a door or bed.
4. A cell the server puts nothing into is tried once more when its layer is done. It happens now and then, the cause unknown, and the block above would seal the hole in.
5. At most `limit` cells (40) are tried in a call. An interrupt stops it between two cells; what it did is then written to the history, since an interrupted action answers nothing. The `unstuck` mode is paused, or it would move a bot that repairs from one spot.

The answer, at most 900 characters, says how many cells were set, what is left by reason with example positions (lacking item, nothing to place against, something in the way, out of reach, not placeable exactly, refused by a zone, failed), the items still lacking with counts, and whether calling again would do more.

**The ground beside the building.** A crater in front of a house is not under it, so the repair alone leaves it. The plan says what it sees, as a question, and the bot does not level land on its own:

```
plan:   ...
        Beside it the ground is hollowed on the south side: 12 columns, up to 2 deep, 24 blocks to level (24 dirt).
        Not in this plan: ask the owner whether to level it, and only on a yes give repairBuild around 4.
bot:    Shall I level the ground next to the house as well?
owner:  yes
bot:    repairBuild ... around 4
```

How a hollow is told from a slope is in [structures.md](structures.md).

What it does not do:

- **Supports.** A block with nothing to click stays. What can not be reached even from a pillar stays too ([Scaffolding](#scaffolding)).
- **Signs and the other blocks `placeExact` refuses** ("Not covered" above).
- **Plants in a hole.** The ground fill digs nothing, so a flower that grew in a crater has to go first.

## Building on a new site

A repair of a place where nothing stands is a build, so there is one set of commands for both. How the model goes about "build me a copy of that over here":

1. A template of the original: one it has, or `!captureTemplate` / `!studyBuild`.
2. `!findSite(name, turns, radius)` for ground near the bot, or the owner points at a spot. The model tells the owner what is offered; it does not pick for them.
3. `!repairPlan` with the turns and the lowest corner of the place agreed. The plan says "Building", what it takes, and up front if building is refused there.
4. `!materialsPlan` with `template` for where the materials come from.
5. `!repairBuild` until the answer says "The build is complete." It says "Repairing" instead once some of the build stands, which is the same work going on.

**`!findSite`** (`build/site.js`) looks at the ground within `radius` (24, at most 48) around the bot and offers the three best places, no two on the same ground. A place has the footprint and the ring of 1 around it:

- free of built blocks, tree trunks, farmland and crops, water and lava, and all loaded;
- nearly level: no column more than 2 under or 1 over the common height, and no more blocks to fill and cut than a quarter of the columns;
- not inside a protected zone that refuses building (a `build` area opens it, and is then named).

Each place comes with its turns, its lowest corner, how far away it is and what it costs: ground to fill (the plan does that), and ground to cut and leaves or plants to clear. `!repairBuild` does not dig those where the template has air, so the answer gives the corners for `!fillBlocks` with `air`.

The lowest corner's height comes from the template's door, whose lower half goes one above the ground: a village house, with its floor in the bottom layer, sits in the ground, and a hut of walls alone sits on it. Without a door, a bottom layer that is more than 80% blocks is taken for a floor.

**Order.** The order made for repairs holds for a whole building, and was not changed: ground, then everything that stands by itself from the bottom up (fences and panes last in their layer), then what hangs or rests on something (doors, beds, torches, carpets), again from the bottom up. So the doorway stays open while walls and roof go up, and what is inside goes in when its wall and floor are there. A cell with nothing to click yet is passed over and tried again at the end of the same call, as long as that sets one more.

**One call.** While less than half of the template stands, `!repairBuild` tries every cell, for at most 10 minutes; otherwise 40. `limit` asks for smaller steps. An interrupt stops it between two cells, as before.

Measured on two village houses placed by the server, captured, and built again in survival on flat grass, calling until nothing was left:

| House | Cells set | Before: calls, minutes | After: calls, minutes |
| --- | --- | --- | --- |
| `plains_small_house_7` (7 x 7 x 8, 174 blocks) | all | 5, 1.3 | 1, 1.3 |
| `plains_medium_house_1` (13 x 8 x 11, 527 blocks) | all | 12, 5.0 | 1, 4.8 |

Every block matched afterwards and no scaffold was left. A call is a turn of the model's, 10 to 25 seconds, on top of the minutes.

Known limits:

- Measured on flat ground, turns 0, with every material carried. A build that needs more than one inventory takes a fetch and another call.
- Ground that stands above the floor inside the footprint has to be dug first (see `!findSite`); the plan only lists it as natural blocks where it should be empty.
- After a break in a build that is more than half done, a call is back at 40 cells unless `limit` says more.
- `!findSite` judges the surface: a cave or a hollow under a thin crust is not seen until the plan fills it or not. It looks 16 blocks above and below the bot.
- The limits of `placeExact` and of scaffolding hold: signs, banners and the rest of "Not covered" stay out, and a wide high roof may have cells no pillar reaches.

## Scaffolding

For a cell that no ground the bot can walk to is within reach of, it pillars up on cheap blocks, places from there and takes them down again. The code is `build/scaffold.js`.

| Command | What it does |
| --- | --- |
| `!scaffoldTo(x, y, z)` | raises a pillar until the cell is within reach, and says where it stands and how many blocks it used |
| `!removeScaffold()` | takes down every block on record, top first, the shelter's walls among them, and says what is left and why |
| `!repairBuild` | after its normal pass, gives the cells out of reach a second one from pillars, each serving all it reaches before it comes down; `scaffold` false turns this off |

- **The column** stands on a whole block up to 4 to the side of the cell, is at most 12 high and no higher than needed, stays out of the cells still to be set and does not touch them, so that nothing gets hung on it. The walk to it digs and builds nothing.
- **The blocks** are the first of dirt, cobblestone, cobbled deepslate and netherrack that is carried in number enough and not needed by the repair. The game's own scaffolding is not used: it is climbed, not jumped on, and falls when what bears it goes.
- **The record** is `bots/<bot name>/scaffold.json`, written before each block is placed (temporary file, then rename), with the dimension. After a crash or restart `!removeScaffold` works from it, and the model is told once at start that scaffold blocks still stand. A cell that holds something else by then is struck off and not dug; grass grown over a dirt block still counts as the dirt.
- **An interrupt** leaves the pillar standing and on record, since digging is cancelled while an action is being stopped; the answer says so.
- **The guard** applies as to any placing and digging: a refusal comes back as a sentence.

Measured on a vanilla two-storey village house (`plains_medium_house_1`), 24 roof and wall-top cells removed one at a time: 7 placed from the ground, 22 with the pillar. The other 17 were 5 to 7 up with no standing spot the bot could walk to; a one-storey house had none such (24 of 24).

Limits:

- Cells near the middle of a wide roof, more than about 3.5 from any ground a pillar can stand on. The bot does not walk onto the roof from its pillar, and does not open doors to pillar up inside.
- A pillar the bot has left (a fall, a restart elsewhere) and that is more than about 5 high is out of reach from below; its top stays on record and is reported.

## The shelter's walls

When the bot can not fight and walls itself in (`digIn` in `skills.js`), its blocks go on the same record, as kind `shelter`; a record without a kind is scaffold. The planned cells are written once before the first block, and once more only if not all of them were placed, since this runs in a fight. A wall the bot digs out itself (a window to fight through, its way out) is struck off. The code is `build/temporary.js`.

The walls come down, top first, from the recorded blocks only:

- **When a fight ends** and no hostile mob is within 24 blocks.
- **Later, when the bot is idle** (the mode `shelter_tidying`): walls on record in this dimension within 48 blocks, no hostile mob within 24, no guest's errand held. This also covers a restart. A wall that will not come down is left for ten minutes before it is tried again.

Taking down stops between two blocks when a hostile mob comes within 12 or the bot is hurt; the rest stays on record. A cell that holds something else by then is left alone, and an empty one is struck off without a word. The idle bot never takes scaffold down: that belongs to a job the model is told about.

Limits:

- What the bot dug for its pit or hole is not put back.
- Only the shelter's walls are recorded: bridges, the pathfinder's towers and other blocks that upstream's skills place are not.
- Walls put up by a release from before the record are not known, and have to be dug by hand or by command.
- A mob in a cave below counts as near, so at night a shelter may stand until morning or until the bot is idle somewhere quieter.
- The idle bot also takes down walls it was asked to put up, once no enemy is near.
