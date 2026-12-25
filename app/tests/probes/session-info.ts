/**
 * The Session info page at phone width, against real server processes: one that answers with tools,
 * one that answers with none, one that cannot be started and one that never speaks.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/session-info.ts --app gjs --outfile /tmp/session-info.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run /tmp/session-info.gjs.mjs
 * ```
 *
 * It checks what a screenshot cannot: which rows open something, that the tools are pushed as a
 * subpage of the preferences dialog rather than as a second dialog, and that closing the dialog
 * ends the server that was still being waited for. `LOTSMAN_PROBE_SHOT=<prefix>` saves
 * `<prefix>-list.png`, `<prefix>-tools.png` and `<prefix>-reason.png`. Synthetic servers only; the
 * "token" one of them is configured with is made up, and the probe checks that it is never shown.
 * Exits 1 when a case fails.
 */
import '../support/run-folder.ts';

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { McpServer } from '@lotsman/core';
import { SessionInfoPage } from '@lotsman/widget';

Adw.init();
const loop = new GLib.MainLoop(null, false);

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name} — ${detail}`);
  if (!ok) failures += 1;
}

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

/** A minimal MCP server in plain Node: `initialize`, then `tools/list` from `PROBE_TOOLS`. */
const SERVER = String.raw`
const readline = require('node:readline');
const tools = JSON.parse(process.env.PROBE_TOOLS || '[]').map(([name, ...inputs]) => ({
  name,
  inputSchema: { type: 'object', properties: Object.fromEntries(inputs.map((input) => [input, {}])) },
}));
const out = (message) => process.stdout.write(JSON.stringify(message) + '\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    out({ jsonrpc: '2.0', id: message.id, result: {
      protocolVersion: message.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'probe', version: '0' } } });
  } else if (message.method === 'tools/list') {
    out({ jsonrpc: '2.0', id: message.id, result: { tools } });
  } else if (message.id !== undefined) {
    out({ jsonrpc: '2.0', id: message.id, result: {} });
  }
});
`;

const TOKEN = 'synthetic-probe-token-4711';
const MARKER = `lotsman-probe-mute-${GLib.get_monotonic_time()}`;

function servers(file: string): McpServer[] {
  const tools = (list: readonly (readonly string[])[]): { name: string; value: string }[] => [
    { name: 'PROBE_TOOLS', value: JSON.stringify(list) },
  ];
  return [
    {
      name: 'notes',
      command: 'node',
      args: [file],
      env: tools([
        ['notes_search', 'query', 'limit'],
        ['notes_read', 'id'],
        ['notes_create', 'title', 'body', 'tags'],
        ['notes_list'],
      ]),
    },
    // Fails by naming the value it was configured with, the way a real server quotes a bad token.
    {
      name: 'weather',
      command: 'sh',
      args: ['-c', 'echo "token $API_TOKEN rejected" >&2; exit 3'],
      env: [{ name: 'API_TOKEN', value: TOKEN }],
    },
    { name: 'clock', command: 'node', args: [file], env: tools([]) },
    { name: 'archive', command: 'sh', args: ['-c', `sleep 60; : ${MARKER}`], env: [] },
  ];
}

/** Every label's text under `root`, to read a page the way a person does. */
function texts(root: Gtk.Widget): string[] {
  const found: string[] = [];
  const walk = (widget: Gtk.Widget): void => {
    if (widget instanceof Gtk.Label && widget.get_mapped()) found.push(widget.label);
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) walk(child);
  };
  walk(root);
  return found;
}

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(600);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
  print(`shot: ${prefix}-${name}.png`);
}

const alive = (): boolean => spawnSync('pgrep', ['-f', MARKER]).status === 0;

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-probe-session-info-'));
  const file = join(dir, 'server.cjs');
  writeFileSync(file, SERVER);

  const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 720 });
  window.set_content(new Adw.StatusPage({ title: 'probe' }));
  window.present();
  await pause(300);

  const info = new SessionInfoPage(servers(file));
  const dialog = new Adw.PreferencesDialog({ title: 'Preferences' });
  dialog.add(
    new Adw.PreferencesPage({ name: 'agent', title: 'Agent', iconName: 'utilities-terminal-symbolic' }),
  );
  dialog.add(info.page);
  dialog.present(window);
  dialog.visiblePageName = 'session-info';

  // Two at a time: `notes` and `weather` first, then `clock`, and `archive` never answers.
  for (let waited = 0; waited < 10_000 && !texts(dialog).includes('No tools'); waited += 100)
    await pause(100);
  const list = texts(dialog);
  check('a server with tools counts them', list.includes('4 tools'), list.join(' | '));
  check('a server without tools says so', list.includes('No tools'), 'clock');
  check('a server that cannot start is worded by kind', list.includes('Could not connect'), 'weather');
  check('a server that never speaks is still connecting', list.includes('Connecting…'), 'archive');
  check('the mute server is running', alive(), MARKER);
  await shoot(window, 'list');

  check('a row without tools opens nothing', !info.openServer('clock'), 'clock');
  check('a row without an answer opens nothing', !info.openServer('archive'), 'archive');

  check('a failed row opens its reason', info.openServer('weather'), 'weather');
  await pause(600);
  const reason = texts(dialog);
  check(
    'the reason is on screen',
    reason.some((text) => text.includes('did not start')),
    reason.join(' | '),
  );
  check('the configured token is not', !reason.some((text) => text.includes(TOKEN)), 'scrubbed');
  await shoot(window, 'reason');
  dialog.pop_subpage();
  await pause(600);

  check('a row with tools opens them', info.openServer('notes'), 'notes');
  await pause(600);
  const tools = texts(dialog);
  check('as a subpage of the same dialog', tools.includes('notes_search'), tools.join(' | '));
  check('with the inputs under the name', tools.includes('title, body, tags'), 'notes_create');
  await shoot(window, 'tools');
  dialog.pop_subpage();
  await pause(600);
  check('coming back asks nobody twice', texts(dialog).includes('4 tools'), 'the answers are kept');

  dialog.close();
  // The channel sends SIGTERM to the process group at once; this is far below its 15 s deadline.
  for (let waited = 0; waited < 4_000 && alive(); waited += 200) await pause(200);
  check('closing the dialog ends the server still being waited for', !alive(), MARKER);

  rmSync(dir, { recursive: true, force: true });
  window.hide();
  loop.quit();
}

main().catch((error: unknown) => {
  print(`FAILED  probe threw — ${error instanceof Error ? error.stack : String(error)}`);
  failures += 1;
  loop.quit();
});
loop.run();
if (failures > 0) imports.system.exit(1);
