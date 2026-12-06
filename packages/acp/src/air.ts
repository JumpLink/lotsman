/**
 * The one protocol extension lotsman takes part in: JetBrains AIR's **async tasks** (ADR 0016).
 *
 * `claude-agent-acp` reports a backgrounded command (`run_in_background`) as `completed` the moment
 * it detaches, while the work goes on. Its AIR extension tells a client that asks about that work:
 * three `session/update` kinds the v1 schema does not define. A client asks by declaring
 * `_meta.jetbrains.air = { version: 1, capabilities: [...] }` in `initialize`.
 *
 * **Two halves, and neither parses `_meta` (guardrail 4).** The advertisement is lotsman *writing* a
 * fixed `_meta` value of its own; the agent's `_meta` is still passed through unread. The updates are
 * ordinary `session/update` payloads with their fields at the top level, so reading them is the same
 * kind of narrowing `narrowSessionUpdate` does — kept out of `KnownSessionUpdate` because that union
 * mirrors the schema exactly (`scripts/check-schema.mjs`), and these arrive on the wire channel.
 *
 * **Only `asyncTasks`.** `nativeSubagentSessions` and `backgroundSubagents` are not advertised: the
 * first moves a subagent's tool calls *and its permission requests* into child session ids lotsman does
 * not hold, the second ends the prompt turn while subagents still send. ADR 0016 has the reasoning.
 */

import type { Meta, SessionId } from './types.ts';

/**
 * The AIR capabilities lotsman declares: **none, for now.** Declaring any AIR key makes the adapter treat
 * lotsman as an AIR client, and an AIR client's `session/request_permission` loses `kind`, `locations`
 * and the content being written (measured on `claude-agent-acp` 0.114): the dialog would show less of
 * what it asks about, which weakens guardrail 2. `asyncTasks` goes in once the dialog builds its view
 * from the call state already received. Adding one is a decision with an ADR, not a list edit.
 */
export const LOTSMAN_AIR_CAPABILITIES: readonly string[] = [];

/**
 * The `_meta` lotsman sends in `initialize.clientCapabilities`. Built, never read back: an agent
 * without the extension ignores an unknown `_meta` key, as ACP requires.
 */
export const LOTSMAN_AIR_META: Meta | undefined =
  LOTSMAN_AIR_CAPABILITIES.length === 0
    ? undefined
    : {
        jetbrains: { air: { version: 1, capabilities: [...LOTSMAN_AIR_CAPABILITIES] } },
      };

/** The three update kinds of `asyncTasks`. */
export const ASYNC_TASK_UPDATE_KINDS = [
  'async_task_spawned',
  'async_task_progress',
  'async_task_state_update',
] as const;

/** The states the adapter sends. `paused` is not terminal; the other three are. */
export type AsyncTaskState = 'running' | 'paused' | 'completed' | 'failed' | 'stopped';

const STATES: readonly string[] = ['running', 'paused', 'completed', 'failed', 'stopped'];

export interface AsyncTaskSpawned {
  readonly sessionUpdate: 'async_task_spawned';
  readonly asyncTaskId: string;
  readonly name: string;
  /** The adapter's own word for the kind of work (`bash`, `workflow`, `turn`, …), shown as sent. */
  readonly taskType: string | null;
  readonly description: string | null;
  readonly toolCallId: string | null;
}

export interface AsyncTaskProgress {
  readonly sessionUpdate: 'async_task_progress';
  readonly asyncTaskId: string;
  /** Only the fields that changed are sent; an absent one is `null` here. */
  readonly description: string | null;
  readonly summary: string | null;
  readonly lastToolName: string | null;
}

export interface AsyncTaskStateUpdate {
  readonly sessionUpdate: 'async_task_state_update';
  readonly asyncTaskId: string;
  readonly state: AsyncTaskState;
  readonly summary: string | null;
}

export type AsyncTaskUpdate = AsyncTaskSpawned | AsyncTaskProgress | AsyncTaskStateUpdate;

/** An async-task update with the session it belongs to. */
export interface AsyncTaskNotification {
  readonly sessionId: SessionId;
  readonly update: AsyncTaskUpdate;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

/**
 * A wire `session/update` params object narrowed to an async-task update, or `null` for anything else
 * — another kind, a missing id, a state this version does not know. `null` is not an error: the message
 * stays on the wire channel for whoever else listens, as every unknown update does.
 */
export function narrowAsyncTaskNotification(params: unknown): AsyncTaskNotification | null {
  if (typeof params !== 'object' || params === null) return null;
  const { sessionId, update } = params as { sessionId?: unknown; update?: unknown };
  if (typeof sessionId !== 'string' || typeof update !== 'object' || update === null) return null;
  const raw = update as Record<string, unknown>;
  const asyncTaskId = text(raw['asyncTaskId']);
  if (asyncTaskId === null) return null;
  switch (raw['sessionUpdate']) {
    case 'async_task_spawned':
      return {
        sessionId,
        update: {
          sessionUpdate: 'async_task_spawned',
          asyncTaskId,
          name: text(raw['name']) ?? text(raw['description']) ?? asyncTaskId,
          taskType: text(raw['taskType']),
          description: text(raw['description']),
          toolCallId: text(raw['toolCallId']),
        },
      };
    case 'async_task_progress':
      return {
        sessionId,
        update: {
          sessionUpdate: 'async_task_progress',
          asyncTaskId,
          description: text(raw['description']),
          summary: text(raw['summary']),
          lastToolName: text(raw['lastToolName']),
        },
      };
    case 'async_task_state_update': {
      const state = raw['state'];
      if (typeof state !== 'string' || !STATES.includes(state)) return null;
      return {
        sessionId,
        update: {
          sessionUpdate: 'async_task_state_update',
          asyncTaskId,
          state: state as AsyncTaskState,
          summary: text(raw['summary']),
        },
      };
    }
    default:
      return null;
  }
}
