#!/usr/bin/env bash
# One look at ViaProxy's threads, run every minute by viaproxy-watch.timer. Installed by install.sh.
#
# A ViaProxy thread has spun on a whole core until the service was restarted by hand, which slows the bot in the
# same container. A thread that stays that busy gets the service restarted, but only while the bot is out of the
# game, because the restart takes the bot down with it.
set -euo pipefail

# Relaying one client never keeps a thread near a whole core for minutes, and a spinning thread gets a little under
# a whole one when the container is loaded: hence 90%, three checks in a row. A very short interval says little.
busy_percent=90
stuck_checks=3
min_interval=20
# how often the same stuck thread is named again while its restart has to wait
repeat_seconds=600

# the prefixes are for the tests, and empty in real use
proc="${VIAPROXY_WATCH_PROC_ROOT:-}/proc"
dir="${VIAPROXY_WATCH_RUN_ROOT:-}/run/viaproxy-watch"
state="$dir/state"

die() { echo "viaproxy-watch: $*" >&2; exit 1; }
say() { echo "viaproxy-watch: $*"; }

pid="$(systemctl show -p MainPID --value viaproxy.service)"
if [ "${pid:-0}" = 0 ] || [ ! -d "$proc/$pid/task" ]; then
    rm -f -- "$state"
    exit 0
fi

hz="$(getconf CLK_TCK)"
# time since boot, which a clock change does not move, in hundredths of a second
read -r uptime _ <"$proc/uptime"
now=$((10#${uptime/./}))

# per thread: ticks used, checks in a row it was busy, since when, and when it was last named (-1: never)
declare -A ticks=() count=() since=() said=() name=()
last_pid='' last_time=0
if [ -f "$state" ]; then
    while read -r key a b c d e; do
        case "$key" in
            pid) last_pid="$a" ;;
            time) last_time="$a" ;;
            thread) ticks[$a]="$b" count[$a]="$c" since[$a]="$d" said[$a]="$e" ;;
        esac
    done <"$state"
fi

elapsed=$((now - last_time))
if [ "$last_pid" != "$pid" ]; then
    # another process: nothing known about the one before applies
    ticks=()
elif [ "$elapsed" -lt $((min_interval * 100)) ]; then
    # the old sample is kept, so the next check measures from it
    exit 0
fi

threads=() stuck=()
for stat in "$proc/$pid/task"/*/stat; do
    # a thread can end while we look
    line="$(cat "$stat" 2>/dev/null)" || continue
    tid="${stat%/stat}"
    tid="${tid##*/}"
    # the name, in parentheses, may itself hold spaces and parentheses: the fields start after the last ")"
    comm="${line#*\(}"
    comm="${comm%\)*}"
    read -r -a field <<<"${line##*\)}"
    # utime and stime
    used=$((field[11] + field[12]))

    checks=0 start=0 told=-1
    if [ -n "${ticks[$tid]+known}" ] &&
        (((used - ${ticks[$tid]}) * 10000 >= busy_percent * elapsed * hz)); then
        checks=$((${count[$tid]} + 1))
        start="$last_time"
        [ "$checks" = 1 ] || start="${since[$tid]}"
        told="${said[$tid]}"
    fi
    threads+=("$tid")
    ticks[$tid]="$used" count[$tid]="$checks" since[$tid]="$start" said[$tid]="$told"
    name[$tid]="${comm//[^[:print:]]/?}"
    [ "$checks" -lt "$stuck_checks" ] || stuck+=("$tid")
done

report() { say "thread $1 (${name[$1]}) has used a whole core for $(((now - ${since[$1]}) / 100)) s"; }

in_game=1
if [ "${#stuck[@]}" -gt 0 ]; then
    # 0: an agent runs, 1: none does, anything else: pgrep could not look
    in_game=0
    pgrep -u mindcraft -f 'init_agent\.js' >/dev/null || in_game=$?
    if [ "$in_game" = 0 ]; then
        waiting=''
        for tid in "${stuck[@]}"; do
            if [ "${said[$tid]}" -lt 0 ] || [ $((now - ${said[$tid]})) -ge $((repeat_seconds * 100)) ]; then
                report "$tid"
                said[$tid]="$now" waiting=yes
            fi
        done
        [ -z "$waiting" ] || say 'the bot is in the game: the bridge will be restarted once it leaves'
    fi
fi

mkdir -p "$dir"
{
    echo "pid $pid"
    echo "time $now"
    for tid in "${threads[@]}"; do
        echo "thread $tid ${ticks[$tid]} ${count[$tid]} ${since[$tid]} ${said[$tid]}"
    done
} >"$state.new"
mv -- "$state.new" "$state"

[ "${#stuck[@]}" -gt 0 ] && [ "$in_game" != 0 ] || exit 0
for tid in "${stuck[@]}"; do report "$tid"; done
[ "$in_game" = 1 ] || die 'cannot tell whether the bot is in the game, so the bridge is left alone'
say 'the bot is out of the game: restarting viaproxy.service'
systemctl restart viaproxy.service
say 'viaproxy.service restarted'
