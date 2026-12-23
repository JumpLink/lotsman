/**
 * Adding a message to a running turn: `_session/steering` (ADR 0037).
 *
 * An extension opencode, pi-acp and `claude-agent-acp` share until ACP has mid-turn steering of its own.
 * **Not in `methods.ts`**, because that table mirrors the schema and `check-schema.mjs` holds it to that.
 *
 * The capability is the agent's top-level `_meta.steering.supported`, the second `_meta` value lotsman
 * reads (guardrail 4): a boolean, read in this one place, anything but `true` is "no".
 *
 * **`idleBehavior: 'promptRequired'` is always sent.** Without it an agent with no running turn starts
 * one that no `session/prompt` belongs to, so nothing would ever tell lotsman that it ended.
 */

import type { ContentBlock, InitializeResponse, Meta, SessionId } from './types.ts';

export const STEER_METHOD = '_session/steering';

/** What lotsman writes into every steering request. */
export const STEER_META: Meta = { steering: { idleBehavior: 'promptRequired' } };

/** The same, asking for the running command of `toolCallId` to go on in the background meanwhile. */
export function steerBackgroundMeta(toolCallId: string): Meta {
  return { ...STEER_META, lotsman: { background: toolCallId } };
}

export interface SteerRequest {
  readonly sessionId: SessionId;
  readonly prompt: ContentBlock[];
}

/**
 * `injected`: the agent has the message. `promptRequired`: no turn was running, nothing was taken and
 * the message goes out as an ordinary prompt. `failed`: the agent said it could not take it.
 */
export type SteerOutcome = 'injected' | 'promptRequired' | 'failed';

/** Whether the `initialize` answer offers steering. */
export function offersSteering(answer: InitializeResponse | undefined): boolean {
  const steering = (answer?._meta as Record<string, unknown> | null | undefined)?.['steering'];
  return (
    typeof steering === 'object' &&
    steering !== null &&
    (steering as Record<string, unknown>)['supported'] === true
  );
}

/**
 * Whether the message can send a running command to the background. The key is lotsman's own, written into
 * the answer by what it loads into Claude's adapter (`claude-background.ts`), never by an agent.
 */
export function offersBackground(answer: InitializeResponse | undefined): boolean {
  return saysBackground(answer);
}

/**
 * Whether a subagent can be stopped with `session/cancel` under its own id although its announcement does not
 * offer it (ADR 0051). Lotsman's own key again, written by the same lines.
 */
export function offersSubagentStop(answer: InitializeResponse | undefined): boolean {
  return ownKey(answer, 'stopSubagent');
}

/** Whether the answer to a steering request says that the command is on its way there; same key, same writer. */
export function movesToBackground(answer: unknown): boolean {
  return saysBackground(answer);
}

const saysBackground = (answer: unknown): boolean => ownKey(answer, 'background');

function ownKey(answer: unknown, key: 'background' | 'stopSubagent'): boolean {
  const own = (answer as { _meta?: Record<string, unknown> | null } | null | undefined)?._meta?.['lotsman'];
  return typeof own === 'object' && own !== null && (own as Record<string, unknown>)[key] === true;
}

/**
 * The agent's answer in lotsman's words. `startedNewTurn` counts as taken although it was ruled out in
 * the request: the agent has the message, and sending it again would say it twice. Anything unknown is
 * `failed`, so the message stays with the person.
 */
export function steerOutcome(answer: unknown): SteerOutcome {
  const outcome =
    typeof answer === 'object' && answer !== null ? (answer as Record<string, unknown>)['outcome'] : null;
  if (outcome === 'injected' || outcome === 'startedNewTurn') return 'injected';
  return outcome === 'promptRequired' ? 'promptRequired' : 'failed';
}
