# A personal fork of Mindcraft

One Minecraft helper bot for one owner, on a local model, deployed in a Linux container without Docker. The fork is permanent: it may deviate from upstream wherever that makes the bot more reliable or more useful.

## Start and end of a session

- Start from [docs/status.md](docs/status.md): what works, what is next, what is waiting on the owner.
- End by updating it. Small known issues go in [docs/backlog.md](docs/backlog.md); the plan is [docs/roadmap.md](docs/roadmap.md); how the program is put together is [docs/architecture.md](docs/architecture.md).

## What to build: tools, not scripts

The goal is an agent: the model solves the owner's problem with the tools and the knowledge it has. So a new feature is, in this order:

1. **A way to find out**: a command that reads the world or the bot's records and answers in short, regular text (what is in this chest, what stands on this site, what was seen on the round).
2. **A way to act**: a small command that does one thing and says exactly what came of it, so the model can chain it with others and recover when a step fails.
3. **Knowledge that lasts**: the base book, the storage record, templates, memory. Facts the model can look up, not behaviour written in code.
4. **A coded skill, only where the outcome needs special coding**: something a chain of model turns cannot do well, because it needs precision (turning a stair the right way), speed (a reply takes 10 to 25 seconds, so forty steps cannot each be a turn), a search (a route, a plan over many chests) or safety (the block guard, access). Such a skill takes its instructions as arguments, shows its plan before it acts where that matters, and reports what it did step by step. It does not decide what the owner wants.

Rules that follow: no command that hard-codes one scenario; the decision of what to do stays with the model and the owner; a plan made by code is returned as text the model can read, change and carry out with the small commands; safety is always code, never a tool the model may skip.

## Layout and fork policy

- `src/fork/` holds everything the fork added under `src/`. New code goes there, in new files.
- The rest of `src/` is upstream's. Change an upstream file only with a small hook marked `// fork: why`, and keep the logic in `src/fork/`.
- Every upstream file the fork changed or deleted is listed with a reason in `fork/deviations.json`. A unit test fails on an unlisted change or a stale entry.
- Bot commands answer with a sentence whatever goes wrong; they never throw to the caller.
- Who the bot listens to, and what a guest may do, is enforced in code, never only in the prompt.
- Two processes must never open one memory database file.

## Checks

The workstation has no `node_modules`. Tests run in the container through `tools/remote-test.sh`, which reads the container's address from `~/.config/mindcraft-ai/host.env`.

| Command | What it runs |
| --- | --- |
| `tools/check.sh` | Unit tests, lint of the fork's files, shellcheck. Run it before every commit |
| `tools/check.sh --in-world` | The same, then the in-world tests directly and through the version bridge. Run it before every merge that touches code |
| `tools/remote-test.sh run node --test tests/unit/NAME.test.js` | One test file, while working |
| `tools/remote-test.sh agent --filter "text"` | The in-world tests whose name contains the text |

- Only one in-world run at a time: they share a bot name, a platform and a port. A coder that works in parallel with others leaves the in-world runs to the main session.
- The in-world tests need operator rights and build in the world. Run them only against the local test servers, never against a real server.

## The repository is public

- Never put these in a tracked file or a commit message: LAN addresses, host names, server names, container or VM numbers, real names, other players' names, keys or tokens.
- They live in the git-ignored `private/` folder and in `~/.config/mindcraft-ai/`. Profiles and examples use placeholders (`BOT_ACCOUNT_NAME`, `MODEL_HOST`, `EMBED_HOST`, `$OWNER`). Test data uses the player name `Steve`.
- Before a push, scan the unpushed commits and their messages for such details.
- `develop` is the working branch and the only branch that is pushed.

## Deploying

- `deploy/deploy.sh develop` builds a release in the container and switches to it; [deploy/README.md](deploy/README.md) has the whole procedure and the rollback.
- The container's config files (`/etc/mindcraft/`, `/etc/viaproxy/`) are never overwritten by a deploy. The deployed profile is built at each start from the release's `profiles/jarvis.json`, with the install's own values from `/etc/mindcraft/jarvis.json` laid over it.
- The MindServer web page has no login. Reach it through an SSH tunnel only, and close the tunnel afterwards.

## Writing

- Plain words, conclusions first, in documents and in what the bot reads. Comments say why, not what.
- Match the style of the file being edited: four spaces, single quotes in the fork's files.
