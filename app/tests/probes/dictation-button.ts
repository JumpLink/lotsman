/**
 * The voice button must not change sensitivity inside its own release: the host reports the new
 * dictation state from that very handler, and GTK resets a widget's controllers when it goes
 * insensitive, freeing the gesture's sequence mid-dispatch (SIGSEGV in
 * `gdk_event_get_event_sequence`, OnePlus 6T). The change must land on the next idle instead.
 *
 * Run under a private compositor, never the real desktop; no microphone, no sound:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/dictation-button.ts --app gjs --outfile /tmp/dictation-button.gjs.mjs
 * LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/dictation-button.gjs.mjs
 * ```
 *
 * The first half emits the fallback bar's gesture by hand. With `LOTSMAN_PROBE_INPUT` a real injected
 * pointer then holds and taps the button of **both** bars (Priel's when libpriel is on
 * `GI_TYPELIB_PATH`): the crash needs a real event sequence, a hand-emitted signal has none to free.
 *
 * Exits 1 when the button changed inside the call, never changed after it, or a press went missing;
 * a crash is the other way to fail.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { agentStatus, type DictationView } from '@lotsman/core';
// Reached past the barrel on purpose: the composer is the widget's own, and a host never constructs one.
import { Composer } from '../../../packages/widget/src/composer.ts';
import { ConfigRow } from '../../../packages/widget/src/config-row.ts';
import { loadPriel, prielHolds, usePriel } from '../../../packages/widget/src/message-bar.ts';
import { calibratePointer, centreOf, pointerDo, pointerInput } from './lib/pointer.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

/** The bar's hold gesture: the added click gesture on the button that has two (the other is its own). */
function holdGesture(root: Gtk.Widget): { button: Gtk.Button; gesture: Gtk.GestureClick } | null {
  if (root instanceof Gtk.Button) {
    const clicks: Gtk.GestureClick[] = [];
    const controllers = root.observe_controllers();
    for (let i = 0; i < controllers.get_n_items(); i++) {
      const item = controllers.get_item(i);
      if (item instanceof Gtk.GestureClick) clicks.push(item);
    }
    // GTK lists the controller added last first.
    const gesture = clicks[0];
    if (gesture && clicks.length === 2) return { button: root, gesture };
  }
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = holdGesture(child);
    if (found) return found;
  }
  return null;
}

const busy: DictationView = {
  buttonEnabled: false,
  recording: false,
  installs: false,
  explains: false,
  tooltip: 'Hold to speak.',
  status: 'Transcribing…',
};
const rest: DictationView = { ...busy, buttonEnabled: true, status: '' };

let failed = false;
const fail = (message: string) => {
  console.log(`FAIL: ${message}`);
  failed = true;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

interface Seen {
  presses: number;
  releases: number;
  /** Presses the composer took back: a tap, which is no dictation. */
  cancels: number;
  /** Whether the button was still sensitive when its own release handler returned. */
  sensitiveInside: boolean[];
}

function build(seen: Seen, button: () => Gtk.Widget | null): Composer {
  const composer: Composer = new Composer({
    onSend: () => {},
    onStop: () => {},
    onDictationPress: () => void seen.presses++,
    // What the host does on a release: straight to "transcribing", which disables the button.
    onDictationRelease: () => {
      seen.releases++;
      composer.setDictation(busy);
      seen.sensitiveInside.push(button()?.sensitive ?? false);
    },
    onDictationCancel: () => void seen.cancels++,
    input: { state: 'idle', agent: agentStatus({ status: 'attached', name: 'Probe' }), sessionId: 's1' },
    config: new ConfigRow({ onSelect: () => {} }),
  });
  composer.setDictation(rest);
  return composer;
}

/** The fallback bar, its gesture emitted by hand: no compositor input needed. */
async function synthetic(): Promise<void> {
  const seen: Seen = { presses: 0, releases: 0, cancels: 0, sensitiveInside: [] };
  let button: Gtk.Widget | null = null;
  const composer = build(seen, () => button);
  const window = new Adw.Window({ content: composer.widget });
  window.present();
  const hold = holdGesture(composer.widget);
  if (!hold) {
    fail('no voice button with a hold gesture');
    window.close();
    return;
  }
  button = hold.button;
  hold.gesture.emit('pressed', 1, 0, 0);
  await sleep(450);
  hold.gesture.emit('released', 1, 0, 0);
  if (!hold.button.sensitive) fail('the button went insensitive inside its own release');
  await sleep(200);
  if (hold.button.sensitive) fail('the button never went insensitive');
  window.close();
  await sleep(100);
}

/** The voice button of either bar: the suggested round one at the end of the bar. */
function voiceButton(root: Gtk.Widget): Gtk.Button | null {
  let found: Gtk.Button | null = null;
  const walk = (widget: Gtk.Widget) => {
    if (widget instanceof Gtk.Button && widget.has_css_class('suggested-action') && widget.get_mapped())
      found = widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) walk(child);
  };
  walk(root);
  return found;
}

/** A real hold, then a real tap, on the bar in use. */
async function real(name: string): Promise<void> {
  const seen: Seen = { presses: 0, releases: 0, cancels: 0, sensitiveInside: [] };
  let button: Gtk.Button | null = null;
  const composer = build(seen, () => button);
  const page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  page.append(new Gtk.Box({ vexpand: true }));
  page.append(composer.widget);
  const window = new Adw.Window({ content: page, defaultWidth: 360, defaultHeight: 640 });
  window.present();
  await sleep(600);
  if (!(await calibratePointer(window))) {
    fail(`${name}: no injected click reached the window`);
    window.close();
    return;
  }
  button = voiceButton(composer.widget);
  if (!button) {
    fail(`${name}: no voice button`);
    window.close();
    return;
  }
  const at = centreOf(button, window);

  await pointerDo('hold', ...at, 600);
  if (seen.presses !== 1 || seen.releases !== 1 || seen.cancels !== 0) {
    fail(`${name}: a hold gave ${seen.presses} presses, ${seen.releases} releases, ${seen.cancels} cancels`);
  } else {
    if (seen.sensitiveInside[0] !== true) fail(`${name}: the button went insensitive inside its own release`);
    if (button.sensitive) fail(`${name}: the button never went insensitive`);
  }

  // And a tap, once the "transcription" is over: a press, taken back, and nothing to transcribe.
  composer.setDictation(rest);
  await sleep(200);
  await pointerDo('click', ...at);
  if (seen.presses !== 2 || seen.releases !== 1 || seen.cancels !== 1)
    fail(
      `${name}: a tap gave ${seen.presses - 1} presses, ${seen.releases - 1} releases, ${seen.cancels} cancels`,
    );
  window.close();
  await sleep(100);
}

async function main(): Promise<void> {
  usePriel(null);
  await synthetic();
  if (!pointerInput) {
    console.log('skip: the real pointer (LOTSMAN_PROBE_INPUT is not set)');
    return;
  }
  await real('fallback');
  const loaded = await loadPriel();
  if (!loaded.namespace) console.log(`skip: Priel bar (${loaded.note})`);
  else if (!prielHolds(loaded.namespace))
    console.log('skip: Priel bar (this libpriel has no press-and-hold)');
  else {
    usePriel(loaded.namespace);
    try {
      await real('priel');
    } finally {
      usePriel(null);
    }
  }
}

main()
  .catch((error) => fail(error instanceof Error ? (error.stack ?? error.message) : String(error)))
  .finally(() => loop.quit());
loop.run();
console.log(failed ? 'dictation-button: FAIL' : 'dictation-button: ok');
imports.system.exit(failed ? 1 : 0);
