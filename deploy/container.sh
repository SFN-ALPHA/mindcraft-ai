#!/usr/bin/env bash
# The half of deploy.sh and rollback.sh that runs in the container, as the deploy user. deploy.sh pipes this
# file to `bash -s` over SSH, so none of it has to be installed there.
#   release SHA   build releases/<short sha> from the bare repo, make it current, restart, prune once in the game
#   rollback      make the release deployed before the current one current again, restart
#   list          the releases, newest deploy first
set -euo pipefail

# the variables are for trying this outside the container; SSH does not pass them on
app="${JARVIS_APP_DIR:-/opt/mindcraft}"
state="${JARVIS_STATE_DIR:-/var/lib/mindcraft}"
watch="${JARVIS_WATCH_SECONDS:-60}"
keep=3

die() { echo "deploy: $*" >&2; exit 1; }

# releases, newest deploy first: each has a .deployed file, touched whenever it is deployed
by_age() {
    find "$app/releases" -mindepth 2 -maxdepth 2 -name .deployed -not -path '*/.build-*' -printf '%T@ %h\n' |
        sort -rn | awk -F/ '{print $NF}'
}

live() {
    local target
    target="$(readlink "$app/current" || true)"
    echo "${target##*/}"
}

build() {
    local sha="$1" dest="$2" tmp="$app/releases/.build-${1:0:12}"
    rm -rf -- "$app/releases/.build-"* # what a deploy that was cut short left
    mkdir "$tmp"
    git --git-dir="$app/repo.git" archive "$sha" | tar -x -C "$tmp"
    (cd "$tmp" && npm ci --no-audit --no-fund)
    # The app writes under the project folder. Those paths lead to the state folder; the tracked files in
    # bots/ stay here, read-only to the bot, and are linked from the state folder.
    mv "$tmp/bots" "$tmp/bots.tracked"
    rm -rf -- "$tmp/sessions" "$tmp/keys.json"
    ln -s "$state/bots" "$tmp/bots"
    ln -s "$state/sessions" "$tmp/sessions"
    ln -s /etc/mindcraft/keys.json "$tmp/keys.json"
    touch "$tmp/.deployed"
    mv -T "$tmp" "$dest"
}

# switches current to a release and restarts the bot
activate() {
    local short="$1" file
    for file in "$app/releases/$short/bots.tracked/"*; do
        sudo ln -sfnT "$app/current/bots.tracked/${file##*/}" "$state/bots/${file##*/}"
    done
    ln -sfn "releases/$short" "$app/current.new"
    mv -T "$app/current.new" "$app/current"
    echo "current is now $short"
}

# Restarts the bot and watches it. systemd calls it running even when its agent process has given up, so the log
# of this start is what counts. Ends with 1 when it failed, and 3 when it runs but never joined the game and is not
# waiting for an owner either.
restart() {
    local since id log='' ran waited
    since="$(date '+%Y-%m-%d %H:%M:%S')"
    sudo systemctl restart jarvis.service || failed "$since"
    id="$(systemctl show --property=InvocationID --value jarvis.service)"
    echo "watching the bot for ${watch}s"
    for ((waited = 0; waited < watch; waited += 2)); do
        sleep 2
        systemctl is-active --quiet jarvis.service || failed "$since"
        [ "$(systemctl show --property=InvocationID --value jarvis.service)" = "$id" ] || failed "$since"
        log="$(sudo journalctl _SYSTEMD_INVOCATION_ID="$id" --output=cat)"
        # a bot that presence sent out because its owner left exits cleanly, which is no failure
        ran="$log"
        [[ "$log" != *'Presence: no owner for '* ]] || ran="${log//Agent process exited with code 0 and signal null/}"
        [[ "$ran" != *'Agent process exited'* ]] || failed "$since"
    done
    if grep -Eq '^[A-Za-z0-9_]+ spawned\.$' <<<"$log"; then
        echo 'the bot is in the game'
        return
    fi
    # the server answered and no owner is on it, so the bot is right to be out
    if [[ "$log" == *'Presence: waiting for an owner to join.'* && "$log" != *'Presence: an owner joined'* ]]; then
        echo 'the bot is running and waiting for an owner to join'
        return
    fi
    echo "deploy: the bot is running but NOT in the game: no agent spawned within ${watch}s. See journalctl -u jarvis" >&2
    exit 3
}

# what players and the model say is in the log: none of it may reach the operator's terminal as a control code
printable() {
    LC_ALL=C sed -e 's/\x1b\[[0-9;?]*[ -\/]*[@-~]//g' -e 's/\xc2[\x80-\x9f]//g' | LC_ALL=C tr -d '\000-\010\013-\037\177'
}

failed() {
    echo '--- the end of the log ---' >&2
    sudo journalctl --unit=jarvis.service --unit=viaproxy.service --since="$1" --output=cat | tail -n 30 | printable >&2
    die 'the bot did not stay up (before the Microsoft sign-in it cannot). To go back: deploy/rollback.sh'
}

# keeps the live release, the one that was live before it, and the newest $keep not rolled back from
prune() {
    local previous="$1" current short mark count=0
    current="$(live)"
    for short in $(by_age); do
        mark="$app/releases/$short/.rolled-back"
        [ -e "$mark" ] || count=$((count + 1))
        if [ "$short" = "$current" ] || [ "$short" = "$previous" ]; then continue; fi
        if [ -e "$mark" ] || [ "$count" -gt "$keep" ]; then
            rm -rf -- "${app:?}/releases/$short" # removes the links into the state folder, not what they lead to
            echo "pruned $short"
        fi
    done
}

release() {
    local sha="${1:?release needs a commit}"
    local short="${sha:0:12}"
    local dest="$app/releases/$short" previous
    previous="$(live)"
    systemctl cat jarvis.service >/dev/null 2>&1 || die 'jarvis.service is not installed: run install.sh first'
    if [ -d "$dest" ]; then
        echo "$short is already built"
    else
        build "$sha" "$dest"
    fi
    rm -f -- "$dest/.rolled-back"
    touch "$dest/.deployed"
    activate "$short"
    restart # ends the script unless the bot is in the game, or rightly waiting
    prune "$previous"
}

rollback() {
    local current short target='' older=''
    current="$(live)"
    [ -n "$current" ] || die 'nothing is deployed'
    for short in $(by_age); do
        if [ "$short" = "$current" ]; then
            older=yes
        elif [ -n "$older" ] && [ ! -e "$app/releases/$short/.rolled-back" ]; then
            target="$short"
            break
        fi
    done
    [ -n "$target" ] || die 'there is no earlier release to go back to'
    touch "$app/releases/$current/.rolled-back" # a later rollback does not land on it
    activate "$target"
    restart
}

list() {
    local current short mark subject
    current="$(live)"
    for short in $(by_age); do
        mark=''
        [ "$short" != "$current" ] || mark=' (current)'
        [ ! -e "$app/releases/$short/.rolled-back" ] || mark="$mark (rolled back)"
        subject="$(git --git-dir="$app/repo.git" log -1 --format='%cs %s' "$short" 2>/dev/null || true)"
        echo "$short$mark  $subject"
    done
}

main() {
    umask 022 # the bot, another user, has to read what is built
    exec 9>"$app/.lock"
    flock --nonblock 9 || die 'another deploy or rollback is running'
    case "${1:-}" in
        release) release "${2:-}" ;;
        rollback) rollback ;;
        list) list ;;
        *) die 'usage: release SHA | rollback | list' ;;
    esac
}

# bash reads this script from its input, so nothing that runs may read that input, and the whole of it is read
# before anything starts
main "$@" </dev/null; exit
