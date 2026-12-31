#!/usr/bin/env bash
# The units' checks that ViaProxy is reachable from this container only. Installed by install.sh.
#   viaproxy-guard.sh config FILE   before ViaProxy starts: FILE names the loopback bind address and a server
#   viaproxy-guard.sh listen        waits for the port, and fails if anything but loopback listens on it
#
# The config check matters because ViaProxy replaces a value it cannot read with its own default, and the
# default bind address is the whole network. Anyone who reaches the port joins the server as the bot.
set -euo pipefail

port=25568

die() { echo "viaproxy-guard: $*" >&2; exit 1; }

case "${1:-}" in
    config)
        file="${2:?usage: viaproxy-guard.sh config FILE}"
        [ -r "$file" ] || die "cannot read $file"
        # ViaProxy reads frontend.bind-address and nothing else: a line under another section, or under a
        # misspelled one, leaves it listening everywhere
        awk -v want="bind-address: 127.0.0.1:$port" '
            function fail(why) { if (!failed) print "viaproxy-guard: " why > "/dev/stderr"; failed = 1 }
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
                    if (body == "frontend:") sections++
                    else if (section == "frontend") fail("frontend: must be a block")
                } else if (!child) child = indent
                if (body ~ /bind-address/) {
                    lines++
                    if (section == "frontend" && indent > 0 && indent == child && body == want) good++
                }
            }
            END {
                if (sections != 1) fail("there must be one frontend: section")
                if (lines != 1 || good != 1) fail("there must be one bind-address, directly under frontend:, reading " want)
                exit failed
            }
        ' "$file" || die "$file is not safe to start with"
        ! grep -Eq '^[^#]*(MC_HOST|MC_PORT)' "$file" || die "set backend.address in $file"
        ;;
    listen)
        for _ in {1..120}; do
            addresses="$(ss -Hltn "sport = :$port" | awk '{print $4}')"
            if [ -n "$addresses" ]; then
                while read -r address; do
                    case "$address" in
                        127.0.0.1:* | '[::ffff:127.0.0.1]:'* | '[::1]:'*) ;;
                        *) die "port $port is open on $address, not on loopback only" ;;
                    esac
                done <<<"$addresses"
                exit 0
            fi
            # as ViaProxy's ExecStartPost: stop waiting when ViaProxy is gone
            [ -z "${MAINPID:-}" ] || kill -0 "$MAINPID" 2>/dev/null || die 'ViaProxy exited before listening'
            sleep 1
        done
        die "nothing listens on port $port"
        ;;
    *) die 'usage: viaproxy-guard.sh config FILE | listen' ;;
esac
