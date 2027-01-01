// jarvis.service loads this before main.js (node --require). main.js lets SETTINGS_JSON win over --profiles, and
// a jarvis.env installed earlier names /etc/mindcraft/jarvis.json there, which is no longer a whole profile.
// A deploy never edits jarvis.env, so the entry is dropped here.
'use strict';

function dropProfiles(env) {
    let settings;
    try { settings = JSON.parse(env.SETTINGS_JSON); }
    catch { return false; } // check-settings.cjs has already refused it
    if (!settings || typeof settings !== 'object' || !('profiles' in settings)) return false;
    delete settings.profiles;
    env.SETTINGS_JSON = JSON.stringify(settings);
    return true;
}

module.exports = { dropProfiles };

if (dropProfiles(process.env)) {
    console.log('jarvis.env: "profiles" in SETTINGS_JSON is ignored, because jarvis.service sets the profile');
}
