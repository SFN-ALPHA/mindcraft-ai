// fork: end-of-tick packets, which mineflayer does not send.
//
// A Minecraft client tells the server when each of its ticks ends (the serverbound tick_end packet, in the protocol
// since 1.21.2). Servers up to 26.1 do nothing that matters with it. From 26.2 the server allows one position
// packet a client tick: a second one before a tick_end is answered with a kick, "Invalid move player packet
// received" (ServerGamePacketListenerImpl.handleMovePlayer, receivedPositionThisTick). mineflayer 4.39.0 never
// sends tick_end, so on such a server a bot is kicked at its second position packet, about a second after it joins.
//
// Two things are done about it. A tick_end is sent after every physics tick, as a client does. And since mineflayer
// also sends positions outside a physics tick (answering a teleport, or with physics switched off), no position
// packet is let out behind another without a tick_end between them.

const POSITION_PACKETS = new Set(['position', 'position_look']);

/**
 * Wraps a client's write so that two position packets never go out without a tick_end between them.
 * @param {function} write - the client's write(name, params).
 * @param {function} hasTickEnd - whether the protocol in use has the tick_end packet.
 * @returns {function} the write to use in its place.
 */
export function guardPositionWrites(write, hasTickEnd) {
    let position_sent = false; // a position packet has gone out since the last tick_end
    return (name, params) => {
        if (POSITION_PACKETS.has(name)) {
            if (position_sent && hasTickEnd()) write('tick_end', {});
            position_sent = true;
        } else if (name === 'tick_end') {
            position_sent = false;
        }
        return write(name, params);
    };
}

/**
 * Makes a bot send end-of-tick packets. Called once, by initBot.
 * @param {MinecraftBot} bot - from mineflayer's createBot.
 * @param {function} getData - the minecraft-data of the version the bot joined with, or null before it is known.
 */
export function sendTickEnds(bot, getData) {
    const hasTickEnd = () => !!getData()?.protocol?.play?.toServer?.types?.packet_tick_end;
    bot._client.write = guardPositionWrites(bot._client.write.bind(bot._client), hasTickEnd);
    bot.on('physicsTick', () => {
        if (hasTickEnd()) bot._client.write('tick_end', {});
    });
}
