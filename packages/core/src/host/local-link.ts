/**
 * The local link to the session host (plan session-host 3.5): line-framed JSON over loopback TCP.
 *
 * One process holds the host (`host.lock`); it listens on `127.0.0.1` on a free port and writes
 * `host.json` (`{pid, port, token}`, mode `0600`) under the profile's runtime directory. A window of the
 * same profile reads the file and connects. **The token is the only proof**: the first frame of a
 * connection must carry it, anything else closes the socket. It is 256 random bits, new on every start,
 * and never leaves the file and the socket. Loopback, not a unix socket, because `@gjsify/net` cannot
 * listen on a path yet (plan log 3.0).
 *
 * Frames are the device channel's shape (ADR 0034 §4): a call `{id, op, args}`, an answer
 * `{id, ok, value|error}`, an event `{sub, event, data}`. What the calls mean is `host-server.ts`'s; this
 * file only moves frames.
 *
 * No `gi://`. `node:net` and `node:fs` only.
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { Server, Socket } from 'node:net';
import { dirname } from 'node:path';

/** A line longer than this is a broken or hostile peer; the link closes. */
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

export interface HostAddress {
  readonly pid: number;
  readonly port: number;
  readonly token: string;
}

export type Frame = Readonly<Record<string, unknown>>;

/** Write `host.json` with mode `0600` (the token is in it). */
export function writeHostFile(file: string, address: HostAddress): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, `${JSON.stringify(address)}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
}

/** The address in `host.json`, or `null` when there is none or it does not parse. */
export function readHostFile(file: string): HostAddress | null {
  if (!existsSync(file)) return null;
  try {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    if (typeof v['pid'] === 'number' && typeof v['port'] === 'number' && typeof v['token'] === 'string')
      return { pid: v['pid'], port: v['port'], token: v['token'] };
  } catch {
    // A half-written or foreign file is no address.
  }
  return null;
}

/** Remove `host.json` if it still names this process. */
export function removeHostFile(file: string, pid = process.pid): void {
  if (readHostFile(file)?.pid === pid) rmSync(file, { force: true });
}

/** A fresh 256-bit token, hex. */
export function newHostToken(): string {
  return randomBytes(32).toString('hex');
}

function sameToken(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * One end of a link, whatever carries it: a loopback socket (`FrameSocket`), or a tunnel over the device
 * channel (`tunnel.ts`). What the frames mean is the server's and the caller's; this only moves them.
 */
export interface FrameLink {
  readonly closed: boolean;
  /** The one handler of incoming frames; a second call replaces the first. */
  onFrame(handler: (frame: Frame) => void): void;
  /** Runs once when the link closes (at once when it already is); returns the way to unregister. */
  onClose(handler: () => void): () => void;
  send(frame: Frame): void;
  close(): void;
}

/** One end of a link over a socket: frames in, frames out. */
export class FrameSocket implements FrameLink {
  readonly #socket: Socket;
  #buffer = '';
  #closed = false;
  #onFrame: (frame: Frame) => void = () => undefined;
  readonly #onClose = new Set<() => void>();

  constructor(socket: Socket) {
    this.#socket = socket;
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string | Buffer) => this.#read(String(chunk)));
    socket.on('close', () => this.#closeNow());
    socket.on('error', () => {
      // `@gjsify/stream` reports a failed write and leaves the socket open; its server then never closes.
      socket.destroy();
      this.#closeNow();
    });
  }

  get closed(): boolean {
    return this.#closed;
  }

  onFrame(handler: (frame: Frame) => void): void {
    this.#onFrame = handler;
  }

  onClose(handler: () => void): () => void {
    if (this.#closed) {
      handler();
      return () => undefined;
    }
    this.#onClose.add(handler);
    return () => this.#onClose.delete(handler);
  }

  send(frame: Frame): void {
    if (this.#closed) return;
    this.#socket.write(`${JSON.stringify(frame)}\n`);
  }

  close(): void {
    if (this.#closed) return;
    this.#socket.end();
    this.#socket.destroy();
    this.#closeNow();
  }

  #read(chunk: string): void {
    this.#buffer += chunk;
    if (this.#buffer.length > MAX_FRAME_BYTES && !this.#buffer.includes('\n')) return this.close();
    let at: number;
    while ((at = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, at);
      this.#buffer = this.#buffer.slice(at + 1);
      if (line.trim() === '') continue;
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        return this.close();
      }
      if (typeof frame !== 'object' || frame === null || Array.isArray(frame)) return this.close();
      this.#onFrame(frame as Frame);
      if (this.#closed) return;
    }
  }

  #closeNow(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const handler of [...this.#onClose]) handler();
    this.#onClose.clear();
  }
}

export interface LinkServer {
  readonly address: HostAddress;
  close(): Promise<void>;
}

/**
 * Listen on loopback. `onLink` gets every connection whose first frame was `{hello: token}`; a wrong or
 * missing token closes the socket before anything else is read.
 */
export async function listenLink(
  onLink: (link: FrameSocket) => void,
  token = newHostToken(),
): Promise<LinkServer> {
  const { createServer } = await import('node:net');
  const links = new Set<FrameSocket>();
  const server: Server = createServer((socket) => {
    const link = new FrameSocket(socket);
    links.add(link);
    link.onClose(() => links.delete(link));
    link.onFrame((frame) => {
      const hello = frame['hello'];
      if (typeof hello !== 'string' || !sameToken(hello, token)) return link.close();
      link.send({ welcome: true });
      onLink(link);
    });
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  return {
    address: { pid: process.pid, port, token },
    close: () =>
      new Promise<void>((resolve) => {
        for (const link of [...links]) link.close();
        server.close(() => resolve());
      }),
  };
}

/** Connect and prove the token. Rejects when the host is not there or refuses it. */
export async function connectLink(
  address: Pick<HostAddress, 'port' | 'token'>,
  timeoutMs = 3000,
): Promise<FrameSocket> {
  const { connect } = await import('node:net');
  return new Promise<FrameSocket>((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port: address.port });
    const link = new FrameSocket(socket);
    const timer = setTimeout(() => {
      link.close();
      reject(new Error('the session host did not answer'));
    }, timeoutMs);
    link.onClose(() => {
      clearTimeout(timer);
      reject(new Error('the session host closed the link'));
    });
    socket.once('connect', () => link.send({ hello: address.token }));
    link.onFrame((frame) => {
      if (frame['welcome'] !== true) return link.close();
      clearTimeout(timer);
      resolve(link);
    });
  });
}

/** The host's error text, with its `code` when the host sent one (a device's `forbidden`). */
function linkError(frame: Frame): Error {
  const error = new Error(typeof frame['error'] === 'string' ? frame['error'] : 'failed');
  const code = frame['code'];
  return typeof code === 'string' ? Object.assign(error, { code }) : error;
}

/**
 * Calls over a link, answered by id. `call` rejects with the host's error text; every call still out
 * rejects when the link closes. Whoever holds the caller may give it a new link then (`relink`): the host was
 * started again, and knows nothing of what was open on the old one.
 */
export class LinkCaller {
  #link!: FrameLink;
  readonly #waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  readonly #listeners = new Set<(frame: Frame) => void>();
  readonly #lost = new Set<() => void>();
  readonly #relinked = new Set<() => void>();
  #next = 1;

  constructor(link: FrameLink) {
    this.#hold(link);
  }

  /** The link in use now. */
  get link(): FrameLink {
    return this.#link;
  }

  /** Runs every time a link of this caller closes; returns the way to unregister. */
  onLost(handler: () => void): () => void {
    this.#lost.add(handler);
    return () => this.#lost.delete(handler);
  }

  /** Runs every time it got a new link. */
  onRelink(handler: () => void): () => void {
    this.#relinked.add(handler);
    return () => this.#relinked.delete(handler);
  }

  relink(link: FrameLink): void {
    this.#hold(link);
    for (const handler of [...this.#relinked]) handler();
  }

  #hold(link: FrameLink): void {
    this.#link = link;
    link.onFrame((frame) => {
      const id = frame['id'];
      if (typeof id === 'number' && 'ok' in frame) {
        const waiting = this.#waiting.get(id);
        if (!waiting) return;
        this.#waiting.delete(id);
        if (frame['ok'] === true) waiting.resolve(frame['value']);
        else waiting.reject(linkError(frame));
        return;
      }
      for (const listener of [...this.#listeners]) listener(frame);
    });
    link.onClose(() => {
      for (const waiting of this.#waiting.values()) waiting.reject(new Error('the session host went away'));
      this.#waiting.clear();
      for (const handler of [...this.#lost]) handler();
    });
  }

  call(op: string, args: Frame = {}): Promise<unknown> {
    if (this.link.closed) return Promise.reject(new Error('the session host went away'));
    const id = this.#next++;
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject });
      this.link.send({ id, op, args });
    });
  }

  /** Every frame that is not an answer (events). */
  listen(listener: (frame: Frame) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
