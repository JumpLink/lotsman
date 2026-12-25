/**
 * A push-to-talk dictation through the real `LotsmanChat`, on **both** bars, and the question a
 * person asks afterwards: **is my message on the screen?** The agent is the stand-in; the recorder
 * and the transcriber are fakes, so nothing is recorded.
 *
 * Each case holds the action button, releases, and then asserts that the sent message's bubble is
 * mapped and lies inside the transcript's viewport:
 *
 * - in a fresh chat and at the end of a long one, with a transcriber that answers at once and one
 *   that takes a while (the "Transcribing…" row stands above the entry meanwhile);
 * - while a turn runs, where the bar still offers the voice button then: the dictation waits in the
 *   queue and goes out when the turn ends;
 * - after the reader scrolled up: a message of their own brings the view back to the end.
 *
 * Run under a private compositor, never the real desktop, from the repository root:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/dictation-chat.ts --app gjs --outfile /tmp/dictation-chat.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/dictation-chat.gjs.mjs
 * ```
 *
 * Exits 1 on any failure. Without libpriel the Priel half is skipped and says so.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand, type Transcriber } from '@lotsman/core';

import { FakeRecorder } from '../../src/frontends/gui/dictation-hook.ts';
import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { loadPriel, prielHolds, usePriel } from '../../../packages/widget/src/message-bar.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

/** Longer than any tap: the press is a hold, so it dictates. */
const HOLD_MS = 700;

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

/** Every text on screen, for the line a failure prints: what stood there instead. */
function texts(root: Gtk.Widget, into: string[] = []): string[] {
  if (root.get_mapped()) {
    if (root instanceof Gtk.Label && root.label !== '') into.push(root.label);
    else if (root instanceof Gtk.Text && root.placeholderText) into.push(root.placeholderText);
  }
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) texts(child, into);
  return into;
}

let stageNow: Gtk.Widget | null = null;

async function soon(what: string, holds: () => boolean, withinMs = 4000): Promise<boolean> {
  for (let waited = 0; waited < withinMs; waited += 10) {
    if (holds()) return true;
    await sleep(10);
  }
  fail(
    `${what} — on screen: ${
      stageNow
        ? JSON.stringify(
            texts(stageNow)
              .slice(-4)
              .map((text) => text.slice(0, 60)),
          )
        : 'nothing'
    }`,
  );
  return false;
}

interface Emitter {
  emit(signal: string, ...args: unknown[]): void;
}

/** Hold the action button for `HOLD_MS` and let go: Priel's signals, or the fallback's own gesture. */
function holdOn(root: Gtk.Widget, native: boolean): (() => Promise<boolean>) | null {
  if (native) {
    const bar = find(root, (widget): widget is Gtk.Widget => widget.get_css_name() === 'composer-bar');
    if (!bar) return null;
    return async () => {
      // Send and Stop are plain actions: no hold is reported for them.
      if ((bar as unknown as { action_hold: boolean }).action_hold !== true) return false;
      (bar as unknown as Emitter).emit('action-pressed');
      await sleep(HOLD_MS);
      (bar as unknown as Emitter).emit('action-released', HOLD_MS);
      return true;
    };
  }
  let gesture: Gtk.GestureClick | null = null;
  let own: Gtk.GestureClick | null = null;
  find(root, (widget): widget is Gtk.Button => {
    if (!(widget instanceof Gtk.Button)) return false;
    const clicks: Gtk.GestureClick[] = [];
    const controllers = widget.observe_controllers();
    for (let i = 0; i < controllers.get_n_items(); i++) {
      const item = controllers.get_item(i);
      if (item instanceof Gtk.GestureClick) clicks.push(item);
    }
    // The one button with two click gestures; GTK lists the controller added last first.
    if (clicks.length < 2) return false;
    gesture = clicks[0] ?? null;
    own = clicks[1] ?? null;
    return true;
  });
  const hold = gesture as Gtk.GestureClick | null;
  const click = own as Gtk.GestureClick | null;
  if (!hold) return null;
  return async () => {
    // The button's own click gesture is switched off exactly while the action is a hold.
    if (click && click.get_propagation_phase() !== Gtk.PropagationPhase.NONE) return false;
    hold.emit('pressed', 1, 0, 0);
    await sleep(HOLD_MS);
    hold.emit('released', 1, 0, 0);
    return true;
  };
}

/** A transcriber that numbers what it "heard", after `delayMs`: each dictation is its own text. */
function numberedTranscriber(): { transcriber: Transcriber; script: { delayMs: number; count: number } } {
  const script = { delayMs: 0, count: 0 };
  const transcriber: Transcriber = {
    availability: async () => ({ kind: 'ready', local: true }) as const,
    async transcribe(_input, options) {
      if (script.delayMs > 0) await sleep(script.delayMs);
      script.count++;
      return { text: `Diktat Nummer ${script.count}.`, language: options?.lang ?? 'de-DE', engine: 'fake' };
    },
  };
  return { transcriber, script };
}

/** The transcript's scrolled window; the probe has nothing to measure without it. */
function scrollerOf(chat: LotsmanChat): Gtk.ScrolledWindow {
  const scroller = chat.keyboardTargets.scroller;
  if (!(scroller instanceof Gtk.ScrolledWindow)) throw new Error('the chat has no transcript scroller');
  return scroller;
}

/** The mapped label in the transcript that carries `text`: the bubble, not the row that waits to be sent. */
function bubbleWith(chat: LotsmanChat, text: string): Gtk.Label | null {
  return find(
    scrollerOf(chat),
    (widget): widget is Gtk.Label =>
      widget instanceof Gtk.Label && widget.get_mapped() && widget.label.includes(text),
  );
}

/** Where `text` stands against the transcript's viewport: inside, or how far outside. */
function placeOf(chat: LotsmanChat, text: string): string {
  const label = bubbleWith(chat, text);
  if (!label) return 'no bubble';
  const scroller = scrollerOf(chat);
  const [ok, bounds] = label.compute_bounds(scroller);
  if (!ok) return 'no bounds';
  const top = bounds.get_y();
  const bottom = top + bounds.get_height();
  const height = scroller.get_height();
  if (top >= -1 && bottom <= height + 1) return 'inside';
  return `outside: ${Math.round(top)}..${Math.round(bottom)} of 0..${height}`;
}

interface Stage {
  readonly chat: LotsmanChat;
  readonly window: Gtk.Window;
  readonly script: { delayMs: number; count: number };
  readonly hold: () => Promise<boolean>;
}

async function stage(native: boolean): Promise<Stage | null> {
  const { transcriber, script } = numberedTranscriber();
  const cwd = mkdtempSync(join(tmpdir(), 'lotsman-dictation-chat-'));
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd, home: null },
    appendTurns: () => {},
    dictation: { transcriber, recorder: new FakeRecorder() },
    dictationAutoSend: true,
  });
  const window = new Gtk.Window({ defaultWidth: 360, defaultHeight: 740 });
  window.set_child(chat);
  window.present();
  stageNow = chat;
  chat.newChat();
  await sleep(400);
  const hold = holdOn(chat, native);
  if (!hold) {
    fail('no action button to hold');
    window.destroy();
    return null;
  }
  return { chat, window, script, hold };
}

/** Dictations that ran to their assertion; a probe that skipped them all has proved nothing. */
let dictated = 0;

/**
 * Hold, release, and the dictated message is a bubble inside the viewport, at once and after the
 * answer. `optional`: the case only exists where the bar offers the voice button at that moment.
 */
async function dictate({ chat, script, hold }: Stage, what: string, optional = false): Promise<void> {
  const text = `Diktat Nummer ${script.count + 1}.`;
  if (!(await hold())) {
    if (optional) console.log(`skip (${where}): ${what} — the action button is not the voice button now`);
    else fail(`${what}: the action button is not the voice button`);
    return;
  }
  if (
    !(await soon(`${what}: "${text}" never became a bubble`, () => bubbleWith(chat, text) !== null, 12_000))
  )
    return;
  // Layout and the follow scroll settle over a few frames.
  let place = '';
  for (let waited = 0; waited < 1500 && place !== 'inside'; waited += 50) {
    place = placeOf(chat, text);
    if (place !== 'inside') await sleep(50);
  }
  if (place !== 'inside') fail(`${what}: the bubble "${text}" is ${place}`);
  await soon(`${what}: the turn did not end`, () => !chat.turnRunning, 20_000);
  await sleep(300);
  // The answer under it is short: a view that still follows keeps the message on screen.
  place = placeOf(chat, text);
  if (place !== 'inside') fail(`${what}: after the answer the bubble "${text}" is ${place}`);
  dictated++;
}

async function check(native: boolean): Promise<void> {
  const bar = native ? 'priel' : 'fallback';
  where = bar;
  const first = await stage(native);
  if (!first) return;
  const { chat, script } = first;

  await dictate(first, 'a fresh chat');
  script.delayMs = 600;
  await dictate(first, 'a slow transcriber');

  // A long transcript: the end is far below the first screen.
  for (let turn = 0; turn < 3; turn++) {
    chat.send(`getippt ${turn}`);
    await soon(
      'a typed turn did not end',
      () => !chat.turnRunning && bubbleWith(chat, `getippt ${turn}`) !== null,
      20_000,
    );
  }
  for (const delayMs of [0, 30, 120, 600]) {
    script.delayMs = delayMs;
    await dictate(first, `a long chat, transcribed in ${delayMs} ms`);
  }

  where = `${bar}, while a turn runs`;
  script.delayMs = 0;
  chat.send('eine laufende runde');
  await soon('the turn did not start', () => chat.turnRunning);
  await dictate(first, 'queued behind the turn', true);
  await soon('the running turn did not end', () => !chat.turnRunning, 20_000);
  await sleep(300);

  where = `${bar}, scrolled up`;
  const adjustment = scrollerOf(chat).get_vadjustment();
  if (!adjustment) fail('no transcript to scroll');
  else {
    // A message a host sends is not the person's act: a reader who scrolled up stays there.
    adjustment.set_value(Math.max(0, adjustment.get_value() - 600));
    await sleep(300);
    const reading = adjustment.get_value();
    chat.send('eine nachricht des hosts');
    await soon('the host turn did not start', () => chat.turnRunning);
    await soon('the host turn did not end', () => !chat.turnRunning, 20_000);
    await sleep(300);
    if (Math.abs(adjustment.get_value() - reading) > 1)
      fail(`a host message moved the reader: ${reading} → ${adjustment.get_value()}`);
    // Their own dictation is: it brings the view to the end.
    await dictate(first, 'after scrolling up');
  }
  first.window.destroy();
}

async function main(): Promise<void> {
  installWidgetCss();
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '40', true);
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
    if (dictated === 0) fail('no dictation ran');
    console.log(failed ? 'FAILED' : `OK: ${dictated} dictated messages, each a bubble inside the transcript`);
    loop.quit();
  });
// Not `run()`: the bundle’s top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
