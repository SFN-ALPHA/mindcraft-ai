# Supply: where the bot may take things from, and how it gets what a job needs

The owner asked on 2027-01-01 for the bot to be told things like "I like this tree, do not chop it", "you can plant a tree here, bone-meal it and cut it for wood", "go to the forest east of here for wood", "you can mine here, under the base", and to be given a job ("make this room a chest room with ten chests") and work out by itself what it needs, where that comes from, and fetch and craft it step by step. This is the design; step 1 of the order below (the zone kinds and the sources) is built, and so is the planning logic of step 2.

## What works today, and what is missing

| The owner says | Today | Missing |
| --- | --- | --- |
| "Do not chop this tree" | Works: a protected zone around it (`!protectArea`), kept by the block guard | Nothing. A tree is a box today, which is enough |
| "Plant a tree here, bone-meal it, cut it for wood" | Works by hand: a `lumber` area (`!allowArea`) lets saplings be planted and logs and leaves be taken inside protected ground, and the steps exist (place a sapling, use bone meal, collect logs) | A job that keeps the tree farm going by itself |
| "Get wood from the forest to the east" | Works: the place is saved (`!rememberPlace`) and named as the source of wood (`!setSource`), so it need not be said again | Finding a forest it has not been shown |
| "You can mine here" | Works inside protected ground: a `mine` area (`!allowArea`) lets stone and ore be dug there and nowhere else in the zone | The pathfinder digging its own way through the mine; keeping digging to the mine outside protected ground |
| "Build this, and get what it takes" | `!getCraftingPlan` breaks one item down against the inventory. The model can chain collect, smelt and craft | The plan does not know the chests, the sources, the tools it needs or the fuel; nothing carries a long job across an interruption |
| "Make this a chest room: place ten chests as you see fit" | Single blocks can be placed; a program it writes could place a row | Measuring a room, proposing a layout, and placing chests so that they pair and open |

## The missing idea: permissions and sources in the base book

Today the world is "protected here, free everywhere else". The owner thinks the other way round at home: **in the base nothing is touched unless it was allowed, and each thing the bot needs has a place it comes from.**

- **The base is one protected zone.** Inside it, smaller zones say what may be done: the existing `farm` (its crop), and new kinds `lumber` (logs and leaves of the trees in it, saplings planted back), `mine` (stone and ore dug inside its box, which can run deep), and `build` (placing and digging while a job is under way there). The block guard already keeps zones in code; it learns the new kinds. A thing the owner likes is simply protected.
- **Sources.** The base book records where a resource comes from: "wood: the east forest", "stone and ores: the mine", "wheat: the south field", and always first "the storage room, if it is in stock". A source is a place or a zone the owner named, or one the bot found and the owner agreed to.
- **Outside the base** the bot takes from the nearest natural supply, as today, unless a source says otherwise. It does not cut down or dig up anything that looks built or planted in rows; when in doubt it asks.
- **The owner says it in words.** "You can mine here" makes a `mine` zone around where they stand and records it as the source of stone. "Wood comes from the forest to the east" records a source, after the bot has gone and found it if it does not know it yet.

These are knowledge and rules, not behaviour: the model reads them, and the guard enforces the zones.

### Zone kinds, as built

`lumber`, `mine` and `build` are exceptions inside protected ground, like `farm`. Outside every protected zone they change nothing. Where several lie on a block, any one of them may allow it. The rules are in `src/fork/base/zones.js`.

| Kind | May be dug | May be placed |
| --- | --- | --- |
| `lumber` | Logs and leaves of trees, mangrove roots and nether stems. Wart blocks and shroomlight only in the nether, or in an area for crimson or warped. Not stripped logs, nor wood and hyphae, nor leaves a player put down. Not a waterlogged block, nor one with lava above or beside it. With a `tree`, that species only | Saplings, mangrove propagules and nether fungi (of the `tree`, if set), and bone meal on them where the cell above may be worked too |
| `mine` | Natural rock, soil and loose ground, and ore. Nothing built (a shovelled path is built), no liquids, trunks or plants. Not obsidian (a portal's frame), glowstone, budding amethyst, ice, coral or infested stone. Not a block that would let water or lava in: one above or beside it, or above or beside the sand or gravel that would fall into the hole | Torches, ladders, cobblestone and cobbled deepslate (what a miner carries), and the natural blocks it may dig |
| `build` | Anything but what holds things (chests, barrels, shulker boxes, furnaces, hoppers, shelves and the like), spawners, vaults and bee homes | Anything but TNT, lava, flint and steel, fire charges, end crystals and respawn anchors |

- **The later word wins.** What is protected after a work area was marked is kept by it, whatever their sizes, and the answer says which areas are closed there. Unmarking an area and marking it again reopens it. A farm is not closed.
- **Of what was protected before, a work area opens only ground wider than itself,** like the base. Something that covers no more ground stays protected in it, so "do not chop this tree" holds inside a lumber area, whatever the heights of the two boxes. A protected zone wider than the work area is opened even where the work area only touches its edge; the answer names what a new area opens. Farms are as before.
- **The leave is the owner's.** A guest's errand, and an action of a turn that a guest's words hold back, use no lumber, mine or build area. The bot does not run `!allowArea`, `!markZone` or `!unmarkZone` on a turn of its own.
- A work area counts only when the bot's dimension is known to be the zone's. A question the guard can't answer about a block is answered the worse way.
- `!allowArea` reaches 2 down and 30 up for lumber, 16 down and 2 up for a mine, and 1 down and the radius up for building, which it limits to a radius of 16.
- The path search digs and places in no protected zone, worked or not. Inside one the bot works what it can reach without digging a way to it.
- **Rollback:** an older release does not know these kinds, can't read a book that has them and therefore protects everything until the zones are unmarked by hand or the release is brought back. It keeps `sources` as keys it does not know.

### Sources, as built

The book has a list `sources` of `{ "resource": "wood", "place": "the east forest" }`, the preferred one first. A resource is a plain word or item name (the planner knows wood, logs, a species, stone, ore, crops, animals and items). A place is a place or zone of the book, and removing it removes its sources. One whose place was taken out of the file by hand is listed as no longer in the book, until `!removeSource` takes it off. `!setSource`, `!removeSource`, `!sources` and `!permissionsAt` are the commands, `!allowArea` marks a lumber, mine or build zone, and `BaseBook.plannerSources()` is what the materials plan takes.

## Getting what a job needs

The model does the deciding; tools give it the facts and carry out the long parts.

1. **What is needed** (`!materialsPlan`): for a list of things to have ("10 chests"), code breaks it down to raw materials through recipes and smelting, including the tools and fuel the steps need, and checks each against the inventory, the storage record and the sources. The answer is short text: what is on hand, what to take from which chest, what to gather where and how much, what cannot be sourced. The model or the owner can change it ("use spruce", "not from that chest").
2. **Carrying it out**: the small commands exist (go to a place, collect, take from a chest, smelt, craft). A long job is recorded with its steps and progress, so a meal, a fight, a request or a restart interrupts it and it goes on (addition B in the roadmap). The bot reports at each stage and stops to ask when a step fails twice or a source is empty.
3. **Checking**: after each stage the count is read back (inventory, the chest), as the bot's programs already check their own work.

## The materials plan

The planning behind `!materialsPlan` is in `src/fork/supply/`, as logic with no game in it, and the command is in `src/fork/commands/supply.js`; the carrying out is not built yet. `materialsPlan(wants, context)` answers what it takes to end up with a list of items: the steps in the order they can be done, what comes out of which chest, what is to be gathered and from where, what is missing, which choices it made, and the same in short text (at most about 1,500 characters) for the model to read. It proposes; the owner and the model change it by asking again with a preference, and plan again after each stage or failure with what the bot then carries.

The command only reads. Its arguments are `items` (as for the other commands: `{"chest": 10, "furnace": 1}`) or `template` (a saved template, to plan its materials), exactly one of the two, and `prefer` (optional, such as `"spruce, avoid coal"`). It hands the planner what the bot carries, the counted chests of the dimension it is in, the sources in the base book, and a crafting table or furnace within 32 blocks. A command typed in chat, `!materialsPlan("chest", 10)`, can give items only. Guests may ask it. One answer, from a bot with 8 oak planks beside a crafting table and no chests on record:

```
Plan for 1 chest: 1 step.
1. craft 1 chest from 8 oak_planks
Already have: crafting_table nearby.
Chose: oak for chest: oak_planks is carried (also possible: spruce, birch, jungle, acacia, ...).
Storage is not known, so nothing is taken from chests.
```

Its rules:

- **What exists is used first, at every level**: what is carried, then the chests, then whatever can be crafted wholly from those, before anything is gathered. Stock is never counted twice, and what a craft leaves over is used.
- **Choices between materials** (which wood, coal or charcoal) go by what is on hand, then the owner's preference, then a source named for one of them, then the usual one. A thing to be avoided is not used. The plan says what it chose, why, and what else would do.
- **What a step needs is part of the plan**: a crafting table, a furnace and its fuel, and the tool a raw material needs, which is made first if there is none: the lowest tier that can do the job, never one of precious material on its own account.
- **A storage block is only unpacked if it is already there.** The plan never makes a hay block to get wheat.
- **Each raw material says where it comes from**: the source named for the item, or for its kind (wood, stone, ore, crops, animals). Without one it says so, and the bot takes the nearest natural supply or asks.
- **It is honest.** What it cannot make or get is listed with the reason, the steps that wait on it are marked, and the rest is still planned. Old or changed storage counts are pointed out.

Known gaps: furnace recipes and fuel values are a built-in table, since the game data has none. Only crafting and smelting are planned: no stonecutter, smithing (so no netherite gear), brewing, trading or loot. The game data gives one recipe for dyeing wool, so most coloured wool, and what is made of it, comes out as missing. Tool wear is not tracked beyond a warning when there is more digging than one tool lasts. Farming and hunting are "gather" steps that do not say how.

## Fitting out a room

- **Measure** (`!surveyRoom`): the inside of the room the bot stands in: its size, floor and ceiling, doors and windows, what already stands there, and the free wall runs with their lengths.
- **Propose**: the model lays it out from the survey ("five double chests along the north wall, five along the south, a sign on each, the aisle three wide") and shows the plan; the owner agrees or changes it.
- **Place** (`!placeRow` or a small set of placing commands): code puts the blocks exactly, since a chest pairs with its neighbour by how it is placed, must not have a block on top, and a sign must go on its front. The result is read back.
- The same three steps serve other rooms: a furnace wall, a farm, a stable.

## Order to build it in

1. Built: new zone kinds (`lumber`, `mine`, `build`) in the base book and the guard, and sources, with the commands to set and list them.
2. Built: `!materialsPlan`, using the storage record.
3. Jobs that survive interruption (addition B), with gathering from a source as the first kind of job.
4. The tree farm and the mine as working zones (plant, grow, cut; dig inside the box and light it).
5. `!surveyRoom` and the placing commands.

It follows storage, because the plan reads the storage record, and it comes before farming and building from templates, which both need it.
