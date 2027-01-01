// A profile's conversing_context is the part of the prompt that changes every turn. It is sent after the
// conversation, so the system prompt stays identical and the server does not evaluate it again.

const PER_TURN = ['$STATS', '$INVENTORY', '$ACTION', '$EXAMPLES', '$SELF_PROMPT', '$RECALL'];

export function warnPerTurnPlaceholders(profile, warn = console.warn) {
    if (!profile.conversing_context) return;
    const found = PER_TURN.filter(placeholder => profile.conversing.includes(placeholder));
    if (found.length)
        warn(`Profile "${profile.name}" has ${found.join(', ')} in conversing, so the system prompt changes every turn. Move them to conversing_context.`);
}

// The turns to send, with the context last. They are copies, as strictFormat edits the objects it is given
// (it merges the context into a last user turn). The role is system because it is not something a player said:
// strictFormat, which most backends use, sends it as a user turn starting "SYSTEM: ", the same as the system
// turns already in the history, and the backends that send turns unchanged accept a system turn.
export function withContext(turns, context) {
    return [...turns.map(turn => ({ ...turn })), { role: 'system', content: context }];
}

// what was sent besides the conversation, for the log and the MindServer page
export function describeSent(systemPrompt, context) {
    if (context === null) return systemPrompt;
    return `${systemPrompt}\n\n--- sent after the conversation ---\n${context}`;
}
