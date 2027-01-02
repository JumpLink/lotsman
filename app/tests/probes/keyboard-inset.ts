/**
 * #139: the transcript stays anchored when the on-screen keyboard opens or closes — measured on the
 * real `TranscriptView`, because "the last message stays above the input" is a fact about the
 * allocation, which `core/scroll.ts` cannot see.
 *
 * The keyboard is modelled two ways, the two ways it reaches the window:
 *
 * - **inset**: a spacer under the transcript grows to the keyboard's height, the way Priel's inset
 *   helper moves the input bar (JumpLink/priel#2);
 * - **resize**: the window itself gets shorter, the way the Atoll shell resizes a maximized window
 *   once the keyboard animation ends (JumpLink/atoll#1).
 *
 * Run under a private compositor, never the real desktop:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/keyboard-inset.ts --app gjs --outfile /tmp/keyboard-inset.gjs.mjs
 * <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/keyboard-inset.gjs.mjs
 * ```
 *
 * Exits 1 when a case fails. A resize the compositor refuses is reported as skipped, not passed.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { TranscriptEntry } from '@lotsman/session';
// Reached past the barrel on purpose: the follow is the view's own, and a host never constructs one.
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const SETTLE_MS = 700;
/** A phone: the 360 px floor, and a keyboard that takes a little under half the height. */
const WIDTH = 360;
const HEIGHT = 720;
const KEYBOARD = 300;
/** The same band `core/scroll.ts` calls "at the end". */
const TOLERANCE = 24;

type Keyboard = 'inset' | 'resize';

function text(kind: 'user' | 'agent', index: number): TranscriptEntry {
  return {
    kind,
    text: `${kind} message ${index}. `.repeat(12),
    at: new Date(2026, 0, 1, 0, 0, index).toISOString(),
  };
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
}

interface Rig {
  readonly view: TranscriptView;
  readonly window: Adw.Window;
  readonly adjustment: Gtk.Adjustment;
  /** Open (`true`) or close the keyboard. Resolves `false` when the viewport did not change size. */
  keyboard(open: boolean): Promise<boolean>;
}

function build(mode: Keyboard): Rig {
  const view = new TranscriptView();
  view.setEntries(Array.from({ length: 16 }, (_unused, i) => text(i % 2 === 0 ? 'user' : 'agent', i)));
  view.widget.vexpand = true;
  // The spacer stands where the keyboard would push the input bar from.
  const keyboard = new Gtk.Box({ heightRequest: 0 });
  const content = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  content.append(view.widget);
  content.append(keyboard);
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: HEIGHT, content });
  window.present();
  const adjustment = (view.scroller as Gtk.ScrolledWindow).get_vadjustment();
  return {
    view,
    window,
    adjustment,
    async keyboard(open) {
      const before = adjustment.get_page_size();
      if (mode === 'inset') keyboard.heightRequest = open ? KEYBOARD : 0;
      else window.set_default_size(WIDTH, open ? HEIGHT - KEYBOARD : HEIGHT);
      await pause(SETTLE_MS);
      return adjustment.get_page_size() !== before;
    },
  };
}

/** How far the view's bottom edge is above the end of the content; 0 is anchored. */
function gap(adjustment: Gtk.Adjustment): number {
  return adjustment.get_upper() - adjustment.get_page_size() - adjustment.get_value();
}

function numbers(adjustment: Gtk.Adjustment): string {
  return `value ${Math.round(adjustment.get_value())}, upper ${Math.round(adjustment.get_upper())}, page ${Math.round(adjustment.get_page_size())}`;
}

let failures = 0;
let skipped = 0;
function check(name: string, ok: boolean, detail: string): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name} — ${detail}`);
  if (!ok) failures += 1;
}
function skip(name: string, detail: string): void {
  print(`skip    ${name} — ${detail}`);
  skipped += 1;
}

async function following(label: string, mode: Keyboard): Promise<void> {
  const rig = build(mode);
  await pause(SETTLE_MS);
  const { adjustment } = rig;
  check(`${label}: starts at the end`, gap(adjustment) <= TOLERANCE, numbers(adjustment));
  if (!(await rig.keyboard(true))) {
    skip(`${label}: keyboard opens`, `the viewport did not change (${numbers(adjustment)})`);
    rig.window.destroy();
    return;
  }
  check(
    `${label}: keyboard opens, the last message stays above the input`,
    gap(adjustment) <= TOLERANCE,
    numbers(adjustment),
  );
  await rig.keyboard(false);
  check(`${label}: keyboard closes, still at the end`, gap(adjustment) <= TOLERANCE, numbers(adjustment));
  await rig.keyboard(true);
  check(`${label}: keyboard opens again, still follows`, gap(adjustment) <= TOLERANCE, numbers(adjustment));
  rig.window.destroy();
}

async function nearTheEnd(label: string, mode: Keyboard): Promise<void> {
  const rig = build(mode);
  await pause(SETTLE_MS);
  const { adjustment } = rig;
  // Inside the end band but not on the end: still counts as following.
  adjustment.set_value(adjustment.get_upper() - adjustment.get_page_size() - 10);
  await pause(200);
  if (!(await rig.keyboard(true))) {
    skip(`${label}: near the end, keyboard opens`, `the viewport did not change (${numbers(adjustment)})`);
    rig.window.destroy();
    return;
  }
  check(
    `${label}: a reader near the end counts as at the end`,
    gap(adjustment) <= TOLERANCE,
    numbers(adjustment),
  );
  rig.window.destroy();
}

async function reading(label: string, mode: Keyboard): Promise<void> {
  const rig = build(mode);
  await pause(SETTLE_MS);
  const { adjustment } = rig;
  // Scrolled up to read, well clear of the end band.
  adjustment.set_value(0);
  await pause(200);
  if (!(await rig.keyboard(true))) {
    skip(`${label}: reader, keyboard opens`, `the viewport did not change (${numbers(adjustment)})`);
    rig.window.destroy();
    return;
  }
  check(
    `${label}: a reader who scrolled up is not moved by the keyboard`,
    adjustment.get_value() === 0,
    numbers(adjustment),
  );
  await rig.keyboard(false);
  check(`${label}: nor when it closes`, adjustment.get_value() === 0, numbers(adjustment));
  rig.window.destroy();
}

async function main(): Promise<void> {
  for (const mode of ['inset', 'resize'] as const) {
    await following(`gtk/${mode}`, mode);
    await reading(`gtk/${mode}`, mode);
    await nearTheEnd(`gtk/${mode}`, mode);
  }
  print(failures === 0 ? `\nall cases passed (${skipped} skipped)` : `\n${failures} case(s) failed`);
  loop.quit();
}

main().catch((error) => {
  print(`FAILED: ${error}`);
  failures += 1;
  loop.quit();
});
loop.run();
imports.system.exit(failures === 0 ? 0 : 1);
