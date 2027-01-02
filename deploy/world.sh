#!/usr/bin/env bash
# Moves the bot between game servers ("worlds") in one step. Run on the workstation.
#
#   deploy/world.sh list                      the worlds on file, the current one marked
#   deploy/world.sh add NAME ADDRESS:PORT     records a world and lets ViaProxy reach it
#   deploy/world.sh address NAME ADDRESS:PORT changes the address of a world on file
#   deploy/world.sh remove NAME               takes a world off the file
#   deploy/world.sh switch NAME [--dry-run]   moves the bot there; undone if the services do not come back
#
# It connects as deploy.sh does (MINDCRAFT_HOST, MINDCRAFT_KEY) and runs world-container.sh there with sudo.
set -euo pipefail
export LC_ALL=C

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { echo "world: $*" >&2; exit 1; }
usage() { die 'usage: world.sh list | add NAME ADDRESS:PORT | address NAME ADDRESS:PORT | remove NAME | switch NAME [--dry-run]'; }

# The arguments become part of a command line for the shell over there, so each is checked here first. The
# container side checks them again, and more closely.
name() {
    [[ "$1" =~ ^[a-z0-9][a-z0-9_-]{0,47}$ ]] ||
        die 'a world name is up to 48 of a-z, 0-9, _ and -, starting with a letter or digit'
}

case "$#:${1:-}" in
    1:list) ;;
    3:add | 3:address)
        name "$2"
        [[ "$3" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}:[0-9]{1,5}$ ]] ||
            die 'give an IPv4 address and a port, as in 192.0.2.10:25565: a name in a firewall rule is not safe'
        ;;
    2:remove | 2:switch) name "$2" ;;
    3:switch)
        name "$2"
        [ "$3" = --dry-run ] || usage
        ;;
    *) usage ;;
esac

# Where the container is. Kept out of the repository: set MINDCRAFT_HOST (user@address) and, if needed, MINDCRAFT_KEY,
# in the environment or in ~/.config/mindcraft-ai/host.env, which is read if it exists.
config="${XDG_CONFIG_HOME:-$HOME/.config}/mindcraft-ai/host.env"
# shellcheck source=/dev/null
[ -f "$config" ] && . "$config"
HOST="${MINDCRAFT_HOST:?set MINDCRAFT_HOST to user@address of the container, in the environment or in $config}"
KEY="${MINDCRAFT_KEY:-$HOME/.ssh/id_ed25519}"
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o ServerAliveInterval=30)

"${SSH[@]}" "$HOST" "sudo -n bash -s -- $(printf '%q ' "$@")" <"$here/world-container.sh"
