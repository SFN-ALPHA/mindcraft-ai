# Storage registry

The registry is the record of the chest room: which chests there are, what their signs or item frames say and what was in them when last counted. Where each item goes and where to fetch it from is decided by rules in code, never by the model. The code is `src/fork/storage/`. It touches neither the game nor a model; reading signs, opening chests and the commands are separate work that calls it. The registry touches neither the game nor a model: `world.js` reads signs and opens chests (see "Reading the room"), and the commands are separate work that calls both.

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

A meaning once read stands while the chest is empty or muddled, so that it can still be filled and tidied. Routing, reports and the wrong-chest flags all go by the meaning.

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
| `depositInto(bot, positions, items)`, `withdrawFrom(...)` | `{ ok, moved, audit }`, or `{ ok: false, error }`; `items` is `{ name: count }` |

- **Containers:** chests, trapped chests and barrels. A double chest is paired by its block state and returned whole, even if only half of it is in the box.
- **Labels:** the first line that says something, front before back, from a wall sign on the container (on the front first); else a standing or hanging sign directly above it; else a wall sign on the block above, unless that block is a container. With no sign, the name of the item in a frame on the container or directly above it.
- **`complete`:** pass the box to `recordScan` as a zone only when it is true. It is false if part of the box was not loaded, or a container was left out because its other half or the places its sign could be were not loaded, or because it has no sign and is more than 32 blocks away, too far to be sure a frame on it was sent.
- **Walking:** to where the chest can be seen, through doors but without digging or building. A chest that can only be reached that way is answered with a sentence.
- **Moving:** only what is held and fits; what was not moved is not in `moved`. `audit` is read from the open chest, so record it instead of calling `deposit` or `withdraw`.
