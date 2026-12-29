/**
 * The running turn's line on the real `TranscriptView`: it stays under the newest row, its dots step without drawing
 * more than that, its clock survives a silence, and nothing ticks once it is gone.
 *
 * - `LOTSMAN_PROBE_WIDTH` (360): the window.
 * - `LOTSMAN_PROBE_SHOT`: write `<this>-light.png`, `<this>-dark.png` and `<this>-silent.png`.
 *
 * Exits 1 when a case fails.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/working-note.ts --app gjs --outfile /tmp/note.gjs.mjs
 * <werkstatt>/scripts/headless-run -- gjs -m /tmp/note.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { silenceNote } from '../../../packages/core/src/index.ts';
import { CSS, installWidgetCss } from '../../../packages/widget/src/css.ts';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
installWidgetCss();
const loop = new GLib.MainLoop(null, false);
const WIDTH = Number(GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360');
const SHOT = GLib.getenv('LOTSMAN_PROBE_SHOT');
const AT = '2026-12-29T10:00:00.000Z';

const view = new TranscriptView({});
const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 480, content: view.widget });
window.present();

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
function* descendants(root: Gtk.Widget): Generator<Gtk.Widget> {
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    yield child;
    yield* descendants(child);
  }
}
const find = (name: string): Gtk.Widget[] =>
  [...descendants(view.widget)].filter((w) => w.has_css_class(name));
const lit = (): number => find(CSS.workingDot).findIndex((dot) => dot.has_css_class(CSS.workingDotLit));
const clock = (): Gtk.Label => find(CSS.turnNote)[0]!.get_last_child() as Gtk.Label;

let failed = 0;
function check(name: string, ok: boolean): void {
  if (!ok) failed++;
  print(`RESULT ${ok ? 'ok' : 'FAIL'} ${name}`);
}
function shot(name: string): void {
  if (SHOT === null) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_native()?.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${SHOT}-${name}.png`);
}

async function frames(ms: number): Promise<number> {
  const ticker = window.get_frame_clock()!;
  let count = 0;
  const id = ticker.connect('paint', () => count++);
  await pause(ms);
  ticker.disconnect(id);
  return count / (ms / 1000);
}

async function main(): Promise<void> {
  view.setEntries([
    { kind: 'user', text: 'Please tidy the notes.', at: AT },
    { kind: 'agent', text: 'I read them first.', at: AT },
  ]);
  view.setTurnNote('The agent is working', 'working');
  await pause(2500);
  const style = Adw.StyleManager.get_default();
  style.colorScheme = Adw.ColorScheme.FORCE_LIGHT;
  await pause(400);
  shot('light');
  style.colorScheme = Adw.ColorScheme.FORCE_DARK;
  await pause(400);
  shot('dark');

  await pause(1500);
  const seen = new Set<number>();
  const watch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => (seen.add(lit()), GLib.SOURCE_CONTINUE));
  const rate = await frames(4000);
  GLib.source_remove(watch);
  check('each dot is lit in turn', seen.size === 3 && !seen.has(-1));
  check(`it draws no more than its steps (${rate.toFixed(1)}/s)`, rate > 0 && rate <= 3);

  view.appendEntries([{ kind: 'agent', text: ' Now the second part.', at: AT }]);
  view.appendEntries([{ kind: 'user', text: 'Thanks.', at: AT }]);
  await pause(300);
  const note = find(CSS.turnNote);
  check('it stays under the newest row', note.length === 1 && note[0]!.get_next_sibling() === null);

  const before = clock().label;
  view.setTurnNote(silenceNote(3), 'silent');
  await pause(300);
  shot('silent');
  check('a silence has neither dots nor clock', !clock().visible && !find(CSS.workingDot)[0]!.get_mapped());
  view.setTurnNote('The agent is working', 'working');
  await pause(300);
  check(
    `and the clock counted on (${before}, ${clock().label})`,
    clock().label >= before && before !== '0:00',
  );

  view.setTurnNote('The agent is waiting for your answer.');
  await pause(300);
  check('a question has neither dots nor clock', !clock().visible && !find(CSS.workingDot)[0]!.get_mapped());
  view.setTurnNote('The agent is working', 'working');
  check('the next stretch counts from zero', clock().label === '0:00');
  view.setTurnNote('');
  await pause(1500);
  check('it goes with the turn', find(CSS.turnNote).length === 0 && view.turnNote === '');
  const rest = await frames(3000);
  check(`and nothing draws after it (${rest.toFixed(1)}/s)`, rest < 0.7);
}

main()
  .catch((error: unknown) => {
    failed++;
    print(`RESULT FAIL ${String(error)}`);
  })
  .finally(() => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 0, () => (loop.quit(), GLib.SOURCE_REMOVE));
  });
await loop.runAsync();
if (failed > 0) throw new Error(`${failed} failed`);
