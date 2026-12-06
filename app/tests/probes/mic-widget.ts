/**
 * The microphone button answers a press in the same frame, and the conversation view swaps in for the
 * entry row and back — measured on the real `Composer`, because both are widget behaviour.
 *
 * Run under a private compositor, never the real desktop; no microphone, no sound:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/mic-widget.ts --app gjs --outfile /tmp/mic-widget.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/mic-widget.gjs.mjs
 * ```
 *
 * Exits 1 when the pressed class is not there when the press call returns, or a page never swaps.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { agentStatus, conversationView, micView } from '@lotsman/core';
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

let pressedInCall: boolean | null = null;
let mic: Gtk.Button | null = null;
const composer = new Composer({
  onSend: () => {},
  onStop: () => {},
  onDictationPress: () => {
    pressedInCall = mic?.has_css_class('lotsman-mic-pressed') ?? false;
  },
  onDictationRelease: () => {},
  input: { state: 'idle', agent: agentStatus({ status: 'attached', name: 'Probe' }), sessionId: 's1' },
  config: new ConfigRow({ onSelect: () => {} }),
});
const window = new Adw.Window({ content: composer.widget });
window.present();
mic = findMic(composer.widget);

let failed = false;
const fail = (message: string) => {
  console.log(`FAIL: ${message}`);
  failed = true;
};

if (!mic) {
  fail('no microphone button');
} else {
  // Every click gesture on the button: the button's own and the composer's capture-phase one.
  const controllers = mic.observe_controllers();
  const gestures: Gtk.GestureClick[] = [];
  for (let i = 0; i < controllers.get_n_items(); i++) {
    const item = controllers.get_item(i);
    if (item instanceof Gtk.GestureClick) gestures.push(item);
  }
  if (gestures.length === 0) fail('no press gesture on the button');
  for (const gesture of gestures) gesture.emit('pressed', 1, 0, 0);
  if (pressedInCall !== true) fail('the pressed class was not set when the press handler ran');
  for (const gesture of gestures) gesture.emit('released', 1, 0, 0);
  if (mic.has_css_class('lotsman-mic-pressed')) fail('the pressed class stayed after release');
}

composer.setConversation(conversationView({ kind: 'listening', partial: '' }, false));
composer.setMic(
  micView({ dictation: { kind: 'idle' }, conversation: { kind: 'listening', partial: '' }, pressed: false }),
);
if (composer.visiblePage !== 'entry') fail('the page swapped inside the call, not on the next idle');

GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
  if (composer.visiblePage !== 'conversation') fail('the conversation view did not replace the entry');
  if (!mic?.has_css_class('lotsman-mic-conversation')) fail('the mic button has no conversation class');
  composer.setConversation(null);
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
    if (composer.visiblePage !== 'entry') fail('the entry did not come back');
    console.log(failed ? 'FAILED' : 'OK: pressed in the same call; entry <-> conversation swap');
    loop.quit();
    return GLib.SOURCE_REMOVE;
  });
  return GLib.SOURCE_REMOVE;
});
loop.run();
window.close();
imports.system.exit(failed ? 1 : 0);
