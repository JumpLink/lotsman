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
  /** Further accounts of its agent that have a file of the session: the ones it was on before it moved. */
  readonly alsoOn?: (record: SessionHead) => readonly AgentRef[];
  readonly open?: ThrowawayAgent['open'];
  readonly timeoutMs?: number;
}

const describe = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const keyOf = ({ id, source, account }: AgentRef): string =>
  JSON.stringify([id, source ?? 'host', account ?? null]);

export function agentCopies(ports: AgentCopiesPorts): AgentCopies {
  /** What each agent said. Kept for this process: an answer costs an agent start. */
  const known = new Map<string, Promise<boolean | null>>();

  const withAgent = <T>(agent: AgentRef, work: Parameters<typeof withThrowawayAgent<T>>[1]): Promise<T> => {
    const found = ports.resolve(agent);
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

  const ask = async (agent: AgentRef): Promise<boolean | null> => {
    try {
      return await withAgent(agent, async (client) => client.supportsDeleteSession);
    } catch {
      known.delete(keyOf(agent));
      return null;
    }
  };

  return {
    deletes: (record) => {
      const agent = agentRefOf(record);
      const key = keyOf(agent);
      const asked = known.get(key) ?? ask(agent);
      known.set(key, asked);
      return asked;
    },
    remove: async (records) => {
      const kept = new Map<string, string>();
      const groups = new Map<string, { readonly agent: AgentRef; readonly ids: string[] }>();
      for (const record of records)
        for (const agent of [agentRefOf(record), ...(ports.alsoOn?.(record) ?? [])]) {
          const group = groups.get(keyOf(agent)) ?? { agent, ids: [] };
          group.ids.push(record.id);
          groups.set(keyOf(agent), group);
        }
      await Promise.all(
        [...groups.values()].map(async ({ agent, ids }) => {
          const waiting = new Set(ids);
          try {
            await withAgent(agent, async (client) => {
              for (const id of ids) {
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
