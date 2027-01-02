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
import {
  agentRefOf,
  cleanFolderNews,
  cleanMcp,
  cleanWanted,
  isAgentChild,
  type SessionRecord,
} from '@lotsman/session';

import type { BoundSession } from './agent-session.ts';
import { unansweredAtEnd } from './delivery.ts';
import { withChoices } from './config-cache.ts';
import { projectConfigOptions } from './config.ts';
import { _, fmt } from './i18n.ts';
import { controlFor, resolveOffered, type WantedOptions } from './new-session.ts';

export type WantedField = keyof WantedOptions;

/** The order they are sent in: the effort levels on offer depend on the model. */
export const WANTED_FIELDS: readonly WantedField[] = ['model', 'effort'];

/** Which wish picking `controlId` is, or `null` for an option that is never kept. */
export function wantedFieldOf(
  options: readonly SessionConfigOption[] | null,
  controlId: string,
): WantedField | null {
  const controls = projectConfigOptions(options ? [...options] : null);
  return WANTED_FIELDS.find((field) => controlFor(controls, field)?.id === controlId) ?? null;
}

/** The model and effort an agent's answer says are in use. What a record keeps of it (`SessionRecord.reported`). */
export function reportedIn(options: readonly SessionConfigOption[] | null | undefined): WantedOptions {
  const controls = projectConfigOptions(options ? [...options] : null);
  const out: { model?: string; effort?: string } = {};
  for (const field of WANTED_FIELDS) {
    const value = controlFor(controls, field)?.currentValue;
    if (typeof value === 'string') out[field] = value;
  }
  return out;
}

/** The row of a chat whose agent does not run yet. */
/** Whether an agent that offered `options` has that model, by its id or a name `resolveOffered` knows. */
export function offersModel(options: readonly SessionConfigOption[], model: string): boolean {
  return resolveOffered(controlFor(projectConfigOptions([...options]), 'model'), model) !== null;
}

export interface WaitingRow {
  readonly options: SessionConfigOption[];
  /** The controls whose value nobody knows. Their `currentValue` is what a new chat starts with. */
  readonly unknown: ReadonlySet<string>;
}

/**
 * The row of an opened chat whose agent does not run yet: the values this agent last offered a new session,
 * with this chat's own selected. That is what the person picked, else what the agent last reported for it.
 * With neither, the value is `unknown`: the list's own current one is a new chat's, not this one's. **Model
 * and effort only**: a pick here waits for the next prompt, and no other option may wait on record.
 *
 * A value the list lacks is added to it by its id. Another model has other effort levels, and a row that
 * showed the default in its place would read as a pick that was lost.
 */
export function waitingRow(
  cached: readonly SessionConfigOption[],
  wanted: WantedOptions,
  reported: WantedOptions = {},
): WaitingRow {
  const controls = projectConfigOptions([...cached]);
  const options: SessionConfigOption[] = [];
  const unknown = new Set<string>();
  // The effort was reported for the model of that time; another one starts on a level of its own.
  const sameModel = wanted.model === undefined || wanted.model === reported.model;
  for (const field of WANTED_FIELDS) {
    const control = controlFor(controls, field);
    const option = cached.find((candidate) => candidate.id === control?.id);
    if (!control || !option || option.type !== 'select') continue;
    const value = wanted[field] ?? (field === 'model' || sameModel ? reported[field] : undefined);
    if (value === undefined) {
      // The agent reported a model and no effort: that model has none to show.
      if (field === 'effort' && sameModel && reported.model !== undefined) continue;
      unknown.add(option.id);
      options.push(option);
      continue;
    }
    const offered = resolveOffered(control, value);
    options.push({
      ...option,
      currentValue: offered ?? value,
      ...(offered === null ? { options: [...(option.options ?? []), { value, name: value }] } : {}),
    });
  }
  return { options, unknown };
}

/** `record` as a chat binds it: its id, its folder, the agent that holds it and what was chosen for it. */
export function boundSession(record: SessionRecord): BoundSession {
  const wanted = cleanWanted(record.wanted);
  const reported = cleanWanted(record.reported);
  const mcp = cleanMcp(record.mcp);
  const unanswered = unansweredAtEnd(record.turns);
  const folderNews = cleanFolderNews(record.folderNews);
  return {
    id: record.id,
    cwd: record.cwd,
    agent: agentRefOf(record),
    ...(wanted ? { wanted } : {}),
    ...(reported ? { reported } : {}),
    ...(isAgentChild(record) ? { agentChild: true as const } : {}),
    ...(record.supervised ? { supervised: true } : {}),
    ...(record.hostOnly ? { hostOnly: true } : {}),
    ...(mcp ? { mcp } : {}),
    ...(unanswered.length > 0 ? { unanswered } : {}),
    ...(folderNews ? { folderNews } : {}),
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
 * (`lotsman resume`). `missed` are the values it did not take; its own stand in their place, in `options`.
 */
export async function applyWanted(
  client: AcpClient,
  sessionId: string,
  options: SessionConfigOption[] | null,
  wanted: WantedOptions,
): Promise<{ readonly missed: string[]; readonly options: SessionConfigOption[] | null }> {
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
  return { missed, options: current };
}
