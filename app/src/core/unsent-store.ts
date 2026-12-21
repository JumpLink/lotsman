/**
 * What a person typed or queued and has not sent, per session, so a restart or a crash does not lose it.
 * The window rewrites it as it changes and reads it once at start; the words come back into the entry and
 * are never sent by themselves. Text only: pictures are not written anywhere (ADR 0028).
 */

import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { writePrivateFile } from './private-file.ts';

export function unsentFile(stateDir: string): string {
  return join(stateDir, 'unsent.json');
}

/** Session id to text; empty when the file is missing or damaged. */
export function readUnsent(stateDir: string): Map<string, string> {
  try {
    const value: unknown = JSON.parse(readFileSync(unsentFile(stateDir), 'utf8'));
    if (typeof value !== 'object' || value === null) return new Map();
    return new Map(
      Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    return new Map();
  }
}

export function writeUnsent(stateDir: string, unsent: ReadonlyMap<string, string>): void {
  if (unsent.size === 0) rmSync(unsentFile(stateDir), { force: true });
  else writePrivateFile(unsentFile(stateDir), `${JSON.stringify(Object.fromEntries(unsent))}\n`, 'unsent');
}

/**
 * `kept` (words not yet put back into a chat) with what each built chat holds now laid over it. An empty
 * chat changes nothing: words put back have left `kept`, and words still in `kept` were never in its entry.
 */
export function collectUnsent(
  kept: ReadonlyMap<string, string>,
  chats: readonly { readonly sessionId: string | null; readonly text: string }[],
): Map<string, string> {
  const all = new Map(kept);
  for (const { sessionId, text } of chats) {
    if (sessionId !== null && text.trim() !== '') all.set(sessionId, text);
  }
  return all;
}
