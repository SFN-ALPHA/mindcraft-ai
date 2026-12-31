#!/usr/bin/env bash
# Prints the .js and .mjs files the fork added to upstream, one per line: the files that must pass lint.
# Upstream's own code does not pass, so it is left out. Committed, staged and untracked files all count.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
base="$(node -p "require('./fork/deviations.json').upstream_base")"
paths=('*.js' '*.mjs' ':(exclude)scratch')

{
    # --no-renames: a moved file is a new one here, whatever the user's git config says
    git -c core.quotePath=false diff --name-only --no-renames --diff-filter=A "$base" -- "${paths[@]}"
    git -c core.quotePath=false ls-files --others --exclude-standard -- "${paths[@]}"
} | sort -u
