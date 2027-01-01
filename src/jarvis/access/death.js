// A death message names the weapon, and a creature by whatever its name tag says. Both are text somebody chose, and
// the message reaches the model on the bot's own turn, so it is written again from the parts that are not.

/**
 * @param {string} name - the bot's, who died.
 * @param {{translate?: string, with?: any[]}} message - the game's death message.
 * @param {Object<string, string>} language - the game's texts by key.
 * @param {string[]} players - who is in the game: the only names of their own choosing that are passed on.
 * @returns {string} who killed it and how.
 */
export function plainDeathMessage(name, message, language, players = []) {
    // a weapon is named by the key ending in .item
    const key = String(message?.translate ?? '').replace(/\.item$/, '');
    const killer = message?.with?.[1];
    let template = language?.[key];
    // a few weapon messages have their killer only in the one for being chased by a player
    if (killer && !template?.includes('%2$s')) template = language?.[`${key}.player`] ?? template;
    if (!template) return `${name} died.`;
    // a kind of creature, or a player who is there
    const who = killer?.translate?.startsWith('entity.') || players.includes(String(killer)) ? String(killer)
        : 'a creature with a name of its own';
    const said = template.replace('%1$s', () => name).replace('%2$s', () => who);
    return said.includes('%') ? `${name} died.` : said;
}
