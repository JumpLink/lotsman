/**
 * Lotsman between an agent and the host's MCP servers (ADR 0062).
 *
 * **Why not the agent's own questions.** Measured: opencode and Pi run an MCP tool without asking, and Claude
 * Code does once the person allowed it anywhere in their settings. A rule that waits for
 * `session/request_permission` never sees those calls. Here every call passes, by its real name.
 *
 * The agent starts a small program per server (`relay-stub.ts`) that knows a port and a token and nothing else.
 * It connects back here, and only then the real server is started, as a child of the host. So the server's
 * environment, which may hold a key, never reaches the agent.
 *
 * Messages pass both ways as they are, except what brings something out of the server or does something there:
 * `tools/call` waits for `allow`, and so does reading a resource or a prompt. A no is answered here in words the
 * model can read. **Everything that is not a clear yes is a no**: a throw, a call that was cancelled meanwhile, a
 * closed relay. What goes on is written anew from what was read, so the server cannot read a line differently from
 * the gate.
 *
 * **A request this file does not know is answered as MCP answers one a server does not have**, and nobody is asked.
 * Measured: Claude Code and opencode 2.6.7 send `server/discover` each time they connect. A person cannot judge
 * that, and with this answer both go on with `initialize`.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Server, Socket } from 'node:net';

import { StdioChannel } from '../agents/stdio.ts';
import type { StdioMcpServer } from './host-limits.ts';
import { stubCommand } from './relay-stub.ts';

/** One call an agent makes on a host's server. */
export interface RelayCall {
  readonly server: string;
  /** The tool's name; for a resource or a prompt the request itself, `resources/read` or `prompts/get`. */
  readonly tool: string;
  /** From the server's own annotations: `read`, `delete` for a destructive one, else `other`. */
  readonly kind: 'read' | 'delete' | 'other';
  readonly input: unknown;
}

/** Whether a call may run. Asked for every one; anything but `true` is a no. */
export type RelayGate = (call: RelayCall, signal: AbortSignal) => Promise<boolean> | boolean;

/** What the model reads when a call was not allowed. */
export const RELAY_REFUSED =
  'This call was not allowed, so nothing was done. Do not try it again unless the person asks for it.';

/** The requests that only set up a connection or say what there is. */
const PASSES: ReadonlySet<unknown> = new Set([
  'initialize',
  'ping',
  'tools/list',
  'resources/list',
  'resources/templates/list',
  'prompts/list',
  'logging/setLevel',
]);

/** Requests that bring something out of the server. Asked about like a tool that reads. */
const READS: ReadonlySet<string> = new Set([
  'resources/read',
  'resources/subscribe',
  'resources/unsubscribe',
  'prompts/get',
  'completion/complete',
]);

/** JSON-RPC's own answer. */
const NO_SUCH_METHOD = { code: -32_601, message: 'Method not found' };

/** A tool result may hold a picture; a longer line is a broken peer. */
const MAX_LINE = 64 * 1024 * 1024;
/** The most a first message waits for the agent to know the host's tools. */
const LISTED_MS = 15_000;
/** The same for a server whose tools the agent has through an earlier connection. */
const LISTED_AGAIN_MS = 2_000;
/** What an agent needs to put a list it was sent to use. Measured: opencode 2.1.4 has none 200 ms after it. */
const TAKEN_IN_MS = 500;
/** A connection has to say who it is at once. */
const HELLO_MS = 10_000;

type Message = Record<string, unknown>;

function isRecord(value: unknown): value is Message {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Splits text into lines; `null` once one is too long. */
class Lines {
  #rest = '';
  push(chunk: string): string[] | null {
    const parts = (this.#rest + chunk).split('\n');
    this.#rest = parts.pop() ?? '';
    return this.#rest.length > MAX_LINE ? null : parts.filter((line) => line.trim() !== '');
  }
}

/** The two directions of one connection, without a socket or a process, so the rule has a test of its own. */
export class RelayLink {
  readonly #server: string;
  readonly #allow: RelayGate;
  readonly #toServer: (line: string) => void;
  readonly #toAgent: (line: string) => void;
  readonly #listed: () => void;
  /** What the server said about each of its tools. */
  readonly #tools = new Map<string, RelayCall['kind']>();
  readonly #listing = new Set<unknown>();
  readonly #waiting = new Map<unknown, AbortController>();
  #closed = false;

  constructor(options: {
    readonly server: string;
    readonly allow: RelayGate;
    readonly toServer: (line: string) => void;
    readonly toAgent: (line: string) => void;
    /** The agent was told which tools there are. */
    readonly listed?: () => void;
  }) {
    this.#server = options.server;
    this.#allow = options.allow;
    this.#toServer = options.toServer;
    this.#toAgent = options.toAgent;
    this.#listed = options.listed ?? (() => undefined);
  }

  /** A line of the agent. `false`: it is not MCP, and the connection ends. */
  fromAgent(line: string): boolean {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return false;
    }
    // A batch would need an answer in one piece; no agent here sends one, so it is refused, not looked into.
    if (!isRecord(message)) return false;
    const { method, id } = message;
    const told = typeof method === 'string' && method.startsWith('notifications/');
    if (method !== undefined && !told && !PASSES.has(method)) {
      // Without an id nobody waits for the answer, and nobody could be told about a no.
      if (typeof id !== 'string' && typeof id !== 'number') return true;
      if (method === 'tools/call' || (typeof method === 'string' && READS.has(method)))
        void this.#call(message, id);
      else this.#toAgent(JSON.stringify({ jsonrpc: '2.0', id, error: NO_SUCH_METHOD }));
      return true;
    }
    if (method === 'tools/list') this.#listing.add(id);
    if (method === 'notifications/cancelled' && isRecord(message['params'])) {
      const cancelled = this.#waiting.get(message['params']['requestId']);
      if (cancelled) {
        cancelled.abort();
        return true;
      }
    }
    this.#toServer(JSON.stringify(message));
    return true;
  }

  /** A line of the server. */
  fromServer(line: string): void {
    if (this.#closed) return;
    const listed = this.#listing.size > 0 && this.#learn(line);
    this.#toAgent(line);
    if (listed) this.#listed();
  }

  close(): void {
    this.#closed = true;
    for (const waiting of this.#waiting.values()) waiting.abort();
    this.#waiting.clear();
  }

  async #call(message: Message, id: string | number): Promise<void> {
    const params = isRecord(message['params']) ? message['params'] : {};
    const { method } = message;
    const isTool = method === 'tools/call';
    const tool = isTool ? params['name'] : method;
    const abort = new AbortController();
    this.#waiting.set(id, abort);
    let allowed = false;
    try {
      if (typeof tool === 'string') {
        const kind = isTool ? (this.#tools.get(tool) ?? 'other') : 'read';
        const input = isTool ? (params['arguments'] ?? {}) : params;
        const call = { server: this.#server, tool, kind, input };
        allowed = (await this.#allow(call, abort.signal)) === true;
      }
    } catch {
      allowed = false;
    }
    if (this.#waiting.get(id) === abort) this.#waiting.delete(id);
    if (this.#closed || abort.signal.aborted) return;
    if (allowed) return this.#toServer(JSON.stringify(message));
    const answer = isTool
      ? { result: { content: [{ type: 'text', text: RELAY_REFUSED }], isError: true } }
      : { error: { code: -32_000, message: RELAY_REFUSED } };
    this.#toAgent(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
  }

  /** Whether the line is the server's list of its tools; then what it says about them is kept. */
  #learn(line: string): boolean {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return false;
    }
    if (!isRecord(message) || !this.#listing.delete(message['id'])) return false;
    if (!isRecord(message['result'])) return true;
    const tools = message['result']['tools'];
    for (const tool of Array.isArray(tools) ? tools : []) {
      if (!isRecord(tool) || typeof tool['name'] !== 'string') continue;
      const notes = isRecord(tool['annotations']) ? tool['annotations'] : {};
      this.#tools.set(
        tool['name'],
        notes['readOnlyHint'] === true ? 'read' : notes['destructiveHint'] === true ? 'delete' : 'other',
      );
    }
    return true;
  }
}

/** Of one token: `missing` is not told yet, `over` needs no more words. */
type ListState = 'waiting' | 'listed' | 'missing' | 'over';

export interface HostToolRelayOptions {
  /** Where the small program is written. */
  readonly dir: string;
  readonly allow: RelayGate;
  /** One line a server wrote to stderr, with its name. */
  readonly onLog?: (line: string) => void;
}

/** One relay per agent process. It ends with it, and takes the servers along. */
export class HostToolRelay {
  readonly #options: HostToolRelayOptions;
  readonly #tokens = new Map<string, StdioMcpServer>();
  readonly #open = new Set<() => void>();
  /** What became of each token. */
  readonly #state = new Map<string, ListState>();
  readonly #taking = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #waiters = new Set<() => void>();
  readonly #listener: Server;
  readonly #port: number;

  private constructor(options: HostToolRelayOptions, listener: Server, port: number) {
    this.#options = options;
    this.#listener = listener;
    this.#port = port;
    listener.on('connection', (socket: Socket) => this.#connected(socket));
  }

  static async start(options: HostToolRelayOptions): Promise<HostToolRelay> {
    const { createServer } = await import('node:net');
    const listener = createServer();
    const port = await new Promise<number>((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(0, '127.0.0.1', () => {
        const address = listener.address();
        resolve(typeof address === 'object' && address ? address.port : 0);
      });
    });
    return new HostToolRelay(options, listener, port);
  }

  /** The same servers as the agent gets them: the small program, with a token for each. */
  wire(servers: readonly StdioMcpServer[]): StdioMcpServer[] {
    return servers.map((server) => {
      const token = randomBytes(32).toString('hex');
      this.#tokens.set(token, server);
      this.#state.set(token, 'waiting');
      const { command, args } = stubCommand(this.#options.dir);
      const env = [{ name: 'LOTSMAN_RELAY', value: `${this.#port}:${token}` }];
      return { name: server.name, command, args, env } satisfies StdioMcpServer;
    });
  }

  /**
   * Resolves when the agent knows the tools of every wired server, or it is clear that it will not, with the names
   * of the servers it does not know. **Each is waited for once and named once**, so a server that does not start
   * holds up one message and not every one.
   *
   * Measured: opencode 2.1.4 connects its servers beside the first message, which then has no tool at all. And an
   * adapter may keep the servers it has when a session call names them again: nobody comes for those, and their
   * tools are there.
   */
  async listed({ waitMs = LISTED_MS, againMs = LISTED_AGAIN_MS } = {}): Promise<readonly string[]> {
    const waiting = this.#in('waiting');
    if (waiting.length > 0) {
      const known = this.#namesOf('listed');
      const again = waiting.every((token) => known.has(this.#nameOf(token)));
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.#waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(
          () => {
            for (const token of waiting)
              if (this.#state.get(token) === 'waiting') this.#state.set(token, 'missing');
            done();
            this.#wake();
          },
          again ? againMs : waitMs,
        );
        this.#waiters.add(done);
      });
    }
    const known = this.#namesOf('listed');
    const lacking = [...this.#namesOf('missing')].filter((name) => !known.has(name));
    for (const token of this.#in('missing')) this.#state.set(token, 'over');
    return lacking;
  }

  #in(state: ListState): string[] {
    return [...this.#state].filter(([, own]) => own === state).map(([token]) => token);
  }

  #nameOf(token: string): string {
    return this.#tokens.get(token)?.name ?? '';
  }

  #namesOf(state: ListState): Set<string> {
    return new Set(this.#in(state).map((token) => this.#nameOf(token)));
  }

  #wake(): void {
    if (this.#in('waiting').length === 0) for (const done of [...this.#waiters]) done();
  }

  /** The agent was sent the list; it counts once the agent had time to take it in. */
  #known(token: string): void {
    if (this.#state.get(token) === 'listed' || this.#taking.has(token)) return;
    this.#taking.set(
      token,
      setTimeout(() => {
        this.#taking.delete(token);
        this.#state.set(token, 'listed');
        this.#wake();
      }, TAKEN_IN_MS),
    );
  }

  /** Its connection ended: before the list the tools never came, after it there is nothing to say. */
  #gone(token: string): void {
    clearTimeout(this.#taking.get(token));
    this.#taking.delete(token);
    const state = this.#state.get(token);
    if (state === undefined) return;
    this.#state.set(token, state === 'waiting' ? 'missing' : 'over');
    this.#wake();
  }

  close(): void {
    this.#tokens.clear();
    this.#state.clear();
    for (const timer of this.#taking.values()) clearTimeout(timer);
    this.#taking.clear();
    for (const done of [...this.#waiters]) done();
    for (const end of [...this.#open]) end();
    this.#listener.close();
  }

  #serverOf(token: string): [string, StdioMcpServer] | null {
    const asked = Buffer.from(token);
    for (const [known, server] of this.#tokens) {
      const own = Buffer.from(known);
      if (own.length === asked.length && timingSafeEqual(own, asked)) return [known, server];
    }
    return null;
  }

  #connected(socket: Socket): void {
    const lines = new Lines();
    let link: RelayLink | null = null;
    let channel: StdioChannel | null = null;
    let ended = (): void => undefined;
    const end = () => {
      if (!this.#open.delete(end)) return;
      clearTimeout(hello);
      link?.close();
      channel?.terminate();
      ended();
      socket.end();
      socket.destroy();
    };
    this.#open.add(end);
    const hello = setTimeout(end, HELLO_MS);
    (hello as { unref?: () => void }).unref?.();
    socket.setEncoding('utf8');
    socket.on('close', end);
    socket.on('error', end);
    socket.on('data', (chunk: string | Buffer) => {
      const read = lines.push(String(chunk));
      if (read === null) return end();
      for (const line of read) {
        if (link === null) {
          const found = this.#serverOf(line.trim());
          if (found === null) return end();
          clearTimeout(hello);
          ended = () => this.#gone(found[0]);
          [link, channel] = this.#serve(found[1], socket, end, () => this.#known(found[0]));
        } else if (!link.fromAgent(line)) return end();
      }
    });
  }

  #serve(
    server: StdioMcpServer,
    socket: Socket,
    end: () => void,
    listed: () => void,
  ): [RelayLink, StdioChannel] {
    const channel = new StdioChannel({
      command: {
        id: server.name,
        title: server.name,
        program: server.command,
        args: [...server.args],
        env: Object.fromEntries(server.env.map(({ name, value }) => [name, value])),
      },
      onStderr: (line) => this.#options.onLog?.(`[${server.name}] ${line}`),
      // It is the host's own program: it runs where the host runs, also inside a Flatpak.
      sandboxFacts: { flatpakInfoExists: false },
    });
    const link = new RelayLink({
      server: server.name,
      allow: this.#options.allow,
      toServer: (line) => channel.send(line),
      toAgent: (line) => void socket.write(`${line}\n`),
      listed,
    });
    const lines = new Lines();
    channel.onData((chunk) => {
      const read = lines.push(chunk);
      if (read === null) return end();
      for (const line of read) link.fromServer(line);
    });
    channel.onEnd(end);
    return [link, channel];
  }
}
