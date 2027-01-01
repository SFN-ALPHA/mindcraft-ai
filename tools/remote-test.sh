#!/usr/bin/env bash
# Runs this checkout's tests in the bot's container, where Node 22 and the dependencies are installed.
# The workstation only edits code; nothing is installed here.
#
#   tools/remote-test.sh                 unit tests (npm test)
#   tools/remote-test.sh lint FILE...    eslint on the given files
#   tools/remote-test.sh lint-fork       eslint on the files the fork added (tools/fork-files.sh)
#   tools/remote-test.sh agent [args]    in-world tests on Paper 26.1.2, direct (tests/agent/run.js args pass through)
#   tools/remote-test.sh bridge [args]   in-world tests on Paper 26.4 through ViaProxy
#   tools/remote-test.sh run CMD...      any command in the synced copy
#
# Each checkout gets its own copy in the container, named after its folder, so worktrees do not collide.
# The in-world modes use one bot name and one platform, so they take a lock in the container: a second in-world
# run waits for the first to finish. A bot script of your own should take it too:
#   tools/remote-test.sh run flock /tmp/mindcraft-in-world.lock node your-script.js
set -euo pipefail

# Where the container is. Kept out of the repository: set MINDCRAFT_HOST (user@address) and, if needed, MINDCRAFT_KEY,
# in the environment or in ~/.config/mindcraft-ai/host.env, which is read if it exists.
config="${XDG_CONFIG_HOME:-$HOME/.config}/mindcraft-ai/host.env"
# shellcheck source=/dev/null
[ -f "$config" ] && . "$config"
HOST="${MINDCRAFT_HOST:?set MINDCRAFT_HOST to user@address of the container, in the environment or in $config}"
KEY="${MINDCRAFT_KEY:-$HOME/.ssh/id_ed25519}"
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o ServerAliveInterval=30)

root="$(git rev-parse --show-toplevel)"
name="$(basename "$root" | tr -c 'A-Za-z0-9_.\n-' '_')"
dest="/opt/mindcraft-dev/checkouts/$name"
mode="${1:-unit}"; [ $# -gt 0 ] && shift

# the list needs git, which the synced copy does not have, so it is made here
if [ "$mode" = lint-fork ]; then
    list="$("$root/tools/fork-files.sh")"
    if [ -z "$list" ]; then
        echo "no files added by the fork: nothing to lint"
        exit 0
    fi
    mapfile -t files <<<"$list"
    mode=lint
    set -- "${files[@]}"
fi

"${SSH[@]}" "$HOST" "mkdir -p '$dest'"
rsync -az --delete -e "${SSH[*]}" \
    --exclude .git --exclude node_modules --exclude 'bots/*/' --exclude sessions/ \
    "$root/" "$HOST:$dest/"

# The live bot shares the container, so a test run must not starve it: everything here runs at low priority, one
# install at a time, and at most two test runs at once beside the one in-world run. Five checkouts testing together once left the container
# unable to answer at all.
low="nice -n 15"
# dependencies are installed once per lockfile and set of patches, and reused
setup="cd '$dest' && { [ -d node_modules ] && cat package-lock.json patches/* | cmp -s - node_modules/.lock-used || { flock /tmp/mindcraft-npm-ci.lock $low npm ci --no-audit --no-fund >/tmp/npm-ci-$name.log 2>&1 && cat package-lock.json patches/* > node_modules/.lock-used; }; }"
# one of two places: the first that is free, or the first when both are taken
slot='exec 8>/tmp/mindcraft-tests-1.lock; flock -n 8 || { exec 8>/tmp/mindcraft-tests-2.lock; flock -n 8 || { exec 8>/tmp/mindcraft-tests-1.lock; flock 8; }; }'

quote() { printf '%q ' "$@"; }
# in-world runs share bot names and a port, so they take one lock and queue up behind each other. That is their
# limit: they take no place, or a run waiting for the world would keep one from the unit tests
in_world="flock /tmp/mindcraft-in-world.lock"
case "$mode" in
    unit)   cmd="npm test" ;;
    lint)   cmd="npx eslint $(quote "$@")" ;;
    agent)  slot=true; cmd="$in_world node tests/agent/run.js --host 127.0.0.1 --port 55916 $(quote "$@")" ;;
    # behind the bridge the bot must be told its version: auto-detect sees the server's 26.4, which it has no data for.
    bridge) slot=true; cmd="$in_world node tests/agent/run.js --host 127.0.0.1 --port 55936 --version 26.1 $(quote "$@")" ;;
    run)    cmd="$(quote "$@")" ;;
    *)      echo "unknown mode: $mode" >&2; exit 2 ;;
esac
"${SSH[@]}" "$HOST" "$setup && { $slot; } && $low $cmd"
