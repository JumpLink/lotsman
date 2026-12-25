/**
 * The agents' last-offered options, in one JSON file. Where it is, is the host's (`AgentSetup`).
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

import { sanitizeCachedOptions, type ProbeStore } from './config-cache.ts';

type Stored = Record<string, unknown>;

/** An entry is `{ version, options }`; a plain list is one written before versions were kept. */
function entryOf(raw: unknown): { version: string | null; options: unknown } | null {
  if (Array.isArray(raw)) return { version: null, options: raw };
  if (typeof raw !== 'object' || raw === null) return null;
  const { version, options } = raw as { version?: unknown; options?: unknown };
  return { version: typeof version === 'string' ? version : null, options };
}

function readAll(file: string): Stored {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

export function fileConfigCache(file: string): ProbeStore {
  const store = (agentId: string, options: readonly SessionConfigOption[], version: string | null): void => {
    const all = readAll(file);
    all[agentId] = { version, options };
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(all), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, file);
  };
  const entry = (agentId: string) => entryOf(readAll(file)[agentId]);
  return {
    read: (agentId) => sanitizeCachedOptions(entry(agentId)?.options),
    // A chat's answer does not say which version gave it: the probe's mark stays.
    write: (agentId, options) => store(agentId, options, entry(agentId)?.version ?? null),
    probed: (agentId) => {
      const found = entry(agentId);
      return found ? { version: found.version } : null;
    },
    writeProbed: store,
  };
}
