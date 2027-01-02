import { writeFileSync, readFileSync, mkdirSync, existsSync, openSync, fsyncSync, closeSync, renameSync, rmSync } from 'fs'; // fork: atomic save
import settings from './settings.js';
import { Compaction, usableSummary } from '../fork/history_compaction.js'; // fork: the summary off the turn
import { historyFile, worldTag } from '../fork/world_files.js'; // fork: a conversation is of one world


// fork: written beside the file and moved over it, so that a crash during a save leaves the old one whole
function replaceFile(file, text) {
    const temporary = `${file}.tmp`;
    try {
        const fd = openSync(temporary, 'w');
        try {
            writeFileSync(fd, text, 'utf8');
            fsyncSync(fd);
        } finally {
            closeSync(fd);
        }
        renameSync(temporary, file);
    } catch (error) {
        rmSync(temporary, { force: true });
        throw error;
    }
}

export class History {
    constructor(agent) {
        this.agent = agent;
        this.name = agent.name;
        this.memory_fp = historyFile(this.name); // fork: history/<world>.json with a world named, else memory.json
        this.full_history_fp = undefined;

        mkdirSync(`./bots/${this.name}/histories`, { recursive: true });

        this.turns = [];

        // Natural language memory as a summary of recent messages + previous memory
        this.memory = '';

        // Maximum number of messages to keep in context before saving chunk to memory
        this.max_messages = settings.max_messages;

        // Length the model is asked to keep its memory summary under
        this.max_memory_chars = settings.max_memory_chars ?? 4000;

        // Number of messages to remove from current history and save into memory
        const percent_to_compact = 0.75;
        this.summary_chunk_size = Math.floor(this.max_messages * percent_to_compact); 
        // chunking reduces expensive calls to promptMemSaving and appendFullHistory
        // and improves the quality of the memory summary
        this.compaction = new Compaction(this); // fork: it writes the summary when the model is not needed
    }

    // a turn is kept with the time it was added, for the records. The model gets its role and content only
    getHistory() { // expects an Examples object
        const turns = this.agent.access?.visible(this.turns) ?? this.turns; // fork: a guest's prompt holds their own only
        return turns.map(({ role, content }) => JSON.parse(JSON.stringify({ role, content })));
    }

    async summarizeMemories(turns, take = () => true) { // fork: take: removes what was summarised, or refuses
        console.log("Storing memories...");
        const new_memory = await this.agent.prompter.promptMemSaving(turns);
        if (!usableSummary(new_memory)) { // fork: nor is a failed request's sentence a summary
            console.warn('Memory summary came back empty, keeping the old memory.');
            return;
        }
        if (!take()) return; // fork: in the same tick as the memory changes, so no save sees one without the other
        this.memory = new_memory;

        // the model is asked for max_memory_chars. models tend to overshoot a little, and cutting right at the
        // limit they were given would lose the end of nearly every summary, which is the newest information
        const cutoff = Math.round(this.max_memory_chars * 1.5);
        if (this.memory.length > cutoff) {
            this.memory = this.memory.slice(0, cutoff);
            this.memory += `...(Memory truncated to ${cutoff} chars. Compress it more next time)`;
        }

        console.log("Memory updated to: ", this.memory);
    }

    async appendFullHistory(to_store) {
        if (this.full_history_fp === undefined) {
            const string_timestamp = new Date().toLocaleString().replace(/[/:]/g, '-').replace(/ /g, '').replace(/,/g, '_');
            this.full_history_fp = `./bots/${this.name}/histories/${string_timestamp}.json`;
            writeFileSync(this.full_history_fp, '[]', 'utf8');
        }
        try {
            const data = readFileSync(this.full_history_fp, 'utf8');
            let full_history = JSON.parse(data);
            full_history.push(...to_store);
            writeFileSync(this.full_history_fp, JSON.stringify(full_history, null, 4), 'utf8');
        } catch (err) {
            console.error(`Error reading ${this.name}'s full history file: ${err.message}`);
        }
    }

    async add(name, content, turn = null) { // fork: turn: the one that adds it, if a turn does
        const said = content; // fork: the archive keeps the speaker apart from the words
        let role = 'assistant';
        if (name === 'system') {
            role = 'system';
        }
        else if (name !== this.name) {
            role = 'user';
            content = `${name}: ${content}`;
        }
        // fork: whose words these are. What a guest's turn adds to the conversation is theirs too
        const by = role === 'user' ? name : turn?.kind === 'guest' ? turn.speaker : null;
        const entry = {role, content, time: Date.now()};
        this.agent.access?.mark(entry, by, turn); // fork: the guest who may be shown it again
        this.turns.push(entry);
        if (by) this.agent.access?.said(by, role === 'user' ? said : undefined); // fork: latest words; only a player's own
        this.agent.memory?.archiveTurn(role, name, said); // fork: long-term memory

        // fork: the summary is written later, one at a time (two at once started from the same old memory, and the
        // later one threw the other's away). Only a conversation at its bound is waited for, and not for the bot's own
        // words, which nobody is waiting behind
        this.compaction ??= new Compaction(this);
        await this.compaction.consider(role === 'assistant' ? null : turn);
    }

    async save() {
        try {
            const data = {
                memory: this.memory,
                turns: this.turns,
                self_prompting_state: this.agent.self_prompter.state,
                self_prompt: this.agent.self_prompter.isStopped() ? null : this.agent.self_prompter.prompt,
                // the timers that are running, with the time each was set at, so that a restart can start them again
                timers: (this.agent.timers ?? []).map(({ seconds, message, at }) => ({ seconds, message, at })),
                ...worldTag() // fork: whose world it is, so that no other one takes it over
            };
            replaceFile(this.memory_fp, JSON.stringify(data, null, 2)); // fork
            console.log('Saved memory to:', this.memory_fp);
        } catch (error) {
            console.error('Failed to save history:', error);
            throw error;
        }
    }

    load() {
        try {
            if (!existsSync(this.memory_fp)) {
                console.log('No memory file found.');
                return null;
            }
            const data = JSON.parse(readFileSync(this.memory_fp, 'utf8'));
            this.memory = data.memory || '';
            this.turns = data.turns || [];
            console.log('Loaded memory:', this.memory);
            return data;
        } catch (error) {
            console.error('Failed to load history:', error);
            throw error;
        }
    }

    clear() {
        this.turns = [];
        this.memory = '';
    }
}