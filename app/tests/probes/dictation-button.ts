/**
 * The microphone button must not change sensitivity inside the call that reports a new dictation
 * state: that call runs from the button's own `released` handler, and GTK resets a widget's controllers
 * when it goes insensitive, freeing the gesture's sequence mid-dispatch (SIGSEGV in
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

function findMic(root: Gtk.Widget): Gtk.Button | null {
  if (root instanceof Gtk.Button && root.iconName === 'audio-input-microphone-symbolic') return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = findMic(child);
    if (found) return found;
  }
  return null;
}

const composer = new Composer({
  onSend: () => {},
  onStop: () => {},
  onDictationPress: () => {},
  onDictationRelease: () => {},
  input: { state: 'idle', agent: agentStatus({ status: 'attached', name: 'Probe' }), sessionId: 's1' },
  config: new ConfigRow({ onSelect: () => {} }),
});
const window = new Adw.Window({ content: composer.widget });
window.present();

const mic = findMic(composer.widget);
const view: DictationView = {
  buttonEnabled: false,
  recording: false,
  installs: false,
  tooltip: 'Hold to speak.',
  status: 'Transcribing…',
};

let failed = false;
if (!mic) {
  console.log('FAIL: no microphone button');
  failed = true;
} else {
  composer.setDictation(view);
  if (!mic.sensitive) {
    console.log('FAIL: the button went insensitive inside setDictation');
    failed = true;
  }
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
    if (mic.sensitive) {
      console.log('FAIL: the button never went insensitive');
      failed = true;
    }
    loop.quit();
    return GLib.SOURCE_REMOVE;
  });
  loop.run();
}
console.log(failed ? 'dictation-button: FAIL' : 'dictation-button: ok');
if (failed) imports.system.exit(1);
