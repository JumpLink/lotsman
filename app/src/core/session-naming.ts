/**
 * Naming a session its agent did not name (ADR 0039): pick the naming agent from the setting, give it
 * the opening of the conversation as a headless job, and hand back what it answered, checked.
 *
 * The job (`runJob`) has no tools: no MCP servers, every permission request declined, and an empty
 * temporary folder as its working directory. Free hosted models are refused, on top of any policy the
 * host sets (ADR 0039 point 5). Nothing here writes; the caller keeps the answer with `withNaming`.
 */

import {
  DEFAULT_NAMING,
  NAMING_SCHEMA,
  denyFreeHostedModels,
  modelAllowed,
  namingPrompt,
  onlyTheList,
  parseNaming,
  projectConfigOptions,
  resolveOffered,
  runJob,
  type ConfigControl,
  type AgentCommand,
  type JobOptions,
  type JobResult,
  type ModelPolicy,
  type Naming,
  type NamingSetting,
} from '@lotsman/core';
import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  agentRefOf,
  needsNaming,
  type AgentRef,
  type AgentSource,
  type SessionRecord,
} from '@lotsman/session';

/** A naming job is short; one that takes longer than this is given up, and the session stays unnamed. */
export const NAMING_TIMEOUT_MS = 60_000;

export interface NamingDeps {
  readonly setting: NamingSetting | undefined;
  /** The command for an agent, as a chat would start it; `null` when it is not available here. */
  readonly resolve: (
    agentId: string,
    source: AgentSource | undefined,
    account?: string,
  ) => Promise<AgentCommand | null>;
  /** The model a session's own agent runs on now, for `{ agent: 'session' }`; `null` when not known. */
  readonly sessionModel: (sessionId: string) => string | null;
  /** The host's own policy, applied on top of the refusal of free hosted models. */
  readonly modelPolicy?: ModelPolicy;
  /** A fresh empty folder, and its removal. */
  readonly tempDir: () => string;
  readonly removeDir: (dir: string) => void;
  readonly run?: <T>(options: JobOptions<T>) => Promise<JobResult<T>>;
  /** Where a reason for giving up goes, so a naming agent that always fails is not silent. */
  readonly log?: (line: string) => void;
}

/** The first prompt and the answer to it: the leading agent lines after the first user line, joined. */
export function openingOf(record: SessionRecord): { prompt: string; answer: string } | null {
  const first = record.turns.findIndex((turn) => turn.kind === 'user');
  if (first < 0) return null;
  const prompt = record.turns[first]?.text ?? '';
  const parts: string[] = [];
  for (const turn of record.turns.slice(first + 1)) {
    if (turn.kind === 'agent') parts.push(turn.text);
    else if (turn.kind === 'user') break;
  }
  const answer = parts.join('').trim();
  return prompt.trim() === '' || answer === '' ? null : { prompt, answer };
}

/** Which agent and model name this session, or `null` when naming is off. */
export function namingAgentOf(
  record: SessionRecord,
  setting: NamingSetting,
  sessionModel: (sessionId: string) => string | null,
): (AgentRef & { model: string | undefined }) | null {
  if (setting.agent === 'off') return null;
  if (setting.agent === 'session') {
    const model = sessionModel(record.id) ?? undefined;
    // On its own account too: the opening of a chat goes to no other subscription.
    return { ...agentRefOf(record), model };
  }
  return { id: setting.agent, model: 'model' in setting ? setting.model : undefined };
}

/**
 * Name `record`, or `null`: naming off, nothing to name yet, the agent not available, a refused model,
 * or a job that failed. Never throws; a failure leaves the session as it was (ADR 0039 point 1).
 */
export async function nameSession(record: SessionRecord, deps: NamingDeps): Promise<Naming | null> {
  if (!needsNaming(record)) return null;
  const opening = openingOf(record);
  if (!opening) return null;
  const agent = namingAgentOf(record, deps.setting ?? DEFAULT_NAMING, deps.sessionModel);
  if (!agent) return null;
  const giveUp = (why: string): null => {
    deps.log?.(`lotsman: session ${record.id} stays unnamed — ${why}`);
    return null;
  };
  const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error));
  let command: AgentCommand | null;
  try {
    command = await deps.resolve(agent.id, agent.source, agent.account);
  } catch (error) {
    return giveUp(`agent ${agent.id}: ${reason(error)}`);
  }
  if (!command) return giveUp(`agent ${agent.id} is not available here`);
  const host = deps.modelPolicy;
  const policy: ModelPolicy = (model) =>
    modelAllowed(denyFreeHostedModels, model) && modelAllowed(host, model) ? 'allow' : 'deny';
  let dir: string | null = null;
  try {
    dir = deps.tempDir();
    const hold = onlyTheList(command, dir);
    const result = await (deps.run ?? runJob)({
      command,
      cwd: dir,
      prompt: namingPrompt(opening),
      schema: NAMING_SCHEMA,
      parse: parseNaming,
      modelPolicy: policy,
      mcpServers: [],
      mcpHold: hold,
      timeoutMs: NAMING_TIMEOUT_MS,
      ...(agent.model !== undefined ? { model: agent.model } : {}),
    });
    return result.value;
  } catch (error) {
    return giveUp(reason(error));
  } finally {
    try {
      if (dir !== null) deps.removeDir(dir);
    } catch {
      // a temp folder left behind is not worth a failure
    }
  }
}

/** An agent Preferences offers for naming, with the options it last answered (`null`: not yet). */
export interface NamingAgent {
  readonly id: string;
  readonly label: string;
  readonly options: readonly SessionConfigOption[] | null;
}

function modelControl(agent: NamingAgent): ConfigControl | null {
  const controls = projectConfigOptions(agent.options ? [...agent.options] : null);
  return controls.find((control) => control.kind === 'select' && control.category === 'model') ?? null;
}

/**
 * The model id `agent` offers for what the person typed, matched like a start's model (`resolveOffered`);
 * `null` when it offers no such model. Kept as typed while the agent has not said what it offers.
 */
export function namingModelOf(agent: NamingAgent, wish: string): string | null {
  const control = modelControl(agent);
  return control === null ? wish : resolveOffered(control, wish);
}

/** The name of the model a naming job on `agent` would use: `model`, else the agent's default; `null` when unknown. */
export function namingModelName(agent: NamingAgent, model?: string): string | null {
  const control = modelControl(agent);
  if (control?.kind !== 'select') return model ?? null;
  const id = model ?? control.currentValue;
  return control.values.find((value) => value.value === id)?.name ?? id;
}
