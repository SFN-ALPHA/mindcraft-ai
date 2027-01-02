// deploy/world-container.sh against a tree of its own, with stubs for what it calls: nothing real is read or changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
    chmodSync, chownSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync,
    symlinkSync, writeFileSync,
} from 'node:fs';
import process from 'node:process';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const script = repo('deploy/world-container.sh');
const example = path => readFileSync(repo(`deploy/${path}.example`), 'utf8');

const HERE = '192.0.2.10:25565';
const THERE = '198.51.100.20:25570';

const WORLDS = `# my worlds
test-world ${HERE}
other-world ${THERE}   # the second one
`;

const STUBS = {
    // `nft list chain` prints as the real one does: tabs, and counters with what they counted
    nft: `
echo "nft $*" >>"$STATE/calls"
chain() {
    echo 'table inet jarvis_egress {'
    awk '/chain from_viaproxy \\{/ { inside = 1 }
        inside { sub(/^[ \\t]+/, ""); sub(/counter drop/, "counter packets 12 bytes 720 drop"); print "\\t" $0 }
        inside && /^\\}/ { exit }' "$1"
    echo '}'
}
case "$1 \${2:-}" in
    '-c -f') [ ! -e "$STATE/nft-check-fails" ] ;;
    '-f '*)
        [ ! -e "$STATE/nft-load-fails" ] || exit 1
        if [ -e "$STATE/nft-load-fails-once" ]; then rm "$STATE/nft-load-fails-once"; exit 1; fi
        chain "$2" >"$STATE/loaded"
        if [ -e "$STATE/term-after-load" ]; then rm "$STATE/term-after-load"; kill -s TERM "$PPID"; fi
        ;;
    'list chain')
        [ ! -e "$STATE/nft-list-fails" ] || exit 1
        cat "$STATE/loaded"
        ;;
    *) exit 2 ;;
esac`,
    // records what the two files say each time a service is acted on: the order is what protects the bot's records
    systemctl: `
echo "systemctl $*" >>"$STATE/calls"
# does jarvis.env now name the world that this flag names?
in_world() { [ -e "$STATE/$1" ] && grep -q "\\"$(cat "$STATE/$1")\\"" "$WORLD_ROOT/etc/mindcraft/jarvis.env"; }
case "$1" in
    stop | start | restart | reset-failed)
        address="$(sed -n 's/^  address: *\\([^ \\r#]*\\).*/\\1/p' "$WORLD_ROOT/etc/viaproxy/viaproxy.yml")"
        world="$(sed -n 's/.*"world": *"\\([^"]*\\)".*/\\1/p' "$WORLD_ROOT/etc/mindcraft/jarvis.env")"
        echo "$1 \${2%.service} $address $world" >>"$STATE/steps"
        ;;
esac
case "$1" in
    stop) touch "$STATE/jarvis-stopped" ;;
    start) rm -f "$STATE/jarvis-stopped" ;;
    restart)
        if [ -e "$STATE/restart-fails-once" ]; then
            rm "$STATE/restart-fails-once"
            [ ! -e "$STATE/then-cannot-write" ] || cp "$STATE/then-cannot-write" "$STATE/cannot-write"
            exit 1
        fi
        ;;
    show)
        if in_world restarts-in; then
            # another number each time: the bot is restarted again and again
            id="$(cat "$STATE/ids" 2>/dev/null || echo 0)"
            echo "$((id + 1))" >"$STATE/ids"
            printf '%032x\\n' "$id"
        else
            echo 0123456789abcdef0123456789abcdef
        fi
        ;;
    is-active)
        quiet=''
        if [ "$2" = --quiet ]; then quiet=yes; shift; fi
        state=active
        if [ "$2" = jarvis.service ]; then
            if [ -e "$STATE/jarvis-stopped" ]; then
                state=inactive
            elif in_world jarvis-fails-in; then
                state=activating
            fi
            # signals that reach the tool while it waits
            if [ -n "$quiet" ] && [ -e "$STATE/signals" ]; then
                for signal in $(cat "$STATE/signals"); do kill -s "$signal" "$PPID"; done
                rm "$STATE/signals"
            fi
        fi
        [ -n "$quiet" ] || echo "$state"
        [ "$state" = active ]
        ;;
esac`,
    // \`deaf-for\` is how many looks find the port closed
    ss: `
looks="$(cat "$STATE/looks" 2>/dev/null || echo 0)"
echo "$((looks + 1))" >"$STATE/looks"
if [ -e "$STATE/deaf-for" ] && [ "$looks" -lt "$(cat "$STATE/deaf-for")" ]; then exit 0; fi
echo 'LISTEN 0 4096 127.0.0.1:25568 0.0.0.0:*'`,
    // a file that cannot be written
    mv: `
[ ! -e "$STATE/cannot-write" ] || [ "\${*: -1}" != "$(cat "$STATE/cannot-write")" ] || exit 1
exec /bin/mv "$@"`,
    journalctl: `
printf 'profile: name\\nPresence: an owner joined, starting the bot.\\n'
printf '\\033[31mPresence: waiting for an owner to join.\\033[0m\\nanother line\\n'`,
};

const stub = (folder, name, body) => writeFileSync(join(folder, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });

// a container tree with test-world current, and both worlds reachable in the file and in the loaded rules
function container(t, { worlds = WORLDS } = {}) {
    const folder = mkdtempSync(join(tmpdir(), 'world-'));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const root = join(folder, 'root');
    const box = {
        root,
        stubs: join(folder, 'stubs'),
        state: join(folder, 'state'),
        worlds: join(root, 'etc/mindcraft/worlds.conf'),
        env: join(root, 'etc/mindcraft/jarvis.env'),
        yml: join(root, 'etc/viaproxy/viaproxy.yml'),
        nft: join(root, 'etc/nftables.d/jarvis-egress.nft'),
        vars: {},
    };
    const lib = join(root, 'usr/local/lib/mindcraft');
    for (const path of [box.stubs, box.state, lib, join(root, 'run'), join(root, 'etc/mindcraft'),
        join(root, 'etc/viaproxy'), join(root, 'etc/nftables.d')]) mkdirSync(path, { recursive: true });
    for (const [name, body] of Object.entries(STUBS)) stub(box.stubs, name, body);
    copyFileSync(repo('deploy/viaproxy-guard.sh'), join(lib, 'viaproxy-guard.sh'));
    chmodSync(join(lib, 'viaproxy-guard.sh'), 0o755);

    if (worlds !== null) writeFileSync(box.worlds, worlds, { mode: 0o600 });
    writeFileSync(box.env, example('config/jarvis.env').replace('"WORLD_NAME"', '"test-world"')
        .replace('OWNER_MINECRAFT_NAME', 'Steve'), { mode: 0o640 });
    writeFileSync(box.yml, example('config/viaproxy.yml').replace('address: MC_HOST:MC_PORT', `address: ${HERE}`),
        { mode: 0o640 });
    writeFileSync(box.nft, example('nftables/jarvis-egress.nft')
        .replaceAll('MODEL_HOST', '192.0.2.1')
        .replaceAll('EMBED_HOST', '192.0.2.2')
        .replace('ip daddr MC_HOST tcp dport MC_PORT accept',
            'ip daddr 192.0.2.10 tcp dport 25565 accept\n        ip daddr 198.51.100.20 tcp dport 25570 accept'),
    { mode: 0o644 });
    load(box);
    return box;
}

const environment = box => ({
    ...process.env,
    PATH: `${box.stubs}:${process.env.PATH}`,
    STATE: box.state,
    WORLD_ROOT: box.root,
    WORLD_WAIT_SECONDS: '1',
    WORLD_HOLD_SECONDS: '0',
    ...box.vars,
});

// loads the rules file as it is now, and forgets that it did
function load(box) {
    const done = spawnSync(join(box.stubs, 'nft'), ['-f', box.nft], { env: environment(box) });
    assert.equal(done.status, 0);
    rmSync(join(box.state, 'calls'));
}

function run(box, ...args) {
    const done = spawnSync('bash', [script, ...args], { encoding: 'utf8', timeout: 60000, env: environment(box) });
    // whatever happened, no work file may be left behind
    assert.deepEqual(readdirSync(join(box.root, 'run')).filter(name => name !== 'mindcraft-world.lock'), []);
    return done;
}

const read = path => readFileSync(path, 'utf8');
const edit = (path, from, to) => {
    const text = read(path);
    assert.ok(text.includes(from), `${from} is not in ${path}`);
    writeFileSync(path, text.replace(from, to));
};
const flag = (box, name, text = '') => writeFileSync(join(box.state, name), text);
const lines = (box, name) => {
    try { return read(join(box.state, name)).trim().split('\n'); } catch { return []; }
};
const calls = box => lines(box, 'calls');
// "action unit address world", as the two files were at that moment
const steps = box => lines(box, 'steps');
const NOWHERE = 'table inet jarvis_egress {\n\tchain from_viaproxy {\n\t}\n}\n';
const changes = box => calls(box).filter(line => /^systemctl (stop|start|restart)|^nft -f/.test(line));

// every file under etc, by its path
function tree(box) {
    const files = {};
    const walk = folder => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
            const path = join(folder, entry.name);
            if (entry.isDirectory()) walk(path);
            else files[relative(box.root, path)] = read(path);
        }
    };
    walk(join(box.root, 'etc'));
    return files;
}

// the dated copies of a file
const copies = path => {
    const folder = join(path, '..');
    const name = path.slice(folder.length + 1);
    return readdirSync(folder).filter(file => file.startsWith(`${name}.`)).map(file => join(folder, file));
};

function refused(box, args, why) {
    const before = tree(box);
    const done = run(box, ...args);
    assert.equal(done.status, 1, `${args.join(' ')}: ${done.stdout}${done.stderr}`);
    assert.match(done.stderr, why);
    assert.deepEqual(tree(box), before);
    assert.deepEqual(changes(box), []);
}

test('list names the worlds and marks the current one', t => {
    const box = container(t);
    const done = run(box, 'list');
    assert.equal(done.status, 0, done.stderr);
    assert.equal(done.stdout, `test-world ${HERE} (current)\nother-world ${THERE}\n`);
});

test('list says so when the two config files disagree or name what is not on file', t => {
    const box = container(t);
    edit(box.env, '"test-world"', '"other-world"');
    let done = run(box, 'list');
    assert.equal(done.status, 0, done.stderr);
    assert.equal(done.stdout, `test-world ${HERE}\nother-world ${THERE}\n` +
        `no world is current: viaproxy.yml points at ${HERE} (on file as test-world), ` +
        `jarvis.env names other-world (on file at ${THERE})\n`);

    edit(box.env, '"other-world"', '"lost-world"');
    edit(box.yml, HERE, 'game.example:25565');
    done = run(box, 'list');
    assert.match(done.stdout, /points at game\.example:25565 \(not on file\), jarvis\.env names lost-world \(not on file\)/);
    assert.doesNotMatch(done.stdout, /\(current\)/);

    edit(box.env, '"lost-world"', '"WORLD NAME"');
    done = run(box, 'list');
    assert.match(done.stdout, /jarvis\.env names something that is not a world name/);
    assert.doesNotMatch(done.stdout, /Steve|SETTINGS_JSON/);
});

test('list with an empty file or no file says there are no worlds', t => {
    for (const worlds of ['', '# none yet\n\n', null]) {
        const box = container(t, { worlds });
        const done = run(box, 'list');
        assert.equal(done.status, 0, done.stderr);
        assert.match(done.stdout, /^no worlds on file \(.*worlds\.conf\)\nno world is current: viaproxy\.yml points at /);
        assert.match(done.stdout, /\(not on file\), jarvis\.env names test-world \(not on file\)\n$/);
    }
});

test('the example worlds file is read', t => {
    const box = container(t, { worlds: example('config/worlds.conf') });
    const done = run(box, 'list');
    assert.equal(done.status, 0, done.stderr);
    assert.equal(done.stdout, `test-world ${HERE} (current)\nother-world 198.51.100.20:25565\n`);
});

test('a worlds file with a bad line is refused by every command', t => {
    const cases = [
        ['test-world game.example:25565\n', /line 1 .* IPv4 address, not a name/],
        ['test-world\n', /line 1 .* is not NAME ADDRESS:PORT/],
        ['Test 192.0.2.10:25565\n', /line 1 .* not a world name/],
        [`test-world ${HERE}\ntest-world ${THERE}\n`, /has test-world twice/],
    ];
    for (const [worlds, why] of cases) {
        const box = container(t, { worlds });
        refused(box, ['list'], why);
        refused(box, ['add', 'new-world', THERE], why);
        refused(box, ['switch', 'test-world'], why);
    }
});

const ADD = ['add', 'new-world', '192.0.2.50:25599'];
const RULE = '        ip daddr 192.0.2.50 tcp dport 25599 accept\n';

test('add records the world and puts one rule in the chain, before its drop', t => {
    const box = container(t);
    const before = tree(box);
    const old = read(box.nft);
    const done = run(box, ...ADD);
    assert.equal(done.status, 0, done.stderr);
    assert.equal(read(box.worlds), `${WORLDS}new-world 192.0.2.50:25599\n`);

    const head = old.slice(0, old.indexOf('chain from_viaproxy'));
    const chain = old.slice(head.length).replace('        counter drop', `${RULE}        counter drop`);
    assert.equal(read(box.nft), head + chain);
    assert.equal(statSync(box.nft).mode & 0o777, 0o644);
    assert.equal(statSync(box.worlds).mode & 0o777, 0o600);
    assert.equal(statSync(box.env).mode & 0o777, 0o640);

    const kept = copies(box.nft);
    assert.equal(kept.length, 1);
    assert.equal(read(kept[0]), old);
    assert.equal(statSync(kept[0]).mode & 0o777, 0o644);
    // nftables loads *.nft: a copy with that ending would be loaded too
    assert.match(kept[0], /jarvis-egress\.nft\.\d{8}-\d{6}$/);
    assert.match(read(join(box.state, 'loaded')), /ip daddr 192\.0\.2\.50 tcp dport 25599 accept/);
    const nft = calls(box).filter(line => line.startsWith('nft -'));
    assert.match(nft[0], /^nft -c -f .*run\/mindcraft-world\..*\/egress\.nft$/);
    assert.equal(nft[1], `nft -f ${box.nft}`);
    assert.equal(tree(box)['etc/viaproxy/viaproxy.yml'], before['etc/viaproxy/viaproxy.yml']);
    assert.equal(tree(box)['etc/mindcraft/jarvis.env'], before['etc/mindcraft/jarvis.env']);
});

test('add makes the worlds file when there is none, and ends an unended line first', t => {
    let box = container(t, { worlds: null });
    assert.equal(run(box, ...ADD).status, 0);
    assert.match(read(box.worlds), /^#.*\nnew-world 192\.0\.2\.50:25599\n$/);
    assert.equal(statSync(box.worlds).mode & 0o777, 0o600);

    box = container(t, { worlds: `test-world ${HERE}` });
    assert.equal(run(box, ...ADD).status, 0);
    assert.equal(read(box.worlds), `test-world ${HERE}\nnew-world 192.0.2.50:25599\n`);
});

test('add leaves a rule that is there alone', t => {
    const box = container(t, { worlds: '' });
    const old = read(box.nft);
    const done = run(box, 'add', 'test-world', HERE);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /already lets ViaProxy reach/);
    assert.equal(read(box.nft), old);
    assert.deepEqual(copies(box.nft), []);
    assert.deepEqual(changes(box), []);
    assert.equal(read(box.worlds), `test-world ${HERE}\n`);
});

test('add loads a rule that is in the file and not loaded', t => {
    const box = container(t, { worlds: '' });
    const old = read(box.nft);
    flag(box, 'loaded', NOWHERE);
    const done = run(box, 'add', 'test-world', HERE);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /loaded the whole file, not only that rule/);
    assert.equal(read(box.nft), old);
    assert.deepEqual(changes(box), [`nft -f ${box.nft}`]);
});

test('a rule after the drop does not count', t => {
    const box = container(t);
    edit(box.nft, '        counter drop\n    }\n}', `        counter drop\n${RULE}        counter drop\n    }\n}`);
    load(box);
    const done = run(box, ...ADD);
    assert.equal(done.status, 0, done.stderr);
    assert.match(read(box.nft), new RegExp(`443 accept\n${RULE}        counter drop\n${RULE}        counter drop\n`));
});

test('add refuses a bad name, address or port, and a name on file', t => {
    const box = container(t);
    for (const name of ['New', '-new', 'new world', 'a'.repeat(49), 'x;reboot', '$(reboot)']) {
        refused(box, ['add', name, THERE], /a world name is/);
    }
    for (const address of ['game.example', 'localhost', '192.0.2', '2001:db8::1']) {
        refused(box, ['add', 'new-world', `${address}:25565`], /IPv4 address, not a name/);
    }
    for (const address of ['192.0.2.300', '192.0.2.010']) {
        refused(box, ['add', 'new-world', `${address}:25565`], /not an IPv4 address/);
    }
    refused(box, ['add', 'new-world', '0.0.0.0:25565'], /not the address of a server/);
    refused(box, ['add', 'new-world', '192.0.2.10'], /ADDRESS:PORT/);
    for (const port of ['0', '65536', '025', 'x', '', '25565 accept']) {
        refused(box, ['add', 'new-world', `192.0.2.10:${port}`], /port must be 1 to 65535/);
    }
    refused(box, ['add', 'test-world', THERE], /already on file .*world\.sh address test-world/);
});

test('add changes nothing when nft does not accept the new file', t => {
    const box = container(t);
    flag(box, 'nft-check-fails');
    const loaded = read(join(box.state, 'loaded'));
    refused(box, ADD, /does not accept the new rules/);
    assert.equal(read(join(box.state, 'loaded')), loaded);
});

test('add puts the old rules file back when it cannot be loaded', t => {
    // a load that nft refuses changed nothing, so the old file is put back and not loaded again
    const cases = [
        ['nft-load-fails-once', /jarvis-egress\.nft is as it was, and nothing was loaded/],
        ['nft-load-fails', /jarvis-egress\.nft is as it was, and nothing was loaded/],
    ];
    for (const [fails, said] of cases) {
        const box = container(t);
        const old = read(box.nft);
        const loaded = read(join(box.state, 'loaded'));
        flag(box, fails);
        const done = run(box, ...ADD);
        assert.equal(done.status, 1);
        assert.match(done.stderr, /could not load the new/);
        assert.match(done.stderr, said);
        assert.equal(read(box.nft), old);
        assert.equal(read(box.worlds), WORLDS);
        assert.doesNotMatch(read(join(box.state, 'loaded')), /192\.0\.2\.50/);
        assert.equal(read(join(box.state, 'loaded')), loaded);
    }
});

test('an interrupt just after the load puts the old file back and loads it', t => {
    const box = container(t);
    const old = read(box.nft);
    flag(box, 'term-after-load');
    const done = run(box, ...ADD);
    assert.equal(done.status, 1, done.stdout);
    assert.match(done.stderr, /is back and has been loaded/);
    assert.equal(read(box.nft), old);
    assert.equal(read(box.worlds), WORLDS);
    assert.doesNotMatch(read(join(box.state, 'loaded')), /192\.0\.2\.50/);
});

test('add whose rules file cannot be written says that nothing was loaded', t => {
    const box = container(t);
    const old = read(box.nft);
    flag(box, 'cannot-write', box.nft);
    const done = run(box, ...ADD);
    assert.equal(done.status, 1);
    assert.match(done.stderr, /cannot write .*jarvis-egress\.nft[^]*is as it was, and nothing was loaded/);
    assert.doesNotMatch(done.stderr, /NOT UNDONE/);
    assert.equal(read(box.nft), old);
    assert.equal(read(box.worlds), WORLDS);
    assert.deepEqual(changes(box), []);
});

test('nothing is loaded from a file that has lost one of its other protections', t => {
    const botDrop = '        counter drop\n    }\n\n    chain from_viaproxy';
    const bridgeDrop = '443 accept\n        counter drop\n';
    const cases = [
        [[['        meta skuid "mindcraft" jump from_bot\n', ''], [botDrop, `        # ${botDrop.trimStart()}`]],
            /lacks meta skuid "mindcraft" jump from_bot in chain output; an unconditional drop at the end of chain from_bot\n/],
        [[['meta skuid "viaproxy"', '# meta skuid "viaproxy"']], /lacks meta skuid "viaproxy" jump from_viaproxy in chain output\n/],
        [[[bridgeDrop, '443 accept\n']], /lacks an unconditional drop at the end of chain from_viaproxy\n/],
        [[[bridgeDrop, '443 accept\n        tcp dport 25 counter drop\n']], /end of chain from_viaproxy/],
        [[['        type filter hook output priority filter; policy accept;\n', '']], /lacks the hook of chain output\n/],
        [[['        tcp dport 25 counter drop\n', '        accept\n        tcp dport 25 counter drop\n']], /end of chain from_bot/],
        [[['policy accept;\n', 'policy accept;\n        counter accept\n']], /jump from_bot in chain output; .*jump from_viaproxy/],
    ];
    for (const [edits, why] of cases) {
        const box = container(t);
        for (const [from, to] of edits) edit(box.nft, from, to);
        const loaded = read(join(box.state, 'loaded'));
        refused(box, ADD, why);
        assert.equal(read(join(box.state, 'loaded')), loaded);
        // the same when the file has the rule and only needs loading
        flag(box, 'loaded', NOWHERE);
        refused(box, ['add', 'third-world', HERE], why);
    }
});

test('a rule that drops anything closes the chain to what comes after it', t => {
    const drops = ['ip daddr 192.0.2.0/24 drop', 'tcp dport 25599 counter reject with tcp reset',
        'tcp dport vmap { 25599 : drop }', 'ip daddr {\n            192.0.2.50 } drop'];
    const accept = 'ip daddr 192.0.2.10 tcp dport 25565 accept';
    for (const drop of drops) {
        const box = container(t);
        edit(box.nft, accept, `${drop}\n        ${accept}`);
        load(box);
        refused(box, ['switch', 'other-world'], /loaded rules do not let/);
        const done = run(box, ...ADD);
        assert.equal(done.status, 0, done.stderr);
        assert.ok(read(box.nft).includes(`${RULE}        ${drop}\n`), read(box.nft));
    }
});

test('add takes the rule out and loads the old file when the loaded rules do not show it', t => {
    const box = container(t);
    const old = read(box.nft);
    flag(box, 'nft-list-fails');
    const done = run(box, ...ADD);
    assert.equal(done.status, 1);
    assert.match(done.stderr, /does not show ViaProxy reaching/);
    assert.equal(read(box.nft), old);
    assert.equal(read(box.worlds), WORLDS);
    assert.deepEqual(changes(box), [`nft -f ${box.nft}`, `nft -f ${box.nft}`]);
    assert.doesNotMatch(read(join(box.state, 'loaded')), /192\.0\.2\.50/);
});

test('add refuses a rules file it does not understand', t => {
    const cases = [
        ['chain from_viaproxy {', 'chain from_other {'],
        ['delete table inet jarvis_egress\n', ''],
        ['chain from_bot {', 'chain from_viaproxy {'],
        ['chain from_viaproxy {\n', 'chain from_viaproxy { '],
        ['        counter drop\n    }\n}', '        counter drop }\n}'],
    ];
    for (const [from, to] of cases) {
        const box = container(t);
        edit(box.nft, from, to);
        refused(box, ADD, /nothing was changed: look at/);
    }
    const box = container(t);
    rmSync(box.nft);
    refused(box, ADD, /there is no .*jarvis-egress\.nft/);
});

test('remove takes one line off the file and leaves the firewall', t => {
    const box = container(t);
    const old = read(box.nft);
    const done = run(box, 'remove', 'other-world');
    assert.equal(done.status, 0, done.stderr);
    assert.equal(read(box.worlds), `# my worlds\ntest-world ${HERE}\n`);
    assert.equal(read(box.nft), old);
    assert.match(done.stdout, /\n {4}ip daddr 198\.51\.100\.20 tcp dport 25570 accept\n$/);
    assert.deepEqual(changes(box), []);
});

test('remove refuses the world in use, and compares names as text', t => {
    const box = container(t);
    refused(box, ['remove', 'test-world'], /is the world jarvis\.env names/);
    edit(box.env, '"test-world"', '"lost-world"');
    refused(box, ['remove', 'test-world'], /viaproxy\.yml points at the address of test-world/);
    refused(box, ['remove', 'lost-world'], /not on file/);

    // another world at the same address as the current one may go
    const shared = container(t, { worlds: `test-world ${HERE}\n1 ${HERE}\n01 ${HERE}\n` });
    const done = run(shared, 'remove', '1');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /keep it: also the address of test-world, 01/);
    assert.equal(read(shared.worlds), `test-world ${HERE}\n01 ${HERE}\n`);
});

test('address moves a world on file, with the firewall step of add', t => {
    const box = container(t);
    const before = tree(box);
    const done = run(box, 'address', 'other-world', '192.0.2.50:25599');
    assert.equal(done.status, 0, done.stderr);
    assert.equal(read(box.worlds), WORLDS.replace(THERE, '192.0.2.50:25599'));
    assert.match(read(box.nft), new RegExp(`${RULE}        counter drop`));
    assert.match(read(box.nft), /ip daddr 198\.51\.100\.20 tcp dport 25570 accept/);
    assert.match(done.stdout, /other-world is now at 192\.0\.2\.50:25599, not 198\.51\.100\.20:25570\n/);
    assert.match(done.stdout, /\n {4}ip daddr 198\.51\.100\.20 tcp dport 25570 accept\n$/);
    assert.doesNotMatch(done.stdout, /world in use/);
    assert.equal(read(box.yml), before['etc/viaproxy/viaproxy.yml']);
    assert.equal(read(box.env), before['etc/mindcraft/jarvis.env']);
});

test('the world in use can be moved: address records it and switch points ViaProxy there', t => {
    const box = container(t);
    const env = read(box.env);
    let done = run(box, 'address', 'test-world', '192.0.2.50:25599');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /ViaProxy still points at the old address: world\.sh switch test-world/);
    assert.match(done.stdout, /To end that once the bot has moved/);
    assert.ok(read(box.yml).includes(`address: ${HERE}`));
    done = run(box, 'switch', 'test-world');
    assert.equal(done.status, 0, done.stderr);
    assert.match(read(box.yml), /address: 192\.0\.2\.50:25599/);
    assert.equal(read(box.env), env);
});

test('address refuses what add refuses, and records nothing without the rule', t => {
    const box = container(t);
    refused(box, ['address', 'lost-world', '192.0.2.50:25599'], /not on file/);
    refused(box, ['address', 'test-world', 'game.example:25565'], /IPv4 address, not a name/);
    refused(box, ['address', 'test-world', '192.0.2.50:0'], /port must be/);
    const same = run(box, 'address', 'test-world', HERE);
    assert.equal(same.status, 0, same.stderr);
    assert.match(same.stdout, /already has .*nothing was changed/);
    flag(box, 'nft-check-fails');
    refused(box, ['address', 'test-world', '192.0.2.50:25599'], /does not accept the new rules/);
});

test('a second name for an address on file is recorded with a warning', t => {
    const box = container(t);
    const done = run(box, 'add', 'typo-world', HERE);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stderr, /is also the address of test-world\. Each name has its own memory, base book and storage record/);
    assert.equal(run(box, ...ADD).stderr, '');
    assert.match(run(box, 'address', 'new-world', THERE).stderr, /also the address of other-world\./);
});

test('a dry run says what would change and changes nothing', t => {
    const box = container(t);
    const before = tree(box);
    const done = run(box, 'switch', 'other-world', '--dry-run');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, new RegExp(`backend\\.address ${HERE} \\(on file as test-world\\) becomes ${THERE}`));
    assert.match(done.stdout, /world test-world \(on file at .*\) becomes other-world/);
    assert.deepEqual(tree(box), before);
    assert.deepEqual(changes(box), []);
});

test('a switch changes the two lines and nothing else, and restarts the services', t => {
    const box = container(t);
    // a group that is not the user's own, where there is one: a copy or a new file that lost it would show
    const group = process.getgroups().find(id => id !== process.getgid()) ?? process.getgid();
    for (const path of [box.yml, box.env]) chownSync(path, process.getuid(), group);
    const before = tree(box);
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 0, done.stderr);

    assert.equal(read(box.yml), before['etc/viaproxy/viaproxy.yml'].replace(`  address: ${HERE}`, `  address: ${THERE}`));
    assert.equal(read(box.env), before['etc/mindcraft/jarvis.env'].replace('"world": "test-world"', '"world": "other-world"'));
    for (const path of [box.yml, box.env, ...copies(box.yml), ...copies(box.env)]) {
        assert.equal(statSync(path).mode & 0o777, 0o640, path);
        assert.equal(statSync(path).gid, group, path);
    }
    assert.equal(read(box.worlds), WORLDS);
    assert.equal(read(box.nft), before['etc/nftables.d/jarvis-egress.nft']);
    assert.deepEqual(copies(box.yml).map(read), [before['etc/viaproxy/viaproxy.yml']]);
    assert.deepEqual(copies(box.env).map(read), [before['etc/mindcraft/jarvis.env']]);

    // stopped before either file is written, and both written before anything starts
    assert.deepEqual(steps(box), [
        `stop jarvis ${HERE} test-world`,
        `reset-failed viaproxy ${THERE} other-world`,
        `restart viaproxy ${THERE} other-world`,
        `start jarvis ${THERE} other-world`,
    ]);
    assert.doesNotMatch(done.stdout, /was not running/);
    assert.match(done.stdout, new RegExp(`the current world is now other-world \\(${THERE}\\)`));
    assert.match(done.stdout, /viaproxy\.service is active and listens on port 25568, jarvis\.service is active/);
    assert.match(done.stdout, /\nPresence: waiting for an owner to join\.\n/);
    assert.doesNotMatch(done.stdout, /owner joined|Steve/);
    assert.ok(!done.stdout.includes('\u001b'));
    assert.equal(run(box, 'list').stdout, `test-world ${HERE}\nother-world ${THERE} (current)\n`);
});

test('a switch keeps line endings, quotes, comments and a JSON on one line', t => {
    const box = container(t);
    edit(box.yml, `address: ${HERE}`, `address: '${HERE}'   # home`);
    writeFileSync(box.yml, read(box.yml).replaceAll('\n', '\r\n'));
    const env = '# "world": "in-a-comment"\nSETTINGS_JSON=\'{"host":"127.0.0.1","world":"test-world","x":"world"}\'';
    writeFileSync(box.env, env);
    const yml = read(box.yml);
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 0, done.stderr);
    assert.equal(read(box.yml), yml.replace(HERE, THERE));
    assert.equal(read(box.env), env.replace('"test-world"', '"other-world"'));
});

test('a switch to the current world changes nothing', t => {
    const box = container(t);
    const before = tree(box);
    const done = run(box, 'switch', 'test-world');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /already the current world: nothing was changed/);
    assert.deepEqual(tree(box), before);
    assert.deepEqual(changes(box), []);
});

test('a switch is refused when the loaded rules do not let ViaProxy there, whatever the file says', t => {
    const chain = rules => `table inet jarvis_egress {\n\tchain from_viaproxy {\n${rules}\t}\n}\n`;
    const drop = '\t\tcounter packets 3 bytes 180 drop\n';
    const accept = '\t\tip daddr 198.51.100.20 tcp dport 25570 accept\n';
    for (const loaded of [chain(drop), chain(drop + accept), chain(accept.replace('25570', '25571') + drop)]) {
        const box = container(t);
        flag(box, 'loaded', loaded);
        refused(box, ['switch', 'other-world'], /loaded rules do not let ViaProxy reach 198\.51\.100\.20:25570/);
        refused(box, ['switch', 'other-world', '--dry-run'], /loaded rules do not let/);
    }
    const box = container(t);
    flag(box, 'nft-list-fails');
    refused(box, ['switch', 'other-world'], /loaded rules do not let/);
});

test('a switch is refused when the guard does not pass the new config', t => {
    const box = container(t);
    stub(box.stubs, 'viaproxy-guard.sh', `! grep -q '${THERE}' "$2"`);
    refused(box, ['switch', 'other-world'], /new ViaProxy config does not pass the guard/);

    const open = container(t);
    edit(open.yml, 'bind-address: 127.0.0.1:25568', 'bind-address: 0.0.0.0:25568');
    refused(open, ['switch', 'other-world'], /does not pass the guard as it is/);
});

test('a switch is refused unless each file has exactly one place to change', t => {
    const cases = [
        ['yml', `address: ${HERE}`, `address: ${HERE}\n  address: ${HERE}`, /one address: directly under backend/],
        ['yml', `address: ${HERE}`, `"address": x\n  address: ${HERE}`, /address/],
        ['yml', `  address: ${HERE}\n`, '', /one address: directly under backend/],
        ['yml', `  address: ${HERE}`, `  nested:\n    address: ${HERE}`, /one address: directly under backend/],
        ['yml', 'backend:', 'upstream:', /one backend: section/],
        ['yml', 'advanced:', `backend:\n  address: ${HERE}\nadvanced:`, /one backend: section/],
        ['yml', `address: ${HERE}`, `address: ${HERE}\n    more`, /more than one line/],
        ['yml', `address: ${HERE}`, 'address: >', /not a plain value/],
        ['env', '"world": "test-world",', '"world": "test-world",\n  "world": "test-world",', /one "world"/],
        ['env', '  "world": "test-world",\n', '', /one "world"/],
        ['env', '"world": "test-world"', '"world":\n"test-world"', /not a string on the same line/],
        ['env', "SETTINGS_JSON='{", 'SETTINGS_JSON={', /not in single quotes/],
        ['env', "SETTINGS_JSON='{", "SETTINGS_JSON='{}'\nSETTINGS_JSON='{", /one SETTINGS_JSON/],
    ];
    for (const [file, from, to, why] of cases) {
        const box = container(t);
        edit(box[file], from, to);
        refused(box, ['switch', 'other-world'], why);
        assert.doesNotMatch(run(box, 'switch', 'other-world').stderr, /Steve/);
    }
    const box = container(t);
    const real = `${box.yml}-real`;
    writeFileSync(real, read(box.yml));
    rmSync(box.yml);
    symlinkSync(real, box.yml);
    refused(box, ['switch', 'other-world'], /is not a plain file/);
    refused(box, ['switch', 'no-such-world'], /not on file/);
});

function undone(box, before, done, why, { started }) {
    assert.equal(done.status, 1, done.stdout);
    assert.match(done.stderr, why);
    assert.match(done.stderr, /the switch was undone: .*Both files are as they were and the services are up again/);
    for (const path of [box.yml, box.env]) {
        const name = relative(box.root, path);
        assert.equal(read(path), before[name]);
        assert.deepEqual(copies(path).map(read), [before[name]]);
        assert.equal(statSync(path).mode & 0o777, 0o640);
    }
    assert.deepEqual(steps(box), [
        `stop jarvis ${HERE} test-world`,
        `reset-failed viaproxy ${THERE} other-world`,
        `restart viaproxy ${THERE} other-world`,
        ...started ? [`start jarvis ${THERE} other-world`] : [],
        `stop jarvis ${THERE} other-world`,
        `reset-failed viaproxy ${HERE} test-world`,
        `restart viaproxy ${HERE} test-world`,
        `start jarvis ${HERE} test-world`,
    ]);
    assert.doesNotMatch(done.stdout, /current world is now/);
}

test('a restart that fails puts both files back and restarts again', t => {
    const box = container(t);
    const before = tree(box);
    flag(box, 'restart-fails-once');
    undone(box, before, run(box, 'switch', 'other-world'), /did not restart/, { started: false });
});

test('a bot that does not come up puts both files back', t => {
    const box = container(t);
    const before = tree(box);
    flag(box, 'jarvis-fails-in', 'other-world');
    undone(box, before, run(box, 'switch', 'other-world'), /jarvis\.service is not active/, { started: true });
});

test('a bot that keeps restarting is put back, however often it is seen active', t => {
    const box = container(t);
    box.vars = { WORLD_WAIT_SECONDS: '3', WORLD_HOLD_SECONDS: '2' };
    const before = tree(box);
    flag(box, 'restarts-in', 'other-world');
    undone(box, before, run(box, 'switch', 'other-world'), /keeps restarting/, { started: true });
});

test('an interrupt during the wait undoes the switch', t => {
    const box = container(t);
    const before = tree(box);
    flag(box, 'signals', 'TERM');
    undone(box, before, run(box, 'switch', 'other-world'), /failed: it was interrupted/, { started: true });
});

test('a lost connection does not stop a switch half way', t => {
    const box = container(t);
    flag(box, 'signals', 'HUP PIPE');
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /the current world is now other-world/);
});

test('a switch waits for ViaProxy to listen', t => {
    const box = container(t);
    box.vars = { WORLD_WAIT_SECONDS: '5' };
    flag(box, 'deaf-for', '2');
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual(lines(box, 'looks'), ['3']);
});

test('a switch is undone when ViaProxy never listens', t => {
    const box = container(t);
    const before = tree(box);
    flag(box, 'deaf-for', '1000');
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 1, done.stdout);
    assert.match(done.stderr, /failed: ViaProxy does not listen on port 25568/);
    assert.match(done.stderr, /Both files are as they were, but the services did not come back/);
    assert.equal(read(box.yml), before['etc/viaproxy/viaproxy.yml']);
    assert.equal(read(box.env), before['etc/mindcraft/jarvis.env']);
});

test('a write that fails leaves nothing to put back, and the bot comes up again', t => {
    for (const file of ['yml', 'env']) {
        const box = container(t);
        const before = tree(box);
        flag(box, 'cannot-write', box[file]);
        const done = run(box, 'switch', 'other-world');
        assert.equal(done.status, 1, done.stdout);
        assert.match(done.stderr, /the switch was undone: cannot write .*the services are up again/);
        assert.doesNotMatch(done.stderr, /NOT UNDONE/);
        assert.equal(read(box.yml), before['etc/viaproxy/viaproxy.yml']);
        assert.equal(read(box.env), before['etc/mindcraft/jarvis.env']);
        assert.equal(steps(box).at(-1), `start jarvis ${HERE} test-world`);
    }
});

test('a file that cannot be put back leaves the bot stopped and says what to copy', t => {
    const box = container(t);
    flag(box, 'restart-fails-once');
    flag(box, 'then-cannot-write', box.yml);
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 1, done.stdout);
    assert.ok(done.stderr.includes(`NOT UNDONE. Copy by hand: ${copies(box.yml)[0]} to ${box.yml}; then restart`), done.stderr);
    assert.match(done.stderr, /stopped but still enabled, so a reboot or a deploy would start it on the mixed pair/);
    assert.doesNotMatch(done.stderr, /switch was undone/);
    // nothing is started after that stop
    assert.equal(steps(box).at(-1), `stop jarvis ${THERE} other-world`);
});

test('a failed switch leaves a bot stopped that was stopped before', t => {
    const box = container(t);
    const before = tree(box);
    flag(box, 'jarvis-stopped');
    flag(box, 'restart-fails-once');
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 1, done.stdout);
    assert.match(done.stderr, /Both files are as they were and viaproxy\.service is up again/);
    assert.match(done.stderr, /jarvis\.service is left stopped: it was not running before the switch\./);
    assert.match(done.stderr, /jarvis\.service is inactive/);
    assert.equal(read(box.yml), before['etc/viaproxy/viaproxy.yml']);
    assert.equal(read(box.env), before['etc/mindcraft/jarvis.env']);
    assert.equal(steps(box).at(-1), `restart viaproxy ${HERE} test-world`);
});

test('a switch that works says that it started a stopped bot', t => {
    const box = container(t);
    flag(box, 'jarvis-stopped');
    const done = run(box, 'switch', 'other-world');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /jarvis\.service was not running before the switch: it has been started/);
});

test('a failed switch does not start the bot on files that already disagreed', t => {
    for (const world of ['other-world', 'lost-world']) {
        const box = container(t);
        // ViaProxy at test-world's address, under another name
        edit(box.env, '"test-world"', `"${world}"`);
        const before = tree(box);
        flag(box, 'restart-fails-once');
        const done = run(box, 'switch', 'other-world');
        assert.equal(done.status, 1, done.stdout);
        assert.ok(done.stderr.includes('left stopped: the two files already disagreed before the switch: ' +
            `viaproxy.yml points at ${HERE}, jarvis.env names ${world} (`), done.stderr);
        assert.match(done.stderr, /still enabled, so a reboot or a deploy would start it on that pair/);
        assert.ok(!steps(box).some(step => step.startsWith('start')), steps(box).join('\n'));
        assert.equal(read(box.yml), before['etc/viaproxy/viaproxy.yml']);
        assert.equal(read(box.env), before['etc/mindcraft/jarvis.env']);
    }
});

test('a host name in viaproxy.yml is no disagreement: a failed switch starts the bot again', t => {
    const box = container(t);
    edit(box.yml, `address: ${HERE}`, 'address: game.example:25565');
    flag(box, 'restart-fails-once');
    const done = run(box, 'switch', 'other-world');
    assert.match(done.stderr, /the services are up again/);
    assert.equal(steps(box).at(-1), 'start jarvis game.example:25565 test-world');
});

test('only one run at a time', t => {
    const box = container(t);
    const lock = join(box.root, 'run/mindcraft-world.lock');
    const done = spawnSync('flock', [lock, 'bash', script, 'switch', 'other-world'],
        { encoding: 'utf8', timeout: 60000, env: environment(box) });
    assert.equal(done.status, 1);
    assert.match(done.stderr, /another run of world\.sh/);
    assert.deepEqual(changes(box), []);
});

test('world.sh checks the arguments before it connects, and runs the container half with sudo', t => {
    const box = container(t);
    stub(box.stubs, 'ssh', 'printf "%s\\n" "${@: -1}" >>"$STATE/ssh"; cat >"$STATE/piped"');
    // its own config folder, so that the workstation's real host.env is never read
    const env = { ...environment(box), XDG_CONFIG_HOME: box.state, MINDCRAFT_HOST: 'deploy@192.0.2.1' };
    const workstation = (...args) => spawnSync('bash', [repo('deploy/world.sh'), ...args], { encoding: 'utf8', env });

    const bad = [[], ['stop'], ['list', 'x'], ['add', 'new-world', 'game.example:25565'], ['add', 'a b', HERE],
        ['address', 'test-world'], ['address', 'test-world', 'game.example:25565'],
        ['remove', 'x;reboot'], ['switch', 'test-world', '--force']];
    for (const args of bad) assert.equal(workstation(...args).status, 1, args.join(' '));
    assert.throws(() => read(join(box.state, 'ssh')));

    assert.equal(workstation('switch', 'test-world', '--dry-run').status, 0);
    assert.equal(workstation('add', 'new-world', HERE).status, 0);
    assert.equal(workstation('address', 'new-world', THERE).status, 0);
    assert.equal(read(join(box.state, 'ssh')), 'sudo -n bash -s -- switch test-world --dry-run \n' +
        `sudo -n bash -s -- add new-world ${HERE} \nsudo -n bash -s -- address new-world ${THERE} \n`);
    assert.equal(read(join(box.state, 'piped')), read(script));
});
