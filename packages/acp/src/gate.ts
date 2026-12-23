/**
 * The client half of ACP: what lotsman is willing to do when the agent asks, and what it
 * advertises up front.
 *
 * This file is where the plan's guardrails (§5) become code rather than intentions. Three of them
 * live here and are load-bearing:
 *
 * - **`fs/read_text_file` and `fs/write_text_file` are answered `false`** — in the capability
 *   announcement, so the agent is told up front. File access is a decision, never a default.
 * - **`session/request_permission` fails closed.** `denyAll` is the default gate, and the type
 *   system is arranged so that replacing it requires naming a `PermissionGate` — a human or a
 *   policy that answers. There is no "allow because the agent asked" path in this file, and
 *   `lotsman` adds none.
 * - **A session is a scope, not a permission.** Nothing here is stored with a session: there is
 *   no allow-list to persist, therefore none to hand on. `assertScopeIsNotAuthority` is a runtime
 *   canary over the persisted record, so a future field cannot quietly reintroduce the key.
 */

import { LOTSMAN_AIR_META } from './air.ts';
import { CHILD_UPDATES_META } from './child-sessions.ts';
import type {
  AuthMethodInfo,
  ClientCapabilities,
  CreateElicitationRequest,
  Implementation,
  ReadTextFileRequest,
  RequestPermissionRequest,
  RequestPermissionResponse,
  WriteTextFileRequest,
} from './types.ts';

/** What lotsman calls itself in `initialize.clientInfo`. */
export const LOTSMAN_IMPLEMENTATION: Implementation = { name: 'lotsman', version: '0.3.0' };

/**
 * The capabilities lotsman announces. Both file-system flags are `false` and `terminal` is
 * `false`: the agent gets no channel to lotsman's file system and no channel to a shell. A later
 * slice may add one, but it has to be added *here*, visibly, next to the reasoning.
 *
 * `session.configOptions` announces that lotsman can **act on** a session's configuration — the
 * model, the thought level, the mode. Two things about it are deliberate:
 *
 * - **It is a client capability.** It sits under `ClientCapabilities.session`, so it is lotsman
 *   saying what it can do, not a record of what the agent offered. Measured against
 *   `opencode acp` 2.0.19: the agent answers `session/new` with 400+ models, 6 thought levels and
 *   2 modes whether lotsman announces this or not — which is a reason to announce, not a reason to
 *   believe the announcement made the options appear.
 * - **`boolean` is announced, because the row draws switches.** `{}` there means "I can render a
 *   switch", so an agent may send `type: "boolean"` options and be answered with the tagged value
 *   `configValue` builds. It went in together with the widget (`ConfigRow`), as the earlier note here
 *   promised.
 *
 * No `_meta`: the AIR capabilities (`air.ts`, ADR 0016) and opencode's child updates (`child-sessions.ts`,
 * ADR 0051) are declared only by a client that asks for them (`AcpClientOptions.airExtensions`, see
 * `clientCapabilities`). lotsman only *writes* that value
 * and reads none back, so guardrail 4 holds either way.
 */
export const LOTSMAN_CLIENT_CAPABILITIES: ClientCapabilities = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  auth: { terminal: false },
  session: { configOptions: { boolean: {} } },
};

/**
 * The capabilities one client announces: lotsman's own, plus the AIR advertisement and `session.notices`
 * (ADR 0043) and opencode's child updates (ADR 0051) when `air` is set.
 *
 * **Only a chat sets it** (`AgentSession`, in the window or hosted by `listen`). It maps a subagent's child session to its parent
 * chat and listens for the connection's lifetime; `lotsman start` and a task of `listen` do neither, and with
 * `backgroundSubagents` the turn they wait for would end while a subagent still works.
 */
export function clientCapabilities(air: boolean): ClientCapabilities {
  if (!air) return LOTSMAN_CLIENT_CAPABILITIES;
  return {
    ...LOTSMAN_CLIENT_CAPABILITIES,
    session: {
      ...LOTSMAN_CLIENT_CAPABILITIES.session,
      notices: {},
      // Cursors and the rewind they name (ADR 0044): only for the chat, which has a transcript to cut.
      ...(LOTSMAN_AIR_META ? { cursors: {}, rewind: {} } : {}),
    },
    _meta: { ...LOTSMAN_AIR_META, ...CHILD_UPDATES_META },
  };
}

/**
 * Answers a `session/request_permission`.
 *
 * The parameter is the request and the answer is an option id **the agent offered** — a gate
 * cannot invent an outcome, and it cannot return a bare "yes" that the agent then maps to
 * whatever `allow_always` meant. Returning `null` is the one thing every gate may do; it means
 * "cancelled", which is how a cancelled prompt turn is answered.
 */
export type PermissionGate = (request: RequestPermissionRequest) => Promise<string | null> | string | null;

/** The default gate. Denies by choosing nothing, so the turn is reported as cancelled. */
export const denyAll: PermissionGate = () => null;

/**
 * Picks a rejecting option out of the ones the agent offered, so the turn ends the way the
 * protocol expects rather than being dropped. Falls back to `null` when the agent offered no
 * rejecting option at all — an agent that offers only `allow_*` must not get an allow out of a
 * gate that declined.
 */
export function rejectOnce(request: RequestPermissionRequest): string | null {
  const rejecting = request.options.find((option) => option.kind.startsWith('reject'));
  return rejecting?.optionId ?? null;
}

export function cancelledOutcome(): RequestPermissionResponse {
  return { outcome: { outcome: 'cancelled' } };
}

export function selectedOutcome(optionId: string): RequestPermissionResponse {
  return { outcome: { outcome: 'selected', optionId } };
}

/**
 * The agent's requests against the client, answered by a `ClientGate`.
 *
 * `readTextFile` and `writeTextFile` are answered unconditionally with an error and are NOT part
 * of the interface. That is deliberate: a gate that could answer them would make "one more
 * capability" a two-line change to a callback, which is exactly the shape of a decision that
 * should be a change to *this file*.
 */
export interface ClientGate {
  /** Fail-closed by default. See `denyAll` and the note on `PermissionGate`. */
  readonly permission: PermissionGate;
  /**
   * **The one file the agent may read through `fs/read_text_file`, and only because a person said yes.**
   * Absent (the default), every read is refused, guardrail 3 unchanged. A gate that has it answers with
   * the file's text, or `null` for a refusal; anything it throws is a refusal too. Writes have no such
   * door: `fs/write_text_file` is always refused. The capability announcement stays `false`, so an
   * agent that asks anyway is one that reads outside what it was given (`~/.claude/…`), and this is the
   * place that turns that into a question instead of a silent "failed".
   */
  readTextFile?(request: ReadTextFileRequest): Promise<string | null> | string | null;
  /** Advisory only — lotsman never refuses a request because of it. */
  describe?(request: CreateElicitationRequest): Promise<string | null> | string | null;
}

/** A gate that refuses everything. The default for every entry point that does not pass one. */
export const DENY_EVERYTHING: ClientGate = { permission: denyAll };

export function readTextFileRefused(request: ReadTextFileRequest): never {
  throw new FileSystemRefusedError(request.path);
}

export function writeTextFileRefused(request: WriteTextFileRequest): never {
  throw new FileSystemRefusedError(request.path);
}

/**
 * The error lotsman returns for a file-system request it does not answer. It is a *refusal*, not
 * a failure: the agent is expected to carry on without that capability, and a good one will.
 */
export class FileSystemRefusedError extends Error {
  readonly path: string;

  constructor(path: string) {
    super(
      `lotsman does not expose a file system to agents: ${path} was refused on principle, not by accident.`,
    );
    this.name = 'FileSystemRefusedError';
    this.path = path;
  }
}

// ─── authentication: trap 1 of the plan ─────────────────────────────────────────────────────

/**
 * The auth methods an agent advertises, split by what lotsman can do about them.
 *
 * `opencode acp` advertises `{ id: "opencode-login", name: "Login with opencode", description:
 * "Run `opencode auth login` in the terminal" }` — no `type`, and a description that is not in
 * the schema. Read as the protocol's *agent* auth method it means "the client is expected to
 * arrange the login itself", which is what `lotsman auth` does: it runs the command the agent's
 * own `authenticate` would have run, outside the ACP channel. Dying on a missing
 * `opencode auth login` is trap 1 of the plan, and this classification is the first half of the
 * fix.
 */
export interface ClassifiedAuthMethods {
  /** The agent can run the login itself, in the terminal it already owns. */
  terminal: AuthMethodInfo[];
  /** lotsman has to arrange the login, or the session cannot start. */
  agent: AuthMethodInfo[];
  /** Nothing to do. The agent wants no authentication. */
  none: boolean;
}

export function classifyAuthMethods(methods: AuthMethodInfo[] | undefined): ClassifiedAuthMethods {
  const list = methods ?? [];
  const terminal: AuthMethodInfo[] = [];
  const agent: AuthMethodInfo[] = [];
  for (const method of list) {
    if (method.kind === 'terminal' || hasArgs(method)) terminal.push(method);
    else agent.push(method);
  }
  return { terminal, agent, none: list.length === 0 };
}

/**
 * Some agents omit the `type` tag but do hand over a command. `args` is the only shape that lets
 * a client do anything, so its presence is the better signal than a missing tag.
 */
function hasArgs(method: AuthMethodInfo): boolean {
  return Array.isArray(method.args) && method.args.length > 0;
}

// ─── the "scope, not a permission" canary ───────────────────────────────────────────────────

/** The keys that would turn a persisted session into a capability to hand around. */
const AUTHORITY_KEYS = ['allow', 'allowed', 'permissions', 'grants', 'capabilities', 'policy'];

/**
 * Throws when a record that is about to be persisted carries anything that could be read back as
 * a pre-authorization.
 *
 * This is a canary, not a type: TypeScript cannot stop a later `{ ...session, grants: [...] }`
 * from type-checking. What it stops is that shape from being *stored* — and stored is where it
 * starts to travel, through `resume`, through a config file, through a group chat.
 */
export function assertScopeIsNotAuthority(record: Record<string, unknown>): void {
  for (const key of AUTHORITY_KEYS) {
    if (key in record) {
      throw new Error(
        `a lotsman session may not carry "${key}": a session says what is reachable, not what is ` +
          'allowed. Grant per call, in the gate — never here.',
      );
    }
  }
}
