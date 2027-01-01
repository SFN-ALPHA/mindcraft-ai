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

- Nothing to click: the answer names what would have to stand first. No scaffolding is put up.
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

From a block, the box is the one `!studyBuild` would grow (`growBox`). A spot in a room or beside a wall counts as the nearest built block within 4. Damage can split a building, so when that box is smaller than the template found, or nothing fits in it, the wider box that a study looks at is tried too; its result counts only if it still holds the spot.

The templates are the bot's own: imported from the game (`tools/import-structures.js`) or learnt with `!studyBuild`.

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
        repairPlan vanilla_plains_small_house_1 2 101 64 -214 ground
           ->  101 63 -214 dirt ...
        placeExact dirt 101 63 -214
```
