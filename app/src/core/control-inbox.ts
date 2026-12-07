/**
 * How `lotsman_screenshot` and `lotsman_restart` reach the window (ADR 0014).
 *
 * The same shape as the run inbox (`run-inbox.ts`) and for the same reason: the tools run in `lotsman mcp`,
 * a stdio child the *agent* starts, and the window is another process. A request is a file; the window
 * claims it by rename and acts. A screenshot is also *answered*: the window writes a response file and the
 * child waits for it, a bounded number of polls, because the agent needs the picture back in the same call.
 *
 * A request carries only a kind. Nothing the agent writes here can choose what the window does beyond
 * "take a picture" or "ask for a restart" — and there is deliberately no kind for pressing a key, running
 * an action or touching a widget (ADR 0014, the self-approval rule).
 *
 * A request nobody serves goes stale and is dropped instead of acted on at the next start: a restart filed
 * while no window was up must not restart the window an hour later.
 */

import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { ensureDir, writePrivateFile } from './private-file.ts';

/** The only two things an agent can ask its own Lotsman to do. */
export const CONTROL_KINDS = ['screenshot', 'restart'] as const;
export type ControlKind = (typeof CONTROL_KINDS)[number];

/** How long a request stays worth acting on. */
export const CONTROL_REQUEST_MAX_AGE_MS = 60_000;

export interface ControlRequest {
  readonly id: string;
  readonly kind: ControlKind;
  /** Epoch ms of the filing. */
  readonly at: number;
}

export interface ControlResponse {
  readonly ok: boolean;
  readonly text: string;
  /** A PNG, base64. */
  readonly png?: string;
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
  submit(kind: ControlKind): string;
  /** Every fresh request, oldest first, each removed as it is returned. Stale and malformed ones are dropped. */
  take(now?: number): ControlRequest[];
  /** The window's answer to a request. */
  respond(id: string, response: ControlResponse): void;
  /** The answer to `id`, or `null` when none came within the bound. */
  wait(id: string, options?: WaitOptions): Promise<ControlResponse | null>;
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
    const { id, kind, at } = value as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return null;
    if (!isKind(kind) || typeof at !== 'number') return null;
    return { id, kind, at };
  } catch {
    return null;
  }
}

function parseResponse(text: string): ControlResponse | null {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { ok, text: said, png } = value as Record<string, unknown>;
    if (typeof ok !== 'boolean' || typeof said !== 'string') return null;
    return { ok, text: said, ...(typeof png === 'string' ? { png } : {}) };
  } catch {
    return null;
  }
}

export function controlInbox(stateDir: string, now: () => number = Date.now): ControlInbox {
  const requests = join(stateDir, 'control-requests');
  const responses = join(stateDir, 'control-responses');
  return {
    submit: (kind) => {
      const id = randomUUID();
      ensureDir(requests);
      writePrivateFile(
        join(requests, `${now()}-${id}.json`),
        `${JSON.stringify({ id, kind, at: now() })}\n`,
        'control',
      );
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
  };
}
