/**
 * `AcpClient` — the connection. Owns the JSON-RPC correlation, the initialize handshake, the
 * session lifecycle, and the answers to the requests an agent is allowed to make of a client.
 *
 * The class is deliberately thin. It knows the protocol and nothing about agents, subprocesses or
 * permissions policy: which agent to talk to is a `Transport` somebody else supplied, and what to
 * answer when the agent asks for permission is a `ClientGate` somebody else passed in. That is the
 * seam `packages/acp/src/transport.ts` describes, and it is why this file is unit-testable on Node
 * with a fixture agent and no subprocess anywhere.
 */

import {
  DENY_EVERYTHING,
  FileSystemRefusedError,
  clientCapabilities,
  LOTSMAN_IMPLEMENTATION,
  cancelledOutcome,
  selectedOutcome,
  type ClientGate,
} from './gate.ts';
import {
  MessageReader,
  RpcError,
  encodeFailure,
  encodeNotification,
  encodeRequest,
  encodeSuccess,
  isNotification,
  isRequest,
  isResponse,
  type JsonRpcResponse,
} from './jsonrpc.ts';
import { AGENT_METHODS, AGENT_NOTIFICATIONS, CLIENT_METHODS, CLIENT_NOTIFICATIONS } from './methods.ts';
import { REWIND_METHODS, SessionCursors, type RewindOutcome, type UserMessage } from './cursors.ts';
import { narrowSessionUpdate } from './narrow.ts';
import { ReceivedCalls } from './received-calls.ts';
import type { Transport } from './transport.ts';
import {
  ERROR_CODES,
  PROTOCOL_VERSION,
  type AuthenticateRequest,
  type AuthMethodInfo,
  type CancelNotification,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type ContentBlock,
  type DeleteSessionRequest,
  type DeleteSessionResponse,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type McpServer,
  type Meta,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type ReadTextFileRequest,
  type RequestId,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionCapabilities,
  type SessionId,
  type SessionNotification,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
  type WriteTextFileRequest,
} from './types.ts';

import { ASYNC_TASK_STOP_METHOD, asyncTaskStopped, type AsyncTaskStopRequest } from './air.ts';
import {
  movesToBackground,
  offersBackground,
  offersSteering,
  offersSubagentStop,
  steerBackgroundMeta,
  STEER_META,
  STEER_METHOD,
  steerOutcome,
  type SteerOutcome,
  type SteerRequest,
} from './steering.ts';

/** `session/update` arrives on its own channel: the caller filters by session, not by turn. */
export type SessionUpdateListener = (notification: SessionNotification) => void;

/** Anything on the wire that is not a response to one of our requests. */
export type WireListener = (message: { method: string; params: unknown }) => void;

export interface AcpClientOptions {
  transport: Transport;
  /** Fail-closed unless the caller passes its own. See `DENY_EVERYTHING`. */
  gate?: ClientGate;
  /** How long `initialize` may take. A peer that has not answered by now is broken, not slow. */
  initializeTimeoutMs?: number;
  /** Names this client in `initialize.clientInfo`; overridable so a UI can introduce itself. */
  clientInfo?: Implementation;
  /**
   * Hand every `session/request_permission` to the gate as it arrives instead of one at a time. Only for
   * a gate that is written for it — one that shows each question where it was asked (an inline card),
   * so that none can vanish behind another. Default off: the serial contract below is what every other
   * gate relies on.
   */
  concurrentPermissions?: boolean;
  /**
   * Declare the AIR capabilities (ADR 0016, `air.ts`) and opencode's child updates (ADR 0051,
   * `child-sessions.ts`) in `initialize`. Only for a caller that maps child
   * sessions to their parent and listens after the turn: `AgentSession`. Default off.
   */
  airExtensions?: boolean;
  /**
   * What to put into the `_meta` of `session/new` (`null`), `session/load` and `session/resume`, asked at
   * each call. Written for one agent's extension, never read back (guardrail 4).
   */
  sessionMeta?: (sessionId: SessionId | null) => Meta | undefined;
}

interface Pending {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
}

const DEFAULT_INITIALIZE_TIMEOUT_MS = 30_000;

type Fields = Readonly<Record<string, unknown>>;

/** `below` with `over` on top, object by object: what a caller wrote itself is never lost to an option. */
function joined(below: Fields, over: Fields): Fields {
  const out: Record<string, unknown> = { ...below };
  for (const [key, value] of Object.entries(over))
    out[key] = isObject(out[key]) && isObject(value) ? joined(out[key], value) : value;
  return out;
}

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class AcpClient {
  readonly transport: Transport;
  readonly #gate: ClientGate;
  readonly #reader = new MessageReader();
  readonly #pending = new Map<RequestId, Pending>();
  /**
   * The tail of the permission queue — see `#enqueuePermission`.
   *
   * Always a promise, never rejected, so the chain cannot be broken by one bad answer and leave the
   * requests behind it unanswered forever.
   */
  #permissionQueue: Promise<void> = Promise.resolve();
  readonly #concurrentPermissions: boolean;
  readonly #airExtensions: boolean;
  readonly #updateListeners = new Set<SessionUpdateListener>();
  readonly #wireListeners = new Set<WireListener>();
  readonly #closeListeners = new Set<(reason: Error | undefined) => void>();
  /** Each open tool call as received, so a permission request that leaves its description out is shown whole. */
  readonly #received = new ReceivedCalls();
  /** Each session's user messages with the cursor before them (ADR 0044). */
  readonly #cursors = new SessionCursors();
  /** Whether the agent has `session/rewind`; `null` until it was asked. */
  #rewindStops: boolean | null = null;
  readonly #sessionMeta: NonNullable<AcpClientOptions['sessionMeta']>;
  readonly #clientInfo: Implementation;
  readonly #initializeTimeoutMs: number;
  #nextId = 1;
  #closed = false;
  #initializeResult: InitializeResponse | undefined;

  constructor(options: AcpClientOptions) {
    this.transport = options.transport;
    this.#gate = options.gate ?? DENY_EVERYTHING;
    this.#clientInfo = options.clientInfo ?? LOTSMAN_IMPLEMENTATION;
    this.#concurrentPermissions = options.concurrentPermissions === true;
    this.#airExtensions = options.airExtensions === true;
    this.#sessionMeta = options.sessionMeta ?? (() => undefined);
    this.#initializeTimeoutMs = options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS;
    this.transport.onMessage((data) => this.#receive(data));
    this.transport.onClose((reason) => this.#failAll(reason));
  }

  // ─── lifecycle ────────────────────────────────────────────────────────────────────────────

  /**
   * The `initialize` handshake, and the only call that must come first.
   *
   * The version is checked, and a mismatch is fatal. ACP says the client should disconnect if it
   * does not support the version the agent answers with, and lotsman takes that literally: a v2
   * agent and a v1 client agreeing to muddle along is how a session dies twenty minutes later
   * inside a field that does not exist yet.
   */
  async initialize(request: Partial<InitializeRequest> = {}): Promise<InitializeResponse> {
    const params: InitializeRequest = {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: clientCapabilities(this.#airExtensions),
      clientInfo: this.#clientInfo,
      ...request,
    };
    const result = (await this.#request(
      CLIENT_METHODS.initialize,
      params,
      this.#initializeTimeoutMs,
    )) as InitializeResponse;
    const negotiated = result?.protocolVersion;
    if (negotiated !== PROTOCOL_VERSION) {
      this.close();
      throw new ProtocolVersionMismatchError(negotiated, PROTOCOL_VERSION, result?.agentInfo);
    }
    this.#initializeResult = result;
    return result;
  }

  /** The `initialize` result, once there has been one. Throws before the handshake. */
  get initialized(): InitializeResponse {
    if (!this.#initializeResult) {
      throw new Error('initialize has not completed on this connection');
    }
    return this.#initializeResult;
  }

  get agentCapabilities() {
    return this.initialized.agentCapabilities ?? {};
  }

  get authMethods(): AuthMethodInfo[] {
    return this.initialized.authMethods ?? [];
  }

  get agentInfo(): Implementation | undefined {
    return this.initialized.agentInfo ?? undefined;
  }

  // ─── capability negotiation: check, do not assume (trap 2) ─────────────────────────────────

  get supportsLoadSession(): boolean {
    return this.agentCapabilities['loadSession'] === true;
  }

  get sessionCapabilities(): SessionCapabilities {
    return this.agentCapabilities['sessionCapabilities'] ?? {};
  }

  /**
   * The v1 spec puts `loadSession` in `agentCapabilities.loadSession` (a boolean) and the rest in
   * `agentCapabilities.sessionCapabilities.*` (marker objects). Two spellings, one question.
   */
  #hasSessionCapability(name: Exclude<keyof SessionCapabilities, '_meta'>): boolean {
    const marker = this.sessionCapabilities[name];
    return marker !== undefined && marker !== null;
  }

  get supportsListSessions(): boolean {
    return this.#hasSessionCapability('list');
  }

  get supportsResumeSession(): boolean {
    return this.#hasSessionCapability('resume');
  }

  get supportsCloseSession(): boolean {
    return this.#hasSessionCapability('close');
  }

  get supportsDeleteSession(): boolean {
    return this.#hasSessionCapability('delete');
  }

  /**
   * How a session that already exists is put back in front of the agent.
   *
   * `session/load` is the default and replays the history; `session/resume` is the fallback for an
   * agent that only offers `resume`, and costs the history. The order is fixed, and asking for the
   * wrong one is a hard error rather than a silent empty session: an agent that cannot `load` says
   * "method not found", which is a fact, while an agent that answers a `resume` it does not
   * support with an empty session is a lie.
   */
  reattach(
    sessionId: SessionId,
    options: {
      cwd: string;
      mcpServers?: McpServer[];
      additionalDirectories?: string[];
      _meta?: Record<string, unknown>;
    },
  ): Promise<LoadSessionResponse | ResumeSessionResponse> {
    if (this.supportsLoadSession) {
      const params: LoadSessionRequest = {
        sessionId,
        cwd: options.cwd,
        mcpServers: options.mcpServers ?? [],
        ...(options.additionalDirectories ? { additionalDirectories: options.additionalDirectories } : {}),
        ...(options._meta ? { _meta: options._meta } : {}),
      };
      return this.loadSession(params) as Promise<LoadSessionResponse | ResumeSessionResponse>;
    }
    if (this.supportsResumeSession) {
      const params: ResumeSessionRequest = {
        sessionId,
        cwd: options.cwd,
        ...(options.mcpServers ? { mcpServers: options.mcpServers } : {}),
        ...(options.additionalDirectories ? { additionalDirectories: options.additionalDirectories } : {}),
        ...(options._meta ? { _meta: options._meta } : {}),
      };
      return this.resumeSession(params) as Promise<LoadSessionResponse | ResumeSessionResponse>;
    }
    return Promise.reject(
      new UnsupportedCapabilityError(
        'this agent can neither load nor resume a session, so an existing one cannot be reattached',
        { loadSession: this.supportsLoadSession, resume: this.supportsResumeSession },
      ),
    );
  }

  // ─── authentication ────────────────────────────────────────────────────────────────────────

  async authenticate(params: AuthenticateRequest): Promise<void> {
    await this.#request(CLIENT_METHODS.authenticate, params);
  }

  async logout(): Promise<void> {
    await this.#request(CLIENT_METHODS.logout, {});
  }

  // ─── session lifecycle ─────────────────────────────────────────────────────────────────────

  async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    return (await this.#request(
      CLIENT_METHODS.newSession,
      this.#withMeta(params, null),
    )) as NewSessionResponse;
  }

  #withMeta<T extends { _meta?: Meta }>(params: T, sessionId: SessionId | null): T {
    const meta = this.#sessionMeta(sessionId);
    return !meta ? params : { ...params, _meta: joined(meta, params._meta ?? {}) };
  }

  async loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    // The replay names every message again, each with its cursor.
    this.#cursors.forget(params.sessionId);
    return (await this.#request(
      CLIENT_METHODS.loadSession,
      this.#withMeta(params, params.sessionId),
    )) as LoadSessionResponse;
  }

  async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    return (await this.#request(
      CLIENT_METHODS.resumeSession,
      this.#withMeta(params, params.sessionId),
    )) as ResumeSessionResponse;
  }

  /**
   * `session/list`, following `nextCursor` to the end.
   *
   * A real answer paginates — `opencode acp` returns an opaque base64 cursor and more sessions
   * behind it. `lotsman sessions` shows the agent's whole history, so it walks the pages; the
   * `maxPages` bound is a stop for a peer that keeps handing back a cursor.
   */
  async listSessions(
    params: Omit<ListSessionsRequest, 'cursor'> = {},
    options: { maxPages?: number } = {},
  ): Promise<ListSessionsResponse> {
    const maxPages = options.maxPages ?? 100;
    const sessions: ListSessionsResponse['sessions'] = [];
    let cursor: string | null = null;
    for (let page = 0; page < maxPages; page++) {
      const response = (await this.#request(CLIENT_METHODS.listSessions, {
        ...params,
        ...(cursor ? { cursor } : {}),
      })) as ListSessionsResponse;
      sessions.push(...(response.sessions ?? []));
      cursor = response.nextCursor ?? null;
      if (!cursor) return { ...response, sessions };
    }
    return { sessions };
  }

  async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    if (!this.supportsCloseSession) {
      throw new UnsupportedCapabilityError('this agent does not support session/close', {
        close: false,
      });
    }
    return (await this.#request(CLIENT_METHODS.closeSession, params)) as CloseSessionResponse;
  }

  async deleteSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
    if (!this.supportsDeleteSession) {
      throw new UnsupportedCapabilityError('this agent does not support session/delete', {
        delete: false,
      });
    }
    return (await this.#request(CLIENT_METHODS.deleteSession, params)) as DeleteSessionResponse;
  }

  // ─── session configuration ─────────────────────────────────────────────────────────────────
  //
  // Both of these write a value **inside the agent**, for the lifetime of that session. lotsman
  // keeps no copy: the agent's `currentValue` is the truth, and it is re-read on every
  // `session/new`, `session/load` and `config_option_update`. A surface that remembered a preferred
  // model in a lotsman file would be holding configuration authority over the agent — the same
  // mistake as "always allow" in different clothes.

  /**
   * `session/set_mode` — switch the session between the modes the agent offered.
   *
   * The v1 response carries no fields: the new mode comes back as a `current_mode_update`
   * notification, which is why the return value is the empty `SetSessionModeResponse` and not a
   * lie about which mode is now active.
   */
  async setMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse> {
    return (await this.#request(CLIENT_METHODS.setSessionMode, params)) as SetSessionModeResponse;
  }

  /**
   * `session/set_config_option` — pick a model, a thought level, or anything else the agent offers.
   *
   * The answer is the **full** option set, and the caller is expected to use it rather than assume
   * its own value took: an agent that clamps a value it does not have answers with the corrected
   * list, and a surface that kept the guess would show a model that is not in use.
   */
  async setConfigOption(params: SetSessionConfigOptionRequest): Promise<SetSessionConfigOptionResponse> {
    return (await this.#request(
      CLIENT_METHODS.setSessionConfigOption,
      params,
    )) as SetSessionConfigOptionResponse;
  }

  // ─── prompt turn ───────────────────────────────────────────────────────────────────────────

  /**
   * One prompt turn. The promise settles when the agent stops — the agent streams its output as
   * `session/update` notifications in the meantime, which is why a turn can run for minutes
   * without a timeout here.
   */
  async prompt(params: PromptRequest): Promise<PromptResponse> {
    this.#cursors.sent(
      params.sessionId,
      params.prompt.map((block) => (block.type === 'text' ? block.text : '')).join(''),
    );
    return (await this.#request(CLIENT_METHODS.prompt, params)) as PromptResponse;
  }

  /** Convenience for the common case: one text block, no embedded resources. */
  async ask(sessionId: SessionId, text: string): Promise<PromptResponse> {
    return this.prompt({ sessionId, prompt: [{ type: 'text', text }] });
  }

  /** Whether such a message can send a running command to the background. */
  get supportsBackground(): boolean {
    return this.supportsSteering && offersBackground(this.#initializeResult);
  }

  /** Whether `session/cancel` with a subagent's id stops it, by what lotsman loads into the adapter. */
  get stopsSubagents(): boolean {
    return offersSubagentStop(this.#initializeResult);
  }

  /** Whether the agent takes a message into a running turn (`steering.ts`). False before the handshake. */
  get supportsSteering(): boolean {
    return offersSteering(this.#initializeResult);
  }

  /**
   * Add a message to the running turn. Rejects for an agent that did not offer it, and when the agent
   * answers an error; the message is then not the agent's.
   *
   */
  async steer(params: SteerRequest): Promise<SteerOutcome> {
    return steerOutcome(await this.#steer(params, STEER_META));
  }

  /**
   * The same, and the command of `toolCallId` goes on in the background instead of holding the message.
   * `moving` is whether it does: only a command that has started can, and the agent's side decides that.
   * Only with `supportsBackground`; the caller makes sure that no other call is open.
   */
  async steerToBackground(
    params: SteerRequest,
    toolCallId: string,
  ): Promise<{ readonly outcome: SteerOutcome; readonly moving: boolean }> {
    const answer = await this.#steer(params, steerBackgroundMeta(toolCallId));
    return { outcome: steerOutcome(answer), moving: movesToBackground(answer) };
  }

  async #steer(params: SteerRequest, _meta: Meta): Promise<unknown> {
    if (!this.supportsSteering) {
      throw new UnsupportedCapabilityError('the agent does not offer steering a running turn', {
        steering: false,
      });
    }
    return this.#request(STEER_METHOD, { ...params, _meta });
  }

  /** Ask the agent to end one async task it announced as stoppable (`air.ts`). False: it did not. */
  async stopAsyncTask(params: AsyncTaskStopRequest): Promise<boolean> {
    return asyncTaskStopped(await this.#request(ASYNC_TASK_STOP_METHOD, params));
  }

  /**
   * `session/cancel` — a notification, so nothing comes back. The turn that is running settles on
   * its own with `stopReason: 'cancelled'`.
   */
  cancel(params: CancelNotification): void {
    this.#send(encodeNotification(CLIENT_NOTIFICATIONS.cancel, params));
  }

  // ─── rewind (ADR 0044) ─────────────────────────────────────────────────────────────────────

  /** The session's user messages on this connection, in order, each with the cursor before it if it has one. */
  userMessages(sessionId: SessionId): readonly UserMessage[] {
    return this.#cursors.messages(sessionId);
  }

  /**
   * Drop the user message of `cursorId` and everything after it from the agent's conversation.
   *
   * **The capability is the cursor's own** (`capabilities.rewind`): without it nothing is sent. Which of the
   * two methods the agent has is not announced anywhere, so `session/rewind` is asked first, because it
   * stops the session's running work instead of refusing, and "method not found", which changes nothing,
   * is the agent's word that it has only AIR's `_session/rewind`. That one refuses while the session works;
   * the refusal is returned, never swallowed.
   */
  async rewind(sessionId: SessionId, cursorId: string): Promise<RewindOutcome> {
    if (!this.#cursors.canRewind(sessionId, cursorId)) {
      throw new UnsupportedCapabilityError(
        'the agent does not offer to rewind this session to that message',
        {
          rewind: false,
        },
      );
    }
    const params = { sessionId, cursorId };
    let outcome: RewindOutcome = { rewound: true };
    if (this.#rewindStops === false) outcome = await this.#airRewind(params);
    else {
      try {
        await this.#request(REWIND_METHODS.standard, params);
      } catch (error) {
        if (!isMethodNotFound(error)) throw error;
        this.#rewindStops = false;
        outcome = await this.#airRewind(params);
      }
    }
    // `session/rewind` also says so with `session_rewound`; AIR's method does not.
    if (outcome.rewound) this.#cursors.rewound(sessionId, cursorId);
    return outcome;
  }

  /**
   * Whether a rewind stops the session's running work (`session/rewind`) instead of refusing because of it.
   *
   * Asked with a request that names no session and no cursor. An agent with the method refuses it, one
   * without answers "method not found", and neither touches a turn. A made-up cursor would not do: the
   * adapter stops the turn before it looks at the cursor.
   */
  async rewindStopsWork(): Promise<boolean> {
    if (this.#rewindStops === null) {
      try {
        await this.#request(REWIND_METHODS.standard, {});
        this.#rewindStops = true;
      } catch (error) {
        if (!(error instanceof RpcError)) throw error;
        this.#rewindStops = !isMethodNotFound(error);
      }
    }
    return this.#rewindStops;
  }

  async #airRewind(params: { sessionId: SessionId; cursorId: string }): Promise<RewindOutcome> {
    let answer: { rewound?: unknown; reason?: unknown } | null;
    try {
      answer = (await this.#request(REWIND_METHODS.air, params)) as typeof answer;
    } catch (error) {
      if (!isMethodNotFound(error)) throw error;
      throw new UnsupportedCapabilityError('this agent has no method to rewind a session', { rewind: false });
    }
    if (answer?.rewound === true) return { rewound: true };
    return { rewound: false, reason: typeof answer?.reason === 'string' ? answer.reason : 'unknown' };
  }

  // ─── listeners ─────────────────────────────────────────────────────────────────────────────

  /** Subscribe to `session/update`. Returns an unsubscribe function. */
  onSessionUpdate(listener: SessionUpdateListener): () => void {
    this.#updateListeners.add(listener);
    return () => this.#updateListeners.delete(listener);
  }

  /**
   * Subscribe to everything else the agent sends that is not a response — an extension method, an
   * `_meta`-carrying notification, a method from a newer ACP. This is the *passthrough* half of
   * the `_meta` rule: unknown traffic is handed to the caller, never dropped and never fatal.
   */
  onWireMessage(listener: WireListener): () => void {
    this.#wireListeners.add(listener);
    return () => this.#wireListeners.delete(listener);
  }

  get closed(): boolean {
    return this.#closed;
  }

  /**
   * Called once when the connection ends, from either side. For state that lives as long as the agent
   * does rather than as long as a request — work the agent reported running between turns, which no
   * pending call would ever reject for. `reason` is the transport's, when it gave one. Returns an
   * unsubscribe function.
   */
  onClosed(listener: (reason: Error | undefined) => void): () => void {
    this.#closeListeners.add(listener);
    return () => this.#closeListeners.delete(listener);
  }

  /** Close the connection. Pending requests reject; late agent traffic is ignored, not answered. */
  close(reason = 'lotsman closed the connection'): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#failAll(new Error(reason));
    this.transport.close();
  }

  // ─── the wire ──────────────────────────────────────────────────────────────────────────────

  /**
   * The three ways out onto the wire, and why they differ only in who hears about a failure.
   *
   * **A failed write closes the connection on every path**: a transport that threw once has lost
   * a line, and the next line would arrive at a peer that never saw the one before it. What
   * differs is the caller. `#send` (lotsman's own notifications) throws and `#request` rejects,
   * because somebody is waiting on the call and has to learn it never went out. `#write` (answers
   * to the agent) returns quietly, because nobody on lotsman's side is waiting for those — the
   * agent asked, and a closed connection is the only answer it can still get. A closed connection
   * is the same split: `#send` throws, `#request` rejects, `#write` drops the line.
   */
  #send(line: string): void {
    if (this.#closed) {
      throw new Error('cannot send on a closed ACP connection');
    }
    try {
      this.transport.write(line);
    } catch (error) {
      this.close(describeWriteFailure(error));
      throw error;
    }
  }

  #request(method: string, params: unknown, timeoutMs?: number): Promise<unknown> {
    if (this.#closed) {
      return Promise.reject(new Error(`cannot call ${method} on a closed ACP connection`));
    }
    const id = this.#nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const pending: Pending = { method, resolve, reject };
      if (timeoutMs !== undefined) {
        pending.timer = setTimeout(() => {
          this.#pending.delete(id);
          reject(new Error(`${method} did not answer within ${timeoutMs} ms`));
        }, timeoutMs);
      }
      this.#pending.set(id, pending);
      try {
        this.transport.write(encodeRequest(id, method, params));
      } catch (error) {
        this.#pending.delete(id);
        if (pending.timer) clearTimeout(pending.timer);
        reject(error instanceof Error ? error : new Error(String(error)));
        this.close(describeWriteFailure(error));
      }
    });
  }

  #receive(chunk: string): void {
    if (this.#closed) return;
    let messages;
    try {
      messages = this.#reader.push(chunk);
    } catch (error) {
      // A frame we cannot parse is a broken peer, not a bug to route around: answering it would
      // mean guessing an id. Drop the connection and let every pending request say so.
      this.close(error instanceof Error ? error.message : String(error));
      return;
    }
    for (const message of messages) this.#dispatch(message);
  }

  #dispatch(message: unknown): void {
    if (isResponse(message as never)) {
      this.#settle(message as JsonRpcResponse);
      return;
    }
    if (isNotification(message as never)) {
      this.#onNotification((message as { method: string }).method, (message as { params?: unknown }).params);
      return;
    }
    if (isRequest(message as never)) {
      this.#onAgentRequest(message as { id: RequestId; method: string; params?: unknown });
      return;
    }
    this.#toWire({ method: '<unknown>', params: message });
  }

  #settle(response: JsonRpcResponse): void {
    const pending = this.#pending.get(response.id);
    if (!pending) {
      // A response to a request we already gave up on, or a duplicate. Nothing to do; the peer's
      // answer is not an error and must not reject an unrelated call.
      return;
    }
    this.#pending.delete(response.id);
    if (pending.timer) clearTimeout(pending.timer);
    if ('error' in response) pending.reject(new RpcError(response.error));
    else pending.resolve(response.result);
  }

  #onNotification(method: string, params: unknown): void {
    if (method === AGENT_NOTIFICATIONS.sessionUpdate) {
      this.#cursors.take(params);
      // A variant from a newer ACP is not an error and not a drop: it goes to the wire listeners,
      // where a caller can log or forward it. The typed channel only carries what this client
      // implements, which is what lets `KnownSessionUpdate` stay a precise union.
      const update = narrowSessionUpdate((params as { update?: unknown } | null)?.update);
      if (!update) {
        this.#toWire({ method, params });
        return;
      }
      const notification = { ...(params as object), update } as SessionNotification;
      this.#received.take(notification);
      for (const listener of this.#updateListeners) {
        try {
          listener(notification);
        } catch (error) {
          // One bad listener must not cost the other listeners their update, and must not take the
          // connection down — a UI that throws while rendering is a UI problem.
          this.#reportError('a session-update listener threw; its update was dropped', error);
        }
      }
      return;
    }
    this.#toWire({ method, params });
  }

  /**
   * Hand one message to every wire listener, each guarded like an update listener: a listener that
   * throws (a surface failing to draw) must not cost the others their message, nor stop the rest of a
   * batch from being dispatched — a response behind it in the same chunk would never settle its turn.
   */
  #toWire(message: { method: string; params: unknown }): void {
    for (const listener of this.#wireListeners) {
      try {
        listener(message);
      } catch (error) {
        this.#reportError('a wire listener threw; its message was dropped', error);
      }
    }
  }

  #onAgentRequest(request: { id: RequestId; method: string; params?: unknown }): void {
    switch (request.method) {
      case AGENT_METHODS.readTextFile:
        // Answered, not ignored: a JSON-RPC request that gets no response hangs the agent's turn.
        void this.#answerRead(request.id, request.params as ReadTextFileRequest);
        return;
      case AGENT_METHODS.writeTextFile:
        this.#respondRefused(request.id, new FileSystemRefusedError(this.#pathOf(request.params)));
        return;
      case AGENT_METHODS.requestPermission:
        this.#enqueuePermission(request.id, request.params as RequestPermissionRequest);
        return;
      default:
        // An agent extension we do not know. Method-not-found is the protocol's own answer for
        // exactly this, and it lets the agent carry on without the capability — which is the
        // opposite of crashing, and the whole point of the extensibility rule.
        this.#write(
          encodeFailure(request.id, {
            code: ERROR_CODES.METHOD_NOT_FOUND,
            message: `lotsman implements no method "${request.method}"`,
          }),
        );
    }
  }

  /**
   * Put a permission request on a queue so the gate only ever sees **one at a time**.
   *
   * This is not politeness to the gate, it is a contract the gate needs to be safe. A gate is a
   * decision, and a decision has to be made by one person (or one policy) about one thing. An agent
   * doing parallel tool calls can send two `session/request_permission` requests before it has an
   * answer to the first; a terminal gate happens to survive that because a person reads lines in
   * order, but a modal dialog cannot — it has one window, and the second question either vanishes
   * behind the first or overwrites it. Serialising here means every gate lotsman ever grows,
   * including the GTK one, can be written as "answer this, then that", with no queue of its own.
   *
   * The order is arrival order. Reversing it would answer the second question first, which is the
   * one way to get a person's approval for the wrong thing.
   */
  #enqueuePermission(id: RequestId, raw: RequestPermissionRequest): void {
    // Completed from the call's earlier updates on arrival, not when the gate gets to it: a queued request
    // must be shown with what was known when it came, before the call's end lets go of it.
    // Every gate alike (dialog, terminal, `listen`): an AIR-shaped request names only the call, and a
    // person must still see its kind, path and change.
    const params = this.#received.complete(raw);
    if (this.#concurrentPermissions) {
      void this.#answerPermission(id, params);
      return;
    }
    this.#permissionQueue = this.#permissionQueue.then(() => this.#answerPermission(id, params));
  }

  async #answerPermission(id: RequestId, params: RequestPermissionRequest): Promise<void> {
    let response: RequestPermissionResponse;
    try {
      const optionId = await this.#gate.permission(params);
      response = optionId === null ? cancelledOutcome() : selectedOutcome(optionId);
    } catch (error) {
      // A gate that throws is a gate that did not approve. Anything else would turn a bug in the
      // decision path into an approval — so this fails closed like any other decline.
      this.#reportError('the permission gate threw, and the request was declined', error);
      response = cancelledOutcome();
    }
    this.#write(encodeSuccess(id, response));
  }

  /** A read the gate may serve (`ClientGate.readTextFile`); every other path, and every failure, is the refusal. */
  async #answerRead(id: RequestId, params: ReadTextFileRequest): Promise<void> {
    const refuse = (): void => this.#respondRefused(id, new FileSystemRefusedError(this.#pathOf(params)));
    const read = this.#gate.readTextFile;
    if (read === undefined) return refuse();
    try {
      const content = await read.call(this.#gate, params);
      if (typeof content !== 'string') return refuse();
      this.#write(encodeSuccess(id, { content }));
    } catch (error) {
      this.#reportError('the read gate threw, and the read was refused', error);
      refuse();
    }
  }

  #respondRefused(id: RequestId, error: Error): void {
    this.#write(encodeFailure(id, { code: ERROR_CODES.METHOD_NOT_FOUND, message: error.message }));
  }

  #pathOf(params: unknown): string {
    const path = (params as ReadTextFileRequest | WriteTextFileRequest | undefined)?.path;
    return typeof path === 'string' ? path : '<unknown path>';
  }

  #write(line: string): void {
    if (this.#closed) return;
    try {
      this.transport.write(line);
    } catch (error) {
      this.close(describeWriteFailure(error));
    }
  }

  /**
   * One way to report something that went wrong on our side of the wire.
   *
   * It takes *what* failed as a phrase rather than baking one failure into the message, because the
   * first version of this printed "a session-update listener failed" for a crashing permission
   * gate — a sentence naming a component that was not involved, sent at 23:00 to somebody trying
   * to work out why their approval never arrived. The phrase is the part that tells a reader where
   * to look.
   */
  #reportError(what: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`lotsman: ${what}: ${message}`);
  }

  /**
   * Reject everything in flight, once, when the peer is gone.
   *
   * Every rejection is **wrapped with the method that was waiting**. A bare "the agent process
   * ended" is true but useless at 23:00 with a hung terminal: what a person needs to know is which
   * call died. A clean close is the one exception — there the peer's own reason, if it gave one,
   * is the more useful half, so it is kept as the cause.
   */
  #failAll(reason: Error | undefined): void {
    this.#closed = true;
    for (const [id, pending] of this.#pending) {
      if (pending.timer) clearTimeout(pending.timer);
      this.#pending.delete(id);
      if (reason) {
        pending.reject(new Error(`${pending.method} did not finish: ${reason.message}`, { cause: reason }));
      } else {
        pending.reject(new Error(`${pending.method} did not finish: the agent process ended`));
      }
    }
    // Cleared before the calls, so a second close (the transport's after ours) calls nobody again.
    const listeners = [...this.#closeListeners];
    this.#closeListeners.clear();
    for (const listener of listeners) {
      try {
        listener(reason);
      } catch (error) {
        this.#reportError('a close listener threw', error);
      }
    }
  }
}

/** The agent answered `initialize` with a version this client does not implement. */
export class ProtocolVersionMismatchError extends Error {
  readonly negotiated: number;
  readonly supported: number;
  readonly agentInfo: Implementation | undefined;

  constructor(negotiated: number | undefined, supported: number, agentInfo?: Implementation | null) {
    const who = agentInfo ? `${agentInfo.name} ${agentInfo.version}` : 'the agent';
    super(
      `${who} speaks ACP version ${negotiated ?? 'none'}, lotsman implements version ${supported}. ` +
        'Refusing to continue — a mismatch found halfway through a turn is far more expensive.',
    );
    this.name = 'ProtocolVersionMismatchError';
    this.negotiated = Number(negotiated);
    this.supported = supported;
    this.agentInfo = agentInfo ?? undefined;
  }
}

/** The agent did not advertise a capability the caller needs. Never a guess. */
export class UnsupportedCapabilityError extends Error {
  readonly capabilities: Record<string, boolean>;

  constructor(message: string, capabilities: Record<string, boolean>) {
    super(message);
    this.name = 'UnsupportedCapabilityError';
    this.capabilities = capabilities;
  }
}

function isMethodNotFound(error: unknown): boolean {
  return error instanceof RpcError && error.code === ERROR_CODES.METHOD_NOT_FOUND;
}

/** True when the error is ACP's "log in first" — the one that `lotsman auth` exists for. */
export function isAuthRequired(error: unknown): boolean {
  return error instanceof RpcError && error.code === ERROR_CODES.AUTH_REQUIRED;
}

/** Flatten a content block to the text a transcript should keep. Non-text is summarised, not parsed. */
export function contentToText(block: ContentBlock): string {
  if (block.type === 'text') return block.text;
  if (block.type === 'resource_link') return `[${block.name}](${block.uri})`;
  if (block.type === 'image') return '[image]';
  if (block.type === 'audio') return '[audio]';
  return '[resource]';
}

function describeWriteFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
