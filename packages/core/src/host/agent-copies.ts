/**
 * The agents' own copies of sessions, and their end (ADR 0055): `session/delete`, where the agent advertises it.
 *
 * **On a connection of its own, which does not say that Lotsman is an AIR client.** A chat's connection says so
 * (ADR 0016), and Claude's adapter (0.119) answers `session/delete` there by archiving the session and keeping
 * its transcript, unless the client says that it keeps a session index as well. Everybody else's is deleted.
 */

import { homedir } from 'node:os';

import { agentRefOf, type AgentRef, type SessionHead } from '@lotsman/session';

import { _ } from '../i18n.ts';
import type { RecordedResolution } from '../agents/resolve.ts';
import { withThrowawayAgent, type ThrowawayAgent } from '../options-probe.ts';
import type { AgentCopies } from './session-shelf.ts';

/** From spawn to the last answer. Short: a person waits in front of it. */
const AGENT_WAIT_MS = 30_000;

export interface AgentCopiesPorts {
  /** The agent on the account that holds the session (ADR 0056): another login does not know it. */
  readonly resolve: (agent: AgentRef) => RecordedResolution;
  readonly open?: ThrowawayAgent['open'];
  readonly timeoutMs?: number;
}

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const keyOf = (record: SessionHead): string =>
  JSON.stringify([record.agent, record.agentSource ?? 'host', record.agentAccount ?? null]);

export function agentCopies(ports: AgentCopiesPorts): AgentCopies {
  /** What each agent said. Kept for this process: an answer costs an agent start. */
  const known = new Map<string, Promise<boolean | null>>();

  const withAgent = <T>(
    record: SessionHead,
    work: Parameters<typeof withThrowawayAgent<T>>[1],
  ): Promise<T> => {
    const found = ports.resolve(agentRefOf(record));
    // Not `found.problem`: how to install it is no answer to why a copy stayed.
    if ('problem' in found) throw new Error(_('it is not installed here'));
    return withThrowawayAgent(
      {
        command: found.agent.command,
        // The session's own folder may be gone, and nothing runs in it.
        cwd: homedir(),
        timeoutMs: ports.timeoutMs ?? AGENT_WAIT_MS,
        ...(ports.open ? { open: ports.open } : {}),
      },
      work,
    );
  };

  const ask = async (record: SessionHead): Promise<boolean | null> => {
    try {
      return await withAgent(record, async (client) => client.supportsDeleteSession);
    } catch {
      known.delete(keyOf(record));
      return null;
    }
  };

  return {
    deletes: (record) => {
      const key = keyOf(record);
      const asked = known.get(key) ?? ask(record);
      known.set(key, asked);
      return asked;
    },
    remove: async (records) => {
      const kept = new Map<string, string>();
      const groups = new Map<string, SessionHead[]>();
      for (const record of records) groups.set(keyOf(record), [...(groups.get(keyOf(record)) ?? []), record]);
      await Promise.all(
        [...groups.values()].map(async (group) => {
          const waiting = new Set(group.map(({ id }) => id));
          try {
            await withAgent(group[0]!, async (client) => {
              for (const { id } of group) {
                try {
                  await client.deleteSession({ sessionId: id });
                } catch (error) {
                  kept.set(id, describe(error));
                }
                waiting.delete(id);
              }
            });
          } catch (error) {
            for (const id of waiting) kept.set(id, describe(error));
          }
        }),
      );
      return kept;
    },
  };
}
