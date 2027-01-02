#!/usr/bin/env bash
# Draws the README's pictures again and puts them in docs/images/. The arguments are scene names for run.js; without
# any, all scenes are drawn. Needs what tools/remote-test.sh needs, and ImageMagick here.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

tools/remote-test.sh run flock /tmp/mindcraft-in-world.lock xvfb-run -a node tools/shots/run.js "$@"

config="${XDG_CONFIG_HOME:-$HOME/.config}/mindcraft-ai/host.env"
# shellcheck source=/dev/null
[ -f "$config" ] && . "$config"
key="${MINDCRAFT_KEY:-$HOME/.ssh/id_ed25519}"
copy="/opt/mindcraft-dev/checkouts/$(basename "$root" | tr -c 'A-Za-z0-9_.\n-' '_')"

raw="$(mktemp -d)"
trap 'rm -rf "$raw"' EXIT
scp -q -i "$key" -o IdentitiesOnly=yes "${MINDCRAFT_HOST:?}:$copy/bots/shots/*.png" "$raw/"

# 256 colours: grass makes a full colour PNG more than twice as large as it need be
mkdir -p docs/images
for picture in "$raw"/*.png; do
    magick "$picture" -strip -colors 256 "PNG8:docs/images/$(basename "$picture")"
done
ls -l docs/images
