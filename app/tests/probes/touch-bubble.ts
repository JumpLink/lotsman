/**
 * What a finger opens on the message entry is above the line, not below it, where a phone has its keyboard.
 *
 * It proves, through the real `LotsmanChat` in a window that ends well above the end of the screen, as one over
 * an on-screen keyboard does:
 * - a tap in a selection opens GTK's bubble above the line, the first time and the next;
 * - the menu of a long press opens above it too.
 *
 * The compositor has no finger to inject. `GTK_DEBUG=touch-ui` makes GTK take the pointer for one.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/touch-bubble.ts --app gjs --outfile <dir>/touch-bubble.gjs.mjs
 * GTK_DEBUG=touch-ui PROBE_PNG=<prefix> LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js \
 *   <werkstatt>/scripts/headless-run --size 360x1000 -- ./node_modules/.bin/gjsify run <dir>/touch-bubble.gjs.mjs
 * ```
 *
 * `PROBE_PRIEL=1` takes the message bar of Priel. Exits 1 on any failure.
 */
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { newSession, type TranscriptEntry } from '@lotsman/session';
import { loadPriel } from '@lotsman/widget';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { usePriel } from '../../../packages/widget/src/message-bar.ts';
import { calibratePointer, centreOf, paintWindow, pointerDo, pointerInput } from './lib/pointer.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const AT = '2026-12-01T10:00:00.000Z';

let failed = false;
const expect = (what: string, ok: boolean): void => {
  console.log(`${ok ? 'ok' : 'FAIL'}: ${what}`);
  if (!ok) failed = true;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

function find<T extends Gtk.Widget>(root: Gtk.Widget, is: (widget: Gtk.Widget) => widget is T): T | null {
  if (!root.get_mapped()) return null;
  if (is(root)) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, is);
    if (found) return found;
  }
  return null;
}
const isEntry = (widget: Gtk.Widget): widget is Gtk.TextView =>
  widget instanceof Gtk.TextView && widget.editable;
const isBubble = (widget: Gtk.Widget): widget is Gtk.Popover =>
  widget instanceof Gtk.Popover && widget.has_css_class('touch-selection');
const isMenu = (widget: Gtk.Widget): widget is Gtk.PopoverMenu => widget instanceof Gtk.PopoverMenu;

/** Where the popover ends, against the top of the entry; both in the window's surface. */
function ends(popover: Gtk.Popover, entry: Gtk.Widget, window: Gtk.Window): string {
  const surface = popover.get_surface() as unknown as Gdk.Popup;
  const [, ty] = window.get_surface_transform();
  const [, box] = entry.compute_bounds(window);
  const top = surface.get_position_y() - ty;
  const mid = box.origin.y + box.size.height / 2;
  console.log(`   popover ${top}…${top + popover.get_height()}, middle of the entry ${mid}`);
  return top + popover.get_height() / 2 < mid ? 'above' : 'below';
}

async function main(): Promise<void> {
  if (!pointerInput) throw new Error('set LOTSMAN_PROBE_INPUT, see the header');
  installWidgetCss();
  const priel = GLib.getenv('PROBE_PRIEL') ? await loadPriel({}) : null;
  if (priel) console.log(priel.note);
  usePriel(priel?.namespace ?? null);
  const cwd = GLib.get_current_dir();
  const turns: TranscriptEntry[] = [
    { kind: 'user', text: 'Tell me', at: AT, prompt: true },
    { kind: 'agent', text: 'A short answer.', at: AT },
  ];
  const record = { ...newSession({ id: 'ses_bubble', agent: 'stand-in', cwd, at: AT }), turns };
  const chat = new LotsmanChat({
    agent: { id: 'stand-in', title: 'stand-in', argv: ['false'] },
    agentSource: 'host',
    newChat: { cwd, home: null },
  } as unknown as ConstructorParameters<typeof LotsmanChat>[0]);
  const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 480, content: chat });
  window.present();
  chat.open(record);
  await sleep(800);
  if (!(await calibratePointer(window))) throw new Error('no injected click arrives');
  const shoot = (name: string): void => {
    const prefix = GLib.getenv('PROBE_PNG');
    if (prefix) paintWindow(window, `${prefix}-${name}.png`);
  };

  const entry = find(window, isEntry);
  if (!entry) throw new Error('no message entry');
  entry.buffer.set_text('some words here', -1);
  window.get_clipboard().set('words to paste');
  await sleep(300);
  const { buffer } = entry;
  const [midX, midY] = centreOf(entry, window).map(Math.round) as [number, number];
  const onText = (): Promise<boolean> =>
    pointerDo('click', midX - Math.round(entry.get_width() / 2) + 40, midY);
  await onText();
  await sleep(700);
  buffer.select_range(buffer.get_start_iter(), buffer.get_end_iter());
  for (const time of ['first', 'second']) {
    // A tap in a selection opens the bubble, and the next one closes it.
    await onText();
    await sleep(800);
    const bubble = find(entry, isBubble);
    expect(`a tap opens the bubble, the ${time} time`, bubble !== null);
    if (!bubble) return;
    expect(`the bubble is above the line, the ${time} time`, ends(bubble, entry, window) === 'above');
    shoot(`bubble-${time}`);
    await onText();
    await sleep(800);
    expect('the next tap closes it', find(entry, isBubble) === null);
  }

  // GTK's long press takes a real finger only.
  const controllers = entry.observe_controllers();
  for (let at = 0; at < controllers.get_n_items(); at++) {
    const one = controllers.get_item(at);
    if (one instanceof Gtk.GestureLongPress && one.touchOnly) one.emit('pressed', 10, 10);
  }
  await sleep(600);
  const menu = find(entry, isMenu);
  expect('the menu of a long press opens', menu !== null);
  if (menu) expect('the menu is above the line', ends(menu, entry, window) === 'above');
}

main()
  .catch((error: unknown) => {
    console.log(`FAIL: ${error instanceof Error ? `${error.message}\n${error.stack}` : String(error)}`);
    failed = true;
  })
  .finally(() => loop.quit());
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
