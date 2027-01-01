#!/usr/bin/env bash
# Goes back to the release deployed before the current one, or lists the releases. Run on the workstation.
# It connects as deploy.sh does (MINDCRAFT_HOST, MINDCRAFT_KEY).
#
#   deploy/rollback.sh [--list]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "$#:${1:-}" in
    0:) exec "$here/deploy.sh" --rollback ;;
    1:--list) exec "$here/deploy.sh" --list ;;
    *) echo 'usage: rollback.sh [--list]' >&2; exit 2 ;;
esac
