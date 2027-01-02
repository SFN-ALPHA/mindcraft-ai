# Who the bot listens to

The owner is heard. Another player is heard only while the owner has let them in, and may ask for less. All of it is enforced in code; the model is never trusted with it. The code is in `src/fork/access/`, and `agent.access` is how the bot reaches it.

## Roles

| Role | Who | May |
| --- | --- | --- |
| owner | A name in `only_chat_with`; also whoever picks a command in the MindServer page | Everything |
| guest | A player the owner let in, until the time runs out | Chores, items and information |
| self | The bot's own turn (a goal, a timer, a restart, a death, an interruption) | Everything except changing who is heard on its own account ([below](#which-turn-acts-on-the-owners-words)) |
| stranger | Anyone else, including a guest whose time ran out during a turn | Nothing |

If `only_chat_with` is empty, access control is off: everyone is heard, as upstream, and the access commands say so. Memory's owner check and recall are then as they were.

`!allowUser(name, minutes=60)` lets a guest in for 1 to 1440 minutes; a second grant replaces the first. There are at most 10 guests, and neither an owner nor the bot can be one. A model may run it only when words of the owner's that the turn answers name the player, as a word, in any case ([which words those are](#which-turn-acts-on-the-owners-words)); typed or picked in the page it always works. `!revokeUser(name)` ends a grant at once. `!whoCanTalk` lists owners and guests.

## When the bot is there at all

With `presence` on in the profile, the bot is in the game only while an owner is on the server: the same names in
`only_chat_with`, compared the same way. A guest never keeps it there or brings it in, and neither does its own name.
The parent process looks with a status ping, since a bot that has left cannot see anyone join (`src/fork/presence`).
It fails towards leaving things as they are: only an answer that names everyone online can send the bot away. What it
does and how to turn it on is in [deploy/README.md](../../deploy/README.md#online-only-with-the-owner).

## What a guest may do

`policy.js` classifies every command. One that is not listed is refused, and a unit test fails until a new command is listed.

| Commands | Guests |
| --- | --- |
| The queries, the template readers, `!baseInfo`, `!sources`, `!permissionsAt`, `!whoCanTalk` | Yes |
| `!stop`, `!goTo`, `!goToPlace`, `!follow`, `!moveAway`, `!goToSurface`, `!lookAt`, `!viewChest`, `!showVillagerTrades` | Yes |
| `!consume`, `!equip`, `!putInChest`, `!craftRecipe`, `!smeltItem` | Yes |
| `!givePlayer` | To themselves only |
| `!collectBlocks` | Natural blocks only (`blocks.js`): logs, leaves, stone and ground, ores, crops, wild plants, snow and ice. A name no pattern matches is refused |
| `!stay` | Not strict |
| Generated code, building, digging, tool use, attacking, `!takeFromChest`, `!clearFurnace`, `!tradeWithVillager`, `!discard`, `!goToBed` | No |
| `!recall`, memory, places, zones, rules, template changes, modes, goals, timers, restarts, other bots, who is heard | No |

A guest also may not take the bot from work that no guest asked for: while such an action runs or waits, their commands that move the bot, `!stop` among them, are refused, and no action of theirs starts. The same goes for a turn a guest's words hold back (below). The bot's own modes do not count as work, and a guest's `!stop` leaves them be: it ends what guests asked for, and nothing that starts while that winds down.

While a guest's action runs, the bot only walks: no path step, and no skill, digs or places to make a way, so a walk that would need it fails. The blocks a guest asks to have collected are still dug.

**A guest cannot use the base's work areas.** The lumber, mine and build zones of the base book are the owner's leave: in protected ground nothing is dug or placed in them for a guest, or in an action of a turn that a guest's words hold back. Farm zones are worked as ever.

On a turn of the bot's own (a goal, a system event) `!allowArea`, `!markZone` and `!unmarkZone` are refused: they open protected ground or end a protection, which only an owner's word may do. `!protectArea` only adds protection and stays.

Of the commands a guest types, one a second is taken and the others are dropped without an answer, and a guest has two actions under way at most. Commands in quick succession read as a loop to the bot, which ends its process. Nothing from long-term memory, pinned memories included, is put in the prompt of a guest's turn, or of a turn held by a guest (below).

## Who hears a reply

**A guest hears only what answers them. The owners hear everything.** With owners named, every reply is whispered, and who gets it goes by who it answers, never by anything the model wrote.

| A reply to | Is whispered to |
| --- | --- |
| an owner's turn or command | the owners |
| a guest's turn or command | the owners and that guest |
| the bot's own turn, a command picked in the page, or anything said unasked (what a mode narrates, that a goal stopped) | the owners |
| anyone else: a stranger, another bot, a guest revoked or timed out since | the owners |

Who is whispered is decided as the reply is sent, so a guest revoked while their answer was being written does not get it. A guest is whispered under the spelling of their name that the game lists, and only while in the game.

A new guest would not hear the result of the command that let them in, so `!allowUser` whispers them one fixed sentence: "I will take requests from you for 10 minutes: questions, chores and items." A second grant sends it again with the new time. It is not part of the conversation, and it is not translated. Nothing is sent on revoke or when the time runs out.

With access control off, replies go to open chat as upstream.

## What a guest's prompt holds

**On a guest's turn the model is given that guest's own exchanges with the bot, and neither the summary nor the goal.** A model can repeat anything in its prompt to the one it answers, so what is not for a guest is left out of the prompt rather than forbidden in it.

Each entry of the conversation is marked as it is added. A guest's message is theirs, and so is what their turn adds: the bot's replies and the results and errors of its commands. Everything else is no guest's: the owners' messages, what their turns and the bot's own add, behaviour logs, notices, timers, and what a command picked in the page adds, under whatever name. A chat message that the page sends under a guest's name is that guest's, and is answered to them as if they had said it.

A prompt for a guest holds the entries marked as theirs, in order, with `$MEMORY` and `$SELF_PROMPT` empty. The same goes for a prompt that a guest's command asks for, typed or not, as when `!lookAt` has the vision model describe the view. If summarising takes a guest's question while their turn still runs, as in a busy conversation it can, the prompt starts with it all the same. Every other prompt holds everything, what guests said and were told included, an owner's turn that a guest's words hold back too. Summarising, the long-term archive and the count of who spoke last see every entry, and a summary is written from the old one and the goal, whoever's turn it comes up in.

The marks are saved with the history in `memory.json`. An entry without one, as all that was saved before there were marks, is no guest's. A guest reads their own exchanges of an earlier grant too, while it is still in the conversation; what has been summarised is gone for them, but for what their turn is answering. With access control off nothing is marked or left out.

## Where each rule is enforced

| Rule | Where |
| --- | --- |
| Who a game message is from, and whether they are heard | The chat and whisper listeners and `respondFunc` in `agent.js`: `Access.sender`, `Access.hears` |
| What a turn may run (the model's commands and typed ones) | `executeCommand`, `Access.refusal` |
| Whose words are the latest in the conversation | `History.add`, `Access.said` |
| Which of the owner's words a turn may change who is heard on | `Access.said`, `namedFor`, `useUp` and `revoke`; the moment a message came in from `respondFunc` and `gatherMessage` in `agent.js` |
| A guest's messages, one at a time | `respondFunc` in `agent.js`, `Access.fromGuest` |
| Who an action is for | `work.js`, which wraps `ActionManager.runAction` |
| No way dug or built on a guest's errand | `guard.js` (`walksOnly`), asked by the path search and by `skills.js` |
| Typed commands, one a second | `respondFunc` in `agent.js`, `Access.takesCommand` |
| Long-term memory | `AgentMemory.recallFor` (`Access.mayRecall`) and `sourceFor` |
| What of the conversation, the summary and the goal a guest's prompt holds | `History.add` marks each entry (`Access.mark`); `History.getHistory` (`Access.visible`) and `$MEMORY` and `$SELF_PROMPT` in `prompter.js` (`Access.reader`) leave out what is not the guest's, going by the turn (`Access.asking`) or the guest's command (`Access.run`) |
| Who hears a reply | `openChat` and `Access.audience`, by the source `routeResponse` passes on; `runUserCommand` passes none for the page's command |
| A command from the MindServer page has an owner's rights | `mindserver_proxy.js` |
| A death message carries no weapon's name, and no name somebody chose but that of a player in the game | `death.js` |

A refused typed command is not run, and only "Alex tried remember and was refused" reaches the model. Of a guest's typed command that does run, the model is told the name and not the arguments.

## How names are read

mineflayer reads a sender out of the chat line with loose patterns, which would take `<*Steve>` for Steve. So the whole sender is read from the line, which must be `<Name> text` or `Name whispers to you: text`, and must equal the name mineflayer gave, or that name with a leading dot (a Bedrock bridge), which is then the name used. Anything else is ignored and logged. A server that decorates names (ranks, team prefixes, team chat) therefore makes even the owner unheard: fail closed.

## Several people, one conversation

All turns share one conversation, of which a guest's turn reads only its own part ([above](#what-a-guests-prompt-holds)). Three things are kept, and every rule about turns follows from them.

### Words: who spoke last

A player's words are numbered when they are added to the history (`History.add`), whichever path brings them there. So is everything a guest's own turn adds: the model's replies and the results of its commands, which can carry the guest's text. The order that counts is the order the model reads them in, not the order the game delivered them. Anyone who is not an owner counts as a guest.

**A turn is held to what a guest may do when a guest's words the model has read are later than:**

- for an owner's turn, the moment its own message went into the conversation;
- for the bot's own turns (a goal, a timer, a death, an interruption), the last time an owner spoke or used the page.

Words added while an answer is being written were not read by it, and hold the next one. `!revokeUser` is never held back, and does not count as the owner speaking: that guest's words are still the latest. A held turn of the bot's own ends at the refusal, the bot says so once, and its goal waits for an owner without asking the model. Once that guest is gone, the bot starts no action of its own until an owner speaks, except to go back to work that was not theirs. The hold is saved in `access.json`, so it survives a restart. Commands typed or picked directly involve no model, have the rights of who gave them, and are not held.

The one other exception is a change of who is heard on words of the owner's ([below](#which-turn-acts-on-the-owners-words)): it is judged from those words on.

A guest's own turn keeps a guest's rights to the end, even if the owner speaks in it. An owner's or a guest's turn ends at its third refusal.

### Which turn acts on the owner's words

**When an owner tells the bot in chat to let a named player in, or to stop listening to them, it works whichever turn carries it out, for two minutes.** Letting in is off again if a guest speaks, or the player is revoked, after the order. Only the latest request to the model counts. With a slow model the order's own answer is often thrown away: a turn already under way asks again, the owner adds a line, or the bot starts a turn of its own. The order's turn may also only say yes, and leave the command to another. So the check goes by what the owner wrote and the model read, not by which turn carries the answer.

One rule covers every word of an owner's. A turn of an owner's or of the bot's own may change who is heard for a player named in words that:

- came in under an owner's own name. A guest's words, the model's and a command's report never do, whatever they quote;
- were in the conversation when the model was asked;
- are at most two minutes old, unless the turn started with them (its own message and those gathered with it), so that "fetch wood, then let Alex in" works after a long fetch. The age runs from when the words reached the conversation, not from when they were sent: an order that waited five minutes for a guest's answer to finish still counts, since the wait was not the owner's doing;
- were sent after any revoke of that player. A revoke, whether typed, picked or the model's, is final for everything said earlier, what had not reached the conversation yet included. Only what the owner says afterwards lets them in again. A time running out is no revoke;
- for letting in, have not been acted on. A grant by a model's turn uses up what that turn had read of the player. One typed or picked in the page uses up everything sent before it, what had not reached the conversation yet included. No turn lets the player in on those words again, the order's own included. Ending a guest's time is not spent this way: a later order to stop listening still counts after a grant has read it. The two minutes still apply, so "stop listening to Alex when the timer rings" works for the bot's own turn only if the timer rings within them.

Such a change is judged from those words on: `!allowUser` is held back only by a guest who spoke after them, `!revokeUser` is never held back, and the bot's own turn is not refused for acting on its own. A guest's turn never may, whatever it reads. A second `!allowUser` on the same words is answered "Alex is a guest already, with N minutes left, so nothing has changed".

An owner's turn needs no words for `!revokeUser`: it may end the time of a player nobody named, since that only removes access.

Two minutes is what stops an old order from being acted on by a later turn, the bot's own above all: a goal's turn or a long chore can go on asking the model for hours. It is room for a slow answer and a short command.

### Work: who an action is for

The asker is recorded when an action is asked for, whichever command asks, and kept through whatever the command waits for (`work.js`). It is the guest on a guest's turn or typed command, and nobody for an owner's. What the bot starts on a held turn is the holding guest's.

The one exception: **the last action of each kind, a guest's and not, that a mode or a death cut short is remembered**, and if a turn of the bot's own gives the same command about the same thing (its first argument) within two minutes, it is that work again and keeps its owner. A record is used once, and goes when other work starts or the work is stopped on purpose. A guest's actions and stops do not remove the record of work that was not a guest's.

A guest's action does not start once they are no longer a guest, even if it was waiting behind self-preservation. Revoking, or the time running out, stops their action if it is running, and no one else's. `agent.access.guestWork()` is true exactly while the action now running was asked for by a guest.

### The floor: who asks the model next

A newer question throws away the answer being written, so turns wait:

| A turn of | Waits to ask while |
| --- | --- |
| an owner | a guest's answer is being written |
| the bot | any answer is being written, or an owner is waiting or about to, or another turn asked first |
| a guest | the same |

Guests' turns and the bot's own are served in the order they came, and one that asks again joins the back, so none starves. An owner waits for at most the answer being written.

While a goal is on, an owner's turn stops at one answer, and the goal's next turn carries on and tells them the rest. A guest's turn goes on after a command as it does with no goal: the goal's answers are whispered to the owners only, so the guest would never hear what came of it. The goal and the guest take turns at asking.

The bot's own turn puts its message in the conversation at once. **If an owner speaks before it has asked anything, it asks nothing:** an event from before the owner's words must not replace what they asked for, which with nobody else about the newer question would have seen to. A goal goes on.

**A guest cannot flood.** One message of each guest is answered at a time. While it waits or is being answered, what they say next replaces the waiting one: of several lines in a row the last is read, and the others reach neither the model nor the history. A message stops counting as being answered once its turn sets about doing something (a command that moves the bot or acts), so that the guest can still say stop. Such a turn ends when a later one of theirs sets about something, so at most two turns of a guest are live: one with a chore under way and one being answered.

## If something goes wrong

Grants and the hold are kept in `bots/<name>/access.json`, replaced whole on every change. A file that cannot be read or is not valid means no guests and a held start, with a warning in the log, and it is left as it is until a guest is let in. If a grant cannot be saved, it is not made. If a revoke cannot be saved, it still holds, and the file is removed; if that fails too, the answer says a restart would bring the guest back. If access control cannot start, only owners are heard; if it is missing with an owner named, no command runs.

## Accepted trade-offs, and what is not covered

**What a guest can see**

- Beside their own exchanges, a guest's prompt holds what the bot is and knows now: its position, health and surroundings, who is nearby and what it is doing; its inventory; and the base book. An answer to them can repeat any of it.
- The queries a guest may run tell more: what is in a chest (`!viewChest`), the saved templates, the names of the other guests (`!whoCanTalk`).

**What a guest can still affect**

- A guest's older words stay in context and in the summary after the owner speaks. A model can no longer let a new guest in on the strength of them, but it could act on them in other ways.
- A guest who speaks while an owner's command runs, or whose chore reports back then, holds the rest of that turn to a guest's rights; the owner asks again.
- A guest's chore that ends after the owner last spoke holds the bot's own turns, its goal included, until the owner speaks again.
- A guest who asks for a player to be let in can get it: if the owner then mentions that name for any reason, a turn can grant it, within two minutes and for up to the longest time allowed. A guest's own time can be lengthened the same way.
- With the owner offline and a goal set, one "hi" from a guest holds the goal: it pauses at the first step only an owner may order, until the owner speaks, even after the guest's time ends.
- A guest's endless chore (`!stay` or `!follow` with -1) suspends the goal while it runs, and a guest who keeps asking for short chores starves it (3 goal answers against 46 in a review run).
- An owner's turn held by a guest can still run guest chores, and an action it starts is the owner's.
- Guests' chores still change the world: natural blocks can be part of a build, and crops a farm. Protected areas, and the pathfinder's digging on the way, are the block guard's job.

**Where it guesses**

- If the bot does anything else first after a fight (eats, say) and then resumes a guest's chore after the owner has spoken, the chore is nobody's and outlives the revoke; the owner's `!stop` ends it.
- An event of the bot's own (a timer, a death) that an owner speaks over before it is answered stays in the conversation and is not acted on, even if the owner spoke of something else.
- Work cut short is recognised by command and first argument. A turn of the bot's own that gives that command for another reason within two minutes is taken to be going back to it: a guest's work is then limited as theirs (or refused once if they are gone), and the owner's runs as the owner's though a guest has spoken.
- An account whose name is an ordinary word (`Good`, `Please`) counts as named when the owner merely uses the word.
- A name counts in any mention, not only in an order. For two minutes a turn of the owner's or of the bot's own can let in a player the owner has named ("who is Alex?"), once.
- A plain "no, don't let Alex in" is not a revoke: the code still permits a grant on those words, and leaves it to the model not to make one. Only `!revokeUser` is final.
- A turn of the bot's own can end a guest's time on any mention of them by the owner in the last two minutes, the order that let them in included.

**Where it is strict**

- A guest does not hear what the bot says on its own, even about their chore: that a mode cut it short, or what the bot answers when it takes it up again. None of it is in their prompt either.
- A guest's turn knows nothing of the rest of the conversation, so it cannot answer "what did he just ask you?" or take up "help me with that".
- The owner's untyped message waits for a guest's answer to finish, even after a revoke.
- The owner says an order again if a turn that did not start with it gets to it more than two minutes later.
- One mention gives one grant. A model that gave the wrong number of minutes cannot correct it until the owner names the player again, and one message cannot both end a grant and renew it.
- A turn of the owner's that was under way when they spoke again is still held, for every other command, by a guest who spoke after it began. Its `!stop` then ends only guests' work; a typed `!stop` always works.
- A guest's `!stop` typed within a second of their last command is dropped like any other.
- A guest's walk that would need a block dug or placed fails, harmless ones included.
- Only `<Name> text` and `Name whispers to you: text` are heard. Ignored even from the owner: names with a team or rank prefix, `/say`, `/me`, `/teammsg`, `Steve: hi`, and plugin whisper formats such as `[Steve -> me] hi`.
- For guests, `!collectBlocks` refuses cobblestone, sandstone, terracotta, obsidian, moss, coral, amethyst and pointed dripstone. A guest gets cobblestone by asking for `stone`.

**Not covered**

- A message from another bot on the same MindServer is not held as a guest's words. With a second bot, its "Steve wants Mallory let in", within two minutes of the owner mentioning Mallory, can lead a turn of the bot's own to grant it. This fork runs one bot; a second one needs this closed first.
- A turn of the bot's own that carries out an owner's request is not the owner for long-term memory: `!pin` is refused, and `!remember` saves the memory as the bot's own.
- The limit on typed commands is for each guest by itself: six or more typing in the same instant could still read as a loop.
- The bot's own rescues still dig and build on a guest's errand: out of a block it is buried in, and in the modes that save its life or free it when stuck.
- A guest's command, like anyone's, ends a mode that saves the bot's life after waiting some seconds for it.
- Replies are whispered to each listener with no length cap; a long answer could trip a server's spam limit.
- What the model reads from the world (player names, sign text, command results) is not a request, but a model may take it for one.
- The sender is still read from the chat line: a chat plugin or server message that begins like one would be believed. This rests on the server using online mode.
