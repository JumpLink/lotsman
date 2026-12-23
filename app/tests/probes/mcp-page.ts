/**
 * The MCP servers page of Preferences (ADR 0027, ADR 0052) over an in-memory list: no settings file, no
 * keyring. It works the switches and checks what is stored: a server's default, "Offer in Chats", the note
 * for a system server, and "Only Lotsman by Default" with its Undo. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{list,open,only,agents,form}.png`; `PROBE_WIDTH` is the
 * window's width (default 360, the floor).
 *
 * ```sh
 * ./node_modules/.bin/gjsify workspace lotsman-cli build   # the .mo files, for LANGUAGE=de
 * ./node_modules/.bin/gjsify build app/tests/probes/mcp-page.ts --app gjs --outfile app/dist/mcp-page.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run app/dist/mcp-page.gjs.mjs
 * ```
 * Synthetic servers only.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { GlobalMcpEntry } from '../../src/core/global-mcp.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { _ } from '../../src/i18n.ts';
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

const START: readonly GlobalMcpEntry[] = [
  { name: 'voices', url: 'https://voices.example.test/v1/mcp', secretHeaders: ['x-api-key'] },
  { name: 'notes', command: '/usr/bin/notes-mcp', args: [], enabled: false },
  { name: 'calendar-and-reminders', command: '/usr/bin/calendar-mcp', args: [], defaultOn: false },
];
let servers = START;
let agents: Readonly<Record<string, boolean>> = {};

/** Every widget under `root` that `is` accepts, in order. */
function all<T extends Gtk.Widget>(root: Gtk.Widget, is: (w: Gtk.Widget) => w is T): T[] {
  const found: T[] = is(root) ? [root] : [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) found.push(...all(c, is));
  return found;
}

let failed = false;
function check(what: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed = true;
  print(
    `${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`,
  );
}

initI18n();
Adw.init();
const loop = new GLib.MainLoop(null, false);
const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const window = new Adw.Window({ defaultWidth: width, defaultHeight: 740 });
window.set_content(new Adw.StatusPage({ title: 'probe' }));
window.present();
void (async () => {
  await pause(300);
  const page = new McpServersPage({
    load: () => servers,
    loadSystem: () => [{ name: 'device', command: '/usr/libexec/device-mcp', args: [] }],
    loadAgents: () => agents,
    save: (next, switches) => {
      servers = next;
      if (switches) agents = switches;
    },
    oauth: {
      detect: async () => 'oauth' as const,
      signedIn: async () => true,
      signIn: async () => undefined,
      signOut: async () => undefined,
    },
    secrets: { lookup: async () => null, store: async () => undefined, clear: async () => undefined },
    agentServers: async () => [
      {
        id: 'claude',
        label: 'Claude Code',
        on: agents['claude'] !== false,
        why: null,
        servers: [
          {
            agent: 'claude',
            name: 'files',
            where: 'npx',
            enabled: true,
            folder: '/synthetic/projects/website',
          },
          {
            agent: 'claude',
            name: 'voices',
            where: 'voices.example.test',
            enabled: true,
            folder: '/synthetic',
          },
        ],
      },
      {
        id: 'opencode',
        label: 'opencode',
        on: agents['opencode'] !== false,
        why: null,
        servers: [{ agent: 'opencode', name: 'docs', where: 'mcp.example.test', enabled: false }],
      },
      {
        id: 'pi',
        label: 'Pi',
        on: true,
        why: _('Can be switched only with Lotsman’s Pi extension'),
        servers: [],
      },
    ],
  });
  const dialog = new Adw.PreferencesDialog({ title: _('Preferences') });
  dialog.add(page.page);
  dialog.present(window);
  await pause(500);
  const isExpander = (w: Gtk.Widget): w is Adw.ExpanderRow => w instanceof Adw.ExpanderRow;
  const row = (name: string) => all(dialog, isExpander).find((r) => r.title === name)!;
  // The row's own switch, and the row inside it: an expander row has a hidden switch of its own in between.
  const starts = (name: string) =>
    all(row(name), (w): w is Gtk.Switch => w instanceof Gtk.Switch && w.tooltipText !== null)[0]!;
  const offered = (name: string) => all(row(name), (w): w is Adw.SwitchRow => w instanceof Adw.SwitchRow)[0]!;
  const button = () =>
    all(dialog, (w): w is Adw.ButtonRow => w instanceof Adw.ButtonRow)
      .find((r) => r.title === _('Only Lotsman by Default'))!
      .get_ancestor(Adw.PreferencesGroup.$gtype)!;
  const entry = (name: string) => servers.find((server) => server.name === name) ?? null;

  check(
    'no row is wider than the window',
    all(dialog, isExpander).every((r) => r.get_width() <= width),
    true,
  );
  check(
    'on or off at a glance',
    ['device', 'voices', 'notes', 'calendar-and-reminders'].map((name) => starts(name).active),
    [true, true, false, false],
  );
  check('the switch has a name for a screen reader', starts('voices').tooltipText?.includes('voices'), true);
  await shoot(window, 'list');

  row('voices').expanded = true;
  await shoot(window, 'open');
  row('voices').expanded = false;
  starts('voices').active = false;
  check('off by default is stored with the entry', entry('voices'), { ...START[0], defaultOn: false });
  starts('device').active = false;
  check('a system server gets a note', entry('device'), { name: 'device', defaultOn: false });
  check('the agents’ own servers are left to switch off', button().visible, true);
  starts('Claude Code').active = false;
  starts('opencode').active = false;
  check('a switch per agent is stored', agents, { claude: false, opencode: false });
  check('nothing left to switch off: no button', button().visible, false);
  starts('Claude Code').active = true;
  starts('opencode').active = true;
  check(
    'Pi without the extension cannot be switched',
    [starts('Pi').sensitive, starts('Pi').active],
    [false, true],
  );
  starts('device').active = true;
  check('the note goes with the change', entry('device'), null);
  offered('notes').active = true;
  check(
    'offered again, and on as before',
    [entry('notes'), starts('notes').active],
    [{ ...START[1], enabled: true }, true],
  );

  const before = servers;
  const agentsBefore = agents;
  check('the button is back', button().visible, true);
  all(button(), (w): w is Adw.ButtonRow => w instanceof Adw.ButtonRow)[0]!.emit('activated');
  check(
    'one tap: none is on by default, all are offered',
    ['device', 'voices', 'notes', 'calendar-and-reminders'].map((name) => {
      const server = entry(name) as { defaultOn?: boolean; enabled?: boolean } | null;
      return server?.defaultOn === false && server.enabled !== false;
    }),
    [true, true, true, true],
  );
  check(
    'and the agents’ own ones are off',
    [agents['claude'], agents['opencode'], 'pi' in agents],
    [false, false, false],
  );
  await shoot(window, 'only');
  const undo = all(dialog, (w): w is Gtk.Button => w instanceof Gtk.Button && w.label === _('Undo'))[0];
  undo?.emit('clicked');
  await pause(100);
  check('Undo puts the list back', [servers, agents], [before, agentsBefore]);
  check('and shows it', starts('Claude Code').active, true);
  row('Claude Code').expanded = true;

  const scroller = all(page.page, (w): w is Gtk.ScrolledWindow => w instanceof Gtk.ScrolledWindow)[0];
  if (scroller) scroller.vadjustment.value = scroller.vadjustment.upper;
  await shoot(window, 'agents');

  // The form is private; the button row under the list opens it.
  const add = _('Add an MCP server for every agent');
  all(dialog, (w): w is Adw.ButtonRow => w instanceof Adw.ButtonRow && w.tooltipText === add)[0]?.emit(
    'activated',
  );
  await shoot(window, 'form');
  loop.quit();
})().catch((error: unknown) => {
  failed = true;
  print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
  loop.quit();
});
loop.run();
imports.system.exit(failed ? 1 : 0);
