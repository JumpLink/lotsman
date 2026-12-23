/**
 * The ids of the agents this Lotsman saw end (ADR 0053), kept across restarts: what tells a process they left
 * behind from one of a running agent, or of another Lotsman. An id is a random number and says nothing else.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { onAgentEnd } from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';

/** Far more agents than a device sees between two restarts of the device itself. */
export const ENDED_KEPT = 2000;

const fileIn = (stateDir: string): string => join(stateDir, 'ended-agents.json');

/** Newest first. A missing or broken file is none, and then nothing can be ended. */
export function readEndedAgents(stateDir: string): readonly string[] {
  try {
    const value: unknown = JSON.parse(readFileSync(fileIn(stateDir), 'utf8'));
    if (!Array.isArray(value)) return [];
    return value.filter((id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id));
  } catch {
    return [];
  }
}

export function addEndedAgent(stateDir: string, id: string): void {
  const others = readEndedAgents(stateDir).filter((one) => one !== id);
  writePrivateFile(
    fileIn(stateDir),
    `${JSON.stringify([id, ...others].slice(0, ENDED_KEPT))}\n`,
    'ended-agents',
  );
}

/** Keep them from now on. Whoever starts agents calls it, before the first one. */
export function keepEndedAgents(stateDir: string, log: (line: string) => void): () => void {
  return onAgentEnd((id) => {
    try {
      addEndedAgent(stateDir, id);
    } catch (error) {
      log(`memory: an ended agent was not noted: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
