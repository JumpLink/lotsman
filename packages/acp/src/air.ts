/**
 * The one protocol extension lotsman takes part in: JetBrains AIR's task and subagent updates (ADR 0016).
 *
 * `claude-agent-acp` reports a backgrounded command (`run_in_background`) as `completed` the moment
 * it detaches, and a background subagent's Agent call completes at once too, while the work goes on.
 * Its AIR extension tells a client that asks about that work: `session/update` kinds the v1 schema does
 * not define. A client asks by declaring `_meta.jetbrains.air = { version: 1, capabilities: [...] }` in
 * `initialize`.
 *
 * **Two halves, and neither parses `_meta` (guardrail 4).** The advertisement is lotsman *writing* a
 * fixed `_meta` value of its own; the agent's `_meta` is still passed through unread. The updates are
 * ordinary `session/update` payloads with their fields at the top level, so reading them is the same
 * kind of narrowing `narrowSessionUpdate` does — kept out of `KnownSessionUpdate` because that union
 * mirrors the schema exactly (`scripts/check-schema.mjs`), and these arrive on the wire channel.
 */

import type { Meta, SessionId } from './types.ts';

/**
 * The AIR capabilities lotsman declares (ADR 0016).
 *
 * - `asyncTasks`: background commands as `async_task_*` updates, after the prompt response too.
 * - `nativeSubagentSessions`: each subagent is a child session, announced in its parent with
 *   `subagent_spawned` and ended with `subagent_state_update`; its tool calls **and its permission
 *   requests** carry the child's id. `AgentSession` maps a child to its parent and asks the person in the
 *   parent's chat; a request from a session it does not know is answered `cancelled`.
 * - `backgroundSubagents`: the prompt turn ends while background subagents run; their updates and
 *   requests arrive after the prompt response, and `AgentSession` listens for the connection's lifetime.
 *
 * - `sessionRewind`: adapters before 0.118 mark a cursor as rewindable only for a client that declares it,
 *   and take the rewind as `_session/rewind` (ADR 0044). It adds no update of its own.
 *
 * **Declaring any AIR key changes what a permission request carries**: only the call id, the title and
 * a `rawInput` without the file text. That is safe only because `AcpClient` completes each request from
 * the call's earlier updates (`received-calls.ts`). Adding a capability is a decision with an ADR, not a
 * list edit.
 */
export const LOTSMAN_AIR_CAPABILITIES: readonly string[] = [
  'asyncTasks',
  'nativeSubagentSessions',
  'backgroundSubagents',
  'sessionRewind',
];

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
  /** The adapter's own word for the kind of work (`shell`, `monitor`, `workflow`, `turn`, …). */
  readonly taskType: string | null;
  /** `null` too for a turn whose cause the adapter does not know (`NO_CAUSE`). */
  readonly description: string | null;
  /** The agent takes `ASYNC_TASK_STOP_METHOD` for it. A watcher says `false` (measured, 0.119.2). */
  readonly canStop: boolean;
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

/** Ends one async task. Only for an agent that announced it, with `canStop: true`. */
export const ASYNC_TASK_STOP_METHOD = '_session/async_task/stop';

export interface AsyncTaskStopRequest {
  readonly sessionId: SessionId;
  readonly asyncTaskId: string;
}

/** Whether the agent took the stop. The task's own `async_task_state_update` says that it ended. */
export function asyncTaskStopped(answer: unknown): boolean {
  return typeof answer === 'object' && answer !== null && (answer as { stopped?: unknown }).stopped === true;
}

/**
 * What `claude-agent-acp` describes a self-started turn with when it knows no cause: a filler, where
 * every other description is the cause. Should it change, the new filler is shown as sent.
 */
const NO_CAUSE = 'Claude Code started a turn without a prompt.';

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
          description: raw['description'] === NO_CAUSE ? null : text(raw['description']),
          canStop: raw['canStop'] === true,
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

const offersCancel = (capabilities: unknown): boolean => {
  const { cancel } = (capabilities ?? {}) as { cancel?: unknown };
  return typeof cancel === 'object' && cancel !== null;
};

/** The two updates of `nativeSubagentSessions` that a parent session gets, in AIR's form. */
export interface SubagentSpawned {
  readonly sessionUpdate: 'subagent_spawned';
  readonly subagentSessionId: string;
  /** The adapter's name for the subagent (its description or type), shown as sent. */
  readonly name: string;
  /** What it was asked to do, short. */
  readonly task: string | null;
  /** The delegation's prompt, when sent: the text that also stands in the Agent call's `rawInput`. */
  readonly prompt: string | null;
  /** The agent says nothing more about it once its session is loaded again (ADR 0051). */
  readonly lostOnLoad?: true;
  /**
   * The call the agent ends it with. `cancel`: `session/cancel` with the child's id, offered with the
   * announcement (`capabilities.cancel`, the shape of ACP's subagent draft). `close`: `session/close`, for an
   * agent that offers that. Absent: the announcement offers neither.
   */
  readonly stop?: 'cancel' | 'close';
  /**
   * How a client writes to it. `resume`: `session/resume` with the child's id, for an agent that offers that, and
   * then an ordinary `session/prompt`. Absent: the agent takes nothing for it.
   */
  readonly write?: 'resume';
}

/**
 * The id a subagent keeps over its runs. `claude-agent-acp` names a later run of an ended subagent
 * `<id>:generation:<n>`: the same subagent with the same history, so its session is the same one. Only the
 * end of the id is read; any other id is its own.
 */
export function subagentIdentity(id: string): string {
  return id.replace(/:generation:\d+$/, '');
}

/** The terminal states AIR's draft reports. */
export type SubagentState = 'completed' | 'failed' | 'cancelled' | 'disconnected';

const SUBAGENT_STATES: readonly string[] = ['completed', 'failed', 'cancelled', 'disconnected'];

export interface SubagentStateUpdate {
  readonly sessionUpdate: 'subagent_state_update';
  readonly subagentSessionId: string;
  readonly state: SubagentState;
}

export type SubagentUpdate = SubagentSpawned | SubagentStateUpdate;

/** A subagent update with the session it was sent in: the child's parent. */
export interface SubagentNotification {
  readonly sessionId: SessionId;
  readonly update: SubagentUpdate;
}

/**
 * A wire `session/update` params object narrowed to a subagent announcement or end, or `null` for
 * anything else. Like `narrowAsyncTaskNotification`, `null` is not an error.
 */
export function narrowSubagentNotification(params: unknown): SubagentNotification | null {
  if (typeof params !== 'object' || params === null) return null;
  const { sessionId, update } = params as { sessionId?: unknown; update?: unknown };
  if (typeof sessionId !== 'string' || typeof update !== 'object' || update === null) return null;
  const raw = update as Record<string, unknown>;
  const child = text(raw['subagentSessionId']);
  if (child === null || child === sessionId) return null;
  switch (raw['sessionUpdate']) {
    case 'subagent_spawned':
      return {
        sessionId,
        update: {
          sessionUpdate: 'subagent_spawned',
          subagentSessionId: child,
          name: text(raw['name']) ?? text(raw['task']) ?? child,
          task: text(raw['task']),
          prompt: text(raw['prompt']),
          ...(offersCancel(raw['capabilities']) ? { stop: 'cancel' as const } : {}),
        },
      };
    case 'subagent_state_update': {
      const state = raw['state'];
      if (typeof state !== 'string' || !SUBAGENT_STATES.includes(state)) return null;
      return {
        sessionId,
        update: {
          sessionUpdate: 'subagent_state_update',
          subagentSessionId: child,
          state: state as SubagentState,
        },
      };
    }
    default:
      return null;
  }
}
