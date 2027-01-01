# Storage registry

The registry is the record of the chest room: which chests there are, what their signs say and what was in them when last counted. Where each item goes and where to fetch it from is decided by rules in code, never by the model. The code is `src/fork/storage/`. It touches neither the game nor a model; reading signs, opening chests and the commands are separate work that calls it.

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
- `label` is the text as read; what it means is worked out when it is used. `source` is `sign` or `hand`.
- `room` is the space left in part-filled stacks, `free` the empty slots. Times are milliseconds.
- `keep` and `categories` appear only when the owner has changed them. Keys this version does not know are kept.

## Labels

A label is an item name, a category or `misc`. Case, spaces and underscores make no difference, and a plural or singular is accepted when only one name comes of it. Anything else (`logs`, `Bot`) is unknown: it is reported and no item is routed there.

`stone` and `redstone` are both an item and a category. A chest labelled so takes the item first and the rest of the category too. In a request or a target the word means the item; `category:stone` means the category.

The default categories are in `categories.json`. Every item is in exactly one; what no list names is `misc`. A list with the same name in the file's `categories` replaces the default one.

## Rules

- **Routing:** the chest labelled with the item, then with its category, then `misc`. Among equals: one that holds the item and has room, then the most free slots, then the nearest. A full chest is skipped. What has no home stays with the bot, which says so.
- **Keep list:** when told to store everything, the bot keeps all tools, weapons, arrows and armour, 16 of each food it can eat safely, and 16 of each seed and sapling. Golden apples are stored. Items asked for by name are stored in full.
- **Fetching:** as few chests as possible, and what is short is said.
- **Counts:** only an audit sets free slots. After a deposit or withdrawal the counts are adjusted and the chest is marked stale: its room is not known, so it is tried even if it was full.
- **Scans:** a sign wins over a hand label if it names something. A chest not seen in a zone that was scanned is marked missing and left out of plans and totals; it is dropped only when the caller says so.
- **Report:** sorted by item, with what is below target, in the wrong chest or full, and at most about 1,500 characters. When it is too long the largest totals go first, so that what is short stays.
- **Suggestions:** an unlabelled chest is offered the item or category that holds at least 70% of its contents, otherwise `misc`; an empty one gets nothing.
