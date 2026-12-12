/**
 * The MCP servers page of Preferences (ADR 0027) at phone width, over an in-memory list: no settings
 * file, no keyring. `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-list.png` and `<prefix>-form.png`.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/mcp-page.ts --app gjs --outfile /tmp/mcp-page.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 600x900 -- ./node_modules/.bin/gjsify run /tmp/mcp-page.gjs.mjs
 * ```
 * Synthetic servers only.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { GlobalMcpEntry } from '../../src/core/global-mcp.ts';
import { McpServersPage } from '../../src/frontends/gui/mcp-page.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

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

let servers: readonly GlobalMcpEntry[] = [
  { name: 'elevenlabs', url: 'https://api.elevenlabs.io/v1/mcp', secretHeaders: ['xi-api-key'] },
  { name: 'notes', command: '/usr/bin/notes-mcp', args: [], enabled: false },
];

Adw.init();
const loop = new GLib.MainLoop(null, false);
const window = new Adw.Window({ defaultWidth: 420, defaultHeight: 820 });
window.set_content(new Adw.StatusPage({ title: 'probe' }));
window.present();
void (async () => {
  await pause(300);
  const page = new McpServersPage({
    load: () => servers,
    loadSystem: () => [{ name: 'device', command: '/usr/libexec/device-mcp', args: [] }],
    save: (next) => {
      servers = next;
    },
    oauth: {
      detect: async () => 'oauth' as const,
      signedIn: async () => true,
      signIn: async () => undefined,
      signOut: async () => undefined,
    },
    secrets: { lookup: async () => null, store: async () => undefined, clear: async () => undefined },
    agentServers: async () => [
      { agent: 'opencode', name: 'docs', where: 'mcp.example.test', enabled: true },
      { agent: 'claude', name: 'files', where: 'npx', enabled: true },
    ],
  });
  const dialog = new Adw.PreferencesDialog({ title: 'Preferences' });
  dialog.add(page.page);
  dialog.present(window);
  await pause(500);
  await shoot(window, 'list');
  // The form is private; the header button opens it.
  const find = (w: Gtk.Widget): Gtk.Button | null => {
    if (w instanceof Gtk.Button && w.tooltipText === 'Add an MCP server for every agent') return w;
    for (let c = w.get_first_child(); c; c = c.get_next_sibling()) {
      const hit = find(c);
      if (hit) return hit;
    }
    return null;
  };
  find(dialog)?.emit('clicked');
  await shoot(window, 'form');
  loop.quit();
})().catch((error: unknown) => {
  print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
  loop.quit();
});
loop.run();
