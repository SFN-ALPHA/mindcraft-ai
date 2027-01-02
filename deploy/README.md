# Running the bot in the container

Two systemd services run in the container. No Docker.

- `viaproxy.service` is ViaProxy on `127.0.0.1:25568`. It signs in to the Minecraft server with the bot's Microsoft account.
- `jarvis.service` is the bot. It joins ViaProxy as an offline 26.1 client.

## Where things are

| Path | What | Who can write | Who can read |
|---|---|---|---|
| `/opt/mindcraft/repo.git` | bare repo that `deploy.sh` pushes to | `deploy` | all |
| `/opt/mindcraft/releases/<sha>/` | one tree per deploy, with its own `node_modules` | `deploy` | all |
| `/opt/mindcraft/current` | link to the live release | `deploy` | all |
| `/var/lib/mindcraft/bots/` | memory, histories, code, logs, chat log | `mindcraft` | `mindcraft` |
| `/var/lib/mindcraft/sessions/` | saved sessions | `mindcraft` | `mindcraft` |
| `/var/lib/mindcraft/home/profile.json` | the profile the bot runs, built at each start. Do not edit it | `mindcraft` | `mindcraft` |
| `/var/lib/viaproxy/` | ViaProxy's folder. `saves.json` holds the Microsoft token | `viaproxy` | `viaproxy` |
| `/etc/mindcraft/` | the bot's config | root | `mindcraft` |
| `/etc/viaproxy/viaproxy.yml` | ViaProxy's config | root | `viaproxy` |
| `/opt/viaproxy/ViaProxy.jar` | ViaProxy 3.5.1, checked by sha256 | root | all |

The bot runs as `mindcraft` and ViaProxy as `viaproxy`. Neither can log in. The bot cannot change its own code.

In each release, `bots` and `sessions` are links into `/var/lib/mindcraft`, and `keys.json` is a link into `/etc/mindcraft`.
The tracked files of `bots/` are kept in `bots.tracked/`. The state folder links to them, so they follow `current`.

## Before you install

The container needs:

- Node 22 in `/usr/local/bin`.
- OpenJDK 25.
- The libraries that build the native modules: `build-essential`, `python3`, `pkg-config`, `libcairo2-dev`,
  `libpango1.0-dev`, `libjpeg-dev`, `libgif-dev`, `librsvg2-dev`, `libgl1-mesa-dev`, `libgles2-mesa-dev`,
  `libosmesa6-dev`, `libxi-dev`, `libxinerama-dev`, `libxrandr-dev`.
- `git`, `curl`, `rsync`, `logrotate`, `iproute2` and `nftables`.
- The `deploy` user, with sudo, reached by SSH key.
- A firewall: a loaded nftables input chain with policy drop. `install.sh` checks for it.
  `--skip-firewall-check` installs without it.

## First install

On the workstation, in the repo. Put the container's address in `H`.

```sh
H=deploy@CONTAINER
K=~/.ssh/your_key
rsync -a --delete -e "ssh -i $K" deploy/ "$H:jarvis-deploy/"
ssh -i "$K" "$H" 'sudo bash ~/jarvis-deploy/install.sh'
```

The installer runs from the admin's home, not from `/tmp`, where another user could put a file in its way.

`install.sh` can be run again. It updates the units and never overwrites a config file.
It enables `viaproxy` and `jarvis` when it first installs them, and not again. It starts nothing.

Then, in the container, edit the config with `sudoedit` or `sudo nano`:

- `/etc/viaproxy/viaproxy.yml`: set `backend.address` (`MC_HOST:MC_PORT`) to the server. Leave `bind-address` alone.
- `/etc/mindcraft/keys.json`: `{"EMBEDDING_API_KEY": "..."}` if the embedding endpoint needs a key. Readable by the bot's user only; never commit a real one.
- `/etc/mindcraft/jarvis.json`: only what differs per install (see [The profile](#the-profile)). Set `MODEL_HOST`, as an IP address. Set `name` from `BOT_ACCOUNT_NAME` to the bot account's Java name, exactly. Set `EMBED_HOST` in `memory_embedding` to the embedding server, or set `"memory_embedding": null` to recall by words and places only.
- `/etc/mindcraft/jarvis.env`: the settings. Keep `minecraft_version` at `26.1`, and set `world` to a short name for the world (a new name starts its own places and events).
- `/etc/mindcraft/keys.json`: `{}` is enough for the local model.

`jarvis.service` does not start when `jarvis.env` is not valid JSON, or when `host`, `port`, `load_memory`,
`world`, `minecraft_version` or `only_chat_with` is wrong. The app would otherwise run on its defaults and write over
the bot's memory. `journalctl -u jarvis` names the fault.

Then sign in (below), whitelist the account, load the egress rules (below), and deploy from the workstation:

```sh
deploy/deploy.sh develop
```

## The profile

The persona, the prompts and the model settings come from the release's `profiles/jarvis.json`.
`/etc/mindcraft/jarvis.json` holds only what differs per install: `name`, and the `url` of `model` and of `memory_embedding`.
At each start `jarvis.service` lays it over the release's profile and runs the bot on the result.

- A key in `/etc/mindcraft/jarvis.json` replaces the release's value, except that two objects are merged key by key, one level deep: a `model` there with only a `url` keeps the release's `api`, `model` and `params`.
- A key set to `null` is removed from the profile, also inside such an object.
- To override a prompt on purpose, add its key, such as `conversing`, with the whole text. It then stays as written when the release's prompt changes.

The journal names what the file overrides at each start, for example
`profile: name, model, memory_embedding from /etc/mindcraft/jarvis.json; the rest from the release`.
If a prompt is in that list and you did not mean it, remove it from the file.

A `profiles` entry in `jarvis.env` is ignored.

### An install from before this

Its `/etc/mindcraft/jarvis.json` may be a full copy of the profile, which overrides every prompt. In this order:

1. Deploy the new version.
2. Copy `deploy/` to the container and run `install.sh` again, as in the first install. This updates the unit.
3. Cut `/etc/mindcraft/jarvis.json` down to `name`, the `url` of `model` and the `url` of `memory_embedding`, as in `config/jarvis.json.example`.
4. `sudo systemctl restart jarvis`

Do not do step 2 before step 1: the new unit needs files from the new release.

## Online only with the owner

With presence on, the bot is in the game only while an owner (a name in `only_chat_with`) is on the server. It joins
when one does, and leaves three minutes after the last one has left. It is off by default.

The service stays up the whole time. Its parent process sends the server a status ping (what the server list shows)
to the `host` and `port` the bot connects to, and reads who is online. Nothing changes on the game server.

To turn it on, add this to `/etc/mindcraft/jarvis.json` and run `sudo systemctl restart jarvis`:

```json
"presence": { "enabled": true }
```

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | presence is on |
| `leave_after_seconds` | `180` | how long every look must find no owner before the bot leaves |
| `check_seconds` | `15` | how often it looks |

- The bot leaves only on answers that name everyone online. A server that does not answer, names only some of a
  crowd (about a dozen is usual) or hides names changes nothing: the bot neither leaves nor joins.
- An owner needs **Allow Server Listings** on (Options, Online). With it off the server counts the player without
  naming them, and the bot cannot see them join. A server with `hide-online-players=true` names nobody.
- To start the bot for a check while you are away, use the [web UI](#web-ui): a start or restart there keeps it in
  the game for the three minutes. A stop there keeps it out until an owner next joins.
- While it is out nothing runs. Goals and timers are saved with its memory and taken up when it comes back.

What the log says, once each time something changes. None of these lines names a player.

| Line | Meaning |
|---|---|
| `Presence: waiting for an owner to join.` | the server answered and the bot is rightly out |
| `Presence: an owner joined, starting the bot.` | |
| `Presence: no owner for 180 s, stopping the bot.` | |
| `Presence: the server does not answer.` | said once, until it answers again |
| `Presence: the server does not say who all the players are, ...` | it cannot tell, so it changes nothing |
| `Presence: the agent did not stop in time, so it is killed.` | the process was stuck; its memory is safe |

## Egress rules

`nftables/jarvis-egress.nft.example` limits what the two users may send:

- `mindcraft`: loopback (not port 25) and the model host on TCP 8080.
- `viaproxy`: loopback, the Minecraft server, DNS, and TCP 443 for Microsoft and Mojang.
- Everyone else is not affected.

The bot can run model-written code. These rules keep such code from relaying the ViaProxy port outward, and from
reaching the LAN. The installer does not load them. In the container, after `install.sh` (the users must exist):

```sh
sudo mkdir -p /etc/nftables.d
sudo cp ~/jarvis-deploy/nftables/jarvis-egress.nft.example /etc/nftables.d/jarvis-egress.nft
sudoedit /etc/nftables.d/jarvis-egress.nft      # MODEL_HOST, EMBED_HOST, MC_HOST, MC_PORT
echo 'include "/etc/nftables.d/*.nft"' | sudo tee -a /etc/nftables.conf
sudo nft -c -f /etc/nftables.conf               # must print nothing
sudo systemctl reload nftables
```

Run the check before every reload. The file loads whole or not at all: one bad line, a missing user or a name
that cannot be looked up leaves the container with no firewall after a restart. So use IP addresses.

The bot may not ask DNS. If `jarvis.json` or `jarvis.env` uses a host name, add a rule for it.

## Microsoft sign-in

Once, and again if the sign-in expires. It is done by hand, because a service has no console.
Edit `viaproxy.yml` first.

In the container:

```sh
sudo systemctl stop viaproxy     # this stops the bot too
sudo -u viaproxy -H sh -c 'umask 077
  cd /var/lib/viaproxy &&
  bash /usr/local/lib/mindcraft/viaproxy-guard.sh config /etc/viaproxy/viaproxy.yml &&
  cp /etc/viaproxy/viaproxy.yml viaproxy.yml &&
  exec /usr/lib/jvm/java-25-openjdk-amd64/bin/java -Xmx768M -jar /opt/viaproxy/ViaProxy.jar config viaproxy.yml'
```

Wait for `Binding proxy server to 127.0.0.1:25568`. Then type, one at a time:

```
account list
account add microsoft
```

ViaProxy prints a web address and a code. Open the address in any browser and sign in with the **bot's** account.
Then check it and stop:

```
account list
stop
```

The account must be number 0, which `viaproxy.yml` selects. If another account is number 0, run `account remove 0`.

```sh
sudo systemctl start viaproxy jarvis
```

Never copy, print or commit `saves.json`.

## Whitelist

The server has its whitelist on. An operator must add the bot's account:

```
whitelist add BOT_ACCOUNT_NAME
```

## Chat signing

The bot answers by whisper, and a whisper is a command (`/tell`). A server with `enforce-secure-profile=true` wants the
message in that command signed. ViaProxy signs ordinary chat but not commands, so on such a server the bot hears and
obeys and nobody hears it: the server answers each whisper with "The command had unexpected or missing command argument
signatures". A test server in offline mode never checks signatures, so this shows only on the real one.

So the server runs with `enforce-secure-profile=false`, and `viaproxy.yml` has `chat-signing: false`. With signing on
in ViaProxy and off on the server, whispers are still refused.

## Switching worlds

`deploy/world.sh`, run on the workstation, moves the bot to another server in one step: it points ViaProxy at it,
names the world in `jarvis.env` and restarts the services. It connects as `deploy.sh` does and runs
`world-container.sh` in the container with `sudo`, so the tool itself needs no install. The guard script must be
there already (`install.sh`).

```sh
deploy/world.sh list                               # the worlds on file, the current one marked
deploy/world.sh add WORLD_NAME GAME_HOST:PORT      # GAME_HOST as an IPv4 address
deploy/world.sh address WORLD_NAME GAME_HOST:PORT  # a world on file has moved
deploy/world.sh switch WORLD_NAME --dry-run        # what a switch would change
deploy/world.sh switch WORLD_NAME
deploy/world.sh remove WORLD_NAME
```

The worlds file is `/etc/mindcraft/worlds.conf`, one world a line: `NAME ADDRESS:PORT`, as in
`config/worlds.conf.example`. `#` comments and blank lines are allowed. Start by adding the world the bot is in now,
under the name `jarvis.env` already has, so that you can come back to it. `PORT` is the one the server really listens
on: with an address there is no SRV record to say otherwise.

- `add` writes the file and lets ViaProxy reach the server. If chain `from_viaproxy` in
  `/etc/nftables.d/jarvis-egress.nft` has no line for it, it adds one, checks the whole file with `nft -c`, keeps the
  old file under a dated name and loads the new one. It is the whole file that is loaded, so any other change in it
  that was not loaded yet comes into force too. It loads nothing unless the file still jumps to `from_bot` and
  `from_viaproxy` from the `output` chain and both of those end in an unconditional drop. A second name for an address
  that is on file gets a warning: each name has its own memory, base book and storage record.
- `address` changes where a world on file is, with the same checks and firewall step as `add`. Use it when a server
  moves: a new name would start with empty records. For the world in use, ViaProxy keeps pointing at the old address
  until `switch WORLD_NAME`. The old firewall rule stays, and the line to delete is printed.
- `remove` takes the line off the worlds file. It refuses the world in use. It leaves the firewall rule, since another
  world may share the address, and prints the line to delete.
- `switch` first checks that the world is on file, that the loaded rules let ViaProxy reach it, that each config file
  has exactly one place to change and that the new ViaProxy config passes the guard. Then it keeps dated copies,
  stops the bot, writes `backend.address` and `world`, restarts `viaproxy.service` and starts `jarvis.service`. If
  ViaProxy does not listen or the bot's service does not stay up, it puts both files back, restarts again and says
  why. In two cases the bot is then left stopped: it was not running before the switch, or the two files already
  disagreed (ViaProxy at one world's address, `jarvis.env` naming another). A switch that works starts the bot.

A switch that ends well means that the services are up, not that the bot is in the game: with
[presence](#online-only-with-the-owner) on it waits for its owner, and a server that is off or has not whitelisted the
account shows only in `journalctl -u jarvis`. The new server needs the [whitelist](#whitelist) entry and the
[chat signing](#chat-signing) setting too. If the connection drops during a switch, the run in the container carries
on to its end: look with `list`.

A known limit: a kill or a container crash between the two file writes leaves a mixed pair, one file for the old world
and one for the new, and the enabled bot would start on it at boot. `list` shows it. Switch to the world you want, or
put the copies back.

### Undoing by hand

The copies lie beside the files, named with the date and time: `FILE.STAMP`. Nothing removes them. To put a switch
back, in the container:

```sh
sudo systemctl stop jarvis
sudo cp -p /etc/viaproxy/viaproxy.yml.STAMP /etc/viaproxy/viaproxy.yml
sudo cp -p /etc/mindcraft/jarvis.env.STAMP /etc/mindcraft/jarvis.env
sudo systemctl restart viaproxy
sudo systemctl start jarvis
```

And the firewall, after an `add`:

```sh
sudo cp -p /etc/nftables.d/jarvis-egress.nft.STAMP /etc/nftables.d/jarvis-egress.nft
sudo nft -c -f /etc/nftables.d/jarvis-egress.nft    # must print nothing
sudo nft -f /etc/nftables.d/jarvis-egress.nft
```

## Moving the bot to another world

What `world.sh add` and `switch` do, by hand, and what each world keeps. Three things change, and all three have to agree before the bot is back. In the container:

```sh
sudo systemctl stop jarvis                  # so it is never in the new world under the old world's name
sudoedit /etc/viaproxy/viaproxy.yml         # backend.address: GAME_HOST:PORT
sudoedit /etc/mindcraft/jarvis.env          # "world": "WORLD_NAME" in SETTINGS_JSON
sudoedit /etc/nftables.d/jarvis-egress.nft  # from_viaproxy: ip daddr GAME_HOST tcp dport PORT
sudo nft -c -f /etc/nftables.conf           # must print nothing
sudo systemctl reload nftables
sudo systemctl restart viaproxy
sudo systemctl start jarvis
```

`WORLD_NAME` is a name of your choice for the world, up to 48 of a-z, 0-9, `_` and `-`, starting with a letter or
digit. In the firewall rule, use the server's IP address ([Egress rules](#egress-rules)). The new server needs the
[whitelist](#whitelist) entry and the [chat signing](#chat-signing) setting too.

Each world keeps its own records under its name: the conversation summary and turns with the goal and timers, the
patrol, the temporary blocks, the base book, the storage record and the thoughts. Going back to a world, with its
name as before, finds them. Do not give one name to two worlds, and do not rename a world.

- **The first start with a release that keeps records per world** takes the single files of before (`memory.json`,
  `scaffold.json`, `patrol.json`) for the world named at that moment. Start it once in the world they belong to
  before moving the bot. If the bot was moved before that, move the files by hand into the old world's place, with
  the bot stopped: `history/<old>.json`, `scaffold/<old>.json` and `patrol/<old>.json` in the bot's folder.
- **A rollback** to a release from before this does not see the per-world files. To keep a world's conversation
  there, copy `history/<world>.json` to `memory.json`.

## Deploy

On the workstation:

```sh
deploy/deploy.sh <git-ref>
```

It pushes the ref to the container, builds `releases/<sha>` with `npm ci`, switches `current`, restarts the bot and watches it for 60 seconds.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 480}}}%%
flowchart LR
    ws[Workstation<br/>deploy/deploy.sh REF]
    subgraph ct[The container]
        direction LR
        repo[Bare repository<br/>receives the ref]
        rel[releases/SHA<br/>built with npm ci]
        cur[current<br/>link to the live release]
        svc[The bot's service<br/>restarted, watched 60 s]
        cfg[(/etc/mindcraft, /etc/viaproxy<br/>never overwritten)]
        state[(/var/lib/mindcraft<br/>memory and records)]
        repo --> rel --> cur --> svc
        cfg -.-> svc
        state <-.-> svc
    end
    ok([In the game, or waiting<br/>for an owner])
    bad([Not in the game,<br/>or did not stay up])
    rb[deploy/rollback.sh<br/>back to the release before]
    ws -- git push over SSH --> repo
    svc --> ok
    svc --> bad
    bad --> rb
    rb -.-> cur

    classDef fork fill:#0b7285,stroke:#08545f,color:#fff
    classDef upstream fill:#5c6670,stroke:#3f474e,color:#fff
    classDef data fill:#2b7a4b,stroke:#1d5534,color:#fff
    classDef outside fill:#4c5bb5,stroke:#37438a,color:#fff
    classDef safety fill:#b4540a,stroke:#7f3a05,color:#fff
    class ws,rb,repo,rel,cur,svc fork
    class cfg,state data
    class ok,bad outside
    style ct fill:transparent,stroke:#8b949e,stroke-dasharray:5 4
```

It ends in one of three ways:

| Exit | Message | Meaning |
|---|---|---|
| 0 | `the bot is in the game` | an agent spawned |
| 0 | `waiting for an owner to join` | [presence](#online-only-with-the-owner) is on, the server answered and no owner is on it |
| 3 | `running but NOT in the game` | nothing crashed, but no agent spawned |
| 1 | `the bot did not stay up` | the service or the agent exited. Before the Microsoft sign-in this is expected |

Old releases are removed only after an exit 0. It keeps the newest 3 that were not rolled back from, the live one,
and the one that was live before this deploy. Releases that were rolled back from are removed.
It refuses a working tree that is not clean. `--force` skips that check. It still deploys the ref, not the tree.

`MINDCRAFT_HOST` (required, `user@address`) and `MINDCRAFT_KEY` say where the container is and which key to use. Set them in the environment or in `~/.config/mindcraft-ai/host.env`; they are deliberately not in the repository.

A deploy does not update the units, the guard script or ViaProxy. For those, run the first-install commands again, then restart.

## Rollback

```sh
deploy/rollback.sh --list    # the releases, newest deploy first
deploy/rollback.sh           # go back to the one deployed before the current one
```

A rollback changes the code only. It does not change memory or config.
The release you left is marked. A later rollback skips it, until you deploy it again.

The current unit cannot start a release from before [the profile](#the-profile) was built at each start.
To go back that far, also run `install.sh` from that version's `deploy/` and restore a full `/etc/mindcraft/jarvis.json`.

## Logs and status

```sh
systemctl status jarvis viaproxy
journalctl -u jarvis -f
journalctl -u viaproxy -f
journalctl -u jarvis | grep "Loop held"   # the agent stopped answering: the stack that held it, and for how long
```

The bot's own logs are also in `/var/lib/mindcraft/bots/`.

`render-profile: ...` means the profile could not be built, so the bot does not start. The line names the file or
the key to fix: usually a placeholder that is still unset, or a JSON mistake in `/etc/mindcraft/jarvis.json`.

`output.log` is rotated weekly and 8 are kept (`/etc/logrotate.d/jarvis`).

ViaProxy gives up after 5 starts in 5 minutes. Fix the cause, then `sudo systemctl reset-failed viaproxy` and start it.

**"Active" does not mean in the game.** When the server is down, refuses the account or kicks the bot, the agent process exits and the app starts it again, for ever, while the service stays up.
A run of 10 seconds or more is restarted at once. Quicker exits wait 5 seconds, then 10, 20 and so on up to 300.
The log says `Agent process exited after 3s. Restart 1 in 5s.` for a quick exit, and `Restarting agent...` at each try.
Fix the cause and the bot joins at the next try, or run `sudo systemctl restart jarvis` to skip the wait.
The one exit that is not retried is an error while the bot handles its spawn: the log says `Error in spawn event`, and the service needs that restart.

## The bridge watch

A ViaProxy thread can get stuck on a whole core (seen after the game server restarted during a connection attempt),
which slows the bot. `viaproxy-watch.timer` runs `viaproxy-watch.sh` every minute, from five minutes after boot.

- A thread is stuck when it used at least 90% of a core in three checks in a row, about three minutes.
- With the bot out of the game (no `init_agent.js` process of `mindcraft`), it restarts `viaproxy.service`, which
  restarts `jarvis.service` too.
- With the bot in the game it only says so, at most every ten minutes, and restarts once the bot has left and the
  thread is still busy.

```sh
journalctl -u viaproxy-watch          # the lines with "viaproxy-watch:" are its findings; none means nothing was stuck
systemctl list-timers viaproxy-watch  # when it ran last and runs next
```

The journal also notes each run's start and end. `install.sh` enables the timer and does not start it: after the
first install of it, `sudo systemctl start viaproxy-watch.timer`, or restart the container.

## Web UI

It listens inside the container only, on port 8080, and has **no login**. Do not expose it.
Use an SSH tunnel:

```sh
ssh -i ~/.ssh/your_key -L 8080:localhost:8080 deploy@CONTAINER
```

Then open `http://127.0.0.1:8080` on the workstation.

Write `localhost` in the middle of that command. In this container it means `::1`, so a tunnel to `127.0.0.1:8080` finds nothing.

**Close the tunnel when you are done.** While it is up, any web page open in the workstation's browser can connect
to the UI and control the bot.

## Test servers

`mc-test@t261` (port 55916), `mc-test@t264` (port 55926) and `viaproxy-test` (port 55936, to `t264`) are installed and not enabled.
They run as `mctest`, which has no sudo and can write only the server's own folder.
`install.sh` creates `mctest` when `/opt/mindcraft-dev/servers` exists.

They replace the transient units, which run as `deploy`. Once, in the container:

```sh
sudo systemctl stop mc-t261 mc-t264 viaproxy-test
cd /opt/mindcraft-dev/servers && sudo chown -R mctest:mctest t261 t264 viaproxy
sudo systemctl daemon-reload
sudo systemctl start mc-test@t261 mc-test@t264 viaproxy-test
```

To change a file in one of those folders afterwards, use `sudo`.

### Tests beside a live bot

A container limited by a processor quota (Proxmox's `cpulimit`) still shows every core of the host to the programs in it. When the programs together ask for more than the quota, every process in the container is stopped for the rest of each tenth of a second, whatever its priority. A test run that starts a process for each core it sees, or a Java server that sizes its pools for all of them, uses the quota up at once; the live bot then falls behind on its packets and the game server drops it for a timeout. Seen on 2027-01-02: the bot froze for 40 to 50 seconds twice while unit tests ran beside it.

What keeps that from happening:

- The unit tests run four files at a time (`--test-concurrency=4` in `package.json`).
- The Java services are told a processor count (`-XX:ActiveProcessorCount=2` in the units).
- The tests have budgets of their own that together stay under the container's quota and leave the bot room: `CPUQuota=100%` for each test server, `30%` for the test bridge, and for everything the test user runs:

```sh
sudo systemctl set-property user-1000.slice CPUQuota=170%    # the user that runs the tests; for a quota of 4 cores
```

To see whether the container is at its quota, measure what it gets: a dozen busy threads for two seconds should get a dozen cores' worth of time, and get the quota's instead.

## Backup and restore

The whole container is backed up daily. That covers memory, config and the Microsoft token.
So treat the backups as secret.

To restore single files: copy them back keeping their owners (`cp -a`, `rsync -a`), then run `install.sh` again,
which sets the folders right. Never `chown -R` under `/var/lib/mindcraft`: the top folder and `bots/` are root's
on purpose.

## Security notes

**ViaProxy must stay on loopback.** Anyone who reaches its port joins the server as the bot.
ViaProxy replaces a config value it cannot read with its default, and its default bind address is every network.
So `viaproxy-guard.sh` checks the structure of the config before the start, and checks the open port after it.

**ViaProxy rewrites its config file** and fails if it cannot. The unit gives it a copy in its own folder.
Edit `/etc/viaproxy/viaproxy.yml`, not the copy.

**The token belongs to another user.** The bot can run model-written code. ViaProxy runs as `viaproxy`, so the
bot cannot read its files or signal it. As a second wall, `jarvis.service` hides ViaProxy's folders and has its own
user namespace (`PrivateUsers`). It also hides `/run/dbus`, so nothing in it can ask systemd or logind for anything.
The bot can still connect to ViaProxy's port. That is how it plays.

**Package scripts run as `deploy`.** `npm ci` runs them, because the patches and the native builds need them.
`deploy` has sudo, so a bad package could take the container. The committed lockfile is the protection.
Read lockfile changes before you deploy them.

**Hardening that is left out:**

| Directive | Why |
|---|---|
| `IPAddressDeny`, `IPAddressAllow` | accepted but not enforced in this container |
| `SocketBindDeny`, `SocketBindAllow` | accepted but not enforced in this container |
| `MemoryDenyWriteExecute` | Node crashes: it compiles code while it runs. Java does too |
| `PrivatePIDs` | works, but not needed next to `PrivateUsers`, and makes the program PID 1, which changes how signals reach it |
| `ProcSubset=pid` | starts, but hides `/proc/meminfo` and similar, which Java and Node read |
