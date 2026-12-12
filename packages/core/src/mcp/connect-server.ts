/**
 * Connect to a SESSION's own MCP server — stdio, http or sse — to learn its tools.
 *
 * `connectMcp` in `messenger/mcp-client.ts` only ever spawns the messenger's one hardcoded stdio
 * server; this is the generalisation `mcp/session-info.ts` needs for an arbitrary `McpServer` from
 * a conversation's `mcpServers`. Stdio still goes through `StdioChannel` (the sandbox rewrite, the
 * process-group kill); http and sse have no sandbox to rewrite — a URL is a URL on either side of
 * `flatpak-spawn` — so they use the MCP SDK's own transports directly.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';

import type { HttpHeader, McpServer } from '@lotsman/acp';

import {
  connectMcp,
  wrapClient,
  DEFAULT_CONNECT_TIMEOUT_MS,
  type ConnectOptions,
  type McpTools,
} from '../messenger/mcp-client.ts';

const CLIENT_NAME = 'lotsman';
const CLIENT_VERSION = '0.3.0';

function headersOf(headers: readonly HttpHeader[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const header of headers) out[header.name] = header.value;
  return out;
}

/** How long an http session's goodbye may take before the connection is dropped regardless. */
const GOODBYE_TIMEOUT_MS = 2_000;

/**
 * An http or sse server. When it does not answer as an MCP one, the budget runs out or
 * `options.signal` aborts, the transport is torn down before this throws.
 *
 * **The budget is this function's own, not only the SDK's.** `client.connect`'s `timeout` covers the
 * `initialize` request alone; an sse transport first waits for the server's `endpoint` event, with
 * no limit, so a URL that accepts the connection and then streams something else would hold an
 * `EventSource` open for ever.
 */
async function connectRemote(
  server: McpServer & { type: 'http' | 'sse' },
  options: ConnectOptions,
): Promise<McpTools> {
  let url: URL;
  try {
    url = new URL(server.url);
  } catch {
    // Fixed wording: a parser's own message may quote the input, and the input may carry a token.
    throw new Error(`${server.name} has no valid URL`);
  }
  const requestInit: RequestInit = { headers: headersOf(server.headers) };
  const http = server.type === 'http' ? new StreamableHTTPClientTransport(url, { requestInit }) : null;
  const transport: Transport = http ?? new SSEClientTransport(url, { requestInit });
  const client = new Client({ name: CLIENT_NAME, version: CLIENT_VERSION });
  // An http server keeps a session per client; saying goodbye is what lets it drop ours now.
  const goodbye = http
    ? () =>
        Promise.race([
          http.terminateSession(),
          new Promise<void>((resolve) => setTimeout(resolve, GOODBYE_TIMEOUT_MS)),
        ])
    : undefined;
  const tools = wrapClient(client, undefined, goodbye);
  const timeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const { signal } = options;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  const gaveUp = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('no answer in time')), timeoutMs);
    onAbort = () => reject(new Error('cancelled'));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([client.connect(transport, { timeout: timeoutMs }), gaveUp]);
  } catch (error) {
    await transport.close?.().catch(() => {});
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${server.name} did not answer as an MCP server: ${reason}`);
  } finally {
    clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
  return tools;
}

/**
 * Connect to one server from a session's `mcpServers` and read its `tools/list` — the one place
 * lotsman actively reaches a configured server instead of only forwarding it unread (AGENTS.md:
 * "MCP is passed through, not known"). Rejects with the reason when the server cannot be reached;
 * the caller (`describeSessionServers`) is what turns that into a per-server result instead of a
 * thrown error.
 */
export async function connectMcpServer(server: McpServer, options: ConnectOptions = {}): Promise<McpTools> {
  if (server.type === 'http' || server.type === 'sse') return connectRemote(server, options);
  const env: Record<string, string> = {};
  for (const variable of server.env) env[variable.name] = variable.value;
  return connectMcp(
    { id: server.name, title: server.name, program: server.command, args: server.args, env },
    options,
  );
}
