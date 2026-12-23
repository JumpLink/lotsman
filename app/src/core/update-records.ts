/**
 * How the last update of each agent program went (ADR 0054): `agent-updates.json` in the state directory,
 * `0600`. Versions, a time and an outcome per program key; never a path, a command or an installer's words.
 */

import { join } from 'node:path';
import { readFileSync } from 'node:fs';

import type { UpdateRecord } from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';

const OUTCOMES: readonly string[] = ['updated', 'unchanged', 'broken', 'failed', 'reverted'];

export type UpdateRecords = Readonly<Record<string, UpdateRecord>>;

export function updateRecordsFile(stateDir: string): string {
  return join(stateDir, 'agent-updates.json');
}

/** What the file holds; an entry that does not read is left out, and so is a file that does not. */
export function readUpdateRecords(file: string): UpdateRecords {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
  const out: Record<string, UpdateRecord> = {};
  for (const [key, value] of Object.entries((parsed ?? {}) as Record<string, unknown>)) {
    const entry = value as Partial<UpdateRecord> | null;
    if (typeof entry?.at !== 'string' || Number.isNaN(Date.parse(entry.at))) continue;
    if (typeof entry.from !== 'string' || !OUTCOMES.includes(entry.outcome ?? '')) continue;
    out[key] = {
      at: entry.at,
      outcome: entry.outcome!,
      from: entry.from,
      to: typeof entry.to === 'string' ? entry.to : null,
      ...(entry.byItself === true ? { byItself: true as const } : {}),
      ...(entry.untold === true ? { untold: true as const } : {}),
      ...(typeof entry.tried === 'string' ? { tried: entry.tried } : {}),
    };
  }
  return out;
}

export function saveUpdateRecord(file: string, key: string, record: UpdateRecord): void {
  const next = { ...readUpdateRecords(file), [key]: record };
  writePrivateFile(file, `${JSON.stringify(next, null, 2)}\n`, 'agent-updates');
}

/** The person has read about these. A record that is newer than what was shown keeps its mark. */
export function markTold(file: string, keys: readonly string[], shown: UpdateRecords): void {
  const records = readUpdateRecords(file);
  const next = Object.entries(records).map(([key, record]): [string, UpdateRecord] => {
    if (!keys.includes(key) || record.at !== shown[key]?.at) return [key, record];
    const { untold: _told, ...rest } = record;
    return [key, rest];
  });
  writePrivateFile(file, `${JSON.stringify(Object.fromEntries(next), null, 2)}\n`, 'agent-updates');
}
