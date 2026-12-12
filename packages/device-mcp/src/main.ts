/**
 * `lotsman-device-mcp` — the phone's own tools as a stdio MCP server.
 *
 * An agent starts it as a child process from the `mcpServers` of a session. **stdout is the protocol and
 * nothing else**: one JSON message per line; notes go to stderr. The server ends when the agent closes
 * stdin.
 *
 * Without `--grant` it only reads, and the call reads with it: the history and the live call are
 * personal data, so they need the `calls` capability too. A tool that changes the phone is served only
 * for a capability named on the command line (or in `LOTSMAN_DEVICE_GRANTS`), and every call checks
 * it again.
 */

import './i18n-gettext.ts';
import { createInterface } from 'node:readline';

import GLib from '@girs/glib-2.0';

import { systemContext } from './context.gjs.ts';
import { _, fmt } from './i18n.ts';
import { CAPABILITIES, GrantError, parseGrants } from './grant.ts';
import { createDeviceServer } from './server.ts';

function usage(): string {
  return [
    _('Usage: lotsman-device-mcp [--grant <capabilities>]'),
    '',
    _("Serves the phone's device tools to an agent over MCP (stdio)."),
    _('Without --grant it only reads, and the call reads are personal: they need the calls capability.'),
    '',
    fmt(_('Capabilities: {list}'), { list: CAPABILITIES.join(', ') }),
  ].join('\n');
}

function parseArguments(argv: readonly string[]): { grants: string[]; help: boolean } {
  const grants: string[] = [];
  let help = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--grant') {
      const value = argv[++index];
      if (value === undefined) throw new Error(_('--grant needs a list of capabilities'));
      grants.push(value);
    } else if (arg.startsWith('--grant=')) grants.push(arg.slice('--grant='.length));
    else throw new Error(fmt(_('unknown argument "{arg}"'), { arg }));
  }
  return { grants, help };
}

async function main(): Promise<void> {
  const parsed = parseArguments(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  const fromEnv = process.env['LOTSMAN_DEVICE_GRANTS'];
  const granted = parseGrants([...(fromEnv ? [fromEnv] : []), ...parsed.grants]);
  const server = createDeviceServer(systemContext(), granted);
  process.stderr.write(
    `${fmt(_('lotsman-device-mcp: ready; granted: {list}'), {
      list: granted.size > 0 ? [...granted].join(', ') : _('nothing (read-only)'),
    })}\n`,
  );
  const lines = createInterface({ input: process.stdin });
  const pending = new Set<Promise<void>>();
  lines.on('line', (line) => {
    const task = server.handleLine(line).then((reply) => {
      if (reply !== null) process.stdout.write(`${reply}\n`);
    });
    pending.add(task);
    void task.finally(() => pending.delete(task));
  });
  await new Promise<void>((resolve) => lines.on('close', resolve));
  await Promise.all(pending);
}

const loop = new GLib.MainLoop(null, false);
main().then(
  () => process.exit(0),
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`lotsman-device-mcp: ${message}\n`);
    if (error instanceof GrantError) process.stderr.write(`${usage()}\n`);
    process.exit(2);
  },
);
loop.run();
