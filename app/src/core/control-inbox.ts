/**
 * How `lotsman_screenshot`, `lotsman_restart` (ADR 0014) and the session tools (ADR 0021) reach the
 * window.
 *
 * The same shape as the run inbox (`run-inbox.ts`) and for the same reason: the tools run in `lotsman mcp`,
 * a stdio child the *agent* starts, and the window is another process. A request is a file; the window
 * claims it by rename and acts. A screenshot is also *answered*: the window writes a response file and the
 * child waits for it, a bounded number of polls, because the agent needs the picture back in the same call.
 *
 * A picture or a restart carries only a kind. A session request also carries its tool arguments and a
 * proof of the main session's token; the window checks both again (`session-desk.ts`). Nothing the agent
 * writes here can choose what the window does beyond those kinds — and there is deliberately no kind for
 * pressing a key, running an action or touching a widget (ADR 0014, the self-approval rule; ADR 0021 widens
 * the kinds by the five session ones and nothing else).
 *
 * A request nobody serves goes stale and is dropped instead of acted on at the next start: a restart filed
 * while no window was up must not restart the window an hour later.
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { ensureDir, writePrivateFile } from './private-file.ts';

/**
 * The session kinds (ADR 0021 point 4, and `session_reset` from ADR 0029): the session tools, served by
 * the window's `SessionDesk`. None presses, clicks or answers; each is refused unless the request proves
 * a session token.
 */
export const SESSION_KINDS = [
  'session_start',
  'session_send',
  'session_read',
  'sessions_list',
  'session_stop',
  'session_reset',
  // ADR 0056: a session below the caller goes on with another account of its agent.
  'session_account',
  // ADR 0032: an agent asks the person a question. Only the person answers it, in the chat or on a device.
  'person_ask',
  // ADR 0052: an agent asks the person to switch on one of their MCP servers for its session.
  'mcp_request',
  // ADR 0035: send to a session and wait for the reply of that turn.
  'session_ask',
] as const;
type SessionKind = (typeof SESSION_KINDS)[number];

/** Everything an agent can ask its own Lotsman to do: a picture, a restart (ADR 0014), and the session kinds. */
export const CONTROL_KINDS = ['screenshot', 'restart', ...SESSION_KINDS] as const;
type ControlKind = (typeof CONTROL_KINDS)[number];

function isSessionKind(kind: ControlKind): kind is SessionKind {
  return (SESSION_KINDS as readonly string[]).includes(kind);
}

/**
 * How long the window lets one `lotsman_session_ask` call wait for the turn it caused (ADR 0032 amendment: 30 s).
 * Whoever filed it has to wait longer than that, or it never hears "still open".
 */
export const ASK_WAIT_MS = 30_000;

/** How long a request stays worth acting on. */
export const CONTROL_REQUEST_MAX_AGE_MS = 60_000;

export interface ControlRequest {
  readonly id: string;
  readonly kind: ControlKind;
  /** Epoch ms of the filing. */
  readonly at: number;
  /** A session request's arguments, as the tool got them. Only session kinds carry any. */
  readonly args?: Readonly<Record<string, unknown>>;
  /** `proofOf(token, id)`: shows the filer holds the main session's token without writing the token down. */
  readonly proof?: string;
}

/** The environment variable that carries the main session's token to its `lotsman mcp` (ADR 0021 point 5). */
export const MAIN_TOKEN_ENV = 'LOTSMAN_MAIN_TOKEN';

/**
 * The environment variable that carries any session's own token (ADR 0023). `lotsman mcp` reads it
 * first and falls back to `MAIN_TOKEN_ENV`, which an older window still sets.
 */
export const SESSION_TOKEN_ENV = 'LOTSMAN_SESSION_TOKEN';

/**
 * Set to `ask` on a chat whose token carries `lotsman_ask_person` only (ADR 0032): the person turned the
 * session tools off for it (`sessionTools` `"main"` or `"off"`), but every chat may ask the person.
 */
export const TOOLS_SCOPE_ENV = 'LOTSMAN_TOOLS_SCOPE';

/**
 * The proof a request carries that its filer holds `token`: a SHA-256 over the token and the request id.
 * The token itself never reaches a file (ADR 0021 point 5); the proof is good for this one request only.
 */
export function proofOf(token: string, id: string): string {
  return createHash('sha256').update(`lotsman-main-session\0${token}\0${id}`).digest('hex');
}

/** Whether `request` proves `token`. An empty token proves nothing. */
export function proofMatches(token: string, request: Pick<ControlRequest, 'id' | 'proof'>): boolean {
  return token !== '' && request.proof !== undefined && request.proof === proofOf(token, request.id);
}

interface SubmitOptions {
  readonly args?: Readonly<Record<string, unknown>>;
  /** The main session's token; written as a proof, never as itself. */
  readonly token?: string;
}

export interface ControlResponse {
  readonly ok: boolean;
  readonly text: string;
  /** A PNG, base64. */
  readonly png?: string;
  /** Structured content for the tool's answer. */
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface WaitOptions {
  /** Milliseconds between looks. */
  readonly pollMs?: number;
  /** How many looks at most: the wait is `pollMs × maxPolls`, never open-ended. */
  readonly maxPolls?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface ControlInbox {
  /** File a request; returns its id. */
  submit(kind: ControlKind, options?: SubmitOptions): string;
  /** Every fresh request, oldest first, each removed as it is returned. Stale and malformed ones are dropped. */
  take(now?: number): ControlRequest[];
  /** The window's answer to a request. */
  respond(id: string, response: ControlResponse): void;
  /** The answer to `id`, or `null` when none came within the bound. */
  wait(id: string, options?: WaitOptions): Promise<ControlResponse | null>;
  /** Take a request back that was not answered. `true`: nobody had taken it, so nothing comes of it. */
  withdraw(id: string): boolean;
}

const DEFAULT_POLL_MS = 250;
const DEFAULT_MAX_POLLS = 40;

function isKind(value: unknown): value is ControlKind {
  return (CONTROL_KINDS as readonly unknown[]).includes(value);
}

function parseRequest(text: string): ControlRequest | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { id, kind, at, args, proof } = value as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return null;
    if (!isKind(kind) || typeof at !== 'number') return null;
    // A picture or a restart takes nothing: a request that carries arguments anyway is not one of ours.
    if (!isSessionKind(kind)) return args === undefined && proof === undefined ? { id, kind, at } : null;
    if (args !== undefined && (typeof args !== 'object' || args === null || Array.isArray(args))) return null;
    if (proof !== undefined && (typeof proof !== 'string' || !/^[0-9a-f]{64}$/.test(proof))) return null;
    return {
      id,
      kind,
      at,
      ...(args !== undefined ? { args: args as Record<string, unknown> } : {}),
      ...(proof !== undefined ? { proof } : {}),
    };
  } catch {
    return null;
  }
}

function parseResponse(text: string): ControlResponse | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { ok, text: said, png, data } = value as Record<string, unknown>;
    if (typeof ok !== 'boolean' || typeof said !== 'string') return null;
    const record = typeof data === 'object' && data !== null && !Array.isArray(data);
    return {
      ok,
      text: said,
      ...(typeof png === 'string' ? { png } : {}),
      ...(record ? { data: data as Record<string, unknown> } : {}),
    };
  } catch {
    return null;
  }
}

export function controlInbox(stateDir: string, now: () => number = Date.now): ControlInbox {
  const requests = join(stateDir, 'control-requests');
  const responses = join(stateDir, 'control-responses');
  return {
    submit: (kind, options = {}) => {
      const id = randomUUID();
      ensureDir(requests);
      const request: ControlRequest = {
        id,
        kind,
        at: now(),
        ...(options.args !== undefined ? { args: options.args } : {}),
        ...(options.token ? { proof: proofOf(options.token, id) } : {}),
      };
      writePrivateFile(join(requests, `${now()}-${id}.json`), `${JSON.stringify(request)}\n`, 'control');
      return id;
    },
    take: (at = now()) => {
      if (!existsSync(requests)) return [];
      const taken: ControlRequest[] = [];
      for (const name of readdirSync(requests)
        .filter((file) => file.endsWith('.json'))
        .sort()) {
        const file = join(requests, name);
        const claimed = `${file}.taken`;
        try {
          renameSync(file, claimed);
        } catch {
          continue;
        }
        let request: ControlRequest | null = null;
        try {
          request = parseRequest(readFileSync(claimed, 'utf8'));
        } finally {
          rmSync(claimed, { force: true });
        }
        if (request && at - request.at <= CONTROL_REQUEST_MAX_AGE_MS) taken.push(request);
      }
      return taken;
    },
    respond: (id, response) => {
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('not a request id');
      mkdirSync(responses, { recursive: true, mode: 0o700 });
      writePrivateFile(join(responses, `${id}.json`), `${JSON.stringify(response)}\n`, 'control');
    },
    wait: async (id, options = {}) => {
      const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
      const maxPolls = options.maxPolls ?? DEFAULT_MAX_POLLS;
      const sleep = options.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
      const file = join(responses, `${id}.json`);
      for (let poll = 0; poll < maxPolls; poll++) {
        if (existsSync(file)) {
          let response: ControlResponse | null = null;
          try {
            response = parseResponse(readFileSync(file, 'utf8'));
          } finally {
            rmSync(file, { force: true });
          }
          if (response) return response;
        }
        await sleep(pollMs);
      }
      return null;
    },
    withdraw: (id) => {
      if (!existsSync(requests)) return false;
      const name = readdirSync(requests).find((file) => file.endsWith(`-${id}.json`));
      if (name === undefined) return false;
      try {
        // Whoever takes it renames it first, so only one of the two gets it.
        unlinkSync(join(requests, name));
        return true;
      } catch {
        return false;
      }
    },
  };
}
