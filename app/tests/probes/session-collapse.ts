/**
 * The sidebar's collapsible sub-sessions: collapsed by default, the parent keeps its "waits for you"
 * mark, the expander toggles, `select` of a child opens its parent.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/session-collapse.ts --app gjs --outfile /tmp/session-collapse.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x640 -- ./node_modules/.bin/gjsify run /tmp/session-collapse.gjs.mjs
 * ```
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{collapsed,background,expanded}.png`.
 */
import Adw from '@girs/adw-1';
import type Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { SessionRecord } from '@lotsman/session';

import type { RowActivity } from '../../src/frontends/gui/chat-pool.ts';
import { CSS } from '../../src/frontends/gui/css.ts';
import { SessionList } from '../../src/frontends/gui/session-list.ts';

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

function record(id: string, title: string, minutesAgo: number, parent?: string): SessionRecord {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  return {
    id,
    agent: 'pi',
    cwd: '/tmp/lotsman',
    principal: 'local',
    boundTo: null,
    createdAt: at,
    updatedAt: at,
    title,
    reattach: null,
    turns: [],
    ...(parent ? { parent } : {}),
  };
}

function listBoxOf(widget: Gtk.Widget | null): Gtk.ListBox | null {
  for (let child = widget; child; child = child.get_next_sibling()) {
    if (child instanceof Gtk.ListBox) return child;
    const inner = listBoxOf(child.get_first_child());
    if (inner) return inner;
  }
  return null;
}

function toggleOf(widget: Gtk.Widget | null): Gtk.ToggleButton | null {
  for (let child = widget; child; child = child.get_next_sibling()) {
    if (child instanceof Gtk.ToggleButton) return child;
    const inner = toggleOf(child.get_first_child());
    if (inner) return inner;
  }
  return null;
}

async function shoot(window: Gtk.Window, path: string | null): Promise<void> {
  if (!path) return;
  const paintable = new Gtk.WidgetPaintable({ widget: window });
  await pause(300);
  const snapshot = new Gtk.Snapshot();
  paintable.snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(path);
  print(`shot: ${path}`);
}

async function main(): Promise<void> {
  // The context bin's part, so the menu a row would open can be read.
  const menus: (() => Gio.MenuModel | null)[] = [];
  const priel = {
    newContextBin: (child: Gtk.Widget, menuOf: () => Gio.MenuModel | null) => (menus.push(menuOf), child),
    newScrollView: (child: Gtk.Widget) => new Gtk.ScrolledWindow({ child }),
    newRefreshView: (child: Gtk.Widget) =>
      Object.assign(child, { onRefreshRequested: () => {}, refreshing: false }),
  } as unknown as NonNullable<ConstructorParameters<typeof SessionList>[0]['priel']>;
  const list = new SessionList({ onOpen: () => {}, onRename: () => {}, onEndAgent: () => {}, priel });
  list.setSessions([
    record('p', 'Refactor the sidebar', 1),
    record('c1', 'Read the list code', 2, 'p'),
    record('c2', 'Write the tests', 3, 'p'),
    record('c3', 'Ask about naming', 4, 'c2'),
    record('solo', 'A plain session', 30),
  ]);
  const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 480, content: list.widget });
  window.present();
  await pause(800);

  const box = listBoxOf(list.widget)!;
  const rows = (): Gtk.ListBoxRow[] => {
    const out: Gtk.ListBoxRow[] = [];
    for (let row = box.get_first_child(); row; row = row.get_next_sibling())
      if (row instanceof Gtk.ListBoxRow) out.push(row);
    return out;
  };
  const shown = (): string =>
    rows()
      .map((row) => (row.visible ? '1' : '0'))
      .join('');
  const shot = GLib.getenv('LOTSMAN_PROBE_SHOT');

  check('collapsed by default', shown() === '10001', shown());
  await shoot(window, shot ? `${shot}-collapsed.png` : null);

  const expander = toggleOf(rows()[0]!);
  check('parent has an expander', expander !== null, expander ? 'found' : 'missing');
  expander!.active = true;
  await pause(100);
  check('expander shows children, not grandchildren', shown() === '11101', shown());

  expander!.active = false;
  const waiting = new Map<string, RowActivity>([['c3', 'waiting']]);
  list.setActivity(waiting);
  await pause(100);
  /** Whether a label with this class is on the row: `lotsman-badge` on the avatar, `lotsman-activity` below. */
  const marked = (row: Gtk.ListBoxRow, kind: string, state: string): boolean => {
    const walk = (w: Gtk.Widget | null): boolean => {
      for (let c = w; c; c = c.get_next_sibling())
        if (
          (c.visible && c.has_css_class(kind) && c.has_css_class(`is-${state}`)) ||
          walk(c.get_first_child())
        )
          return true;
      return false;
    };
    return walk(row.get_first_child());
  };
  const both = (state: string): string =>
    [CSS.badge, CSS.activity].map((kind) => marked(rows()[0]!, kind, state)).join();
  check('collapsed parent shows "waits for you"', both('waiting') === 'true,true', both('waiting'));
  // Work beneath it is a dot, and the count says whose it is; the word would claim it for the parent.
  list.setActivity(new Map<string, RowActivity>([['c3', 'running']]));
  await pause(100);
  check('collapsed parent has a dot for work beneath', both('running') === 'true,false', both('running'));
  list.setActivity(waiting);

  // A script or watcher keeps the agent of the last row alive (ADR 0016): marked, and it can be ended.
  const offers = (): number => menus[4]!()?.get_n_items() ?? 0;
  const before = offers();
  list.setActivity(new Map<string, RowActivity>([['solo', 'background']]), new Set(['solo']));
  await pause(100);
  check('background work offers to end the agent', offers() === before + 1, `${before} + 1`);
  await shoot(window, shot ? `${shot}-background.png` : null);
  list.setActivity(new Map());
  check('and no longer once it is over', offers() === before, `${offers()}`);
  list.setActivity(waiting);

  list.setSessions([
    record('p', 'Refactor the sidebar', 1),
    record('c1', 'Read the list code', 2, 'p'),
    record('c2', 'Write the tests', 3, 'p'),
    record('c3', 'Ask about naming', 4, 'c2'),
    record('solo', 'A plain session', 30),
  ]);
  check('state survives a rebuild (still collapsed)', shown() === '10001', shown());

  list.select('c3');
  await pause(100);
  check('select(child) expands its ancestors', shown() === '11111', shown());
  await shoot(window, shot ? `${shot}-expanded.png` : null);

  window.hide();
  loop.quit();
}

main().catch((error: unknown) => {
  print(`FAILED  probe threw — ${error instanceof Error ? error.stack : String(error)}`);
  failures += 1;
  loop.quit();
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failures > 0 ? 1 : 0);
