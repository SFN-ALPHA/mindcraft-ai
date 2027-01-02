#!/usr/bin/env bash
# Installs the bot's user, folders, ViaProxy, units and config in the container. Run with sudo, as often as
# wanted: it never overwrites a config file. It enables the services and starts nothing.
#
#   sudo deploy/install.sh               the real install
#   deploy/install.sh --root DIR         the same tree under DIR: no user, owners or systemctl
# --skip-firewall-check installs although no input firewall is loaded.
set -euo pipefail

viaproxy_url='https://github.com/ViaVersion/ViaProxy/releases/download/v3.5.1/ViaProxy-3.5.1.jar'
viaproxy_sha256='d2e5a69bea90e3b5d9e1c8be182070f9af22b008d1ba2ddae998bd3961be660c'

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

die() { echo "install: $*" >&2; exit 1; }
usage() { die 'usage: install.sh [--root DIR] [--skip-firewall-check]'; }

# reads `nft list ruleset`: is there an input chain that drops what it does not let in?
input_drops() { grep -Eq 'type filter hook input priority [^;]*; policy drop;'; }

umask 022

root='' skip_firewall=''
while [ $# -gt 0 ]; do
    case "$1" in
        --root)
            [ -n "${2:-}" ] || usage
            mkdir -p "$2"
            root="$(cd "$2" && pwd)"
            [ "$root" != / ] || die '--root / is the real system: leave --root out'
            shift 2
            ;;
        --skip-firewall-check) skip_firewall=yes; shift ;;
        *) usage ;;
    esac
done

# folder OWNER:GROUP MODE PATH
folder() {
    local path="$root$3"
    # a link here would hand another folder to the new owner
    [ ! -L "$path" ] || die "$path is a symlink"
    if [ -n "$root" ]; then
        install -d -m "$2" "$path"
    else
        install -d -o "${1%:*}" -g "${1#*:}" -m "$2" "$path"
    fi
}

# put OWNER:GROUP MODE SOURCE PATH
put() {
    if [ -n "$root" ]; then
        install -m "$2" "$3" "$root$4"
    else
        install -o "${1%:*}" -g "${1#*:}" -m "$2" "$3" "$root$4"
    fi
}

# add_user NAME HOME: a system user that cannot log in
add_user() {
    getent passwd "$1" >/dev/null ||
        useradd --system --user-group --home-dir "$2" --no-create-home --shell /usr/sbin/nologin "$1"
}

if [ -z "$root" ]; then
    [ "$(id -u)" = 0 ] || die 'run with sudo'
    getent passwd deploy >/dev/null || die 'there is no deploy user'
    for tool in curl git ss sha256sum runuser logrotate; do
        command -v "$tool" >/dev/null || die "$tool is not installed"
    done
    [ -x /usr/local/bin/node ] || die 'there is no /usr/local/bin/node'
    [ -x /usr/lib/jvm/java-25-openjdk-amd64/bin/java ] || die 'Java 25 is not installed'
    if [ -z "$skip_firewall" ]; then
        command -v nft >/dev/null || die 'nftables is not installed (--skip-firewall-check goes on without it)'
        rules="$(nft list ruleset)"
        input_drops <<<"$rules" ||
            die 'no nftables input chain with policy drop is loaded (--skip-firewall-check goes on without one)'
    fi
    add_user mindcraft /var/lib/mindcraft/home
    add_user viaproxy /var/lib/viaproxy
    # a dev install has the test servers: they run as a user without sudo
    [ ! -d /opt/mindcraft-dev/servers ] || add_user mctest /nonexistent
fi

# code: deploy writes it, the bot only reads it
folder deploy:deploy 0755 /opt/mindcraft
folder deploy:deploy 0755 /opt/mindcraft/releases
folder root:root 0755 /opt/viaproxy

# State. The top is root's, so the bot cannot move these folders and put links in their place. bots/ is
# root's and sticky: the bot adds and changes its own files there, and cannot replace the template links.
folder root:mindcraft 0750 /var/lib/mindcraft
folder root:mindcraft 1770 /var/lib/mindcraft/bots
folder mindcraft:mindcraft 0750 /var/lib/mindcraft/sessions
folder mindcraft:mindcraft 0750 /var/lib/mindcraft/home
# ViaProxy has its own user, state and config; the bot can read none of it
folder viaproxy:viaproxy 0700 /var/lib/viaproxy

folder root:mindcraft 0750 /etc/mindcraft
folder root:viaproxy 0750 /etc/viaproxy

repo="$root/opt/mindcraft/repo.git"
if [ ! -f "$repo/HEAD" ]; then
    if [ -n "$root" ]; then
        git init --quiet --bare "$repo"
    else
        runuser -u deploy -- git init --quiet --bare "$repo"
    fi
fi

jar="$root/opt/viaproxy/ViaProxy.jar"
checksum_ok() { sha256sum --check --status <<<"$viaproxy_sha256  $1"; }
if [ -f "$jar" ] && checksum_ok "$jar"; then
    echo "ViaProxy is already there"
else
    download="$(mktemp "$root/opt/viaproxy/.download.XXXXXX")"
    trap 'rm -f -- "$download"' EXIT
    # a download that stalls is given up and tried again, so the install cannot hang
    curl --fail --silent --show-error --location --proto '=https' --connect-timeout 20 \
        --speed-limit 1024 --speed-time 30 --retry 3 --output "$download" "$viaproxy_url"
    checksum_ok "$download" || die 'the ViaProxy download does not match its checksum'
    chmod 0644 "$download"
    mv -- "$download" "$jar"
fi

folder root:root 0755 /usr/local/lib/mindcraft
put root:root 0755 "$here/viaproxy-guard.sh" /usr/local/lib/mindcraft/viaproxy-guard.sh
put root:root 0755 "$here/viaproxy-watch.sh" /usr/local/lib/mindcraft/viaproxy-watch.sh
put root:root 0644 "$here/check-settings.cjs" /usr/local/lib/mindcraft/check-settings.cjs

[ -z "$root" ] || folder root:root 0755 /etc/logrotate.d
put root:root 0644 "$here/logrotate/jarvis" /etc/logrotate.d/jarvis

# config GROUP PATH: installed once from its example, never written over
config() {
    if [ -e "$root$2" ]; then
        echo "keeping $2"
        [ -n "$root" ] || chown "root:$1" "$2"
        chmod 0640 "$root$2"
    else
        put "root:$1" 0640 "$here/config/${2##*/}.example" "$2"
        echo "new $2"
    fi
}
config mindcraft /etc/mindcraft/jarvis.env
config mindcraft /etc/mindcraft/jarvis.json
config mindcraft /etc/mindcraft/keys.json
config viaproxy /etc/viaproxy/viaproxy.yml

# only a service or timer whose unit is new here is enabled: a re-run leaves alone what the operator disabled
[ -z "$root" ] || folder root:root 0755 /etc/systemd/system
enable=()
for unit in viaproxy.service jarvis.service mc-test@.service viaproxy-test.service \
    viaproxy-watch.service viaproxy-watch.timer; do
    case "$unit" in
        viaproxy.service | jarvis.service | viaproxy-watch.timer) [ -e "$root/etc/systemd/system/$unit" ] || enable+=("$unit") ;;
    esac
    put root:root 0644 "$here/systemd/$unit" "/etc/systemd/system/$unit"
done

if [ -n "$root" ]; then
    echo "installed under $root: no user, owners or systemctl"
    exit 0
fi

systemctl daemon-reload
[ "${#enable[@]}" = 0 ] || systemctl enable "${enable[@]}"
echo
echo 'Installed, nothing started. Next (README.md): edit /etc/mindcraft and /etc/viaproxy, sign in to Microsoft,'
echo 'load the egress rules, deploy.'
