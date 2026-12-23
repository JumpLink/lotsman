/**
 * What a person picked in one chat, as data (ADR 0049): which options count as such a pick, what an opened
 * chat shows before its agent runs, and which session a record binds to.
 *
 * **Only the model and the effort.** The agent's `mode` says what it may do without asking; one that came
 * back from a record would be a stored permission (guardrail 1). So nothing here knows any other category,
 * and `cleanWanted` drops every other field.
 *
 * `AgentSession` owns the timing: when a pick is sent, when it waits, what a refusal does to it. Pure.
 */
import { RpcError } from '@lotsman/acp';
import type { AcpClient } from '@lotsman/acp/client';
import type { SessionConfigOption } from '@lotsman/acp/types';
import { cleanMcp, cleanWanted, isAgentChild, type SessionRecord } from '@lotsman/session';

import type { BoundSession } from './agent-session.ts';
import { withChoices } from './config-cache.ts';
import { projectConfigOptions } from './config.ts';
import { _, fmt } from './i18n.ts';
import { controlFor, resolveOffered, type WantedOptions } from './new-session.ts';

export type WantedField = keyof WantedOptions;

/** The order they are sent in: the effort levels on offer depend on the model. */
export const WANTED_FIELDS: readonly WantedField[] = ['model', 'effort'];

/**
 * Whether a value is the agent's "default" entry (Claude offers one for the model and one for the effort,
 * opencode for the effort). Picking it hands the choice back to the agent, so once applied it is forgotten.
 */
export const isAgentDefault = (value: string): boolean => value.toLowerCase() === 'default';

/** Which wish picking `controlId` is, or `null` for an option that is never kept. */
export function wantedFieldOf(
  options: readonly SessionConfigOption[] | null,
  controlId: string,
): WantedField | null {
  const controls = projectConfigOptions(options ? [...options] : null);
  return WANTED_FIELDS.find((field) => controlFor(controls, field)?.id === controlId) ?? null;
}

/**
 * The row of an opened chat whose agent does not run yet: what this agent last offered a new session, with
 * the person's wishes selected. **Model and effort only**: a pick here waits for the next prompt, and no
 * other option may wait on record.
 *
 * A wish the list lacks is added to it by its id. Another model has other effort levels, and a row that
 * showed the default in its place would read as a pick that was lost.
 */
export function waitingRow(
  cached: readonly SessionConfigOption[],
  wanted: WantedOptions,
): SessionConfigOption[] {
  const controls = projectConfigOptions([...cached]);
  const row: SessionConfigOption[] = [];
  for (const field of WANTED_FIELDS) {
    const control = controlFor(controls, field);
    const option = cached.find((candidate) => candidate.id === control?.id);
    if (!control || !option || option.type !== 'select') continue;
    const wish = wanted[field];
    if (wish === undefined) {
      row.push(option);
      continue;
    }
    const offered = resolveOffered(control, wish);
    row.push({
      ...option,
      currentValue: offered ?? wish,
      ...(offered === null ? { options: [...(option.options ?? []), { value: wish, name: wish }] } : {}),
    });
  }
  return row;
}

/** `record` as a chat binds it: its id, its folder, the agent that holds it and what was chosen for it. */
export function boundSession(record: SessionRecord): BoundSession {
  const wanted = cleanWanted(record.wanted);
  const mcp = cleanMcp(record.mcp);
  return {
    id: record.id,
    cwd: record.cwd,
    agent: record.agentSource ? { id: record.agent, source: record.agentSource } : { id: record.agent },
    ...(wanted ? { wanted } : {}),
    ...(isAgentChild(record) ? { agentChild: true as const } : {}),
    ...(record.supervised ? { supervised: true } : {}),
    ...(mcp ? { mcp } : {}),
  };
}

/** The row's caption for values the agent did not offer. Its own value is in use, and the row shows it. */
export function unofferedSentence(values: readonly string[]): string {
  return fmt(_('The agent does not offer {values}; its own choice is in use.'), {
    values: values.join(', '),
  });
}

/**
 * Put the wishes to an agent that just took the session over, for a caller without a controller
 * (`lotsman resume`). Returns the values it did not take; its own stand in their place.
 */
export async function applyWanted(
  client: AcpClient,
  sessionId: string,
  options: SessionConfigOption[] | null,
  wanted: WantedOptions,
): Promise<string[]> {
  const missed: string[] = [];
  let current = options;
  for (const field of WANTED_FIELDS) {
    const wish = wanted[field];
    if (wish === undefined) continue;
    const control = controlFor(projectConfigOptions(current), field);
    const value = resolveOffered(control, wish);
    if (!control || value === null) {
      missed.push(wish);
      continue;
    }
    if (control.currentValue === value) continue;
    try {
      const answer = await client.setConfigOption({ sessionId, configId: control.id, value });
      current = answer.configOptions ?? withChoices(current ?? [], new Map([[control.id, value]]));
    } catch (error) {
      if (!(error instanceof RpcError)) throw error;
      missed.push(wish);
    }
  }
  return missed;
}
