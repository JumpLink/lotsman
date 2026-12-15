/**
 * "Send now" on the composer's one button, through the real `LotsmanChat` and on **both** bars — Priel's native
 * one and the gjsify fallback (ADR 0010, point 12). The agent is the stand-in, a real ACP peer, made
 * slow enough that a turn is still running when the button is pressed.
 *
 * It proves, per bar:
 * - the one button's three faces: Send while idle, Stop while a turn runs with nothing queued, Send
 *   now with a message queued — and no line under the entry while the turn runs, the turn's
 *   sentence sits under the newest bubble instead;
 * - a press interrupts the turn: the first queued message is out long before the turn would have
 *   ended by itself, and the interrupted answer is shorter than a whole one;
 * - the order is kept, one turn each: the second message follows the turn of the first;
 * - a second press while the first is on its way is not a second cancel (the next turn is whole).
 *
 * The key (Ctrl+Shift+Enter) is not pressed here: GTK 4 has no synthetic key events. It calls the
 * same `sendNow()` the button does. The button is pressed through `chat.stop()`, the composer's own
 * activation, which is what the `LOTSMAN_APP_STOP` hook uses.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/queue-send-now.ts --app gjs --outfile /tmp/queue-send-now.gjs.mjs
 * PROBE_PNG=/tmp/queue-send-now <werkstatt>/scripts/headless-run --size 360x740 -- \
 *   ./node_modules/.bin/gjsify run /tmp/queue-send-now.gjs.mjs
 * ```
 *
 * `PROBE_PNG` is a path prefix: `<prefix>-<bar>-{idle,stop,queued,sent}.png` at the window size
 * (`PROBE_WIDTH`, default 360). Exits 1 on any failure; without libpriel the Priel half is skipped with a line.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand } from '@lotsman/core';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { loadPriel, usePriel } from '../../../packages/widget/src/message-bar.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

/** Between the stand-in's notifications: a whole turn is well over four of these. */
const DELAY_MS = 900;
/** The stand-in's whole answer. */
const SENTENCES = 4;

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

async function soon(what: string, holds: () => boolean, withinMs: number): Promise<boolean> {
  for (let waited = 0; waited < withinMs; waited += 10) {
    if (holds()) return true;
    await sleep(10);
  }
  fail(what);
  return false;
}

function find<T extends Gtk.Widget>(root: Gtk.Widget, match: (widget: Gtk.Widget) => widget is T): T | null {
  if (match(root)) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
}

const STOP_ICON = 'process-stop-symbolic';
const SEND_NOW_ICON = 'media-skip-forward-symbolic';
const face = (chat: LotsmanChat) => chat.composerAction?.iconName ?? '';
const showsSendNow = (chat: LotsmanChat) => face(chat) === SEND_NOW_ICON && chat.composerAction?.sensitive;

function shoot(window: Gtk.Window, name: string): void {
  const prefix = GLib.getenv('PROBE_PNG');
  if (!prefix) return;
  const paintable = new Gtk.WidgetPaintable({ widget: window });
  const snapshot = new Gtk.Snapshot();
  paintable.snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (!node || !renderer) return;
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  renderer.render_texture(node, bounds).save_to_png(`${prefix}-${name}.png`);
}

async function check(native: boolean): Promise<void> {
  where = native ? 'priel' : 'fallback';
  /** What was stored, in order: the person's messages by their text, the agent's answers by length. */
  const stored: string[] = [];
  const cwd = mkdtempSync(join(tmpdir(), 'lotsman-queue-send-now-'));
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd, home: null },
    appendTurns: (_id, entries) => void stored.push(...entries.map((entry) => JSON.stringify(entry))),
  });
  const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
  const window = new Gtk.Window({ defaultWidth: width, defaultHeight: width > 360 ? 800 : 740 });
  window.set_child(chat);
  window.present();
  chat.newChat();
  await sleep(600);

  const order = () => ['eins', 'zwei', 'drei'].filter((text) => stored.some((entry) => entry.includes(text)));
  const position = (text: string) => stored.findIndex((entry) => entry.includes(text));

  if (face(chat) === STOP_ICON || face(chat) === SEND_NOW_ICON) fail(`idle shows ${face(chat)}, not Send`);
  shoot(window, `${where}-idle`);
  if (chat.send('eins') !== 'sent') fail('the first message was not sent');
  if (!(await soon('no turn started', () => chat.turnRunning, 4000))) return void window.destroy();
  // One sentence in: the turn is in the middle of its answer, with three more to come.
  await soon('nothing streamed', () => chat.streamed > 0, 4 * DELAY_MS);
  await soon('a running turn with nothing queued is not Stop', () => face(chat) === STOP_ICON, 1000);
  await soon('no turn note under the newest bubble', () => chat.turnNote !== '', 1000);
  shoot(window, `${where}-stop`);
  if (chat.send('zwei') !== 'queued') fail('"zwei" was not queued behind the running turn');
  if (chat.send('drei') !== 'queued') fail('"drei" was not queued behind the running turn');
  if (!(await soon('the button is not Send now with two messages queued', () => !!showsSendNow(chat), 1000)))
    return void window.destroy();
  await sleep(250);
  shoot(window, `${where}-queued`);

  const streamedAtPress = chat.streamed;
  const pressed = GLib.get_monotonic_time();
  chat.stop();
  // The same press again, at once: the first one is on its way and this one must change nothing.
  if (chat.sendNow() !== 'interrupting') fail('a second press was not answered with "interrupting"');
  if (
    !(await soon(
      '"zwei" did not go out after the press',
      () => chat.queued === 1 && order().join() === 'eins,zwei',
      2 * DELAY_MS,
    ))
  )
    return void window.destroy();
  const took = (GLib.get_monotonic_time() - pressed) / 1000;
  console.log(`${where}: "zwei" out ${Math.round(took)} ms after the press`);
  // A turn left alone still had (SENTENCES - 1) sentences to go; the press must beat that by far.
  if (took >= 2 * DELAY_MS) fail(`"zwei" took ${Math.round(took)} ms: the turn was not interrupted`);
  if (chat.streamed - streamedAtPress >= SENTENCES - 1)
    fail('the interrupted turn streamed its whole answer after the press');
  if (!chat.turnRunning) fail('no turn is running for "zwei"');
  if (face(chat) !== SEND_NOW_ICON) fail('"Send now" is gone while "drei" still waits');
  await sleep(200);
  shoot(window, `${where}-sent`);

  // "drei" is not sent with it: it follows the turn of "zwei", which is whole (no second cancel).
  const streamedBeforeZwei = chat.streamed;
  await sleep(DELAY_MS);
  if (order().includes('drei')) fail('"drei" went out together with "zwei"');
  await soon(
    '"drei" did not follow the turn of "zwei"',
    () => order().join() === 'eins,zwei,drei',
    12 * DELAY_MS,
  );
  if (chat.queued !== 0) fail(`the queue still holds ${chat.queued}`);
  if (face(chat) === SEND_NOW_ICON) fail('"Send now" is still there over an empty queue');
  await soon('the last turn did not end', () => !chat.turnRunning, 12 * DELAY_MS);
  await soon('the turn note outlived the turn', () => chat.turnNote === '', 1000);
  if (chat.streamed - streamedBeforeZwei < 2 * SENTENCES - 1)
    fail(`the two turns after the press streamed ${chat.streamed - streamedBeforeZwei} lines: one was cut`);
  if (!(position('eins') < position('zwei') && position('zwei') < position('drei')))
    fail(`stored out of order: ${order().join()}`);
  window.destroy();
  await sleep(300);
}

async function main(): Promise<void> {
  installWidgetCss();
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', String(DELAY_MS), true);
  usePriel(null);
  await check(false);
  const loaded = await loadPriel();
  if (!loaded.namespace) console.log(`skip: Priel bar (${loaded.note})`);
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
    console.log(failed ? 'FAILED' : 'OK: queued, send now, interrupted, one turn each — in the real chat');
    loop.quit();
  });
loop.run();
imports.system.exit(failed ? 1 : 0);
