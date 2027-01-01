// fork: the name of a biome, from the list the server sends.
//
// A chunk holds biomes as numbers, which index the biome list the server sends when a client joins. Upstream looked
// the number up in minecraft-data's table for the client's version instead. Behind ViaProxy the two differ: a 26.4
// server's list has biomes that 26.1 lacks, sorted in among the others, and ViaBackwards passes the list on as it is,
// so most names came out wrong ("soul sand valley" for snowy slopes).
//
// mineflayer already keeps the server's list in bot.registry.biomes, which holds the static table until one arrives.

/**
 * @param {MinecraftBot} bot - from mineflayer's createBot.
 * @param {Vec3} position - a place in a loaded chunk.
 * @returns {string} the server's name for the biome there, without 'minecraft:', or 'unknown'.
 */
export function biomeNameAt(bot, position) {
    return bot.registry.biomes[bot.world.getBiome(position)]?.name ?? 'unknown';
}
