/**
 * The agents' last-offered options, in one JSON file under the XDG cache directory.
 *
 * **A cache, not settings.** It holds what an agent reported (ids, names, descriptions, categories,
 * possible values, its chosen values) so a new chat can show them before the agent starts. Nothing in it
 * is secret and nothing in it is read back as a decision: the agent's next answer replaces it. Losing
 * the file costs one empty row until the next chat has talked to the agent.
 *
 * Never throws: a missing, unreadable or corrupt file reads as "nothing cached", and a failed write is
 * reported to the caller, which only logs it.
 */
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { SessionConfigOption } from '@lotsman/acp/types';
import { sanitizeCachedOptions, type ConfigCache } from '@lotsman/core';

type Stored = Record<string, unknown>;

function readAll(file: string): Stored {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

export function fileConfigCache(file: string): ConfigCache {
  return {
    read: (agentId) => sanitizeCachedOptions(readAll(file)[agentId]),
    write: (agentId, options: readonly SessionConfigOption[]) => {
      const all = readAll(file);
      all[agentId] = options;
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(all), { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, file);
    },
  };
}
