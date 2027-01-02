// What was seen from a point, as data: the mobs, players and blocks named, within sight. Nothing here reacts to a
// sighting: what to do about it is the model's decision.

import { isHostile } from '../../utils/mcdata.js';
import { SIGHT } from './coverage.js';

export const MOST_WORDS = 10;
export const SIGHTINGS_KEPT = 200;
// the same thing this close to where it was seen before is the same sighting
const SAME = 5;
const MOST_BLOCKS = 128;
const GROUPS = ['hostiles', 'players'];

/** The words of a comma list. A word that names nothing is refused, so that a patrol does not watch for a typo. */
export function parseWatch(text, registry = null) {
    const words = [...new Set(String(text ?? '').split(',')
        .map(word => word.trim().toLowerCase().replace(/^minecraft:/, '').replace(/\s+/g, '_')).filter(Boolean))];
    if (words.length > MOST_WORDS) return { ok: false, error: `Watch for at most ${MOST_WORDS} things.` };
    const unknown = registry ? words.filter(word => !GROUPS.includes(word)
        && !registry.blocksByName?.[word] && !registry.entitiesByName?.[word]) : [];
    if (unknown.length > 0)
        return { ok: false, error: `I know nothing called ${unknown.join(' or ')}. Watch for hostiles, players, or the names of blocks and mobs, like diamond_ore or villager.` };
    return { ok: true, words };
}

const cellOf = ({ x, y, z }) => ({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });

/** The things in sight now that one of the words names, as { what, at, id? }. */
export function lookAround(bot, words, { sight = SIGHT } = {}) {
    const here = bot.entity.position;
    const near = (p) => Math.hypot(p.x - here.x, p.y - here.y, p.z - here.z) <= sight;
    const things = [];
    for (const entity of Object.values(bot.entities ?? {})) {
        if (entity === bot.entity || !entity?.position || !near(entity.position)) continue;
        const player = entity.type === 'player';
        const wanted = words.includes(entity.name) || (player && words.includes('players'))
            || (words.includes('hostiles') && isHostile(entity));
        // a player who logs in again is a new entity, so the name tells who it is
        if (wanted) things.push({ what: player ? `player ${entity.username}` : entity.name,
            at: cellOf(entity.position), id: player ? entity.username : entity.id });
    }
    const ids = words.map(word => bot.registry?.blocksByName?.[word]?.id).filter(id => id !== undefined);
    if (ids.length > 0)
        for (const position of bot.findBlocks({ matching: ids, maxDistance: sight, count: MOST_BLOCKS })) {
            const block = bot.blockAt(position);
            if (block) things.push({ what: block.name, at: cellOf(position) });
        }
    return things;
}

const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/**
 * Adds what was just seen to the sightings, as { what, count, at, when }, and answers those that are new. The same
 * thing at about the same place, or the same mob wherever it has got to, only gets a later time.
 */
export function addSightings(sightings, things, when) {
    const counts = new Map();
    const fresh = [];
    for (const { what, at, id } of things) {
        let sighting = sightings.find(s => s.what === what && ((id !== undefined && s.id === id) || apart(s.at, at) <= SAME));
        if (!sighting) {
            if (sightings.length >= SIGHTINGS_KEPT) continue;
            sighting = { what, count: 0, at, when, ...(id !== undefined && { id }) };
            sightings.push(sighting);
            fresh.push(sighting);
        }
        // a mob is where it was last seen. A patch of blocks keeps its first place, or it would creep along the patch
        if (id !== undefined) sighting.at = at;
        sighting.when = when;
        counts.set(sighting, (counts.get(sighting) ?? 0) + 1);
    }
    // seen from further off, less of a patch is in sight, so the most seen at once stands
    for (const [sighting, count] of counts) sighting.count = Math.max(sighting.count, count);
    return fresh;
}

export const sightingLine = ({ what, count, at }) => `${count > 1 ? `${count} ` : ''}${what} at (${at.x}, ${at.y}, ${at.z})`;
