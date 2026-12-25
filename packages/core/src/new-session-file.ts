/** What New chat remembers (`NewSessionMemory`), in a file of a host that has no settings file of its own for it. */

import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { EMPTY_NEW_SESSION_MEMORY, parseNewSessionMemory, type NewSessionMemory } from './new-session.ts';

export interface NewSessionMemoryStore {
  /** Never throws: what cannot be read is no memory. */
  read(): NewSessionMemory;
  write(memory: NewSessionMemory): void;
}

export function fileNewSessionMemory(file: string): NewSessionMemoryStore {
  return {
    read: () => {
      try {
        const memory = parseNewSessionMemory(JSON.parse(readFileSync(file, 'utf8')));
        return typeof memory === 'string' ? EMPTY_NEW_SESSION_MEMORY : memory;
      } catch {
        return EMPTY_NEW_SESSION_MEMORY;
      }
    },
    write: (memory) => {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(memory), { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, file);
    },
  };
}
