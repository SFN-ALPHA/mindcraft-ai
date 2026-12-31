# Backlog

Small known issues and decisions that do not belong to a milestone yet. Move an item into a milestone's plan when it is picked up, and delete it when it is done.

## Bot

- When a prompt overflows and is retried, the context block can be sent twice (`lmstudio.js`, `text.js`).
- A spawn failure that exits with code 0 is not retried.
- `reasoning_effort: low` in a profile also applies to memory summaries and code generation, not only chat.
- In the deploy rehearsal Jarvis tried `!newAction` to dig to the surface, found it disabled and said so. Milestone 1's commands should cover such basics, so he does not need generated code for them.
- Template materials: `redstone_wire`, `tripwire`, crops and potted plants are listed as "not items"; a wheat crop counts as wheat, not seeds; candles, sea pickles and snow layers count as one whatever their number. Fix before building from templates.
- `!describeTemplate` with a `layer` prints the map whatever its width. Cap it, so a wide layer cannot flood a small model's context.
- Sign text is captured into templates but has not been read from a real sign in an in-world test. It is not shown to the model, and should stay out of prompts unless treated as untrusted text.

## Web UI

- The MindServer listens on localhost only and has no login. Reach it by SSH tunnel (`-L 8080:localhost:8080`) and close the tunnel afterwards; never expose it.
- It accepts WebSocket connections from any web page origin. Add an origin check.
- It has no stop button for an agent that is waiting to retry.

## Memory store

- `open` checks the live file with `quick_check`. A lost write that leaves the row count unchanged passes it; the daily backup's full check is the backstop, so a failed backup must be reported loudly by the calling code.
- Two processes must never open one memory file: recovery takes no lock before it swaps files. The services for different worlds must be set to conflict.
- The index repair uses `writable_schema`. A newer Node may turn on SQLite's defensive mode, which blocks it; recovery would then fall back to the backup, and a test would fail.
- Backup cost at real size is unmeasured: the full check runs on the main thread.

## Deploy and tools

- Releases that failed and were never rolled back are not pruned.
- `tools/remote-test.sh` runs the bot as the admin user, so do not test code generation that way.
- The CI workflow has never run.

## Decisions for later

- **Code generation.** `!newAction` is off by default. Decide in Milestone 9 whether to turn it on inside the container.
- **Models per role.** A profile accepts separate `code_model` and `vision_model` entries, so chat can stay local while code generation or design uses a stronger model.
- **Lint.** `eslint src` reports 171 errors on unmodified upstream code. The lint gate covers the fork's own files only.
