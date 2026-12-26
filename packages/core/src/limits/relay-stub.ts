/**
 * The small program an agent starts in place of a host's MCP server: it joins its own stdin and stdout to the
 * relay's socket. It decides nothing, so nothing is lost if somebody replaces it.
 *
 * A file and not a package's script, because a host app is one bundle: what a package brings beside its code is
 * not on disk there. It is written into the host's own folder, and it runs under Node and under plain GJS,
 * whichever the host itself runs in, since that one is surely there.
 */

import { chmodSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

export const STUB_SOURCE = `// Written by Lotsman. Joins an agent to the MCP server of the app it runs in.
if (typeof process === 'object' && process.versions && process.versions.node && typeof imports === 'undefined') {
  const { connect } = await import('node:net');
  const [port, token] = (process.env.LOTSMAN_RELAY ?? '').split(':');
  const socket = connect({ host: '127.0.0.1', port: Number(port) }, () => {
    socket.write(token + '\\n');
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
  socket.on('error', () => process.exit(1));
  socket.on('close', () => process.exit(0));
} else {
  const { default: GLib } = await import('gi://GLib');
  const { default: Gio } = await import('gi://Gio');
  const { default: GioUnix } = await import('gi://GioUnix');
  const [port, token] = (GLib.getenv('LOTSMAN_RELAY') ?? '').split(':');
  const loop = new GLib.MainLoop(null, false);
  const link = new Gio.SocketClient().connect_to_host('127.0.0.1', Number(port), null);
  const out = link.get_output_stream();
  out.write_all(new TextEncoder().encode(token + '\\n'), null);
  const join = (to, from) =>
    to.splice_async(from, Gio.OutputStreamSpliceFlags.NONE, GLib.PRIORITY_DEFAULT, null, () => loop.quit());
  join(out, GioUnix.InputStream.new(0, false));
  join(GioUnix.OutputStream.new(1, false), link.get_input_stream());
  loop.run();
  link.close(null);
}
`;

/** Not "is there an `imports`": a GTK app on Node has one too, from node-gi. */
function onGjs(host: { imports?: unknown; process?: { versions?: { gjs?: string } } }): boolean {
  return host.imports !== undefined && host.process?.versions?.gjs !== undefined;
}

/** The runtime this process runs in, by its program file. */
export function ownRuntime(
  readExe: () => string = () => readlinkSync('/proc/self/exe'),
  host: object = globalThis,
): 'gjs' | string {
  let exe = '';
  try {
    exe = readExe();
  } catch {
    // No /proc: the names below are looked up on PATH.
  }
  const name = basename(exe);
  if (name === 'node' || name.startsWith('gjs')) return exe;
  return onGjs(host) ? 'gjs' : process.execPath;
}

/** The folder in the host's own that holds what the limits need. */
export function limitsDir(dir: string): string {
  const own = join(dir, 'agent-limits');
  mkdirSync(own, { recursive: true, mode: 0o700 });
  chmodSync(own, 0o700);
  return own;
}

/** Write a file of ours unless it is there already, as it should be. */
export function ownFile(path: string, content: string, mode = 0o600): string {
  let there: string | null = null;
  try {
    there = readFileSync(path, 'utf8');
  } catch {
    // Not written yet.
  }
  if (there !== content) writeFileSync(path, content, { mode });
  chmodSync(path, mode);
  return path;
}

export function stubCommand(dir: string, runtime = ownRuntime()): { command: string; args: string[] } {
  const file = ownFile(join(limitsDir(dir), 'relay.mjs'), STUB_SOURCE);
  return { command: runtime, args: basename(runtime).startsWith('gjs') ? ['-m', file] : [file] };
}
