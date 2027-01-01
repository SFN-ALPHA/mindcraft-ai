// The commands this fork adds to upstream's, gathered here so that src/agent/commands/index.js needs only one hook.

import { templateCommands } from './templates.js';
import { memoryCommands } from './memory.js';
import { baseCommands } from './base.js';
import { accessCommands } from './access.js';
import { thinkingCommands } from './thinking.js';

export const forkCommands = [...templateCommands, ...memoryCommands, ...baseCommands, ...accessCommands,
    ...thinkingCommands];
