# Storage registry

The registry is the record of the chest room: which chests there are, what their signs or item frames say and what was in them when last counted. Where each item goes and where to fetch it from is decided by rules in code, never by the model. The code is `src/fork/storage/`. The registry touches neither the game nor a model: `world.js` reads signs and opens chests (see "Reading the room"), and the commands in `src/fork/commands/storage.js` call both (see "The commands").

## The file

One file per world, `bots/<bot name>/storage/<world>.json`. It is loaded and saved like the base book: a file that can't be understood is never written over, and until it is repaired every answer says that storage is unknown, and why.

```json
{
  "version": 1,
  "next_id": 3,
  "chests": [
    { "id": "c1", "positions": [[10, 64, 5], [11, 64, 5]], "dimension": "overworld", "kind": "chest", "label": "Wheat", "source": "sign", "seen": 1798800000000 },
    { "id": "c2", "positions": [[14, 64, 5]], "dimension": "overworld", "kind": "barrel", "label": null, "source": null, "seen": 1798800000000 }
  ],
  "stock": { "c1": { "items": { "wheat": 128 }, "room": {}, "free": 52, "size": 54, "at": 1798800000000, "stale": false } },
  "targets": { "bread": 32 }
}
```

- A double chest is one entry with two positions. No block belongs to two entries.
- `label` is the text as read, or the name of the item in a frame; what it means is worked out when it is used. `source` is `sign`, `hand` or `frame`.
- A frame chest may also have `meaning`, the owner's word for what the frame stands for, and `last_read` (`item:oak_log`, `category:wood`), what its contents last showed it to mean.
- `version` is 2 once any chest has a frame, and 1 otherwise, so that a file without frames still opens in an older release. Both are read.
- `room` is the space left in part-filled stacks, `free` the empty slots. Times are milliseconds.
- `keep`, `categories` and `themes` appear only when the owner has changed them. Keys this version does not know are kept.

## Labels

A label is an item name, a category, a theme or `misc`. Case, spaces and underscores make no difference, and a plural or singular is accepted when only one name comes of it. Anything else (`logs`, `Bot`) is unknown: it is reported and no item is routed there.

`stone` and `redstone` are both an item and a category. A chest labelled so takes the item first and the rest of the category too. In a request or a target the word means the item; `category:stone` means the category.

The default categories are in `categories.json`. Every item is in exactly one; what no list names is `misc`. A list with the same name in the file's `categories` replaces the default one.

A theme is a few categories that belong together (`themes.json`: mining, farming, woodwork, combat, equipment, construction, engineering). The file's `themes` changes them as `categories` does. A chest labelled with a theme takes any item of its categories, after chests labelled with the item or its category and before `misc`.

## Rules

- **Routing:** the chest labelled with the item, then with its category, then `misc`. Among equals: one that holds the item and has room, then the most free slots, then the nearest. A full chest is skipped. What has no home stays with the bot, which says so.
- **Keep list:** when told to store everything, the bot keeps all tools, weapons, arrows and armour, 16 of each food it can eat safely, and 16 of each seed and sapling. Golden apples are stored. Items asked for by name are stored in full.
- **Fetching:** as few chests as possible, and what is short is said.
- **Counts:** only an audit sets free slots. After a deposit or withdrawal the counts are adjusted and the chest is marked stale: its room is not known, so it is tried even if it was full.
- **Scans:** a sign wins over a hand label if it names something. A chest not seen in a zone that was scanned is marked missing and left out of plans and totals; it is dropped only when the caller says so.
- **Report:** sorted by item, with what is below target, in the wrong chest or full, and at most about 1,500 characters. When it is too long the largest totals go first, so that what is short stays.
- **Suggestions:** see "Patterns" below.

## A large room

A room of a hundred chests can't be read chest by chest, so the code gives the model a few short views to look around with, and plans it can carry out or change. Nothing here decides what the owner wants. Every answer has a length it keeps to, says what it left out and how to ask for it, says how old the counts are, and never gives an old or missing count as current.

### Sections

Chests are grouped from their positions alone (`room.js`). A section is one straight run of chests, along x or along z, with no more than one empty block between neighbours; stacked rows are a section each. Names come from where the run lies in its room: `north wall, upper row`, `centre island, south side`, `lone chest, east side`. North is -z, east is +x. Chests more than 16 blocks apart (or 4 in height) are different rooms, `room 1` and so on, unless the caller passes storage zones, whose names are used. The same zones must be passed every time, or the names change.

### What a label means

A sign says what it says. A framed item only stands for the contents (`meaning.js`), so it is read against what was counted:

- at least 70% of the chest is that item: the chest is for the item;
- at least 70% is of that item's category: the chest is for the category;
- otherwise, or not counted yet: unclear, with what was found, so that the owner can be asked. The answer is recorded with `labelChest` and wins until another item is put in the frame.

A meaning once read stands while the chest is empty or muddled, so that it can still be filled and tidied, and a category once read does not narrow to the item when the rest is taken out; only the owner's word does that. A frame with no item to be seen in it leaves what was read before. Routing, reports and the wrong-chest flags all go by the meaning.

### Patterns

An unlabelled chest that has been counted is offered, in this order (`patterns.js`): the one item that is 70% of it; the one category; two categories of one theme (a `pair`, labelled with the theme); a theme; or else `misc`, with its number of kinds, the five commonest items and the categories, to put to the owner. A chest that holds mostly what its section is for is marked so, which is a strong hint.

### Plans

- **Audit:** the chests never counted, changed since, or older than asked, in walking order.
- **Walking order:** section by section, the nearest end first, along each run. Store and fetch plans have a `route` in this order beside their `visits`.
- **Tidy:** moves for what is in a chest not meant for it, then moves that join part stacks of one item among chests of one label. Only chests with a current count are taken from.
- **Moves asked for:** an item or category, from a chest, section or anywhere, to a chest, label or section. To a section, chests labelled for the item are used first, then unlabelled ones, never ones labelled for something else.

Plans change nothing. Whoever carries one out audits the chests touched, and the registry learns from that.

## Reading the room

`world.js` looks at the game and gives the registry what it takes. No function there throws, and none digs or places a block.

| Function | Answers |
| --- | --- |
| `findContainers(bot, box, dimension)` | `{ containers, complete }` for `recordScan`, plus `error` if the box could not be read |
| `countContainer(bot, positions)` | `{ ok, size, slots }` for `recordAudit`, or `{ ok: false, error }` |
| `depositInto(bot, positions, items, options)`, `withdrawFrom(...)` | `{ ok, moved, stacks, why, unsure, broken, audit }`, or `{ ok: false, error, code }`; `items` is `{ name: count }`, `code` is `gone` or `reshaped`; see `moveStacks` in `stacks.js` |

- **Containers:** chests, trapped chests and barrels. A double chest is paired by its block state and returned whole, even if only half of it is in the box.
- **Labels:** the first line that says something, front before back, from a wall sign on the container (on the front first); else a standing or hanging sign directly above it; else a wall sign on the block above, unless that block is a container. With no sign, the name of the item in a frame on the container or directly above it; one above that hangs on another container is that one's.
- **`complete`:** pass the box to `recordScan` as a zone only when it is true. It is false if part of the box was not loaded, or a container was left out because its other half or the places its sign could be were not loaded, or because it has no sign and is more than 32 blocks away, too far to be sure a frame on it was sent.
- **Walking:** to where the chest can be seen, through doors but without digging or building. A chest that can only be reached that way is answered with a sentence.
- **Moving:** only what is held and fits; what was not moved is not in `moved`. `audit` is read from the open chest, so record it instead of calling `deposit` or `withdraw`; it is null if the window can't be relied on.

## Items of one name

Moves are made by `stacks.js`, slot by slot, on all a stack carries; mineflayer's own deposit and withdraw go by type and would swap an enchanted tool for a plain one.

- **Nothing is counted as moved until the server has sent the window back.** A window that closes, a server that goes silent or an item that turns up in the way stops the run, and the answer says what is not known.
- **Wear alone does not make two tools different.** Asked for fewer than all, the least worn goes first and the answer says so.
- **Any other difference is never chosen between.** The answer lists the kinds with a tag each, `#000` for the plain one: `diamond_pickaxe differs: #000 plain (1), #a3f fortune 3 (1)`. The storage commands, `!putInChest` and `!takeFromChest` accept `name#tag`; the commands that go by name alone say that they take no tag. A plan that would have to choose is refused with the same list.
- **What a plan picked up is delivered first the next time**, by the very stacks taken. A tool worn since counts only if it can be no other: none of the kind was the bot's own, it is not less worn than when taken, and there is one such. What can't be delivered goes back where it came from, or stays named as carried. A death ends the plan's claim on it. Plans are in memory only, so a restart forgets it.
- **A delivery in doubt is settled at once, never on the next run.** After a run cut short the inventory is asked for, and what has left the bot is counted. With no answer the load is given up and said, so that the bot's own is never sent in its place.
- **Nothing is equipped, dropped or eaten into a window that is in use** (`src/fork/hands.js`): mineflayer would send those clicks into it. The call fails after a moment while the engine has a chest open or is opening one, and while the action that asked for a window is still running. A window left open by an action that has ended is closed first, and so is one whose contents have not come after five seconds.

## Upstream's chest commands

`!putInChest` and `!takeFromChest`, and `skills.putInChest` and `skills.takeFromChest` that the bot's own programs call, move through the same engine (`simple.js`). There is no other way items go through a chest window.

- **As before:** the nearest chest unless one is given; with none given, what does not fit goes into the next chests, and a number is made up from several.
- **New for the model:** a plain name no longer picks among unlike items. With a plain and an enchanted sword, asking for one `diamond_sword` moves nothing and lists the kinds; `diamond_sword#000` then asks for the plain one. Asking for all moves all of them. A search through several chests stops at one that would need a choice.
- **Walking:** as before, which may dig to get there. A chest on the record is walked to as the storage commands walk, digging nothing.
- **Record:** a chest on it is noted after each visit; one that is not is left off it.
- **Chests only:** a `chest_block` that a program passes must be a chest or a barrel.

## The commands

They are tools for the model: short ways to find out, small ways to act, plans as text, and one coded run (`carry.js`) for what a chain of model turns could not do. None digs or places a block. A chest is named by its id, by "x y z", or by its label if only one chest has it. Storage zones of the base book name the rooms.

| Command | What it does |
| --- | --- |
| `!scanStorage(area)` | Finds containers and reads labels in a zone, a radius, or else the storage zones (16 blocks around if none), walking through an area that reaches beyond sight. Says what is new, changed, gone, unlabelled, unreadable, and whether all was seen |
| `!storageOverview`, `!storageSection(name, after)`, `!whereIs(item)`, `!chestInfo(chest)`, `!stockReport(filter, by_category)` | What the registry holds |
| `!suggestLabels(section)` | What unlabelled, counted chests seem to be for |
| `!countChest(chest)`, `!auditStorage(section, only_stale, max_age_minutes)` | Walk and count |
| `!storeIn(chest, items)`, `!takeFrom(chest, items)` | One chest |
| `!labelChest(chest, label)`, `!forgetChest(chest)`, `!setStockTarget(name, count)` | Keep the registry. Only a chest a scan no longer finds can be forgotten |
| `!keepList`, `!setKeepList(rule, count, items)` | What the bot keeps on itself when told to store everything; one rule is changed at a time, or the list reset |
| `!planStore(items)`, `!planFetch(items)`, `!planTidy(section)`, `!planMove(moves)` | Numbered steps and a plan id; nothing moves |
| `!runStoragePlan(id, steps)` | Carries out a plan, all of it or the numbered steps |
| `!storeItems(items)`, `!fetchItems(items)` | Plan and run in one |

- **Who:** a guest may only run `storageOverview`, `storageSection`, `whereIs`, `chestInfo` and `stockReport`.
- **A large room:** one look is only sure of item frames within 32 blocks. An area that reaches further is cut into pieces of at most 16 by 16 and walked in one pass, without digging or placing; each piece is read once all of it is within sight. The scan is complete only if every piece was, and only then is a chest it did not see marked missing. A scan that is stopped records what it saw and marks nothing missing.
- **Doubtful counts:** a fetch or store plan says which chests it relies on whose count changed since, is over a day old or was never made.
- **Actions:** `scanStorage` when it has to walk, `countChest`, `auditStorage`, `storeIn`, `takeFrom`, `runStoragePlan`, `storeItems` and `fetchItems` move the bot. They can be stopped, record every chest they opened, and say how far they got.
- **Plan ids:** the last five plans are kept, in memory only. A plan remembers the place, label, contents and free slots of each chest it uses; if any differs when a step is run, the plan is dropped and the model plans again. What a run changes itself does not count, so the remaining steps of a plan can still be run. A step that fell short is not run again.
- **Loads:** a move takes what the inventory holds from the sources, delivers it, and goes back for more.
- **Learning:** every registered chest that is closed, by any command or by generated code that opens it with `openContainer` or `openChest`, has its contents recorded (`service.js`).
