/**
 * "What does this session actually have" — every configured MCP server, reached once to read its
 * tools.
 *
 * One promise per server, and none of them ever rejects: a server that cannot be reached is a row
 * with an error, not a crash for its neighbours, and the caller does not have to remember
 * `Promise.allSettled` to get that. Each promise also settles on its own schedule, so a host can
 * render a server's row the moment its answer is in rather than waiting for the slowest one.
 *
 * **Three bounds, because a stdio server is a whole process.** Every server has a deadline that
 * covers the handshake AND `tools/list` (the SDK's own 60 s for the second is far too long for a
 * page somebody is looking at); at most `concurrency` servers are alive at once, so seven
 * configured servers are never seven runtimes side by side on a phone; and an `AbortSignal` ends
 * what is still running the moment nobody is looking any more.
 *
 * **The reason is scrubbed.** A server's `env` and `headers` are where its token lives, and a
 * failure text quotes whatever the transport or the server chose to say. `scrubSecrets` replaces
 * every configured value before the text leaves this file.
 */

import type { McpServer } from '@lotsman/acp';

import { connectMcpServer } from './connect-server.ts';
import type { ConnectOptions, McpToolInfo, McpTools } from '../messenger/mcp-client.ts';

/** How long one server gets for handshake plus `tools/list`. */
export const DEFAULT_DESCRIBE_TIMEOUT_MS = 15_000;
/** How many servers are connected at the same time. */
export const DEFAULT_DESCRIBE_CONCURRENCY = 2;

/** Why there are no tools: it took too long, it could not be reached, or nobody waited for it. */
export type McpServerFailure = 'timeout' | 'unreachable' | 'cancelled';

export interface McpServerTools {
  readonly server: string;
  readonly state: 'ok' | 'error';
  readonly tools: readonly McpToolInfo[];
  /** What kind of failure; `null` for `state: 'ok'`. A host words this itself, in its language. */
  readonly failure: McpServerFailure | null;
  /** The transport's own reason, scrubbed and cut to one line; `null` when there is none to give. */
  readonly error: string | null;
}

export interface DescribeOptions {
  /** A seam for a test; a real caller never passes it. */
  readonly connect?: (server: McpServer, options: ConnectOptions) => Promise<McpTools>;
  readonly timeoutMs?: number;
  readonly concurrency?: number;
  /** Aborting ends every connection still open and answers `cancelled` for what had no result yet. */
  readonly signal?: AbortSignal;
}

const SCRUBBED = '•••';
/**
 * Below this a value is a flag (`1`, `true`, `de`), and replacing it would shred the sentence. The
 * price is that a credential this short (a PIN) is not recognised; none is worth the name.
 */
const MIN_SECRET_LENGTH = 6;
const MAX_REASON_LENGTH = 240;

/** A flag whose NEXT argument is the credential: `--api-key abc`, `--token abc`. */
const SECRET_FLAG = /key|token|secret|password|passwd|auth|credential/i;

/**
 * Every value of `server` that may be a credential: env and header values, what its arguments
 * assign (`--key=value`) or what follows a flag named like a secret, and the URL's user and
 * password. Values under `MIN_SECRET_LENGTH` are left alone — see there.
 */
function secretsOf(server: McpServer): string[] {
  const values: string[] = [];
  if (server.type === 'http' || server.type === 'sse') {
    for (const header of server.headers) values.push(header.value);
    // Read from the text itself, not through `URL`: runtimes disagree on what a parser makes of a
    // password with a literal `%`, and one that rejects the URL would leave nothing to scrub.
    const userInfo = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)@/i.exec(server.url)?.[1] ?? '';
    const colon = userInfo.indexOf(':');
    const parts = colon < 0 ? [userInfo] : [userInfo.slice(0, colon), userInfo.slice(colon + 1)];
    for (const raw of parts) {
      values.push(raw);
      try {
        values.push(decodeURIComponent(raw));
      } catch {
        // A literal `%`: the raw form above is all there is.
      }
    }
  } else {
    for (const variable of server.env) values.push(variable.value);
    server.args.forEach((arg, index) => {
      const assigned = arg.indexOf('=');
      if (assigned >= 0) values.push(arg.slice(assigned + 1));
      const flag = index > 0 ? server.args[index - 1]! : '';
      if (flag.startsWith('-') && SECRET_FLAG.test(flag)) values.push(arg);
    });
  }
  // Longest first, so a value that contains another one is replaced whole.
  return [...new Set(values)]
    .filter((value) => value.length >= MIN_SECRET_LENGTH)
    .sort((a, b) => b.length - a.length);
}

/**
 * Every URL in `text` cut down to scheme and host. A token lives in the user part, a path segment
 * or the query, in whichever encoding the quoting side chose; the host is what a person needs to
 * see which server it was, so that is all that stays.
 */
function withoutUrlDetails(text: string): string {
  return text.replace(
    /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/?#"'<>]*)([^\s"'<>]*)/gi,
    (_all, scheme, authority, rest) => {
      const host = String(authority).slice(String(authority).lastIndexOf('@') + 1);
      return `${scheme}${host}${rest === '' || rest === '/' ? rest : `/${SCRUBBED}`}`;
    },
  );
}

/**
 * `text` without any value `server` was configured with, as one line of bounded length. A header
 * value such as `Bearer abc` is also matched by its last word, which is the token itself.
 */
export function scrubSecrets(text: string, server: McpServer): string {
  let out = text;
  for (const secret of secretsOf(server)) {
    out = out.split(secret).join(SCRUBBED);
    const word = secret.split(/\s+/).pop() ?? '';
    if (word !== secret && word.length >= MIN_SECRET_LENGTH) out = out.split(word).join(SCRUBBED);
  }
  out = withoutUrlDetails(out).replace(/\s+/g, ' ').trim();
  return out.length > MAX_REASON_LENGTH ? `${out.slice(0, MAX_REASON_LENGTH - 1)}…` : out;
}

/** At most `limit` tasks at once, in the order they asked. */
function limiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running >= limit) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await task();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

function failed(server: McpServer, failure: McpServerFailure, reason: unknown): McpServerTools {
  const text = reason === null ? '' : reason instanceof Error ? reason.message : String(reason);
  return {
    server: server.name,
    state: 'error',
    tools: [],
    failure,
    error: text === '' ? null : scrubSecrets(text, server),
  };
}

/**
 * One server's tools, or why there are none. Whatever happens first — the answer, the deadline or
 * the abort — decides the result, and the connection is closed in every one of the three: a view
 * that only opens this on demand must not leave a server process or a remote session behind. The
 * close is not awaited, so a server that is slow to die cannot hold its own row back.
 */
async function describeOneServer(
  server: McpServer,
  connect: (server: McpServer, options: ConnectOptions) => Promise<McpTools>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<McpServerTools> {
  if (signal?.aborted) return failed(server, 'cancelled', null);
  // A holder, not a `let`: the assignment happens in a closure, where TypeScript cannot follow it.
  const held: { client: McpTools | null } = { client: null };
  let settled = false;
  /** Aborted the moment this function has its result, whichever of the three produced it. */
  const gaveUp = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const close = (which: McpTools): void => {
    void which.close().catch(() => {});
  };

  const answer = (async (): Promise<McpServerTools> => {
    // The same budget for the handshake alone, and a signal that ends it early: a stdio child that
    // never answers is killed by the one that spawned it, at the deadline or the abort.
    const connected = await connect(server, { connectTimeoutMs: timeoutMs, signal: gaveUp.signal });
    if (settled) {
      close(connected);
      return failed(server, 'cancelled', null);
    }
    held.client = connected;
    const tools = await connected.describeTools();
    return { server: server.name, state: 'ok', tools, failure: null, error: null };
  })().catch((error: unknown) => failed(server, 'unreachable', error));

  const deadline = new Promise<McpServerTools>((resolve) => {
    timer = setTimeout(() => resolve(failed(server, 'timeout', null)), timeoutMs);
  });
  const aborted = new Promise<McpServerTools>((resolve) => {
    if (!signal) return;
    onAbort = () => resolve(failed(server, 'cancelled', null));
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([answer, deadline, aborted]);
  } finally {
    settled = true;
    gaveUp.abort();
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
    if (held.client) close(held.client);
  }
}

/**
 * One promise per server in `servers`, same order, each resolving to that server's tools or its
 * failure — never a rejection.
 */
export function describeSessionServers(
  servers: readonly McpServer[],
  options: DescribeOptions = {},
): readonly Promise<McpServerTools>[] {
  const connect = options.connect ?? connectMcpServer;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DESCRIBE_TIMEOUT_MS;
  const limit = limiter(Math.max(1, options.concurrency ?? DEFAULT_DESCRIBE_CONCURRENCY));
  return servers.map((server) => limit(() => describeOneServer(server, connect, timeoutMs, options.signal)));
}
