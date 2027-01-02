#!/usr/bin/env bash
# The half of world.sh that runs in the container, as root: world.sh pipes this file to `sudo bash -s` over SSH,
# so none of it has to be installed there. One step for what moves the bot to another server:
#   list                      the worlds on file, the current one marked
#   add NAME ADDRESS:PORT     records a world and lets ViaProxy reach it
#   address NAME ADDRESS:PORT changes the address of a world on file, the same way
#   remove NAME               takes a world off the file
#   switch NAME [--dry-run]   points ViaProxy and the bot's records at a world, restarts, and undoes it on failure
# It reads and writes no file of ViaProxy's own folder, which holds the account token.
set -euo pipefail
export LC_ALL=C # so that [a-z] in a check means those letters and no others
umask 077

# for the tests only: sudo does not pass them on
root="${WORLD_ROOT:-}"
limit="${WORLD_WAIT_SECONDS:-90}"
hold="${WORLD_HOLD_SECONDS:-10}"

worlds="$root/etc/mindcraft/worlds.conf"
settings="$root/etc/mindcraft/jarvis.env"
viaproxy="$root/etc/viaproxy/viaproxy.yml"
egress="$root/etc/nftables.d/jarvis-egress.nft"
port=25568
# the guard is called by name: it is not on anyone's PATH
PATH="$PATH:$root/usr/local/lib/mindcraft"

work='' undo='' why='a step failed' missing='' rule_loaded='' bot_ran='' mixed=''
declare -a names=()
declare -A address_of=()

# a lost connection must not end a switch half way, so writing to it may fail
say() { printf '%s\n' "$*" 2>/dev/null || true; }
warn() { printf 'world: %s\n' "$*" >&2 || true; }
die() { warn "$*"; exit 1; }

need() { command -v "$1" >/dev/null || die "$1 is not there: ${2:-install it in the container}"; }

# the same names as WORLD_NAME in src/fork/memory/service.js
is_name() { [[ "$1" =~ ^[a-z0-9][a-z0-9_-]{0,47}$ ]]; }

# what is wrong with ADDRESS:PORT, or nothing
target_fault() {
    local target="$1" address number part
    local -a parts
    [[ "$target" == *:* ]] || { echo 'it must be ADDRESS:PORT'; return; }
    address="${target%:*}" number="${target##*:}"
    # a name in a firewall rule is looked up once, and can take the whole ruleset down at boot
    [[ "$address" =~ ^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$ ]] ||
        { echo 'the address must be an IPv4 address, not a name'; return; }
    parts=("${BASH_REMATCH[@]:1}")
    for part in "${parts[@]}"; do
        # a leading zero is read as octal by some programs and not by others
        { [[ "$part" =~ ^(0|[1-9][0-9]{0,2})$ ]] && ((part <= 255)); } || { echo 'that is not an IPv4 address'; return; }
    done
    ((parts[0] > 0 && parts[0] < 224)) || { echo 'that is not the address of a server'; return; }
    { [[ "$number" =~ ^[1-9][0-9]{0,4}$ ]] && ((number <= 65535)); } || echo 'the port must be 1 to 65535'
}

plain_file() {
    [ -e "$1" ] || die "there is no $1"
    { [ -f "$1" ] && [ ! -L "$1" ]; } || die "$1 is not a plain file: look at it"
    [ -r "$1" ] || die "cannot read $1"
}

load_worlds() {
    local line name target fault number=0
    [ -e "$worlds" ] || [ -L "$worlds" ] || return 0
    plain_file "$worlds"
    while IFS= read -r line || [ -n "$line" ]; do
        number=$((number + 1))
        line="${line%$'\r'}"
        if [[ "$line" =~ ^[[:space:]]*(#.*)?$ ]]; then continue; fi
        [[ "$line" =~ ^[[:space:]]*([^[:space:]]+)[[:space:]]+([^[:space:]]+)([[:space:]]+#.*)?[[:space:]]*$ ]] ||
            die "line $number of $worlds is not NAME ADDRESS:PORT"
        name="${BASH_REMATCH[1]}" target="${BASH_REMATCH[2]}"
        is_name "$name" || die "line $number of $worlds: that is not a world name"
        fault="$(target_fault "$target")"
        [ -z "$fault" ] || die "line $number of $worlds: $fault"
        [ -z "${address_of[$name]:-}" ] || die "$worlds has $name twice"
        names+=("$name")
        address_of[$name]="$target"
    done <"$worlds"
}

# Prints "LINE ADDRESS" for the one address: line directly under backend:. Read as carefully as the guard reads
# bind-address: a line of another section must never be taken for it.
backend_address() {
    awk '
        function fail(why) { if (!failed) print "world: " why > "/dev/stderr"; failed = 1 }
        { sub(/\r$/, "") }
        /^[ \t]*(#.*)?$/ { next }
        {
            sub(/[ \t]+#.*$/, "")
            sub(/[ \t]+$/, "")
            match($0, /^[ \t]*/)
            indent = RLENGTH
            body = substr($0, indent + 1)
            if (substr($0, 1, indent) ~ /\t/) fail("line " NR " is indented with a tab")
            if (indent == 0) {
                if (body !~ /^[A-Za-z0-9_-]+:( |$)/) fail("line " NR " is not a section")
                section = body
                sub(/:.*/, "", section)
                child = 0
                after = 0
                if (body == "backend:") sections++
                else if (section == "backend") fail("backend: must be a block")
                next
            }
            if (!child) child = indent
            if (after && indent > child) fail("the address under backend: goes on over more than one line")
            after = 0
            if (section == "backend" && indent == child && body ~ /^[\042\047]?address[\042\047]?[ \t]*:/) {
                lines++
                at = NR
                after = 1
                value = body
                if (!sub(/^address:[ \t]+/, "", value)) fail("line " NR " does not read address: HOST:PORT")
            }
        }
        END {
            if (sections != 1) fail("there must be one backend: section")
            if (lines != 1) fail("there must be one address: directly under backend:")
            first = substr(value, 1, 1)
            if ((first == "\042" || first == "\047") && length(value) > 1 && substr(value, length(value)) == first)
                value = substr(value, 2, length(value) - 2)
            if (value !~ /^[A-Za-z0-9_]/ || value ~ /[ \t\042\047#]/) fail("the address under backend: is not a plain value")
            if (failed) exit 1
            print at " " value
        }
    ' "$1"
}

# Prints "LINE NAME" for the one "world" in SETTINGS_JSON. Never prints another part of the file.
settings_world() {
    awk '
        function fail(why) { if (!failed) print "world: " why > "/dev/stderr"; failed = 1 }
        { line = $0; sub(/\r$/, "", line) }
        !inside {
            if (line !~ /^[ \t]*SETTINGS_JSON=/) next
            assigned++
            if (!sub(/^[ \t]*SETTINGS_JSON=\047/, "", line)) { fail("SETTINGS_JSON is not in single quotes"); next }
            inside = 1
        }
        inside {
            end = index(line, "\047")
            if (end) {
                if (substr(line, end + 1) !~ /^[ \t]*$/) fail("something follows the closing quote of SETTINGS_JSON")
                line = substr(line, 1, end - 1)
                inside = 0
            }
            while (match(line, /"world"[ \t]*:/)) {
                found++
                at = NR
                line = substr(line, RSTART + RLENGTH)
                if (match(line, /^[ \t]*"[^"\\]*"/)) {
                    value = substr(line, RSTART, RLENGTH)
                    sub(/^[ \t]*"/, "", value)
                    sub(/"$/, "", value)
                } else fail("the value of \"world\" is not a string on the same line")
            }
        }
        END {
            if (assigned != 1) fail("there must be one SETTINGS_JSON")
            if (inside) fail("SETTINGS_JSON has no closing quote")
            if (found != 1) fail("there must be one \"world\" in SETTINGS_JSON")
            if (failed) exit 1
            print at " " value
        }
    ' "$1"
}

# what ViaProxy is pointed at and what the bot's records are named
read_current() {
    local found
    plain_file "$viaproxy"
    plain_file "$settings"
    found="$(backend_address "$viaproxy")" || die "cannot tell which server $viaproxy points at: look at backend:"
    via_line="${found%% *}" via_address="${found#* }"
    found="$(settings_world "$settings")" || die "cannot tell which world $settings names: look at SETTINGS_JSON"
    env_line="${found%% *}" env_world="${found#* }"
}

# a rule's line with spacing, counters and comments taken out, so that the file and `nft list` read the same
# shellcheck disable=SC2016 # awk's program, not the shell's
nft_code='
    function code_of(line) {
        sub(/\r$/, "", line)
        gsub(/"[^"]*"/, "\"\"", line)
        sub(/#.*/, "", line)
        gsub(/[ \t]+/, " ", line)
        sub(/^ /, "", line)
        sub(/ $/, "", line)
        gsub(/counter( packets [0-9]+ bytes [0-9]+)? /, "", line)
        sub(/ comment ""$/, "", line)
        return line
    }
    # a rule with no match that ends the chain: what comes after it is never reached
    function ends_all(code) { return code ~ /^(log( prefix "")?( level [a-z]+)? )?(drop|reject)( with .*)?$/ }
    function accepts_all(code) { return code ~ /^(log( prefix "")?( level [a-z]+)? )?(accept|return)$/ }
    # a rule that may stop some packets: a rule that comes after it cannot be counted on
    function blocks(code) { return code ~ /(^|[^A-Za-z0-9_-])(drop|reject)([^A-Za-z0-9_-]|$)/ }
'

# does the loaded chain, not the file, let ViaProxy reach ADDRESS PORT?
loaded_allows() {
    local chain
    # an error here is a table that is not loaded: the caller says what that means
    chain="$(nft list chain inet jarvis_egress from_viaproxy 2>/dev/null)" || return 1
    awk -v want="ip daddr $1 tcp dport $2 accept" "$nft_code"'
        { code = code_of($0) }
        blocks(code) { closed = 1 }
        !closed && code == want { found = 1 }
        END { exit !found }
    ' <<<"$chain"
}

# Reads the rules file: "have" if from_viaproxy accepts ADDRESS PORT, else "LINE:INDENT", the line to put the rule
# in front of and the indent it takes.
rule_place() {
    awk -v want="ip daddr $2 tcp dport $3 accept" "$nft_code"'
        function fail(why) { if (!failed) print "world: " why > "/dev/stderr"; failed = 1 }
        {
            code = code_of($0)
            match($0, /^[ \t]*/)
            indent = substr($0, 1, RLENGTH)
        }
        # without this the file would add its rules to the loaded table instead of replacing it
        depth == 0 && code == "delete table inet jarvis_egress" && !tables { replaces = 1 }
        depth == 0 && code == "table inet jarvis_egress {" { tables++; table = 1 }
        code ~ /^chain from_viaproxy( |\{|$)/ {
            chains++
            if (table && depth == 1 && code == "chain from_viaproxy {") chain = 1
            else fail("line " NR ": chain from_viaproxy is not a block of its own in table inet jarvis_egress")
        }
        # a rule may go over several lines: the new one goes in front of the first line of the rule that blocks
        chain && depth == 2 { rule_at = NR; rule_indent = indent }
        chain && depth >= 2 && !stop && blocks(code) { stop = rule_at; stop_indent = rule_indent }
        chain && depth == 2 && !stop && code == want { have = 1 }
        {
            depth += gsub(/\{/, "{", code) - gsub(/\}/, "}", code)
            if (chain && depth < 2) {
                if (code != "}") fail("line " NR ": the chain must close on a line of its own")
                close_at = NR
                close_indent = indent
                chain = 0
            }
            if (depth < 1) table = 0
        }
        END {
            if (tables != 1) fail("there must be one table inet jarvis_egress { block")
            if (!replaces) fail("the file does not delete table inet jarvis_egress before it defines it")
            if (chains != 1 || !close_at || depth != 0) fail("there must be one chain from_viaproxy")
            if (failed) exit 1
            if (have) print "have"
            else if (stop) print stop ":" stop_indent
            else print close_at ":" close_indent "    "
        }
    ' "$1"
}

# What the file would no longer do if it were loaded, or nothing: each of the two users is sent to its chain, and each
# chain ends by dropping the rest.
file_gaps() {
    awk "$nft_code"'
        function gap(what) { gaps = gaps (gaps == "" ? "" : "; ") what }
        {
            code = code_of($0)
            # the jumps name their user in quotes, which code_of empties
            said = $0
            sub(/\r$/, "", said)
            sub(/#.*/, "", said)
            gsub(/[ \t]+/, " ", said)
            sub(/^ /, "", said)
            sub(/ $/, "", said)
            sub(/counter /, "", said)
        }
        depth == 0 && code == "table inet jarvis_egress {" { table = 1 }
        table && depth == 1 && code ~ /^chain [a-z_]+ \{$/ { split(code, word, " "); chain = word[2] }
        chain != "" && depth == 2 && code != "" && code != "}" {
            if (chain == "output") {
                if (code ~ /^type filter hook output /) hooked = 1
                if (!open[chain] && said == "meta skuid \"mindcraft\" jump from_bot") bot = 1
                if (!open[chain] && said == "meta skuid \"viaproxy\" jump from_viaproxy") bridge = 1
            }
            if (accepts_all(code)) open[chain] = 1
            closes[chain] = !open[chain] && ends_all(code)
        }
        {
            depth += gsub(/\{/, "{", code) - gsub(/\}/, "}", code)
            if (depth < 2) chain = ""
            if (depth < 1) table = 0
        }
        END {
            if (!hooked) gap("the hook of chain output")
            if (!bot) gap("meta skuid \"mindcraft\" jump from_bot in chain output")
            if (!bridge) gap("meta skuid \"viaproxy\" jump from_viaproxy in chain output")
            if (!closes["from_bot"]) gap("an unconditional drop at the end of chain from_bot")
            if (!closes["from_viaproxy"]) gap("an unconditional drop at the end of chain from_viaproxy")
            print gaps
        }
    ' "$1"
}

# replace SOURCE TARGET: TARGET takes SOURCE's content in one step, with its owner and mode as they were
replace() {
    local source="$1" target="$2" new
    new="$(mktemp "${target%/*}/.${target##*/}.XXXXXX")" || return 1
    if { [ ! -e "$target" ] || cp -p -- "$target" "$new"; } && cat -- "$source" >"$new" && mv -f -- "$new" "$target"; then
        return 0
    fi
    rm -f -- "$new"
    return 1
}

# Puts FILE back from COPY unless the two are still the same: a write that failed left nothing to put back, and
# writing it again would fail the same way.
# shellcheck disable=SC2317 # reached from the EXIT trap
restore() { cmp -s -- "$1" "$2" || replace "$1" "$2"; }

# keeps FILE beside itself under a dated name, which it prints. The name does not end in .nft, or nftables would
# load the copy too.
copy_aside() {
    local file="$1" stamp copy count=1
    stamp="$(date '+%Y%m%d-%H%M%S')" || return 1
    copy="$file.$stamp"
    while [ -e "$copy" ] || [ -L "$copy" ]; do
        count=$((count + 1))
        copy="$file.$stamp-$count"
    done
    cp -p -- "$file" "$copy" || return 1
    echo "$copy"
}

state() { systemctl is-active "$1" 2>/dev/null || true; }
invocation() { systemctl show --property=InvocationID --value jarvis.service 2>/dev/null || true; }

# restart_services BOT and settled BOT: with BOT empty the bot is left stopped, and only ViaProxy is seen to
restart_services() {
    # a few switches in a row would otherwise run into the unit's limit on starts
    systemctl reset-failed viaproxy.service jarvis.service >/dev/null 2>&1 || true
    systemctl restart viaproxy.service || return 1
    [ -z "$1" ] || systemctl start jarvis.service || return 1
}

# waits until ViaProxy listens and both units are active, and the bot has not been restarted for $hold seconds
settled() {
    local bot="$1" waited=0 held=0 id='' now
    while true; do
        if [ -z "$(ss -Hltn "sport = :$port" 2>/dev/null)" ]; then
            missing="ViaProxy does not listen on port $port"
        elif ! systemctl is-active --quiet viaproxy.service; then
            missing='viaproxy.service is not active'
        elif [ -n "$bot" ] && ! systemctl is-active --quiet jarvis.service; then
            missing='jarvis.service is not active'
        else
            missing=''
        fi
        if [ -z "$missing" ]; then
            [ -n "$bot" ] || return 0
            now="$(invocation)"
            if [ "$now" = "$id" ]; then held=$((held + 1)); else held=0 id="$now"; fi
            [ "$held" -lt "$hold" ] || return 0
        else
            held=0 id=''
        fi
        [ "$waited" -lt "$limit" ] || break
        sleep 1
        waited=$((waited + 1))
    done
    [ -n "$missing" ] || missing='jarvis.service keeps restarting'
    return 1
}

# what players and the model say is in the log: none of it may reach the operator's terminal as a control code
printable() {
    sed -e 's/\x1b\[[0-9;?]*[ -\/]*[@-~]//g' -e 's/\xc2[\x80-\x9f]//g' | tr -d '\000-\010\013-\037\177'
}

# the bot's last word on whether it is in the game or waiting for its owner
presence() {
    local id line
    id="$(invocation)"
    [[ "$id" =~ ^[0-9a-f]{32}$ ]] || return 0
    line="$(journalctl _SYSTEMD_INVOCATION_ID="$id" --output=cat 2>/dev/null | printable | grep '^Presence:' | tail -n 1 || true)"
    [ -z "$line" ] || say "$line"
}

# shellcheck disable=SC2317 # reached from the EXIT trap
undo_switch() {
    local lost='' bot=yes stay=''
    warn "the switch to $switching failed: $why. Putting the old files back."
    # stopped first here too, so that it cannot restart with the old world's name while ViaProxy is on the new server
    systemctl stop jarvis.service
    restore "$via_copy" "$viaproxy" || lost="$lost $via_copy to $viaproxy;"
    restore "$env_copy" "$settings" || lost="$lost $env_copy to $settings;"
    if [ -n "$lost" ]; then
        # left stopped: the bot must not play in one world under the name of another
        warn "NOT UNDONE. Copy by hand:$lost then restart viaproxy.service and start jarvis.service."
        warn 'jarvis.service is stopped but still enabled, so a reboot or a deploy would start it on the mixed pair until the files are put right.'
        return
    fi
    if [ -n "$mixed" ]; then
        bot='' stay="the two files already disagreed before the switch: viaproxy.yml points at $via_address, jarvis.env names $(describe_world)"
    elif [ -z "$bot_ran" ]; then
        bot='' stay='it was not running before the switch'
    fi
    missing=''
    if restart_services "$bot" && settled "$bot"; then
        warn "the switch was undone: $why. Both files are as they were and ${stay:+viaproxy.service is}${bot:+the services are} up again."
    else
        warn "the switch was undone: $why. Both files are as they were, but the services did not come back: ${missing:-a restart failed}."
        warn 'See: journalctl -u viaproxy -u jarvis'
    fi
    if [ -n "$stay" ]; then
        warn "jarvis.service is left stopped: $stay."
        [ -z "$mixed" ] ||
            warn 'It is still enabled, so a reboot or a deploy would start it on that pair: put the files right first (world.sh list shows them).'
    fi
    warn "viaproxy.service is $(state viaproxy.service), jarvis.service is $(state jarvis.service)"
}

# shellcheck disable=SC2317 # reached from the EXIT trap
undo_rule() {
    if ! restore "$egress_copy" "$egress"; then
        warn "NOT UNDONE: $egress has the new rule, which may be loaded. Copy $egress_copy to it by hand and load it with nft -f."
        return
    fi
    if [ -z "$rule_loaded" ]; then
        warn "$egress is as it was, and nothing was loaded"
    elif nft -f "$egress"; then
        warn "the old $egress is back and has been loaded, with whatever it held that was not loaded before"
    else
        warn "the old $egress is back, but could not be loaded: run nft -f on it by hand"
    fi
}

# shellcheck disable=SC2317 # the EXIT trap
finish() {
    local status=$?
    set +e
    trap '' INT TERM
    case "$undo" in
        switch) undo_switch ;;
        rule) undo_rule ;;
    esac
    [ -z "$work" ] || rm -rf -- "$work"
    exit "$status"
}

describe_address() {
    local name on=''
    [[ "$via_address" =~ ^[][A-Za-z0-9_.:-]+$ ]] || { echo 'something that is not an address'; return; }
    for name in "${names[@]}"; do
        [ "${address_of[$name]}" != "$via_address" ] || on="${on:+$on, }$name"
    done
    echo "$via_address (${on:+on file as }${on:-not on file})"
}

describe_world() {
    is_name "$env_world" || { echo 'something that is not a world name'; return; }
    if [ -n "${address_of[$env_world]:-}" ]; then
        echo "$env_world (on file at ${address_of[$env_world]})"
    else
        echo "$env_world (not on file)"
    fi
}

list_worlds() {
    local name mark current=''
    load_worlds
    read_current
    for name in "${names[@]}"; do
        mark=''
        if [ "$name" = "$env_world" ] && [ "${address_of[$name]}" = "$via_address" ]; then mark=' (current)' current=yes; fi
        say "$name ${address_of[$name]}$mark"
    done
    [ "${#names[@]}" -gt 0 ] || say "no worlds on file ($worlds)"
    [ -n "$current" ] ||
        say "no world is current: viaproxy.yml points at $(describe_address), jarvis.env names $(describe_world)"
}

# the other worlds on file at ADDRESS:PORT
others_at() {
    local name="$1" target="$2" other found=''
    for other in "${names[@]}"; do
        [ "$other" = "$name" ] || [ "${address_of[$other]}" != "$target" ] || found="${found:+$found, }$other"
    done
    echo "$found"
}

# meant sometimes, and otherwise a mistyped name that starts the bot with empty records
warn_shared() {
    local others
    others="$(others_at "$1" "$2")"
    [ -z "$others" ] ||
        warn "note: $2 is also the address of $others. Each name has its own memory, base book and storage record: as $1 the bot does not have theirs."
}

# the rule of an address that a world no longer has stays: taking reach away is the owner's call
left_rule() {
    local name="$1" target="$2" when="$3" shared
    shared="$(others_at "$name" "$target")"
    say "the firewall still lets ViaProxy reach $target. To end that$when, delete this line from $egress and load it with nft -f:"
    say "    ip daddr ${target%:*} tcp dport ${target##*:} accept"
    [ -z "$shared" ] || say "keep it: also the address of $shared"
}

# sees to it that the loaded rules let ViaProxy reach ADDRESS PORT, adding the line to the file if it has none
reach_address() {
    local address="$1" number="$2" target="$1:$2" place gaps line indent
    need nft
    plain_file "$egress"
    place="$(rule_place "$egress" "$address" "$number")" || die "nothing was changed: look at $egress"
    if [ "$place" = have ] && loaded_allows "$address" "$number"; then
        say "the firewall already lets ViaProxy reach $target"
        return
    fi
    # the whole file gets loaded, so it must still do all that it is there for
    gaps="$(file_gaps "$egress")" || die "nothing was changed: look at $egress"
    [ -z "$gaps" ] || die "nothing was changed or loaded: $egress lacks $gaps"

    if [ "$place" = have ]; then
        nft -c -f "$egress" || die "nft does not accept $egress: nothing was changed"
        nft -f "$egress" || die "nft could not load $egress: the loaded rules are as before"
        loaded_allows "$address" "$number" ||
            die "$egress is loaded, but 'nft list' does not show ViaProxy reaching $target: the worlds file was not changed"
        say "$egress had the rule and it was not loaded: loaded the whole file, not only that rule"
        return
    fi
    line="${place%%:*}" indent="${place#*:}"
    awk -v at="$line" -v rule="${indent}ip daddr $address tcp dport $number accept" \
        'NR == at { print rule } { print }' "$egress" >"$work/egress.nft" || die 'cannot write a work file'
    nft -c -f "$work/egress.nft" || die "nft does not accept the new rules: $egress and the loaded rules are as they were"
    egress_copy="$(copy_aside "$egress")" || die "cannot keep a copy of $egress: nothing was changed"
    undo=rule
    replace "$work/egress.nft" "$egress" || die "cannot write $egress"
    # set before the load: an interrupt just after it must still load the old file again
    rule_loaded=yes
    # nft loads a file whole or not at all: after a refusal the loaded rules are as before, and loading the old
    # file again would only bring in whatever it held that was not loaded
    nft -f "$egress" || { rule_loaded=''; die "nft could not load the new $egress"; }
    loaded_allows "$address" "$number" || die "'nft list' does not show ViaProxy reaching $target with the new rule"
    say "added to $egress: ip daddr $address tcp dport $number accept. The whole file was loaded."
    say "the file as it was: $egress_copy"
}

# the firewall first, then the worlds file, which was made ready before so that little can go wrong afterwards
record_world() {
    local target="$1"
    reach_address "${target%:*}" "${target##*:}"
    replace "$work/worlds.conf" "$worlds" || die "cannot write $worlds"
    undo=''
}

check_world() {
    local fault
    is_name "$1" || die 'a world name is up to 48 of a-z, 0-9, _ and -, starting with a letter or digit'
    fault="$(target_fault "$2")"
    [ -z "$fault" ] || die "$fault"
}

add_world() {
    local name="$1" target="$2"
    check_world "$name" "$target"
    load_worlds
    [ -z "${address_of[$name]:-}" ] ||
        die "$name is already on file (${address_of[$name]}): world.sh address $name ADDRESS:PORT changes its address"

    if [ -e "$worlds" ]; then
        cp -- "$worlds" "$work/worlds.conf"
        # a file edited by hand may end without a newline
        [ -z "$(tail -c 1 -- "$work/worlds.conf")" ] || echo >>"$work/worlds.conf"
    else
        echo '# The worlds deploy/world.sh can switch between, one a line: NAME ADDRESS:PORT' >"$work/worlds.conf"
    fi
    echo "$name $target" >>"$work/worlds.conf"

    record_world "$target"
    say "added $name $target"
    warn_shared "$name" "$target"
}

address_world() {
    local name="$1" target="$2" old when=''
    check_world "$name" "$target"
    load_worlds
    old="${address_of[$name]:-}"
    [ -n "$old" ] || die "$name is not on file: world.sh add records it"
    if [ "$old" = "$target" ]; then
        say "$name already has $target: nothing was changed"
        return
    fi
    read_current
    # only the address on that world's line changes, so that its comment stays
    awk -v name="$name" -v old="$old" -v new="$target" \
        '$1 "" == name "" { at = index($0, old); $0 = substr($0, 1, at - 1) new substr($0, at + length(old)) } { print }' \
        "$worlds" >"$work/worlds.conf" || die 'cannot write a work file'

    record_world "$target"
    say "$name is now at $target, not $old"
    warn_shared "$name" "$target"
    if [ "$env_world" = "$name" ] && [ "$via_address" != "$target" ]; then
        say "$name is the world in use, and ViaProxy still points at the old address: world.sh switch $name moves the bot there"
        when=' once the bot has moved'
    fi
    left_rule "$name" "$old" "$when"
}

remove_world() {
    local name="$1" target
    is_name "$name" || die 'that is not a world name'
    load_worlds
    target="${address_of[$name]:-}"
    [ -n "$target" ] || die "$name is not on file: see world.sh list"
    read_current
    [ "$env_world" != "$name" ] || die "$name is the world jarvis.env names: switch to another first"
    # another world may have the same address, and then the address alone does not say this one is in use
    if [ "$via_address" = "$target" ] && { ! is_name "$env_world" || [ "${address_of[$env_world]:-}" != "$target" ]; }; then
        die "viaproxy.yml points at the address of $name: switch to another first"
    fi
    # compared as text: awk would take the names 1 and 01 for the same number
    awk -v name="$name" '$1 "" != name ""' "$worlds" >"$work/worlds.conf" || die 'cannot write a work file'
    replace "$work/worlds.conf" "$worlds" || die "cannot write $worlds"
    say "removed $name"
    left_rule "$name" "$target" ''
}

switch_world() {
    local name="$1" dry="$2" target address number
    is_name "$name" || die 'that is not a world name'
    load_worlds
    target="${address_of[$name]:-}"
    [ -n "$target" ] || die "$name is not on file: see world.sh list"
    address="${target%:*}" number="${target##*:}"
    read_current
    if [ "$via_address" = "$target" ] && [ "$env_world" = "$name" ]; then
        say "$name is already the current world: nothing was changed"
        return
    fi

    need nft
    need systemctl
    need journalctl
    need ss
    need viaproxy-guard.sh 'run install.sh'
    loaded_allows "$address" "$number" || die "the loaded rules do not let ViaProxy reach $target: chain from_viaproxy has no \
'ip daddr $address tcp dport $number accept' before its drop. See: nft list chain inet jarvis_egress from_viaproxy"
    viaproxy-guard.sh config "$viaproxy" ||
        die "$viaproxy does not pass the guard as it is: fix that first, or there is nothing safe to go back to"

    sed "${via_line}s/^\([[:space:]]*address:[[:space:]]*[\"']\{0,1\}\)[^[:space:]\"'#]*/\1$target/" "$viaproxy" \
        >"$work/viaproxy.yml" || die 'cannot write a work file'
    [ "$(backend_address "$work/viaproxy.yml")" = "$via_line $target" ] ||
        die "the new ViaProxy config does not read as meant: nothing was changed"
    viaproxy-guard.sh config "$work/viaproxy.yml" ||
        die 'the new ViaProxy config does not pass the guard: nothing was changed'
    sed "${env_line}s/\(\"world\"[[:space:]]*:[[:space:]]*\"\)[^\"\\\\]*\"/\1$name\"/" "$settings" \
        >"$work/jarvis.env" || die 'cannot write a work file'
    [ "$(settings_world "$work/jarvis.env")" = "$env_line $name" ] ||
        die 'the new jarvis.env does not read as meant: nothing was changed'

    if [ -n "$dry" ]; then
        say "dry run, nothing was changed. A switch to $name would:"
        say "    $viaproxy line $via_line: backend.address $(describe_address) becomes $target"
        say "    $settings line $env_line: world $(describe_world) becomes $name"
        say '    keep a dated copy of both files, then restart viaproxy.service and with it jarvis.service'
        return
    fi

    via_copy="$(copy_aside "$viaproxy")" || die "cannot keep a copy of $viaproxy: nothing was changed"
    env_copy="$(copy_aside "$settings")" || die "cannot keep a copy of $settings: nothing was changed"
    switching="$name"
    # for the undo: a bot that was stopped stays stopped, and so does one whose files already disagreed, which is
    # ViaProxy at the address of a world on file under a name that is not at it. A host name is on file for none.
    case "$(state jarvis.service)" in
        active | activating | reloading) bot_ran=yes ;;
    esac
    if [ -n "$(others_at '' "$via_address")" ] &&
        { ! is_name "$env_world" || [ "${address_of[$env_world]:-}" != "$via_address" ]; }; then
        mixed=yes
    fi
    undo=switch
    # stopped first, so that it is never in one world under the name of another
    systemctl stop jarvis.service || { why='jarvis.service did not stop'; exit 1; }
    replace "$work/viaproxy.yml" "$viaproxy" || { why="cannot write $viaproxy"; exit 1; }
    replace "$work/jarvis.env" "$settings" || { why="cannot write $settings"; exit 1; }
    restart_services yes || { why='the services did not restart'; exit 1; }
    settled yes || { why="$missing"; exit 1; }
    undo=''

    say "the current world is now $name ($target)"
    say "viaproxy.service is $(state viaproxy.service) and listens on port $port, jarvis.service is $(state jarvis.service)"
    [ -n "$bot_ran" ] || say 'jarvis.service was not running before the switch: it has been started'
    presence
    say "the files as they were: $via_copy and $env_copy"
}

main() {
    local number
    [ -z "$root" ] || { [[ "$root" == /* ]] && [ -d "$root" ]; } || die 'WORLD_ROOT is not a folder'
    for number in "$limit" "$hold"; do
        [[ "$number" =~ ^(0|[1-9][0-9]{0,3})$ ]] || die 'the wait times must be whole seconds'
    done
    [ -n "$root" ] || [ "$(id -u)" = 0 ] || die 'this runs as root: use deploy/world.sh'
    case "$#:${1:-}:${3:-}" in
        1:list: | 3:add:* | 3:address:* | 2:remove: | 2:switch: | 3:switch:--dry-run) ;;
        *) die 'usage: list | add NAME ADDRESS:PORT | address NAME ADDRESS:PORT | remove NAME | switch NAME [--dry-run]' ;;
    esac

    exec 9>"$root/run/mindcraft-world.lock"
    flock --nonblock 9 || die 'another run of world.sh is at work'
    trap finish EXIT
    trap '' HUP PIPE
    trap 'why="it was interrupted"; exit 1' INT TERM
    work="$(mktemp -d "$root/run/mindcraft-world.XXXXXX")"

    case "$1" in
        list) list_worlds ;;
        add) add_world "$2" "$3" ;;
        address) address_world "$2" "$3" ;;
        remove) remove_world "$2" ;;
        switch) switch_world "$2" "${3:-}" ;;
    esac
}

# bash reads this script from its input, so nothing that runs may read that input, and the whole of it is read
# before anything starts
main "$@" </dev/null; exit
