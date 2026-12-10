/**
 * The composer's one action button, measured on the real `Composer` and on **both** bars — Priel's
 * native one and the gjsify fallback — because all of it is widget behaviour:
 *
 * - no text: the voice button; text: Send; a running turn: Stop — one widget, one place;
 * - a tap starts a recording in the press call itself, throws it away and selects the other mode,
 *   and never starts anything; a hold records and transcribes (push to talk) or starts the
 *   conversation while the button is still down (hands-free);
 * - the options button and the action button are inside the bar, and at phone width there is no
 *   row under it;
 * - the options button is there exactly when its sheet has a row;
 * - the conversation view swaps in for the entry and back, on the next idle.
 *
 * Run under a private compositor, never the real desktop; no microphone, no sound:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/mic-widget.ts --app gjs --outfile /tmp/mic-widget.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/mic-widget.gjs.mjs
 * ```
 *
 * Exits 1 on any failure. Without libpriel, or with one that has no press-and-hold, the Priel half
 * is skipped and says so.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { agentStatus, conversationView, dictationView, type ComposerInput } from '@lotsman/core';
import { Composer, type VoiceMode } from '../../../packages/widget/src/composer.ts';
import { ConfigRow } from '../../../packages/widget/src/config-row.ts';
import { loadPriel, prielHolds, usePriel } from '../../../packages/widget/src/message-bar.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

const MIC = 'audio-input-microphone-symbolic';
const HEADSET = 'audio-headset-symbolic';
const SEND = 'go-up-symbolic';
const STOP = 'process-stop-symbolic';

let failed = false;
let where = '';
const fail = (message: string) => {
  console.log(`FAIL (${where}): ${message}`);
  failed = true;
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

function find<T extends Gtk.Widget>(root: Gtk.Widget, match: (widget: Gtk.Widget) => widget is T): T | null {
  if (match(root)) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
}

function isDescendant(root: Gtk.Widget, target: Gtk.Widget): boolean {
  for (let widget: Gtk.Widget | null = target; widget; widget = widget.get_parent()) {
    if (widget === root) return true;
  }
  return false;
}

/**
 * The fallback bar's hold gesture, on the one button with two click gestures. The other is
 * `Gtk.Button`'s own, which must be off while the action holds.
 */
function captureGesture(
  root: Gtk.Widget,
): { button: Gtk.Button; gesture: Gtk.GestureClick; own: Gtk.GestureClick } | null {
  let result: { button: Gtk.Button; gesture: Gtk.GestureClick; own: Gtk.GestureClick } | null = null;
  find(root, (widget): widget is Gtk.Button => {
    if (!(widget instanceof Gtk.Button)) return false;
    const clicks: Gtk.GestureClick[] = [];
    const controllers = widget.observe_controllers();
    for (let i = 0; i < controllers.get_n_items(); i++) {
      const item = controllers.get_item(i);
      if (item instanceof Gtk.GestureClick) clicks.push(item);
    }
    // GTK lists the controller added last first.
    const [gesture, own] = clicks;
    if (!own || !gesture) return false;
    result = { button: widget, gesture, own };
    return true;
  });
  return result;
}

/** Priel's hold signals are not in the published typings yet. */
interface Emitter {
  emit(signal: string, ...args: unknown[]): void;
}

interface Press {
  down(): void;
  /** `heldMs` is what Priel is told; the fallback measures the real time, so sleep it first. */
  up(heldMs: number): void;
  readonly bar: Gtk.Widget;
  readonly button: Gtk.Widget;
}

function pressOn(composer: Composer, native: boolean): Press | null {
  if (native) {
    const bar = find(
      composer.widget,
      (widget): widget is Gtk.Widget => widget.get_css_name() === 'composer-bar',
    );
    if (!bar) return null;
    const button = find(bar, (widget): widget is Gtk.Button => {
      return widget instanceof Gtk.Button && widget.has_css_class('image-button');
    });
    if (!button) return null;
    return {
      bar,
      button,
      down: () => void (bar as unknown as Emitter).emit('action-pressed'),
      up: (heldMs) => void (bar as unknown as Emitter).emit('action-released', heldMs),
    };
  }
  const hold = captureGesture(composer.widget);
  if (!hold) return null;
  const bar = find(
    composer.widget,
    (widget): widget is Gtk.Widget =>
      isDescendant(widget, hold.button) && widget.has_css_class('lotsman-composer-bar'),
  );
  if (!bar) return null;
  return {
    bar,
    button: hold.button,
    down: () => void hold.gesture.emit('pressed', 1, 0, 0),
    up: () => void hold.gesture.emit('released', 1, 0, 0),
  };
}

const input = (state: ComposerInput['state']): ComposerInput => ({
  state,
  agent: agentStatus({ status: 'attached', name: 'Probe' }),
  sessionId: 's1',
});

async function check(native: boolean): Promise<void> {
  where = native ? 'priel' : 'fallback';
  const count = { press: 0, release: 0, cancel: 0, engage: 0 };
  const modes: VoiceMode[] = [];
  const config = new ConfigRow({ onSelect: () => {} });
  const composer = new Composer({
    onSend: () => {},
    onStop: () => {},
    onDictationPress: () => void count.press++,
    onDictationRelease: () => void count.release++,
    onDictationCancel: () => void count.cancel++,
    onHandsFreeToggle: () => void count.engage++,
    onVoiceMode: (mode) => void modes.push(mode),
    onReadAloud: () => {},
    input: input('idle'),
    config,
  });
  const window = new Adw.Window({ content: composer.widget, defaultWidth: 360, defaultHeight: 640 });
  window.present();
  await sleep(300);

  const icon = () => composer.action?.iconName;
  const press = pressOn(composer, native);
  if (!press) {
    fail('no bar with an action button to press');
    window.close();
    return;
  }

  // The button's own click is off while the action holds, or it takes the press away.
  const own = native ? null : captureGesture(composer.widget)?.own;
  if (own && own.propagationPhase !== Gtk.PropagationPhase.NONE)
    fail("the button's own click gesture is on under a hold action");

  // One slot, three faces.
  if (icon() !== MIC || composer.action?.hold !== true)
    fail(`empty entry: ${icon()}, not the held microphone`);
  composer.insertAtCursor('hello');
  if (icon() !== SEND || composer.action?.hold !== false) fail(`with text: ${icon()}, not a plain Send`);
  if (own && own.propagationPhase !== Gtk.PropagationPhase.CAPTURE)
    fail("Send has the button's own click gesture off");
  composer.clearDraft();
  if (icon() !== MIC) fail('the voice button did not come back once the entry emptied');
  composer.setInput(input('thinking'));
  if (icon() !== STOP) fail(`a running turn: ${icon()}, not Stop`);
  composer.setInput(input('idle'));

  // A tap: the recording starts in the press call, is thrown away, and the mode switches.
  press.down();
  if (count.press !== 1) fail('the press did not start the recording at once');
  press.up(40);
  if (count.cancel !== 1 || count.release !== 0) fail('a tap did not throw the recording away');
  if (count.engage !== 0) fail('a tap started hands-free; it must only select it');
  if (modes.at(-1) !== 'hands-free') fail('the host was not told the mode changed');
  if (icon() === HEADSET) fail('the button was repainted inside its own press dispatch (#144)');
  await sleep(60);
  if (icon() !== HEADSET) fail(`after a tap: ${icon()}, not the hands-free icon`);

  // A tap in hands-free selects push to talk again, and starts nothing.
  press.down();
  press.up(40);
  await sleep(60);
  if (count.engage !== 0 || count.press !== 1) fail('a tap in hands-free did something other than switch');
  if (icon() !== MIC || composer.voiceMode !== 'push-to-talk')
    fail('a tap in hands-free did not select push to talk');

  // A host that greys the button out while it is down (a model loading) does not take the tap away,
  // even from a promise continuation, which runs as the press handler returns.
  const busy = {
    buttonEnabled: false,
    recording: false,
    installs: false,
    tooltip: 'Loading…',
    status: 'Loading…',
  };
  const ready = { ...busy, buttonEnabled: true, tooltip: '', status: '' };
  press.down();
  void Promise.resolve().then(() => composer.setDictation(busy));
  await sleep(60);
  if (!press.button.sensitive) fail('the button went insensitive under the finger');
  press.up(40);
  await sleep(60);
  if (composer.voiceMode !== 'hands-free') fail('a tap while the host was busy did not switch the mode');
  composer.setDictation(ready);
  press.down();
  press.up(40);
  await sleep(60);
  if (composer.voiceMode !== 'push-to-talk') fail('the tap back to push to talk was lost');
  count.press = 1;
  count.cancel = 1;

  // A hold in push to talk records and transcribes. While the finger is down the line under the
  // entry carries the recording's running time (the host redraws it, as `chat.ts` does), and after
  // the release it is the calm "Transcribing…" until the text is there.
  const shown = (text: string): boolean =>
    find(
      composer.widget,
      (w): w is Gtk.Label => w instanceof Gtk.Label && w.get_mapped() && w.label === text,
    ) !== null;
  const engine = { kind: 'ready', local: true } as const;
  const recording = (seconds: number) => dictationView({ kind: 'recording' }, engine, seconds);
  press.down();
  composer.setDictation(recording(0));
  await sleep(120);
  if (!shown(recording(0).status)) fail('no recording line with its time while the button is held');
  composer.setDictation(recording(1));
  await sleep(330);
  if (!shown(recording(1).status)) fail('the recording time did not advance while the button is held');
  press.up(450);
  const transcribing = dictationView({ kind: 'transcribing' }, engine);
  composer.setDictation(transcribing);
  await sleep(60);
  if (!shown(transcribing.status)) fail('no "Transcribing…" line after the release');
  if (press.button.sensitive) fail('the button takes a second press while the first is transcribed');
  composer.setDictation(ready);
  await sleep(60);
  if (count.press !== 2 || count.release !== 1 || count.cancel !== 1) fail('a hold did not transcribe');
  if (composer.voiceMode !== 'push-to-talk') fail('a hold switched the mode');

  // A hold in hands-free starts the conversation while the button is still down, once.
  press.down();
  press.up(40);
  await sleep(60);
  press.down();
  await sleep(450);
  if (count.engage !== 1) fail('holding in hands-free did not start the conversation while held');
  press.up(450);
  await sleep(60);
  if (count.engage !== 1) fail('the release of a hold toggled hands-free a second time');

  // Inside the bar, and nothing under it at phone width.
  if (!isDescendant(press.bar, config.options)) fail('the options button is not inside the bar');
  if (!config.options.visible) fail('the options button is hidden although read aloud is offered');
  for (const [name, widget] of [
    ['options', config.options],
    ['action', press.button],
  ] as const) {
    const [ok, bounds] = widget.compute_bounds(press.bar);
    const inside =
      ok &&
      bounds.origin.x >= -1 &&
      bounds.origin.y >= -1 &&
      bounds.origin.x + bounds.size.width <= press.bar.get_width() + 1 &&
      bounds.origin.y + bounds.size.height <= press.bar.get_height() + 1;
    if (!inside) fail(`the ${name} button is allocated outside the bar`);
  }
  if (config.wide) fail('a 360 px window counts as wide');
  if (config.widget.get_height() > 4)
    fail(`a ${config.widget.get_height()} px row sits under the bar on a phone`);

  // The conversation view replaces the entry, on the next idle and back.
  composer.setConversation(conversationView({ kind: 'listening', partial: '' }, false));
  if (composer.visiblePage !== 'entry') fail('the page swapped inside the call, not on the next idle');
  await sleep(200);
  if (composer.visiblePage !== 'conversation') fail('the conversation view did not replace the entry');
  composer.setConversation(null);
  await sleep(200);
  if (composer.visiblePage !== 'entry') fail('the entry did not come back');
  window.close();

  // The options button exists exactly when its sheet has a row.
  const bare = new ConfigRow({ onSelect: () => {} });
  const plain = new Composer({ onSend: () => {}, input: input('idle'), config: bare });
  if (bare.options.visible) fail('an options button with nothing to open');
  if (plain.action?.iconName !== SEND) fail('a host without voice got something other than Send');
  plain.setCommands([{ name: 'compact', description: '', hint: null }]);
  if (!bare.options.visible) fail('the options button stayed hidden after the agent announced commands');
  plain.setCommands([]);
  if (bare.options.visible) fail('the options button stayed after the commands went away');

  // Hands-free alone is a plain tap; push to talk alone holds and a tap only cancels.
  const only = new Composer({
    onSend: () => {},
    onHandsFreeToggle: () => {},
    input: input('idle'),
    config: new ConfigRow({ onSelect: () => {} }),
  });
  if (only.action?.iconName !== HEADSET || only.action.hold !== false)
    fail('hands-free alone is not a plain tap');
}

async function main(): Promise<void> {
  usePriel(null);
  await check(false);
  const loaded = await loadPriel();
  if (!loaded.namespace) console.log(`skip: Priel bar (${loaded.note})`);
  else if (!prielHolds(loaded.namespace))
    console.log('skip: Priel bar (this libpriel has no press-and-hold)');
  else {
    usePriel(loaded.namespace);
    try {
      await check(true);
    } finally {
      usePriel(null);
    }
  }
}

main()
  .catch((error) => {
    where = 'probe';
    fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
  })
  .finally(() => {
    console.log(
      failed
        ? 'FAILED'
        : 'OK: one action button — voice, Send, Stop; a tap selects, a hold acts; nothing under the bar',
    );
    loop.quit();
  });
loop.run();
imports.system.exit(failed ? 1 : 0);
