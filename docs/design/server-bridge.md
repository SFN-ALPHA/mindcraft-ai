# Server version bridge

The server runs Minecraft 26.4 and the bot cannot join it directly. Checked on 2026-12-31:

- This fork pins mineflayer 4.39.0. Installed and patched, it reports support up to 26.1; upstream's README still says 1.21.11.
- ViaProxy 3.5.0 and later support 26.4. It is a standalone Java program that lets an older client join a newer server.

The plan: run ViaProxy as its own systemd service inside Jarvis's container. Jarvis connects to it on localhost as a 26.1 client, and it connects to the family server. The family server is not changed. The alternative, the ViaBackwards plugin on the server, uses the same translation code but changes a server the family plays on.

What the bridge costs, to be measured in Milestone 0:

- Blocks and items added after 26.1 reach Jarvis as older look-alikes. He may misname or misroute them, which matters for storage.
- Chests, signs and block placing go through a translation layer and may misbehave in small ways.
- If the server runs with `online-mode=true`, Jarvis's Microsoft account is set up in ViaProxy, not in `settings.js`.

When mineflayer supports 26.4, the bridge is removed.

## Bot account

- **Licence.** A new Microsoft account does not include the game. It needs Minecraft Java Edition, and one sign-in to the official launcher or minecraft.net to choose its Java profile name.
- **Name.** Java names are unique worldwide, so plain `Jarvis` is almost certainly taken. Upstream requires the profile's `name` to match the account's Java name exactly, or the bot answers its own messages. The fork adds a separate nickname, so the prompt and replies say "Jarvis" whatever the account is called.
- **Where the login lives.** Because the bot connects through ViaProxy, the Microsoft account is added in ViaProxy, not in `settings.js`. Jarvis connects to ViaProxy with `auth: offline` on localhost.
- **Two things to lock down.** ViaProxy listens on `127.0.0.1` only; otherwise anyone on the LAN could join the server as Jarvis through it. ViaProxy's `saves.json` holds the account's token, so it is readable by the service user only and never committed.
- **Whitelist.** If the server uses one, add Jarvis's account.
- **Test servers.** They run in offline mode and need no account.

## Test servers

The in-world tests need operator rights and build in the world, so they never run against a real server.

Both run in the container, bound to localhost, in offline mode.

1. **Paper 26.1.2, direct.** The pinned mineflayer supports up to 26.1, so this is the newest version the bot speaks natively. It gives the baseline.
2. **Paper 26.4 build 71, through ViaProxy.** The same build as the target server. The same suites again. A test that passes on the first and fails on the second is a bridge defect.

A Paper 1.21.11 jar is also downloaded, as a fallback baseline if 26.1 support proves immature.

## What the bridge needed

- **Version setting ignored (upstream bug).** `mcdata.js` read `minecraft_version` when the file was imported, before the settings were filled, so the bot always auto-detected. Behind ViaProxy, auto-detect sees 26.4 and fails with "No data available for version 26.4". Fixed in `initBot`. The deployed config sets `minecraft_version` to `26.1`, never `auto`.
- **Kick on 26.2 and later.** The server allows one position packet per client tick and resets the count only on the client's end-of-tick packet. Mineflayer never sends that packet, so the server kicked the bot about a second after it joined: "Invalid move player packet received". Read from the decompiled 26.4 server (`ServerGamePacketListenerImpl.handleMovePlayer`, `receivedPositionThisTick`); the rule is absent in 26.1.2. This is not a ViaProxy fault. Fixed by `src/jarvis/tick_end.js`, with unit tests.
- **ViaProxy CLI.** `--backend-version 26.4` crashes its argument parser, which reads the value as a number. Leave the version to auto-detect, or use a config file with the version quoted.
- **A flaky upstream test.** "gives up" in the skills suite failed about one run in three on both servers, with or without the bridge fix. It now waits for the bot to land first.
