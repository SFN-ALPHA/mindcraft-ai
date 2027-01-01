// jarvis.service's check of SETTINGS_JSON before the bot starts. Installed by install.sh.
// main.js only logs a value it cannot parse, and runs on the defaults of settings.js: another server, and
// load_memory off, so that the first message writes over the bot's memory.
'use strict';

const port = 25568;

function problems(text) {
    if (!text) return ['SETTINGS_JSON is not set'];
    let settings;
    try { settings = JSON.parse(text); }
    catch (err) { return [`SETTINGS_JSON is not valid JSON: ${err.message}`]; }
    if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return ['SETTINGS_JSON is not a JSON object'];
    const found = [];
    if (settings.host !== '127.0.0.1') found.push('host must be "127.0.0.1"');
    if (settings.port !== port) found.push(`port must be ${port}`);
    if (settings.load_memory !== true) found.push('load_memory must be true');
    if (typeof settings.world !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,47}$/.test(settings.world)) {
        found.push('world must name the world: up to 48 of a-z, 0-9, _ and -, starting with a letter or digit');
    }
    const version = settings.minecraft_version;
    if (typeof version !== 'string' || !version || version === 'auto') found.push('minecraft_version must name a version, not "auto"');
    const players = settings.only_chat_with;
    if (!Array.isArray(players) || !players.length || !players.every(name => typeof name === 'string' && name)) {
        found.push('only_chat_with must list at least one player');
    }
    return found;
}

const found = problems(process.env.SETTINGS_JSON);
for (const problem of found) console.error(`jarvis.env: ${problem}`);
process.exitCode = found.length ? 1 : 0;
