/**
 * What an agent says about its subagents' child sessions on a channel of its own (ADR 0051).
 *
 * `opencode acp` runs every subagent as a child session, in the background, and says so only to a client
 * that declares `_meta["opencode/child-session-updates"]: true`. It then sends the notification
 * `opencode/session/child_update` (measured on 2.6.1): the child's status, and each `session/update` of
 * the child, wrapped, with the root, parent and child ids beside it.
 *
 * **The rest of lotsman sees no second kind of subagent.** `narrowChildUpdate` turns a status into the
 * `SubagentUpdate` AIR's extension gives (`air.ts`), and hands the child's own update over as an ordinary
 * one. Another agent's channel for the same thing is another branch here, not one in a surface.
 *
 * **No `_meta` is read** (guardrail 4). Ids, title and status are top-level fields of the notification.
 * An unknown status or type is `null`, never an error.
 */

import { narrowSessionUpdate } from './narrow.ts';
import type { SubagentUpdate } from './air.ts';
import type { Meta, SessionId, SessionUpdate } from './types.ts';

/** Written into `initialize.clientCapabilities._meta`, never read back. An agent without it ignores it. */
export const CHILD_UPDATES_META: Meta = { 'opencode/child-session-updates': true };

export const CHILD_UPDATE_METHOD = 'opencode/session/child_update';

export interface ChildSessionMessage {
  /** The session the person opened. A nested child names it too, so nothing has to walk the tree. */
  readonly root: SessionId;
  readonly child: SessionId;
  /** The child started, runs again or ended. */
  readonly subagent?: SubagentUpdate;
  /** One of the child's own updates, its titles without the child's name in front. */
  readonly update?: SessionUpdate;
}

/** The agent's words for a child's status in AIR's. A child that ended and runs again is announced again. */
const STATE_OF_STATUS: Readonly<Record<string, 'running' | 'completed' | 'failed' | 'cancelled'>> = {
  created: 'running',
  running: 'running',
  completed: 'completed',
  failed: 'failed',
  interrupted: 'cancelled',
};

const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;

/** `title` without the `<name>: ` the agent puts in front of what a child does. */
export function withoutChildName(title: string, name: string): string {
  const prefix = `${name}: `;
  return title.startsWith(prefix) && title.length > prefix.length ? title.slice(prefix.length) : title;
}

export function narrowChildUpdate(method: string, params: unknown): ChildSessionMessage | null {
  if (method !== CHILD_UPDATE_METHOD || typeof params !== 'object' || params === null) return null;
  const raw = params as Record<string, unknown>;
  const root = text(raw['rootSessionId']);
  const child = text(raw['childSessionId']);
  if (root === null || child === null || root === child) return null;
  const title = text(raw['title']);
  if (raw['type'] === 'status') {
    const status = raw['status'];
    const state =
      typeof status === 'string' && Object.hasOwn(STATE_OF_STATUS, status) ? STATE_OF_STATUS[status] : null;
    if (!state) return null;
    const subagent: SubagentUpdate =
      state === 'running'
        ? {
            sessionUpdate: 'subagent_spawned',
            subagentSessionId: child,
            name: title ?? child,
            task: null,
            prompt: null,
            // Measured: after a `session/load` nothing about a child that still runs is sent any more.
            lostOnLoad: true,
            // Measured: `session/close` ends the child, whoever prompted it; `session/cancel` does nothing.
            stop: 'close',
            // Measured: after `session/resume` it takes a `session/prompt`, running or ended.
            write: 'resume',
          }
        : { sessionUpdate: 'subagent_state_update', subagentSessionId: child, state };
    return { root, child, subagent };
  }
  if (raw['type'] !== 'update') return null;
  const update = narrowSessionUpdate(raw['update']);
  if (!update) return null;
  if (
    title !== null &&
    (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') &&
    typeof update.title === 'string'
  )
    return { root, child, update: { ...update, title: withoutChildName(update.title, title) } };
  return { root, child, update };
}

/**
 * The child session a call belongs to when its id says so, out of the `known` ones, or `null`.
 *
 * **The agent asks for a child under the parent's session id** (measured), so the request's session alone
 * reads as the chat's own, and Auto or a stored grant would answer it. The call id is `<child id>:<id>`:
 * matched against ids the agent announced itself, not taken apart.
 */
export function childOfCall(toolCallId: unknown, known: Iterable<SessionId>): SessionId | null {
  if (typeof toolCallId !== 'string') return null;
  for (const child of known) if (toolCallId.startsWith(`${child}:`)) return child;
  return null;
}

/** The id of a call of `child` as the wrapped channel names it; under its own id the agent leaves the child out. */
export function callIdOfChild(child: SessionId, toolCallId: string): string {
  return toolCallId.startsWith(`${child}:`) ? toolCallId : `${child}:${toolCallId}`;
}

/**
 * The other session a call id names in front, in a request made under `sessionId`, or `null`. For a child
 * nobody announced, so that its question is not taken for the chat's own.
 *
 * Only an id that starts like the session's own (`ses_`) counts: a colon alone says nothing, since some
 * models number their calls `functions.write:0`.
 */
export function otherSessionOfCall(toolCallId: unknown, sessionId: SessionId): SessionId | null {
  const tag = /^[a-z]+_/i.exec(sessionId)?.[0];
  if (typeof toolCallId !== 'string' || tag === undefined || !toolCallId.startsWith(tag)) return null;
  const named = toolCallId.slice(0, toolCallId.indexOf(':'));
  return toolCallId.includes(':') && named !== sessionId ? named : null;
}
