# Base book

The base book is the exact record of the base: named places, zones, standing rules and where resources come from. It never passes through the model's memory summary, so nothing in it is reworded or lost. The code is `src/fork/base/book.js` and `src/fork/commands/base.js`.

## The file

One file per world, `bots/<bot name>/base/<world>.json`, where the world is the `world` setting. Without a valid `world` the book is off and every command says so.

```json
{
  "version": 1,
  "places": { "home": { "dimension": "overworld", "x": 120, "y": 64, "z": -35 } },
  "zones": [
    { "name": "home", "kind": "protected", "dimension": "overworld", "box": [[100, 60, -50], [140, 90, -20]] },
    { "name": "wheat field", "kind": "farm", "crop": "wheat", "dimension": "overworld", "box": [[104, 63, -48], [112, 64, -40]] }
  ],
  "rules": ["Ask before any job that breaks more than 20 blocks."],
  "sources": [{ "resource": "crops", "place": "wheat field" }]
}
```

- A box is two corners of whole blocks, inclusive, kept with the smaller corner first.
- A zone is `protected`, `farm`, `lumber`, `mine`, `build` or `storage`. Only a farm may have a `crop`, and only a lumber zone a `tree`. What the kinds allow is in [supply.md](supply.md) and [guard.md](guard.md).
- A source names a place or a zone of the book; the preferred one comes first. Removing the last place or zone of that name removes its sources.
- The order of the zones is the order they were marked in, and it counts: a protected zone later in the list than a lumber, mine or build zone is kept by that zone, whatever their sizes ([guard.md](guard.md)). Keep that in mind when editing by hand.
- Names are compared without regard to case. A place and a zone may share a name; two places or two zones may not.
- Keys that this version does not know are kept and written back.

## Limits

| What | Most |
| --- | --- |
| Places, zones, rules, sources | 200, 100, 20, 50 |
| A resource of a source | 40 characters, a plain word or item name |
| A name or crop | 32 characters, one line |
| A rule | 200 characters, one line |
| A zone | 512 blocks along x and z, 384 along y |

## Loading and saving

A missing file is an empty book. A file that is not valid JSON, fails these checks or has another `version` is never written over: the book is off, and the reason names the file, until it is repaired and the bot restarted.

Every change reads the file again, applies the change, writes a temporary file beside it, syncs it and renames it over the old one. An edit by hand is therefore kept. If the file has become unreadable, or the write fails, nothing changes. Hand edits reach the prompt and the zones only at the next change or restart.

## Commands

| Command | What it does |
| --- | --- |
| `!rememberPlace(name, at)` | Saves a player's or a block's position, or the bot's own. Replaces a place of that name |
| `!goToPlace(name)` | Walks there, as an action. Not across dimensions |
| `!forgetPlace(name)` | Removes a place |
| `!protectArea(name, center, radius)` | Protects a cube around a player or block, radius 1 to 64 |
| `!markZone(name, kind, x1, y1, z1, x2, y2, z2, crop)` | Adds a zone by its corners. For a lumber zone, `crop` is the kind of tree |
| `!allowArea(kind, center, radius, what, name)` | Adds a lumber (2 down, 30 up), mine (16 down, 2 up) or build (1 down, radius up, radius at most 16) zone around a player or block, and says which protected zones it opens |
| `!unmarkZone(name)` | Removes a zone |
| `!addRule(text)`, `!removeRule(number)` | Edits the rules, numbered from 1 |
| `!setSource(resource, place)`, `!removeSource(resource, place)` | Edits where resources come from |
| `!sources` | Lists them, best first |
| `!permissionsAt(at)` | Says what may be dug and placed at a place, a player, a block or the bot's own spot |
| `!baseInfo` | Lists everything, with distances |

A zone is never replaced: unmark it first, so that no protection shrinks by accident. Marking a protected zone says which work areas it closes. The bot does not mark an area or unmark a zone on a turn of its own.

## In the prompt

`$BASE` holds a digest of at most 600 characters: places with coordinates, zones with kinds, a line of sources, and the rules word for word. Places, zones and sources are left out to keep within the limit, and a last line then points to `!baseInfo`. Rules are never left out, even if they alone are longer. It is empty when the book is empty or off. The book changes rarely, so `$BASE` belongs in `conversing`.

The book records zones; keeping the bot from breaking blocks in them is the block guard's work.
