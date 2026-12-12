/**
 * The composer's slash commands in a real GTK tree: typing `/co` shows the strip, a tap on a command
 * without a hint sends it, a tap on one with a hint fills the entry, and the `/` button appears once
 * there are commands. Writes a PNG of the strip at the phone width when `PROBE_PNG` names a path.
 *
 * Run under a private compositor, never the real desktop:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/slash-commands.ts --app gjs --outfile /tmp/slash-commands.gjs.mjs
 * <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/slash-commands.gjs.mjs
 * ```
 *
 * Exits 1 on the first expectation that does not hold.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';

import { agentStatus, type SlashCommand } from '@lotsman/core';
// Reached past the barrel on purpose: the composer is the widget's own, and a host never constructs one.
import { Composer } from '../../../packages/widget/src/composer.ts';
import { ConfigRow } from '../../../packages/widget/src/config-row.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

function find<T extends Gtk.Widget>(root: Gtk.Widget, test: (widget: Gtk.Widget) => widget is T): T | null {
  if (test(root)) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, test);
    if (found) return found;
  }
  return null;
}

function findAll<T extends Gtk.Widget>(root: Gtk.Widget, test: (widget: Gtk.Widget) => widget is T): T[] {
  const out: T[] = test(root) ? [root] : [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    out.push(...findAll(child, test));
  return out;
}

const sent: string[] = [];
const composer = new Composer({
  onSend: (text) => sent.push(text),
  onStop: () => {},
  input: { state: 'idle', agent: agentStatus({ status: 'attached', name: 'Probe' }), sessionId: 's1' },
  config: new ConfigRow({ onSelect: () => {} }),
});
const window = new Adw.Window({ content: composer.widget, defaultWidth: 360, defaultHeight: 420 });
window.present();

const commands: SlashCommand[] = [
  { name: 'compact', description: 'Compact the conversation', hint: 'optional instructions' },
  { name: 'context', description: 'Show the context usage', hint: null },
  { name: 'init', description: 'Write an AGENTS.md', hint: null },
];

const failures: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
};

const slash = find(composer.widget, (w): w is Gtk.Button => w instanceof Gtk.Button && w.label === '/');
expect(slash !== null && !slash.visible, 'the / button is hidden before any command');
composer.setCommands(commands);
expect(slash?.visible === true, 'the / button shows once there are commands');

const view = find(composer.widget, (w): w is Gtk.TextView => w instanceof Gtk.TextView);
const buffer = view!.get_buffer();
buffer.set_text('/co', -1);
expect(composer.commandSuggestionsVisible, 'typing /co shows the strip');
const rows = () => findAll(composer.widget, (w): w is Adw.ActionRow => w instanceof Adw.ActionRow);
expect(
  rows()
    .map((row) => row.title)
    .join(',') === '/compact,/context',
  `the strip lists /compact and /context, got ${rows()
    .map((row) => row.title)
    .join(',')}`,
);

/** Paint the window into `path`, when a path was given. */
function shoot(path: string | null): void {
  if (!path) return;
  const paintable = new Gtk.WidgetPaintable({ widget: window });
  const snapshot = new Gtk.Snapshot();
  paintable.snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (!node || !renderer) return;
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  renderer.render_texture(node, bounds).save_to_png(path);
}

const png = GLib.getenv('PROBE_PNG');
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
  shoot(png);
  // A command without a hint runs.
  rows()
    .find((row) => row.title === '/context')
    ?.emit('activated');
  expect(sent.join('|') === '/context', `a tap on /context sends it, sent: ${sent.join('|')}`);
  // A command with a hint fills the entry.
  buffer.set_text('/com', -1);
  rows()
    .find((row) => row.title === '/compact')
    ?.emit('activated');
  const text = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false);
  expect(text === '/compact ', `a tap on /compact fills the entry, got "${text}"`);
  expect(!composer.commandSuggestionsVisible, 'the strip hides once an argument is being typed');
  // The full list: a bottom sheet at this width.
  buffer.set_text('', -1);
  slash?.emit('clicked');
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
    // The sheet is the window's child, not the composer's.
    const listed = findAll(window, (w): w is Adw.ActionRow => w instanceof Adw.ActionRow).length;
    expect(listed >= commands.length, `the / button opens the full list, found ${listed} rows`);
    shoot(png ? png.replace(/\.png$/, '-menu.png') : null);
    loop.quit();
    return GLib.SOURCE_REMOVE;
  });
  return GLib.SOURCE_REMOVE;
});
loop.run();

for (const failure of failures) console.log(`FAIL: ${failure}`);
console.log(failures.length > 0 ? 'slash-commands: FAIL' : 'slash-commands: ok');
if (failures.length > 0) imports.system.exit(1);
