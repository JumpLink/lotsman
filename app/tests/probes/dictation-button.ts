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
 * <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/dictation-button.gjs.mjs
 * ```
 *
 * Exits 1 when the button changed inside the call, or never changed after it.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { agentStatus, type DictationView } from '@lotsman/core';
// Reached past the barrel on purpose: the composer is the widget's own, and a host never constructs one.
import { Composer } from '../../../packages/widget/src/composer.ts';
import { ConfigRow } from '../../../packages/widget/src/config-row.ts';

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

const view: DictationView = {
  buttonEnabled: false,
  recording: false,
  installs: false,
  tooltip: 'Hold to speak.',
  status: 'Transcribing…',
};

const composer: Composer = new Composer({
  onSend: () => {},
  onStop: () => {},
  onDictationPress: () => {},
  // What the host does on a release: straight to "transcribing", which disables the button.
  onDictationRelease: () => composer.setDictation(view),
  input: { state: 'idle', agent: agentStatus({ status: 'attached', name: 'Probe' }), sessionId: 's1' },
  config: new ConfigRow({ onSelect: () => {} }),
});
const window = new Adw.Window({ content: composer.widget });
window.present();

const hold = holdGesture(composer.widget);
let failed = false;
if (!hold) {
  console.log('FAIL: no voice button with a hold gesture');
  failed = true;
} else {
  hold.gesture.emit('pressed', 1, 0, 0);
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 450, () => {
    hold.gesture.emit('released', 1, 0, 0);
    if (!hold.button.sensitive) {
      console.log('FAIL: the button went insensitive inside its own release');
      failed = true;
    }
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
      if (hold.button.sensitive) {
        console.log('FAIL: the button never went insensitive');
        failed = true;
      }
      loop.quit();
      return GLib.SOURCE_REMOVE;
    });
    return GLib.SOURCE_REMOVE;
  });
  loop.run();
}
console.log(failed ? 'dictation-button: FAIL' : 'dictation-button: ok');
if (failed) imports.system.exit(1);
