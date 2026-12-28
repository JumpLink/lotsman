/**
 * Where a short notice stands in the real window: above the message field of the chat on screen, wide and
 * narrow, with one line typed and with six. The app's own `main.ts` runs here with the stand-in agent.
 *
 * Every XDG directory must point at an empty one; the probe refuses to run on a person's.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/toast-place.ts --app gjs --profile development --outfile /tmp/toast-place.gjs.mjs
 * d=$(mktemp -d); export XDG_DATA_HOME=$d/data XDG_CONFIG_HOME=$d/config XDG_STATE_HOME=$d/state XDG_CACHE_HOME=$d/cache
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/toast LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_CWD=$d \
 *   <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run /tmp/toast-place.gjs.mjs
 * ```
 */
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync } from 'node:fs';

import { createSessionStore, newSession } from '@lotsman/session';

import { sessionsFile } from '../../src/core/paths.ts';

const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
let failed = false;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

function named(root: Gtk.Widget, css: string): Gtk.Widget[] {
  const found: Gtk.Widget[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child.get_css_name() === css && child.get_mapped() ? [child] : []), ...named(child, css));
  return found;
}

function shoot(window: Gtk.Window, name: string): void {
  const prefix = GLib.getenv('PROBE_PNG');
  const renderer = window.get_renderer();
  if (!prefix || !renderer) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  if (!node) return;
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  renderer.render_texture(node, bounds).save_to_png(`${prefix}-${width}-${name}.png`);
}

async function until<T>(what: string, get: () => T | null | undefined | false, withinMs = 8000): Promise<T> {
  for (const begin = Date.now(); Date.now() - begin < withinMs; await sleep(20)) {
    const got = get();
    if (got) return got;
  }
  throw new Error(`never: ${what}`);
}

const top = (widget: Gtk.Widget, window: Gtk.Window): number =>
  Math.round(widget.compute_bounds(window)[1].get_y());

async function look(window: Gtk.Window, name: string, lines: number): Promise<void> {
  const entry = await until('the message field', () =>
    named(window, 'textview').find((view) => (view as Gtk.TextView).editable),
  );
  (entry as Gtk.TextView).buffer.set_text(Array(lines).fill('one line').join('\n'), -1);
  await sleep(400);
  (window as unknown as Gio.ActionMap).lookup_action('copy-id')!.activate(null);
  const toast = await until('the notice', () => named(window, 'toast')[0]);
  await sleep(600);
  const end = top(toast, window) + toast.get_height();
  const field = top(entry, window);
  const ok = end <= field;
  failed ||= !ok;
  console.log(`${ok ? 'ok' : 'FAIL'}: ${name}: the notice ends at ${end}, the field starts at ${field}`);
  shoot(window, name);
  await until('the notice goes', () => named(window, 'toast').length === 0);
}

const home = GLib.get_home_dir();
if (sessionsFile().startsWith(`${home}/.local/share/`) || existsSync(sessionsFile()))
  throw new Error('the profile must be an empty one');

const at = new Date(Date.now() - 60_000).toISOString();
const id = 'ses_probe_notice';
const cwd = GLib.getenv('LOTSMAN_APP_CWD') ?? '/tmp';
createSessionStore(sessionsFile()).create({
  ...newSession({ id, agent: 'stand-in', cwd, title: 'Plan the garden', at }),
  turns: [
    { kind: 'user', text: 'Plan the garden', at, sessionId: id, prompt: true },
    { kind: 'agent', text: 'Beans go along the fence.', at, sessionId: id },
  ],
});

GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => {
  void (async () => {
    try {
      const window = await until('the window', () => {
        const app = Gio.Application.get_default() as Gtk.Application | null;
        return app?.get_windows().find((one) => one.get_mapped());
      });
      window.set_default_size(width, 720);
      const row = await until('the chat in the list', () =>
        named(window, 'row').find((one) =>
          named(one, 'label').some((l) => (l as Gtk.Label).label === 'Plan the garden'),
        ),
      );
      (row.get_parent() as Gtk.ListBox).emit('row-activated', row as Gtk.ListBoxRow);
      await sleep(1500);
      await look(window, 'one-line', 1);
      await look(window, 'six-lines', 6);
    } catch (error) {
      failed = true;
      console.log(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    }
    console.log(failed ? 'RESULT: failed' : 'RESULT: ok');
    process.exit(failed ? 1 : 0);
  })();
  return GLib.SOURCE_REMOVE;
});
await import('../../src/frontends/gui/main.ts');
