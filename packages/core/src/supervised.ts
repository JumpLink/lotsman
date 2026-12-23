/**
 * A supervised session (ADR 0053): one that Lotsman may start by itself, so every act in it needs a person's
 * yes. Always Manual, no "always", only the servers its host names, for as long as the session exists.
 *
 * **Lotsman's gate alone is not enough.** It answers what the agent asks, and an agent in a mode of its own that
 * asks nothing never reaches it (Claude starts in Auto when nothing else is set). So this table names the agents
 * that can be told to ask, and how. An agent that is not in it runs no supervised session.
 */

import type { RequestPermissionRequest } from '@lotsman/acp/types';

import { AGENT_MODE_CATEGORY } from './composer-menu.ts';
import type { ConfigControl } from './config.ts';
import { STAND_IN_AGENT_ID } from './agents/dev-agent.ts';

interface AskingAgent {
  /** The value of the agent's own mode option that asks before it acts. Absent: it has no other. */
  readonly mode?: string;
  /** The SDK options that open its session without the person's stored rules, hooks and servers. */
  readonly options?: Readonly<Record<string, unknown>>;
}

const ASKING: ReadonlyMap<string, AskingAgent> = new Map<string, AskingAgent>([
  [
    'claude',
    {
      mode: 'default',
      options: { settingSources: [], strictMcpConfig: true, allowDangerouslySkipPermissions: false },
    },
  ],
  [STAND_IN_AGENT_ID, {}],
]);

export const canSupervise = (agentId: string): boolean => ASKING.has(agentId);

/** What `sessionMeta` puts into every call that opens its session. */
export const supervisedOptions = (agentId: string): Readonly<Record<string, unknown>> =>
  ASKING.get(agentId)?.options ?? {};

/**
 * The mode option to move to the value that asks, `null` when it is there already or the agent has none.
 * `'unknown'`: it has such modes and does not show them, so it cannot be held to one.
 */
export function modeToSet(
  agentId: string,
  controls: readonly ConfigControl[],
): { readonly control: ConfigControl; readonly value: string } | 'unknown' | null {
  const value = ASKING.get(agentId)?.mode;
  if (value === undefined) return null;
  const control = controls.find((one) => one.category === AGENT_MODE_CATEGORY);
  if (!control) return 'unknown';
  return control.currentValue === value ? null : { control, value };
}

/** The question with the answers for this one time only. Any other kind, also one unknown here, is left out. */
export const onceOnly = (request: RequestPermissionRequest): RequestPermissionRequest => ({
  ...request,
  options: (request.options ?? []).filter(({ kind }) => kind === 'allow_once' || kind === 'reject_once'),
});
