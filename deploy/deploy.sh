#!/usr/bin/env bash
# Deploys a git ref to the bot's container. Run on the workstation.
#
#   deploy/deploy.sh [--force] <git-ref>    --force deploys although the working tree is not clean
#   deploy/deploy.sh --rollback | --list    what rollback.sh runs
set -euo pipefail

# Where the container is. Kept out of the repository: set MINDCRAFT_HOST (user@address) and, if needed, MINDCRAFT_KEY,
# in the environment or in ~/.config/mindcraft-ai/host.env, which is read if it exists.
config="${XDG_CONFIG_HOME:-$HOME/.config}/mindcraft-ai/host.env"
# shellcheck source=/dev/null
[ -f "$config" ] && . "$config"
HOST="${MINDCRAFT_HOST:?set MINDCRAFT_HOST to user@address of the container, in the environment or in $config}"
KEY="${MINDCRAFT_KEY:-$HOME/.ssh/id_ed25519}"
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o ServerAliveInterval=30)

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { echo "deploy: $*" >&2; exit 1; }
usage() { die 'usage: deploy.sh [--force] <git-ref>'; }

# runs container.sh there with these arguments
container() { "${SSH[@]}" "$HOST" "bash -s -- $(printf '%q ' "$@")" <"$here/container.sh"; }

force='' ref=''
while [ $# -gt 0 ]; do
    case "$1" in
        --force) force=yes ;;
        --rollback) container rollback; exit ;;
        --list) container list; exit ;;
        -*) usage ;;
        *) [ -z "$ref" ] || usage; ref="$1" ;;
    esac
    shift
done
[ -n "$ref" ] || usage

if [ -z "$force" ]; then
    changes="$(git -C "$here" status --porcelain)"
    [ -z "$changes" ] || die 'the working tree is not clean: commit first, or use --force (which deploys the ref, not the tree)'
fi
sha="$(git -C "$here" rev-parse --verify --quiet "$ref^{commit}")" || die "there is no commit $ref"

# a committed sign-in or key file must never reach a release
files="$(git -C "$here" ls-tree -r --full-tree --name-only "$sha")"
! grep -Eq '(^|/)(saves|keys)\.json$' <<<"$files" || die "$ref has a keys.json or saves.json in it"

GIT_SSH_COMMAND="$(printf '%q ' "${SSH[@]}")" \
    git -C "$here" push --quiet "$HOST:/opt/mindcraft/repo.git" "$sha:refs/deploys/$sha"
container release "$sha"
