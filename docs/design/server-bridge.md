# Server version bridge

The server runs Minecraft 26.4 and the bot cannot join it directly. Checked on 2026-12-31:

- This fork pins mineflayer 4.39.0. Installed and patched, it reports support up to 26.1; upstream's README still says 1.21.11.
- ViaProxy 3.5.0 and later support 26.4. It is a standalone Java program that lets an older client join a newer server.

The plan: run ViaProxy as its own systemd service inside the bot's container. The bot connects to it on localhost as a 26.1 client, and it connects to the family server. The family server is not changed. The alternative, the ViaBackwards plugin on the server, uses the same translation code but changes a server the family plays on.

What the bridge costs, to be measured in Milestone 0:

- Blocks and items added after 26.1 reach the bot as older look-alikes. It may misname or misroute them, which matters for storage.
- Chests, signs and block placing go through a translation layer and may misbehave in small ways.
- If the server runs with `online-mode=true`, the bot's Microsoft account is set up in ViaProxy, not in `settings.js`.
- ViaProxy signs chat but not commands, and the bot answers by whisper, which is a command. A server that enforces signed chat refuses those whispers, so the server runs with `enforce-secure-profile=false` (found on the first day on the real server; see `deploy/README.md`).

When mineflayer supports 26.4, the bridge is removed. Checked again on 2027-01-01: the newest release, 4.39.1, still stops at 26.1. Support for 26.2 to 26.4 is open work upstream, in minecraft-data (the data and packet layouts of 26.3 and 26.4) and in mineflayer ("Handle 26.4 gameplay after login"). Doing it in this fork would mean generating and correcting three versions of game data and packet layouts, following the gameplay changes in mineflayer and the libraries beside it, and carrying the patches until upstream catches up: weeks of work that upstream is already doing.

The switch, once a release supports 26.4: pin it, set `minecraft_version` to the server's, run the in-world tests directly against the 26.4 test server, and if they pass, point the bot at the server and sign the account in with mineflayer's own Microsoft login in place of ViaProxy's.

## Bot account

- **Licence.** A new Microsoft account does not include the game. It needs Minecraft Java Edition, and one sign-in to the official launcher or minecraft.net to choose its Java profile name.
- **Name.** Java names are unique worldwide, so a short, common name is almost certainly taken. Upstream requires the profile's `name` to match the account's Java name exactly, or the bot answers its own messages. What the bot calls itself can differ: that is written in the profile's prompt, and `$NAME` there gives it the account name.
- **Where the login lives.** Because the bot connects through ViaProxy, the Microsoft account is added in ViaProxy, not in `settings.js`. The bot connects to ViaProxy with `auth: offline` on localhost.
- **Two things to lock down.** ViaProxy listens on `127.0.0.1` only; otherwise anyone on the LAN could join the server as the bot through it. ViaProxy's `saves.json` holds the account's token, so it is readable by the service user only and never committed.
- **Whitelist.** If the server uses one, add the bot's account.
- **Test servers.** They run in offline mode and need no account.

## Test servers

The in-world tests need operator rights and build in the world, so they never run against a real server.

Both run in the container, bound to localhost, in offline mode.

1. **Paper 26.1.2, direct.** The pinned mineflayer supports up to 26.1, so this is the newest version the bot speaks natively. It gives the baseline.
2. **Paper 26.4 build 71, through ViaProxy.** The same build as the target server. The same suites again. A test that passes on the first and fails on the second is a bridge defect.

A Paper 1.21.11 jar is also downloaded, as a fallback baseline if 26.1 support proves immature.

## What the bridge needed

- **Version setting ignored (upstream bug).** `mcdata.js` read `minecraft_version` when the file was imported, before the settings were filled, so the bot always auto-detected. Behind ViaProxy, auto-detect sees 26.4 and fails with "No data available for version 26.4". Fixed in `initBot`. The deployed config sets `minecraft_version` to `26.1`, never `auto`.
- **Kick on 26.2 and later.** The server allows one position packet per client tick and resets the count only on the client's end-of-tick packet. Mineflayer never sends that packet, so the server kicked the bot about a second after it joined: "Invalid move player packet received". Read from the decompiled 26.4 server (`ServerGamePacketListenerImpl.handleMovePlayer`, `receivedPositionThisTick`); the rule is absent in 26.1.2. This is not a ViaProxy fault. Fixed by `src/fork/tick_end.js`, with unit tests.
- **ViaProxy CLI.** `--backend-version 26.4` crashes its argument parser, which reads the value as a number. Leave the version to auto-detect, or use a config file with the version quoted.
- **A flaky upstream test.** "gives up" in the skills suite failed about one run in three on both servers, with or without the bridge fix. It now waits for the bot to land first.
- **Wrong biome names.** A chunk holds biomes as numbers, which index the list the server sends when a client joins. Upstream looked them up in minecraft-data's table for 26.1. The 26.4 server's list has three biomes 26.1 lacks (`dappled_forest`, `ice_caves`, `sulfur_caves`), sorted in among the others, and ViaBackwards passes the list on unchanged. So every number from 8 up got another biome's name: plains read as savanna, snowy slopes as soul sand valley, jagged peaks as lukewarm ocean. Fixed by `src/fork/biomes.js`, which reads the server's list (mineflayer keeps it in `bot.registry.biomes`). Still stale: mineflayer ignores the update the server sends after `/fillbiome`, until the chunk is loaded again.

## A teleport left unanswered

The server teleports a bot when it joins, respawns, is moved by `/tp` or is put back after a bad move. Mineflayer answers with `teleport_confirm` and then `position_look`. Behind the bridge the answer is only complete with the second:

- ViaBackwards keeps the id from `teleport_confirm` and sends the server's accept-teleport packet, which since 26.3 carries the position and rotation, only when the next `position_look` arrives.
- Until then the 26.4 server waits for the bot's position. It ignores its movement and every right-click on a block (placing, doors, chests, crafting tables). A placement is answered with block updates that change nothing: "Server refused to place …: the block is still air". The server does not resend the teleport and logs nothing.
- It lasts until the bot happens to send a `position_look` (moves and turns in the same tick) or answers a later teleport.

Upstream's throttle on movement packets held or dropped that `position_look` whenever another position packet had gone out less than 50 ms earlier, so a teleport while walking or falling could leave the bot like this. It now lives in `src/fork/position_throttle.js`, with this rule:

- The first `position_look` after a `teleport_confirm` goes out at once, whenever it comes.
- A `teleport_confirm` discards the held packet, which describes where the bot was before.
- Otherwise movement packets stay 50 ms apart. Of those held back the newest wins, and a position and a look are combined into one `position_look`, so neither is lost.

A click is not throttled, so it could also overtake a held movement packet. The server then judged it from where the bot had been: placing into the cell the bot had just walked out of was refused with the same "the block is still air" (5 to 7 of 12 tries, with or without the bridge). So a packet the server judges by the bot's position or look (placing, digging, using, hitting, window clicks, commands) now sends the held movement ahead of it.
