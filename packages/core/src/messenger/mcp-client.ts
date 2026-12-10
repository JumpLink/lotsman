/**
 * A small MCP client: spawn one stdio server, call its tools, learn when it dies.
 *
 * Generic on purpose — it knows no messenger. `MessengerChannel` and the receive loop talk to the
 * `McpTools` interface, and a test hands them a fake; only `connectMcp` touches the SDK and a process.
 *
 * **The process side is `StdioChannel`, not the SDK's `StdioClientTransport`.** The SDK's transport
 * spawns through `cross-spawn`, which knows nothing of the Flatpak sandbox: a curlew on the host is
 * reached through `flatpak-spawn --host` (`toHostCommand`), and that rewrite lives in `StdioChannel`
 * together with the process-group kill and the stdout/stderr end gate. So the SDK supplies the
 * protocol (`Client`) and lotsman supplies the pipe, through the SDK's `Transport` seam.
 *
 * MCP's stdio framing is one JSON message per line, the same as ACP's, which is why `StdioChannel`
 * carries it unchanged.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { JSONRPCMessageSchema, type JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';

import type { RawChannel } from '@lotsman/acp/transport';

import { StdioChannel, type AgentCommand } from '../agents/stdio.ts';

export interface McpCallOptions {
  /** How long to wait for the tool's answer. The SDK default (60 s) is too short for a long-poll. */
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** One tool of `tools/list`: its name and the property names of its input schema. */
export interface McpToolInfo {
  readonly name: string;
  readonly inputs: readonly string[];
}

/** The part of an MCP server the messenger needs: call a tool, and know when the server is gone. */
export interface McpTools {
  /**
   * The tool's result as a value: `structuredContent` if the server sent one, else the first text
   * block parsed as JSON, else that text. A tool error (`isError`) throws `McpToolError`.
   */
  call(tool: string, args: Readonly<Record<string, unknown>>, options?: McpCallOptions): Promise<unknown>;
  /** The tools the server lists, with the names of their inputs — what `negotiateContract` reads. */
  describeTools(): Promise<readonly McpToolInfo[]>;
  /** Settles when the connection ends, for whatever reason. Never rejects. */
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

/** The server answered, but with a tool error. The connection is fine. */
export class McpToolError extends Error {
  constructor(
    readonly tool: string,
    message: string,
  ) {
    super(`${tool}: ${message}`);
    this.name = 'McpToolError';
  }
}

/** A newline-framed `RawChannel` as the SDK's `Transport`. */
class ChannelTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  #buffer = '';
  #ended = false;

  constructor(private readonly channel: RawChannel) {
    channel.onData((chunk) => this.#read(chunk));
    channel.onEnd((reason) => {
      if (reason) this.onerror?.(reason);
      this.#end();
    });
  }

  async start(): Promise<void> {}

  async send(message: JSONRPCMessage): Promise<void> {
    this.channel.send(JSON.stringify(message));
  }

  async close(): Promise<void> {
    this.channel.terminate();
    this.#end();
  }

  #end(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.onclose?.();
  }

  #read(chunk: string): void {
    this.#buffer += chunk;
    let newline: number;
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (line === '') continue;
      try {
        this.onmessage?.(JSONRPCMessageSchema.parse(JSON.parse(line)));
      } catch (error) {
        this.onerror?.(error instanceof Error ? error : new Error(String(error)));
      }
    }
  }
}

export interface ConnectOptions {
  /** One line of the server's stderr — its log. Delivered, never interpreted. */
  readonly onStderr?: (line: string) => void;
  /** How long the handshake may take. */
  readonly connectTimeoutMs?: number;
  /** Aborting ends a handshake still in flight, and the process behind it, at once. */
  readonly signal?: AbortSignal;
}

/** Exported so `mcp/connect-server.ts` shares one answer for "how long is too long to connect". */
export const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;

interface ToolResult {
  readonly isError?: boolean;
  readonly structuredContent?: unknown;
  readonly content?: readonly { readonly type: string; readonly text?: string }[];
}

/** What a tool result means as a value (see `McpTools.call`). */
export function resultValue(tool: string, result: ToolResult): unknown {
  const text = result.content?.find((block) => block.type === 'text')?.text;
  if (result.isError) throw new McpToolError(tool, text ?? 'the tool reported an error');
  if (result.structuredContent !== undefined) return result.structuredContent;
  if (text === undefined) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * An already-connected SDK `Client` as `McpTools` — the half of `connectMcp` that knows nothing of
 * stdio or the sandbox, so `mcp/connect-server.ts` can wrap an http/sse connection the same way
 * without copying `call`/`describeTools`/`close`. `onClose` is extra teardown beyond the SDK's own
 * `client.close()` — the stdio channel's process kill, which must run even if the SDK call hangs.
 * `beforeClose` is a goodbye that needs the connection still open (an http session's DELETE); the
 * caller bounds it, a failure is ignored.
 *
 * **Call this BEFORE `client.connect`.** It assigns `client.onclose`, and a server that answers
 * `initialize` and dies in the same breath would otherwise close a client nobody is listening to:
 * `closed` would never settle, and the messenger loop waiting on it would never reconnect.
 */
export function wrapClient(
  client: Client,
  onClose?: () => void,
  beforeClose?: () => Promise<void>,
): McpTools {
  let markClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    markClosed = resolve;
  });
  client.onclose = () => markClosed();
  return {
    closed,
    async call(tool, args, callOptions = {}) {
      const result = (await client.callTool({ name: tool, arguments: { ...args } }, undefined, {
        ...(callOptions.timeoutMs !== undefined ? { timeout: callOptions.timeoutMs } : {}),
        ...(callOptions.signal ? { signal: callOptions.signal } : {}),
      })) as ToolResult;
      return resultValue(tool, result);
    },
    async describeTools() {
      const listed = await client.listTools();
      return listed.tools.map((tool) => ({
        name: tool.name,
        inputs: Object.keys(tool.inputSchema?.properties ?? {}),
      }));
    },
    async close() {
      if (beforeClose) await beforeClose().catch(() => {});
      await client.close().catch(() => {});
      onClose?.();
      markClosed();
    },
  };
}

/** Start `command` and complete the MCP handshake. Rejects with the reason when it cannot. */
export async function connectMcp(command: AgentCommand, options: ConnectOptions = {}): Promise<McpTools> {
  const channel = new StdioChannel({
    command,
    ...(options.onStderr ? { onStderr: options.onStderr } : {}),
  });
  const transport = new ChannelTransport(channel);
  const client = new Client({ name: 'lotsman', version: '0.3.0' });
  const tools = wrapClient(client, () => channel.terminate());
  let failure: Error | undefined;
  transport.onerror = (error) => {
    failure = error;
  };

  const timeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const { signal } = options;
  // Ending the channel is what ends the handshake: the SDK rejects every pending request when its
  // transport closes, so the `catch` below runs without waiting for the timeout.
  const onAbort = (): void => channel.terminate();
  if (signal?.aborted) onAbort();
  else signal?.addEventListener('abort', onAbort, { once: true });
  try {
    await client.connect(transport, { timeout: timeoutMs });
  } catch (error) {
    channel.terminate();
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`${command.program} did not start as an MCP server: ${failure?.message ?? reason}`);
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }

  return tools;
}
