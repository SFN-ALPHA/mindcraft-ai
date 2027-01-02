// The commands this fork adds to upstream's, gathered here so that src/agent/commands/index.js needs only one hook.

import { templateCommands } from './templates.js';
import { memoryCommands } from './memory.js';
import { baseCommands } from './base.js';
import { accessCommands } from './access.js';
import { storageCommands } from './storage.js';
import { thinkingCommands } from './thinking.js';
import { studyCommands } from './study.js';
import { buildCommands } from './build.js';
import { supplyCommands } from './supply.js';
import { patrolCommands } from './patrol.js';

export const forkCommands = [...templateCommands, ...memoryCommands, ...baseCommands, ...accessCommands,
    ...thinkingCommands, ...studyCommands, ...buildCommands, ...storageCommands,
    ...supplyCommands, ...patrolCommands];
