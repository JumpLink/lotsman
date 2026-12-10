/**
 * The composer's one action button, measured on the real `Composer` and on **both** bars — Priel's
 * native one and the gjsify fallback — because all of it is widget behaviour:
 *
 * - no text: the voice button; text: Send; a running turn: Stop — one widget, one place;
 * - a tap starts a recording in the press call itself, throws it away and starts the hands-free
 *   conversation; the headset button that takes the microphone's place ends it; a hold records and
 *   transcribes, and nothing but a hold ever looks like a recording;
 * - a hold's release puts a pending message into the queue at once, its words fill in, it waits
 *   out a grace period with a countdown and is sent; a tap on it takes it into the entry, its
 *   remove button stops the decode; and through all of it the button does not move by a pixel;
 * - the "Hands-free conversation" row of the options sheet and the button are one switch;
 * - the options button and the action button are inside the bar, and at phone width there is no
 *   row under it;
 * - the options button is there exactly when its sheet has a row;
 * - the conversation view swaps in for the entry and back, on the next idle.
 *
 * Run under a private compositor, never the real desktop; no microphone, no sound:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/mic-widget.ts --app gjs --outfile /tmp/mic-widget.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/mic-widget.gjs.mjs
 * ```
 *
 * **With a real pointer** (`LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js`, same
 * command): the second half clicks and holds the button through the compositor, against the real
 * `pushToTalk` and `handsFree` of core wired as `chat.ts` wires them, with a fake microphone that
 * blocks the main loop while it opens, as the real one does. That is the half that can tell whether
 * a quick tap is read as a tap. `LOTSMAN_PROBE_SHOTS=<dir>` also writes a picture of each state.
 * Without the variable it is skipped and says so.
 *
 * Exits 1 on any failure. Without libpriel, or with one that has no press-and-hold, the Priel half
 * is skipped and says so.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  agentStatus,
  conversationView,
  dictationView,
  handsFree,
  handsFreeView,
  micView,
  pushToTalk,
  sendQueue,
  spokenMessages,
  TAP_MAX_MS,
  type ComposerInput,
  type ConversationEngine,
  type QueuedMessage,
  type Recorder,
  type SpokenMessages,
  type StreamingRecognizer,
  type Transcriber,
} from '@lotsman/core';
import { Composer } from '../../../packages/widget/src/composer.ts';
import { ConfigRow } from '../../../packages/widget/src/config-row.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { loadPriel, prielHolds, usePriel } from '../../../packages/widget/src/message-bar.ts';
import { calibratePointer, centreOf, paintWindow, pointerDo, pointerInput } from './lib/pointer.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

/** The fake decode, and a grace period short enough for a probe and long enough to tap in. */
const DECODE_MS = 700;
const GRACE_MS = 2500;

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

const shown = (root: Gtk.Widget, text: string): boolean =>
  find(root, (w): w is Gtk.Label => w instanceof Gtk.Label && w.get_mapped() && w.label === text) !== null;

/** How many mapped labels and entries show exactly this text, placeholders included. */
function countOf(root: Gtk.Widget, text: string): number {
  let n = 0;
  if (root.get_mapped()) {
    if (root instanceof Gtk.Label && root.label === text) n++;
    else if (root instanceof Gtk.Text && root.placeholderText === text) n++;
    else if (root instanceof Gtk.TextView && 'placeholderText' in root && root.placeholderText === text) n++;
  }
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) n += countOf(child, text);
  return n;
}

async function check(native: boolean): Promise<void> {
  where = native ? 'priel' : 'fallback';
  const count = { press: 0, release: 0, cancel: 0, toggle: 0 };
  const config = new ConfigRow({ onSelect: () => {} });
  // The host's side of hands-free, as small as it gets: on or off, shown the way `chat.ts` shows it.
  let on = false;
  const converse = (next: boolean) => {
    on = next;
    const state = on ? ({ kind: 'listening', partial: '' } as const) : ({ kind: 'idle' } as const);
    composer.setHandsFree(handsFreeView(state));
    composer.setConversation(conversationView(state, false));
  };
  const composer: Composer = new Composer({
    onSend: () => {},
    onStop: () => {},
    onDictationPress: () => void count.press++,
    onDictationRelease: () => void count.release++,
    onDictationCancel: () => void count.cancel++,
    onHandsFreeToggle: () => {
      count.toggle++;
      converse(!on);
    },
    onConversationStop: () => converse(false),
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

  // A tap: the recording starts in the press call, is thrown away, and the conversation starts.
  press.down();
  if (count.press !== 1) fail('the press did not start the recording at once');
  press.up(40);
  if (count.cancel !== 1 || count.release !== 0) fail('a tap did not throw the recording away');
  if (count.toggle !== 1 || !on) fail('a tap did not start the hands-free conversation');
  if (icon() === HEADSET || composer.visiblePage !== 'entry')
    fail('the bar was repainted inside its own press dispatch (#144)');
  await sleep(200);
  if (composer.visiblePage !== 'conversation') fail('the conversation view did not take the entry’s place');
  const headset = composer.conversationButton;
  if (!headset || headset.iconName !== HEADSET || !headset.get_mapped())
    fail('no headset button while the conversation is on');
  else if (!headset.has_css_class('suggested-action') || headset.has_css_class('destructive-action'))
    fail('the headset button is not in the accent colour');

  // A tap on the headset ends it and the microphone is back.
  headset?.emit('clicked');
  await sleep(200);
  if (on) fail('a tap on the headset button did not end the conversation');
  if (composer.visiblePage !== 'entry' || icon() !== MIC) fail('the microphone did not come back');
  if (count.press !== 1) fail('ending the conversation recorded something');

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
  await sleep(200);
  if (!on) fail('a tap while the host was busy did not start the conversation');
  composer.setDictation(ready);
  composer.conversationButton?.emit('clicked');
  await sleep(200);
  if (on || icon() !== MIC) fail('the conversation did not end after the busy tap');
  count.press = 1;
  count.cancel = 1;
  count.toggle = 0;

  // A hold records and transcribes. The press itself looks like nothing: the host's views stay at
  // rest until the press has outlasted a tap. From then on the line under the entry carries the
  // recording's running time (the host redraws it, as `chat.ts` does), and after the release it is
  // the calm "Transcribing…" until the text is there.
  const engine = { kind: 'ready', local: true } as const;
  const recording = (seconds: number) => dictationView({ kind: 'recording', held: true }, engine, seconds);
  press.down();
  composer.setMic(micView({ dictation: { kind: 'recording', held: false } }));
  composer.setDictation(dictationView({ kind: 'recording', held: false }, engine, 0));
  await sleep(120);
  if (composer.action?.destructive !== false || icon() !== MIC)
    fail('a press that may still be a tap already looks like a recording');
  if (shown(composer.widget, recording(0).status)) fail('a recording line before the press is a hold');
  composer.setMic(micView({ dictation: { kind: 'recording', held: true } }));
  composer.setDictation(recording(0));
  await sleep(120);
  if (composer.action?.destructive !== true) fail('a hold does not look like a recording');
  if (!shown(composer.widget, recording(0).status))
    fail('no recording line with its time while the button is held');
  composer.setDictation(recording(1));
  await sleep(330);
  if (!shown(composer.widget, recording(1).status))
    fail('the recording time did not advance while the button is held');
  press.up(570);
  const transcribing = dictationView({ kind: 'transcribing' }, engine);
  composer.setMic(micView({ dictation: { kind: 'transcribing' } }));
  composer.setDictation(transcribing);
  await sleep(60);
  if (!shown(composer.widget, transcribing.status)) fail('no "Transcribing…" line after the release');
  if (press.button.sensitive) fail('the button takes a second press while the first is transcribed');
  composer.setMic(micView({ dictation: { kind: 'idle' } }));
  composer.setDictation(ready);
  await sleep(60);
  if (count.press !== 2 || count.release !== 1 || count.cancel !== 1) fail('a hold did not transcribe');
  if (count.toggle !== 0 || on) fail('a hold started a conversation');

  // The keyboard cannot hold: activating the voice button is a tap.
  press.button.activate();
  // `Gtk.Button` holds its pressed look for a quarter of a second before it emits `clicked`.
  await sleep(600);
  if (!on || count.press !== 2) fail('the keyboard on the voice button did not start the conversation');
  composer.conversationButton?.emit('clicked');
  await sleep(200);

  // The sheet's row and the button are one switch, both ways.
  config.options.emit('clicked');
  await sleep(400);
  const row = composer.handsFreeRow;
  if (!row) fail('the options sheet has no "Hands-free conversation" row');
  else {
    if (row.active) fail('the row is on with no conversation running');
    row.active = true;
    await sleep(200);
    if (!on) fail('the row did not start the conversation');
    composer.conversationButton?.emit('clicked');
    await sleep(200);
    if (on || row.active) fail('the row stayed on after the button ended the conversation');
    count.toggle = 0;
    press.down();
    press.up(40);
    await sleep(200);
    if (!on || !row.active) fail('the row did not follow a conversation the button started');
    row.active = false;
    await sleep(200);
    if (on) fail('the row did not end the conversation');
    if (count.toggle !== 2) fail(`the row and the button toggled ${count.toggle} times, not twice`);
  }
  (window as unknown as { visibleDialog: Adw.Dialog | null }).visibleDialog?.force_close();
  await sleep(300);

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

  // The conversation view replaces the entry, on the next idle and back; "starting" has one too.
  composer.setConversation(conversationView({ kind: 'starting' }, false));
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

// ── The same, with a real pointer ───────────────────────────────────────────────────────────────

const SHOTS = GLib.getenv('LOTSMAN_PROBE_SHOTS');

function shot(window: Gtk.Window, name: string): void {
  if (SHOTS && !paintWindow(window, `${SHOTS}/${name}.png`)) fail(`no picture for ${name}`);
}

/** How long the fake microphone blocks the main loop while it opens, 40 ms after the press. */
const MIC_BLOCKS_MS = 400;

async function pointer(native: boolean): Promise<void> {
  where = `${native ? 'priel' : 'fallback'}, pointer`;
  const log = { starts: 0, drops: 0, stops: 0, cues: 0, prepares: 0, loads: 0, sourcesOpen: 0 };
  const texts: string[] = [];
  let blockMs = 0;
  // Like the real recorder: it lets one frame paint, then opens the device on the main loop.
  const recorder: Recorder = {
    start: () =>
      new Promise<void>((resolve) => {
        log.starts++;
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
          if (blockMs > 0) GLib.usleep(blockMs * 1000);
          resolve();
          return GLib.SOURCE_REMOVE;
        });
      }),
    stop: async () => (log.stops++, { samples: new Float32Array(32000), sampleRate: 16000 }),
    cancel: () => void log.drops++,
  };
  const transcriber: Transcriber = {
    availability: async () => ({ kind: 'ready', local: true }),
    prepare: async () => void log.prepares++,
    // A decode takes a while on a phone; that wait is what the pending message is for.
    transcribe: async () => {
      await sleep(DECODE_MS);
      return { text: 'probe words', language: 'en-US', engine: 'fake' };
    },
  };
  // The dictation's way to the agent, wired as `chat.ts` wires it: the one queue, and its spoken places.
  const sent: string[] = [];
  let queued: readonly QueuedMessage[] = [];
  const queue = sendQueue({
    send: (text) => void sent.push(text),
    onChange: (items) => {
      queued = items;
      composer?.setQueue(items, spoken.graceEnds);
    },
  });
  const spoken: SpokenMessages = spokenMessages({
    queue,
    turn: () => 'idle',
    insert: (text) => composer.insertAtCursor(text),
    cancelDictation: () => talk.cancel(),
    graceMs: GRACE_MS,
    now: () => GLib.get_monotonic_time() / 1000,
  });
  // A conversation engine whose model loads when the probe says so.
  let loaded: (() => void) | null = null;
  const recognizer: StreamingRecognizer = {
    accept: () => ({ text: '', endpoint: false }),
    finish: () => ({ text: '' }),
    reset() {},
    close() {},
  };
  const engine: ConversationEngine = {
    sampleRate: 16000,
    engine: 'fake-stream',
    availability: async () => ({ kind: 'ready', local: true }),
    openSource() {
      let open = true;
      log.sourcesOpen++;
      return {
        start() {},
        read: () =>
          new Promise<Float32Array | null>((resolve) => {
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
              resolve(open ? new Float32Array(1600) : null);
              return GLib.SOURCE_REMOVE;
            });
          }),
        stop() {
          if (open) log.sourcesOpen--;
          open = false;
        },
      };
    },
    openRecognizer: () =>
      new Promise<StreamingRecognizer>((resolve) => {
        log.loads++;
        loaded = () => resolve(recognizer);
      }),
  };

  // What the person could see of a recording, sampled every frame or so.
  let looked = false;
  const config = new ConfigRow({ onSelect: () => {} });
  let since = 0;
  const render = () => {
    const recorded = since ? (GLib.get_monotonic_time() - since) / 1_000_000 : undefined;
    const dictation = dictationView(talk.state, talk.availability, recorded);
    const mic = micView({ dictation: talk.state });
    if (dictation.recording || mic.mode === 'hold') looked = true;
    composer.setMic(mic);
    composer.setDictation(dictation);
    composer.setHandsFree(handsFreeView(hands.state));
    composer.setConversation(conversationView(hands.state, false));
  };
  const talk = pushToTalk({
    recorder,
    transcriber,
    voice: null,
    onCapturing: () => void log.cues++,
    onState: (state) => {
      const held = state.kind === 'recording' && state.held;
      if (held !== (since !== 0)) since = held ? GLib.get_monotonic_time() : 0;
      spoken.state(state.kind);
      render();
    },
    onAvailability: () => render(),
    onText: (text) => {
      texts.push(text);
      spoken.text(text);
    },
  });
  const hands = handsFree({
    engine,
    voice: null,
    silenceSeconds: 600,
    onSend: () => {},
    onState: () => render(),
  });
  const composer: Composer = new Composer({
    onSend: () => {},
    onStop: () => {},
    onDictationPress: () => talk.press(),
    onDictationRelease: () => void talk.release(),
    onDictationCancel: () => talk.cancel(),
    onHandsFreeToggle: () => {
      talk.cancel();
      hands.toggle();
    },
    onConversationStop: () => hands.stop('tap'),
    onReadAloud: () => {},
    onQueueRemove: (id) => spoken.remove(id),
    onQueueEdit: (id) => spoken.edit(id),
    onQueueClear: () => spoken.clear(),
    input: input('idle'),
    config,
  });
  // The composer at the bottom of a phone-sized window, as in the app.
  const page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  page.append(new Gtk.Box({ vexpand: true }));
  page.append(composer.widget);
  const window = new Adw.Window({ content: page, defaultWidth: 360, defaultHeight: 640 });
  window.present();
  await talk.refresh();
  await hands.refresh();
  render();
  await sleep(600);
  if (!(await calibratePointer(window))) {
    fail('no injected click reached the window');
    window.close();
    return;
  }
  const sampler = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
    if (composer.action?.destructive === true && composer.action.hold === true) looked = true;
    return GLib.SOURCE_CONTINUE;
  });

  const press = pressOn(composer, native);
  if (!press) {
    fail('no bar with an action button to press');
    window.close();
    return;
  }
  const at = centreOf(press.button, window);
  const icon = () => composer.action?.iconName;
  shot(window, `${native ? 'priel' : 'fallback'}-1-idle`);

  // A quick tap, with a microphone that blocks while it opens: the conversation starts, and at no
  // point did anything look like a recording, tick, or load the dictation model.
  for (const blocks of [0, MIC_BLOCKS_MS]) {
    blockMs = blocks;
    looked = false;
    const before = { ...log };
    await pointerDo('click', ...at);
    const what = blocks ? `a tap (microphone blocks ${blocks} ms)` : 'a tap';
    if (log.starts !== before.starts + 1) fail(`${what} did not start capturing in the press`);
    if (log.drops <= before.drops || log.stops !== before.stops) fail(`${what} kept its recording`);
    if (looked) fail(`${what} looked like a recording`);
    if (log.cues !== before.cues) fail(`${what} gave the "speak now" cue`);
    if (log.prepares !== before.prepares) fail(`${what} loaded the dictation model`);
    if (hands.state.kind !== 'starting') fail(`${what} left hands-free ${hands.state.kind}, not starting`);
    if (composer.visiblePage !== 'conversation') fail(`${what} did not show the conversation view`);
    if (!shown(composer.widget, conversationView({ kind: 'starting' }, false)?.status ?? '?'))
      fail(`${what}: no calm "starting" line while the model loads`);
    const headset = composer.conversationButton;
    if (!headset?.get_mapped()) {
      fail(`${what}: no headset button`);
      break;
    }
    // Where the microphone was, so the second tap needs no aiming.
    const there = centreOf(headset, window);
    if (Math.abs(there[0] - at[0]) > 24 || Math.abs(there[1] - at[1]) > 24)
      fail(`the headset button is at ${there.join(',')}, the microphone was at ${at.join(',')}`);
    if (blocks === 0) {
      shot(window, `${native ? 'priel' : 'fallback'}-2-tap-starting`);
      // The model arrives: listening, the same button.
      (loaded as (() => void) | null)?.();
      await sleep(500);
      if (hands.state.kind !== 'listening') fail(`after the load: ${hands.state.kind}, not listening`);
      if (!hands.microphoneOpen) fail('the microphone is not open while listening');
      shot(window, `${native ? 'priel' : 'fallback'}-3-active`);
      // A hold on the headset is a tap: it ends the conversation on release.
      await pointerDo('hold', ...there, 900);
    } else {
      // A tap during the load cancels it cleanly: no second load, nothing left open.
      const loads = log.loads;
      await pointerDo('click', ...there);
      if (log.loads !== loads) fail('the second tap started a second load instead of cancelling');
      (loaded as (() => void) | null)?.();
      await sleep(300);
    }
    if (hands.active) fail(`${what}: the next tap did not end the conversation (${hands.state.kind})`);
    if (log.sourcesOpen !== 0 || hands.microphoneOpen) fail(`${what}: a microphone stayed open`);
    await sleep(300);
    if (composer.visiblePage !== 'entry' || icon() !== MIC) fail(`${what}: the microphone did not come back`);
    if (looked) fail(`${what}: ending the conversation looked like a recording`);
  }

  // A hold: nothing for a tap's length, then the recording look, the clock, the cue — and the text.
  blockMs = MIC_BLOCKS_MS;
  looked = false;
  const before = { ...log };
  let lookedEarly: boolean | null = null;
  // Not one pixel: a bar that grows while held slides the button out from under the finger.
  const boundsOf = (widget: Gtk.Widget) => {
    const [, b] = widget.compute_bounds(window);
    return `${b.origin.x},${b.origin.y} ${b.size.width}x${b.size.height}`;
  };
  const geometry = () => `button ${boundsOf(press.button)}, bar ${boundsOf(press.bar)}`;
  const atRest = geometry();
  const moved = new Set<string>();
  const watch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
    const now = geometry();
    if (now !== atRest) moved.add(`${talk.state.kind}: ${now}`);
    return GLib.SOURCE_CONTINUE;
  });
  const holding = pointerDo('hold', ...at, 2500);
  for (let i = 0; i < 400 && log.starts === before.starts; i++) await sleep(10);
  // Inside the tap window (the microphone has not even blocked yet): still at rest.
  await sleep(20);
  lookedEarly = looked;
  await sleep(TAP_MAX_MS + MIC_BLOCKS_MS + 400);
  if (lookedEarly) fail('the recording look came with the press, not after a tap’s length');
  if (talk.state.kind !== 'recording' || !talk.state.held)
    fail(`held: ${talk.state.kind}, not a held recording`);
  if (!looked || composer.action?.destructive !== true) fail('a hold does not look like a recording');
  if (log.cues !== before.cues + 1) fail(`a hold gave ${log.cues - before.cues} cues, not one`);
  if (log.prepares !== before.prepares + 1) fail('a hold did not load the dictation model');
  if (
    !shown(composer.widget, dictationView(talk.state, talk.availability, 1).status) &&
    !shown(composer.widget, dictationView(talk.state, talk.availability, 0).status)
  )
    fail('no recording line with its clock while held');
  shot(window, `${native ? 'priel' : 'fallback'}-4-hold-recording`);
  await holding;
  const name = native ? 'priel' : 'fallback';
  const row = (css: string) =>
    find(
      composer.widget,
      (w): w is Gtk.Button => w instanceof Gtk.Button && w.get_mapped() && w.has_css_class(css),
    );
  const removeButton = () =>
    find(
      composer.widget,
      (w): w is Gtk.Button =>
        w instanceof Gtk.Button && w.get_mapped() && w.iconName === 'window-close-symbolic',
    );
  const countdown = () =>
    find(
      composer.widget,
      (w): w is Gtk.Label => w instanceof Gtk.Label && w.get_mapped() && w.has_css_class('numeric'),
    );
  const until = async (done: () => boolean, ms: number) => {
    for (let i = 0; i < ms / 10 && !done(); i++) await sleep(10);
    return done();
  };

  // Released: the message is there at once, long before it has words — and nothing has moved.
  if (!(await until(() => queued[0]?.pending === true, 150)))
    fail(`no pending message within 150 ms of the release (${talk.state.kind})`);
  await sleep(60);
  if (!find(composer.widget, (w): w is Gtk.Spinner => w instanceof Gtk.Spinner && w.get_mapped()))
    fail('the pending message is not on screen');
  if (composer.text() !== '') fail('a pending dictation put something into the entry');
  if (countOf(composer.widget, 'Transcribing…') !== 1)
    fail(`"Transcribing…" is on screen ${countOf(composer.widget, 'Transcribing…')} times, not once`);
  shot(window, `${name}-5-pending`);
  // The words arrive: in the message, not in the entry; a countdown; not sent yet.
  if (!(await until(() => queued[0]?.held === true, DECODE_MS + 2000)))
    fail('the words never filled the message');
  await sleep(60);
  if (log.stops !== before.stops + 1 || texts.length !== 1) fail('the hold was not transcribed');
  if (hands.active) fail('a hold started a conversation');
  if (!shown(composer.widget, 'probe words')) fail('the words are not shown in the queued message');
  if (composer.text() !== '' || icon() !== MIC) fail('the dictated text went into the entry');
  if (!countdown()?.label.includes('3') && !countdown()?.label.includes('2'))
    fail(`no countdown on the held message (${countdown()?.label ?? 'none'})`);
  if (sent.length !== 0) fail('the dictation was sent before its grace period ended');
  shot(window, `${name}-6-grace`);
  // The grace period ends: sent as it is, and the line is empty again.
  if (!(await until(() => sent.length === 1, GRACE_MS + 1000)))
    fail('the dictation was not sent after the grace period');
  await sleep(60);
  if (sent[0] !== 'probe words' || queued.length !== 0)
    fail(`sent ${JSON.stringify(sent)}, ${queued.length} left`);
  GLib.source_remove(watch);
  if (moved.size > 0)
    fail(`the bar moved during a hold; at rest ${atRest}, then ${[...moved].slice(0, 3).join(' | ')}`);
  if (geometry() !== atRest) fail(`the bar did not come back to rest: ${geometry()}`);
  shot(window, `${name}-7-sent`);

  // A tap on the message during the grace period: into the entry, to be corrected; never sent.
  blockMs = 0;
  await pointerDo('hold', ...at, 900);
  if (!(await until(() => queued[0]?.held === true, DECODE_MS + 2000))) fail('edit: no held message');
  await sleep(60);
  const handle = row('lotsman-queued-message');
  if (!handle) fail('edit: the queued message is not a button');
  else {
    await pointerDo('click', ...centreOf(handle, window));
    await sleep(200);
    if (composer.text() !== 'probe words' || icon() !== SEND)
      fail(`edit: the entry holds "${composer.text()}"`);
    if (queued.length !== 0) fail('edit: the message stayed in the queue');
    shot(window, `${name}-8-editing`);
    await sleep(GRACE_MS + 300);
    if (sent.length !== 1) fail('edit: the message was sent although it was taken back');
  }
  composer.clearDraft();
  await sleep(200);

  // The remove button while it still decodes: the decode stops, nothing arrives anywhere.
  await pointerDo('hold', ...at, 900);
  if (!(await until(() => queued[0]?.pending === true, 300))) fail('discard: no pending message');
  await sleep(60);
  const discard = removeButton();
  if (!discard) fail('discard: no remove button on the pending message');
  else {
    await pointerDo('click', ...centreOf(discard, window));
    await sleep(DECODE_MS + GRACE_MS + 400);
    if (queued.length !== 0 || sent.length !== 1 || composer.text() !== '')
      fail(`discard: ${queued.length} queued, ${sent.length} sent, entry "${composer.text()}"`);
    if (talk.state.kind === 'transcribing') fail('discard: the decode went on');
  }

  GLib.source_remove(sampler);
  hands.stop();
  window.close();
  await sleep(200);
}

async function main(): Promise<void> {
  // The app's own stylesheet, so a picture shows what the app shows.
  installWidgetCss();
  usePriel(null);
  await check(false);
  if (pointerInput) await pointer(false);
  else console.log('skip: the real pointer (LOTSMAN_PROBE_INPUT is not set)');
  const loaded = await loadPriel();
  if (!loaded.namespace) console.log(`skip: Priel bar (${loaded.note})`);
  else if (!prielHolds(loaded.namespace))
    console.log('skip: Priel bar (this libpriel has no press-and-hold)');
  else {
    usePriel(loaded.namespace);
    try {
      await check(true);
      if (pointerInput) await pointer(true);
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
        : 'OK: one action button — voice, Send, Stop; a tap converses, a hold dictates; nothing under the bar',
    );
    loop.quit();
  });
loop.run();
imports.system.exit(failed ? 1 : 0);
