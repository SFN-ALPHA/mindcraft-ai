# Who the bot listens to

The owner is heard. Another player is heard only while the owner has let them in, and may ask for less. All of it is enforced in code; the model is never trusted with it. The code is in `src/jarvis/access/`, and `agent.access` is how the bot reaches it.

## Roles

| Role | Who | May |
| --- | --- | --- |
| owner | A name in `only_chat_with`; also whoever picks a command in the MindServer page | Everything |
| guest | A player the owner let in, until the time runs out | Chores, items and information |
| self | The bot's own turn (a goal, a timer, a restart, a death, an interruption) | Everything except changing who is heard |
| stranger | Anyone else, including a guest whose time ran out during a turn | Nothing |

If `only_chat_with` is empty, access control is off: everyone is heard, as upstream, and the access commands say so. Memory's owner check and recall are then as they were.

`!allowUser(name, minutes=60)` lets a guest in for 1 to 1440 minutes; a second grant replaces the first. There are at most 10 guests, and neither an owner nor the bot can be one. A model may run it only when the owner's own message that the turn answers names the player, as a word, in any case; typed or picked in the page it always works. `!revokeUser(name)` ends a grant at once. `!whoCanTalk` lists owners and guests.

## What a guest may do

`policy.js` classifies every command. One that is not listed is refused, and a unit test fails until a new command is listed.

| Commands | Guests |
| --- | --- |
| The queries, the template readers, `!baseInfo`, `!whoCanTalk` | Yes |
| `!stop`, `!goTo`, `!goToPlace`, `!follow`, `!moveAway`, `!goToSurface`, `!lookAt`, `!viewChest`, `!showVillagerTrades` | Yes |
| `!consume`, `!equip`, `!putInChest`, `!craftRecipe`, `!smeltItem` | Yes |
| `!givePlayer` | To themselves only |
| `!collectBlocks` | Natural blocks only (`blocks.js`): logs, leaves, stone and ground, ores, crops, wild plants, snow and ice. A name no pattern matches is refused |
| `!stay` | Not strict |
| Generated code, building, digging, tool use, attacking, `!takeFromChest`, `!clearFurnace`, `!tradeWithVillager`, `!discard`, `!goToBed` | No |
| `!recall`, memory, places, zones, rules, template changes, modes, goals, timers, restarts, other bots, who is heard | No |

A guest also may not take the bot from work that no guest asked for: while such an action runs or waits, their commands that move the bot, `!stop` among them, are refused, and no action of theirs starts. The bot's own modes do not count as work. Nothing from long-term memory, pinned memories included, is put in the prompt of a guest's turn, or of a turn held by a guest (below).

## Where each rule is enforced

| Rule | Where |
| --- | --- |
| Who a game message is from, and whether they are heard | The chat and whisper listeners and `respondFunc` in `agent.js`: `Access.sender`, `Access.hears` |
| What a turn may run (the model's commands and typed ones) | `executeCommand`, `Access.refusal` |
| Who an action is for | `work.js`, which wraps `ActionManager.runAction` |
| Long-term memory | `AgentMemory.recallFor` (`Access.mayRecall`) and `sourceFor` |
| Replies are whispered to owners and to guests in the game | `openChat`, `Access.listeners` |
| A command from the MindServer page has an owner's rights | `mindserver_proxy.js` |
| A death message carries no weapon's name or creature's name tag | `death.js` |

A refused typed command is not run, and only "Alex tried remember and was refused" reaches the model.

## How names are read

mineflayer reads a sender out of the chat line with loose patterns, which would take `<*Steve>` for Steve. So the whole sender is read from the line, which must be `<Name> text` or `Name whispers to you: text`, and must equal the name mineflayer gave, or that name with a leading dot (a Bedrock bridge), which is then the name used. Anything else is ignored and logged. A server that decorates names (ranks, team prefixes, team chat) therefore makes even the owner unheard: fail closed.

## Who an action belongs to

The asker is recorded when an action starts being asked for, whichever command asks, and kept through whatever the command waits for. It is the guest on a guest's turn or typed command, and nobody for an owner's. An action the bot starts on its own turn is a guest's if it carries on a guest's action that a mode or a death cut short, or if the turn is held by a guest.

A guest's action does not start once they are no longer a guest, even if it was waiting behind self-preservation. Revoking, or the time running out, stops their action if it is running, and no one else's. `agent.access.guestWork()` is true while the running or waiting action is a guest's.

## Several turns at once

All turns share one conversation.

- **A guest's request, over several commands.** Each runs as the guest, even if the owner speaks in between. After three refusals the turn ends.
- **The hold.** When a guest has spoken since the owner did, the model may be acting on the guest's words, so the turn is held to what a guest may do. `!revokeUser` is never held back. It holds an owner's turn whose message came before the guest's words, until the owner asks again; messages gathered into one answer (`listen_cooldown`) count the guest's as latest.
- **The bot's own turns** are held from when a guest speaks until an owner speaks or uses the page, even in a turn under way. The hold is saved in `access.json`, so it survives a restart, whether or not the guest still has time. Once that guest is gone, the bot starts no action of its own until an owner speaks. A refusal ends such a turn, the bot says so once, and its goal waits without asking the model.
- **One answer at a time where a guest is involved.** A newer question throws away the answer being written, so a guest's message waits for it, others wait for a guest's answer, and the bot's own turns let a waiting guest go first. A goal whose answer an owner's message threw away is not counted as having nothing to do.
- **Commands typed or picked directly** involve no model, have the rights of who gave them, and are not held.

## If something goes wrong

Grants and the hold are kept in `bots/<name>/access.json`, replaced whole on every change. A file that cannot be read or is not valid means no guests and a held start, with a warning in the log, and it is left as it is until a guest is let in. If a grant cannot be saved, it is not made. If a revoke cannot be saved, it still holds, and the file is removed; if that fails too, the answer says a restart would bring the guest back. If access control cannot start, only owners are heard; if it is missing with an owner named, no command runs.

## Accepted trade-offs, and what is not covered

- A guest's older words stay in context and in the rolling summary after the owner speaks. A model can no longer let a new guest in on the strength of them, but it could act on them in other ways.
- Guests see every reply while their grant lasts, including answers to the owner.
- Replies are whispered to each listener with no length cap; several guests online and a long answer could trip a server's spam limit.
- An owner's turn held by a guest can still run guest chores, and an action it starts is the owner's.
- Guests' chores still change the world: natural blocks can be part of a build, and crops a farm. Protected areas, and the pathfinder's digging on the way, are the block guard's job.
- What the model reads from the world (player names, sign text, command results) is not a request, but a model may take it for one.
- The sender is still read from the chat line: a chat plugin or server message that begins like one would be believed. This rests on the server using online mode.
