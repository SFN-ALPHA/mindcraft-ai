# Supply: where the bot may take things from, and how it gets what a job needs

The owner asked on 2027-01-01 for the bot to be told things like "I like this tree, do not chop it", "you can plant a tree here, bone-meal it and cut it for wood", "go to the forest east of here for wood", "you can mine here, under the base", and to be given a job ("make this room a chest room with ten chests") and work out by itself what it needs, where that comes from, and fetch and craft it step by step. Not built. This is the design.

## What works today, and what is missing

| The owner says | Today | Missing |
| --- | --- | --- |
| "Do not chop this tree" | Works: a protected zone around it (`!protectArea`), kept by the block guard | Nothing. A tree is a box today, which is enough |
| "Plant a tree here, bone-meal it, cut it for wood" | The steps exist (place a sapling, use bone meal, collect logs). A `farm` zone already lets its crop be worked inside protected ground | A farm zone for trees: saplings planted, logs and leaves taken, the sapling put back |
| "Get wood from the forest to the east" | Works if the place is saved (`!rememberPlace`) or given as coordinates, then `!collectBlocks` | Knowing that wood comes from there, without being told each time. Finding a forest it has not been shown |
| "You can mine here" | Everything that is not protected may be dug, so "here" means nothing yet | A place that is the mine, and digging for stone and ore kept to it |
| "Build this, and get what it takes" | `!getCraftingPlan` breaks one item down against the inventory. The model can chain collect, smelt and craft | The plan does not know the chests, the sources, the tools it needs or the fuel; nothing carries a long job across an interruption |
| "Make this a chest room: place ten chests as you see fit" | Single blocks can be placed; a program it writes could place a row | Measuring a room, proposing a layout, and placing chests so that they pair and open |

## The missing idea: permissions and sources in the base book

Today the world is "protected here, free everywhere else". The owner thinks the other way round at home: **in the base nothing is touched unless it was allowed, and each thing the bot needs has a place it comes from.**

- **The base is one protected zone.** Inside it, smaller zones say what may be done: the existing `farm` (its crop), and new kinds `lumber` (logs and leaves of the trees in it, saplings planted back), `mine` (stone and ore dug inside its box, which can run deep), and `build` (placing and digging while a job is under way there). The block guard already keeps zones in code; it learns the new kinds. A thing the owner likes is simply protected.
- **Sources.** The base book records where a resource comes from: "wood: the east forest", "stone and ores: the mine", "wheat: the south field", and always first "the storage room, if it is in stock". A source is a place or a zone the owner named, or one the bot found and the owner agreed to.
- **Outside the base** the bot takes from the nearest natural supply, as today, unless a source says otherwise. It does not cut down or dig up anything that looks built or planted in rows; when in doubt it asks.
- **The owner says it in words.** "You can mine here" makes a `mine` zone around where they stand and records it as the source of stone. "Wood comes from the forest to the east" records a source, after the bot has gone and found it if it does not know it yet.

These are knowledge and rules, not behaviour: the model reads them, and the guard enforces the zones.

## Getting what a job needs

The model does the deciding; tools give it the facts and carry out the long parts.

1. **What is needed** (`!materialsPlan`): for a list of things to have ("10 chests"), code breaks it down to raw materials through recipes and smelting, including the tools and fuel the steps need, and checks each against the inventory, the storage record and the sources. The answer is short text: what is on hand, what to take from which chest, what to gather where and how much, what cannot be sourced. The model or the owner can change it ("use spruce", "not from that chest").
2. **Carrying it out**: the small commands exist (go to a place, collect, take from a chest, smelt, craft). A long job is recorded with its steps and progress, so a meal, a fight, a request or a restart interrupts it and it goes on (addition B in the roadmap). The bot reports at each stage and stops to ask when a step fails twice or a source is empty.
3. **Checking**: after each stage the count is read back (inventory, the chest), as the bot's programs already check their own work.

## The materials plan

The planning behind `!materialsPlan` is in `src/fork/supply/`, as logic with no game in it; the command and the carrying out are not built yet. `materialsPlan(wants, context)` answers what it takes to end up with a list of items: the steps in the order they can be done, what comes out of which chest, what is to be gathered and from where, what is missing, which choices it made, and the same in short text (at most about 1,500 characters) for the model to read. It proposes; the owner and the model change it by asking again with a preference, and plan again after each stage or failure with what the bot then carries.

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

1. New zone kinds (`lumber`, `mine`, `build`) in the base book and the guard, and sources, with the commands to set and list them.
2. `!materialsPlan`, using the storage record.
3. Jobs that survive interruption (addition B), with gathering from a source as the first kind of job.
4. The tree farm and the mine as working zones (plant, grow, cut; dig inside the box and light it).
5. `!surveyRoom` and the placing commands.

It follows storage, because the plan reads the storage record, and it comes before farming and building from templates, which both need it.
