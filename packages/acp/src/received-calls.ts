/**
 * What the client has already been told about each tool call, so a permission request that leaves the
 * call's description out can still be shown with it (ADR 0016).
 *
 * **Why the request alone is not enough.** ACP lets an agent send a `session/request_permission` whose
 * `toolCall` is only an update of a call the client already holds: the schema types it as
 * `ToolCallUpdate`, where everything but the id is optional. `claude-agent-acp` does exactly that for a
 * client that declares an AIR capability: the request carries the call id, the title and a `rawInput`
 * without the file text, and the kind, the locations and the diff came earlier, in the `tool_call`
 * updates of the same call. A gate that read the request alone would ask about an edit without showing
 * the path or the change, which weakens guardrail 2.
 *
 * **Only what the request leaves out is filled in.** A field the request carries wins, so a request that
 * describes its call in full (every agent before AIR) reaches the gate unchanged. Nothing here decides
 * or answers anything: it completes the description a person is shown, and every gate still asks.
 *
 * **Keyed by session and call id**, because a call id is the agent's and only unique within a session;
 * a subagent's call arrives under its own child session id. When that lookup misses — the call was
 * streamed under another session id than the request names, as a subagent's call can be before its
 * child is announced — the one open call with that id on this connection is used, and only if there is
 * exactly one: a connection is one agent process, and an ambiguous id completes nothing. A call is let go of when it finishes, and the
 * whole map is capped, because a call the agent never closes must not grow the map for the life of the
 * process.
 */

import type {
  RequestPermissionRequest,
  SessionNotification,
  ToolCallContent,
  ToolCallLocation,
  ToolCallUpdate,
  ToolKind,
} from './types.ts';

/** The fields of a call that describe it to a person, merged across its updates. */
export interface ReceivedCall {
  readonly title?: string;
  readonly kind?: ToolKind;
  readonly locations?: ToolCallLocation[];
  readonly content?: ToolCallContent[];
  readonly rawInput?: unknown;
}

/** How many open calls are kept, oldest dropped first. Far above what one agent runs at once. */
export const RECEIVED_CALLS_KEPT = 256;

function key(sessionId: string, toolCallId: string): string {
  return `${sessionId}\u0000${toolCallId}`;
}

export class ReceivedCalls {
  readonly #calls = new Map<string, ReceivedCall>();

  /** Take one `session/update`. Anything that is not a tool call is ignored. */
  take(notification: SessionNotification): void {
    const { update } = notification;
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return;
    if (typeof update.toolCallId !== 'string') return;
    const id = key(notification.sessionId, update.toolCallId);
    if (update.status === 'completed' || update.status === 'failed') {
      this.#calls.delete(id);
      return;
    }
    const prev = this.#calls.get(id);
    const next: ReceivedCall = {
      ...prev,
      ...(typeof update.title === 'string' && update.title !== '' ? { title: update.title } : {}),
      ...(update.kind !== undefined ? { kind: update.kind } : {}),
      ...(Array.isArray(update.locations) ? { locations: update.locations } : {}),
      ...(Array.isArray(update.content) ? { content: update.content } : {}),
      ...(update.rawInput !== undefined && update.rawInput !== null ? { rawInput: update.rawInput } : {}),
    };
    // Re-inserted so the map's order is the order of the last update: the cap drops the quietest call.
    this.#calls.delete(id);
    this.#calls.set(id, next);
    if (this.#calls.size > RECEIVED_CALLS_KEPT) {
      const oldest = this.#calls.keys().next().value;
      if (oldest !== undefined) this.#calls.delete(oldest);
    }
  }

  /** The one open call with this id in any session, or `undefined` when there is none or more than one. */
  #only(toolCallId: string): ReceivedCall | undefined {
    let found: ReceivedCall | undefined;
    for (const [id, call] of this.#calls) {
      if (id.slice(id.indexOf('\u0000') + 1) !== toolCallId) continue;
      if (found !== undefined) return undefined;
      found = call;
    }
    return found;
  }

  /** What is known about one call, or `undefined`. */
  get(sessionId: string, toolCallId: string): ReceivedCall | undefined {
    return this.#calls.get(key(sessionId, toolCallId));
  }

  /**
   * The request with its `toolCall` completed from what was received: each of title, kind, locations,
   * content and rawInput the request leaves out is taken from the call's earlier updates. The same object
   * when there is nothing to add, so a request that describes itself is passed on untouched.
   */
  complete(request: RequestPermissionRequest): RequestPermissionRequest {
    const call = (request as { toolCall?: unknown }).toolCall;
    if (typeof call !== 'object' || call === null) return request;
    const toolCall = call as ToolCallUpdate;
    if (typeof request.sessionId !== 'string' || typeof toolCall.toolCallId !== 'string') return request;
    const known = this.get(request.sessionId, toolCall.toolCallId) ?? this.#only(toolCall.toolCallId);
    if (known === undefined) return request;
    const added: Partial<ToolCallUpdate> = {};
    if ((typeof toolCall.title !== 'string' || toolCall.title === '') && known.title !== undefined)
      added.title = known.title;
    if (toolCall.kind === undefined && known.kind !== undefined) added.kind = known.kind;
    if (toolCall.locations === undefined && known.locations !== undefined) added.locations = known.locations;
    if (toolCall.content === undefined && known.content !== undefined) added.content = known.content;
    if (toolCall.rawInput === undefined && known.rawInput !== undefined) added.rawInput = known.rawInput;
    if (Object.keys(added).length === 0) return request;
    return { ...request, toolCall: { ...toolCall, ...added } };
  }
}
