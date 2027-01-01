#!/usr/bin/env bash
# Runs every check on this checkout, through tools/remote-test.sh, and stops at the first step that fails.
#
#   tools/check.sh               the list of changed upstream files, unit tests, lint of the fork's files, shellcheck
#   tools/check.sh --in-world    the same, then the in-world tests: direct, then through ViaProxy
#
# The shellcheck step runs here if the tool is installed, and otherwise in the container.
# The in-world tests use one bot name and one platform: run only one in-world test at a time.
set -euo pipefail

in_world=false
case "$#:${1:-}" in
    0:) ;;
    1:--in-world) in_world=true ;;
    *) echo "usage: tools/check.sh [--in-world]" >&2; exit 2 ;;
esac

cd "$(dirname "${BASH_SOURCE[0]}")/.."

step() {
    local name="$1"; shift
    echo "check: $name"
    "$@" || { echo "check failed: $name" >&2; exit 1; }
}

list="$(git ls-files '*.sh')"
mapfile -t scripts <<<"$list"
if command -v shellcheck >/dev/null; then
    shellcheck=(shellcheck)
else
    shellcheck=(tools/remote-test.sh run shellcheck)
fi

# the container's copy has no git history, so this test skips there: it runs here, where it needs no packages
if command -v node >/dev/null; then
    step "changed upstream files are listed" node --test --test-reporter=dot tests/unit/fork_deviations.test.js
fi
step "unit tests" tools/remote-test.sh
step "lint of the fork's files" tools/remote-test.sh lint-fork
step "shellcheck" "${shellcheck[@]}" "${scripts[@]}"
if "$in_world"; then
    step "in-world tests, direct" tools/remote-test.sh agent
    step "in-world tests, through ViaProxy" tools/remote-test.sh bridge
fi
echo "all checks passed"
