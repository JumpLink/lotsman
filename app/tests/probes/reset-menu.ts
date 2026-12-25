/**
 * "Reset to here" (ADR 0044), through the real `LotsmanChat`, a real store and the stand-in agent, with a
 * real pointer and a real menu key.
 *
 * It proves, on a wide window (popover) and on a phone's (bottom sheet):
 * - the menu opens from a click, from a press-and-hold and from the menu key on the focused text;
 * - a chat that was only opened says that the agent is started first, and starts it on the press;
 * - the first message starts the chat over with its text, through the host, without starting the agent;
 * - one from before a compaction is shown with the reason and does nothing;
 * - the question names the messages that go, and Cancel leaves everything as it was;
 * - a reset in the middle of a turn drops the rows and the stored lines, puts the message back into the
 *   entry, keeps the person's waiting message as "Not sent", and delivers a session's notice afterwards;
 * - the message held back goes out when, and only when, its Send is pressed;
 * - a row that was built later, above the first ones, has the menu too.
 *
 * Injected input has a left button and no finger, so the probe sets the menu's click to the primary button
 * and lets the long press take a mouse. Which button and which device is then the only thing not covered.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/reset-menu.ts --app gjs --outfile /tmp/reset-menu.gjs.mjs
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/reset LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/reset-menu.gjs.mjs
 * ```
 *
 * `PROBE_PNG` is a path prefix: `<prefix>-<width>-{menu,load,question,after,compacted}.png`. Run it from the
 * repository root. Exits 1 on any failure.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand, transcriptHistory } from '@lotsman/core';
import { createSessionStore, createTurnWriter, newSession, type TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { usePriel } from '../../../packages/widget/src/message-bar.ts';
import { calibratePointer, centreOf, paintWindow, pointerDo, pointerInput } from './lib/pointer.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const WIDTH = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const ID = 'ses_standin_reset';
const MENU_KEY = '0xff67';
const SHIFT_KEY = '0xffe1';

let failed = false;
const fail = (message: string): void => {
  console.log(`FAIL (${WIDTH}): ${message}`);
  failed = true;
};
const expect = (what: string, ok: boolean): void => {
  if (ok) console.log(`ok (${WIDTH}): ${what}`);
  else fail(what);
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });
async function soon(what: string, holds: () => boolean, withinMs = 4000): Promise<boolean> {
  for (let waited = 0; waited < withinMs; waited += 20) {
    if (holds()) {
      console.log(`ok (${WIDTH}): ${what}`);
      return true;
    }
    await sleep(20);
  }
  fail(what);
  return false;
}

/** Every mapped widget under `root` that `is` accepts, in tree order. */
function all<T extends Gtk.Widget>(root: Gtk.Widget, is: (widget: Gtk.Widget) => widget is T): T[] {
  const found: T[] = [];
  const walk = (widget: Gtk.Widget): void => {
    if (!widget.get_mapped()) return;
    if (is(widget)) found.push(widget);
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) walk(child);
  };
  walk(root);
  return found;
}
const isLabel = (widget: Gtk.Widget): widget is Gtk.Label => widget instanceof Gtk.Label;
const isRow = (widget: Gtk.Widget): widget is Adw.ActionRow => widget instanceof Adw.ActionRow;
const isButton = (widget: Gtk.Widget): widget is Gtk.Button => widget instanceof Gtk.Button;

async function main(): Promise<void> {
  if (!pointerInput) throw new Error('set LOTSMAN_PROBE_INPUT, see the header');
  installWidgetCss();
  usePriel(null);
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '100', true);
  // Long enough for the keys and presses of step 4 to land inside one turn.
  GLib.setenv('LOTSMAN_STANDIN_SCRIPT_MS', '7000', true);
  GLib.setenv('LOTSMAN_STANDIN_REWIND', JSON.stringify(['one', 'two', 'three']), true);
  GLib.setenv('LOTSMAN_STANDIN_REWIND_FROM', '2', true);

  const dir = mkdtempSync(join(tmpdir(), 'lotsman-reset-menu-'));
  const store = createSessionStore(join(dir, 'sessions.json'));
  const writer = createTurnWriter(store);
  const at = (second: number): string => new Date(Date.UTC(2026, 11, 1, 10, 0, second)).toISOString();
  store.create(newSession({ id: ID, agent: 'stand-in', cwd: dir, at: at(0) }));
  const turns: TranscriptEntry[] = ['one', 'two', 'three'].flatMap((text, index) => [
    { kind: 'user', text, at: at(index * 2 + 1), prompt: true },
    { kind: 'agent', text: `An answer to ${text}.`, at: at(index * 2 + 2) },
  ]);
  store.append(ID, turns);
  const stored = (): string[] => {
    writer.flush();
    return (store.get(ID)?.turns ?? []).filter((turn) => turn.kind === 'user').map((turn) => turn.text);
  };

  const startedOver: string[] = [];
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd: dir, home: null },
    appendTurns: (id, entries) => writer.append(id, entries),
    history: transcriptHistory(store, writer),
    runningChildren: () => ['Count the files'],
    startOverWith: (id, text) => void startedOver.push(`${id}: ${text}`),
  });
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 740, content: chat });
  window.present();
  chat.open(store.get(ID)!);
  await sleep(600);
  if (!(await calibratePointer(window))) throw new Error('no injected click arrives');

  const shoot = async (name: string): Promise<void> => {
    await sleep(350);
    const prefix = GLib.getenv('PROBE_PNG');
    if (prefix) paintWindow(window, `${prefix}-${WIDTH}-${name}.png`);
  };
  const label = (text: string): Gtk.Label | undefined =>
    all(window, isLabel).find((widget) => widget.get_text().trim() === text && !inMenu(widget));
  const inMenu = (widget: Gtk.Widget): boolean => widget.get_ancestor(Adw.ActionRow.$gtype) !== null;
  const row = (title: string): Adw.ActionRow | undefined =>
    all(window, isRow).find((widget) => widget.title === title);
  const subtitle = (): string => row('Reset to here')?.subtitle ?? '';
  const button = (text: string): Gtk.Button | undefined =>
    all(window, isButton).find((widget) => widget.label === text);
  const press = async (widget: Gtk.Widget | undefined, what: string): Promise<void> => {
    if (!widget) return fail(`nothing to press: ${what}`);
    await pointerDo('click', ...centreOf(widget, window));
  };
  // Each run of the input helper is a keyboard of its own, and the window misses its first key.
  const key = (keysym: string): Promise<boolean> => pointerDo('key', SHIFT_KEY, 'key', keysym);
  const closeMenu = async (): Promise<void> => {
    await key('0xff1b');
    await soon('the menu closes', () => row('Copy') === undefined);
  };

  // The injected button is the left one, and there is no finger.
  const column = label('one')?.get_ancestor(Adw.Clamp.$gtype)?.get_first_child();
  if (!column) throw new Error('no transcript column');
  const controllers = column.observe_controllers();
  const gestures = Array.from({ length: controllers.get_n_items() }, (_, i) => controllers.get_item(i));
  const click = gestures.find(
    (one): one is Gtk.GestureClick =>
      one instanceof Gtk.GestureClick && one.get_button() === Gdk.BUTTON_SECONDARY,
  );
  const hold = gestures.find((one): one is Gtk.GestureLongPress => one instanceof Gtk.GestureLongPress);
  if (!click || !hold) throw new Error('the column has no menu gestures');
  hold.touchOnly = false;

  // 1. Press and hold, on the head of the first answer: a mouse held on selectable text selects, as only a
  // finger does not.
  const head = all(window, isLabel).find((widget) => widget.get_text().startsWith('stand-in'))!;
  await pointerDo('hold', ...centreOf(head, window), 900);
  if (await soon('press and hold opens the menu', () => row('Reset to here') !== undefined)) {
    await soon('the first message starts the chat over', () => subtitle().includes('Starts the chat over'));
    expect('the head is no text to select', row('Select text') === undefined);
    await shoot('menu');
    await press(row('Reset to here'), 'Reset to here');
    await soon('the host is asked, with the message', () => startedOver.join() === `${ID}: one`);
    expect('no agent was started for it', !chat.agentRunning);
  }

  // 2. A click, before the agent runs.
  click.button = Gdk.BUTTON_PRIMARY;
  await press(label('An answer to three.'), 'the last answer');
  if (await soon('a click opens the menu', () => row('Reset to here')?.activatable === true)) {
    expect('it says the agent is started', subtitle().includes('Starts the agent'));
    expect('nothing was started by looking', !chat.agentRunning);
    await shoot('load');
    click.button = Gdk.BUTTON_SECONDARY;
    await press(row('Reset to here'), 'Reset to here');
    if (await soon('the question comes', () => button('Reset') !== undefined)) {
      expect('Cancel is there', button('Cancel') !== undefined);
      await press(button('Cancel'), 'Cancel');
      await soon('it closes', () => button('Reset') === undefined);
      expect('Cancel left the record alone', stored().join() === 'one,two,three');
    }
  }

  // 3. The menu key, on a message the agent summarised away.
  label('two')?.grab_focus();
  await key(MENU_KEY);
  if (await soon('the menu key opens the menu', () => row('Reset to here') !== undefined)) {
    await soon('before a compaction: the reason', () => subtitle().includes('no longer'));
    await shoot('compacted');
    await closeMenu();
  }

  // 4. In the middle of a turn, with a message of the person's and a session's notice waiting.
  chat.prompt('four');
  await soon('a turn runs', () => chat.streamed > 0);
  chat.restoreDraft('and also this');
  // As the person sends it: `chat.send` is a session's.
  all(window, (widget): widget is Gtk.TextView => widget instanceof Gtk.TextView)[0]?.grab_focus();
  await key('0xff0d');
  await soon('the person’s message waits', () => chat.queued === 1);
  chat.send('A session you started is done.');
  label('three')?.grab_focus();
  await key(MENU_KEY);
  await soon('the message can be reset to', () => row('Reset to here')?.activatable === true);
  await press(row('Reset to here'), 'Reset to here');
  if (await soon('the question comes again', () => button('Reset') !== undefined)) {
    const body = all(window, isLabel)
      .map((widget) => widget.get_text())
      .join('\n');
    for (const word of ['“three”', 'stay as they are', 'is stopped', 'Count the files', 'are not sent'])
      expect(`the question says ${word}`, body.includes(word));
    await shoot('question');
    await press(button('Reset'), 'Reset');
  }
  await soon('the rows go', () => label('three') === undefined && label('four') === undefined);
  await soon('the message is back in the entry', () => chat.unsent.includes('three'));
  await soon(
    'the notice of the session goes out',
    () => stored().join() === 'one,two,A session you started is done.',
  );
  expect('the waiting message stays', chat.queued === 1 && label('Not sent') !== undefined);
  await soon('that turn ends', () => !chat.turnRunning, 12000);
  await sleep(300);
  expect('and it is still not sent', stored().length === 3 && chat.queued === 1);
  await shoot('after');
  await press(button('Send'), 'Send');
  await soon('Send sends it', () => stored().at(-1) === 'and also this' && chat.queued === 0);

  // 5. A row built later, above the first ones: it is in a box of its own (`OlderRows`).
  const long = 'ses_standin_long';
  store.create(newSession({ id: long, agent: 'stand-in', cwd: dir, at: at(0) }));
  store.append(
    long,
    Array.from({ length: 40 }, (_, index): TranscriptEntry => {
      const kind = index % 2 === 0 ? 'user' : 'agent';
      return { kind, text: `line ${index}`, at: at(index), ...(kind === 'user' ? { prompt: true } : {}) };
    }),
  );
  chat.open(store.get(long)!);
  await soon('the older rows are built', () => label('line 2') !== undefined);
  label('line 2')?.grab_focus();
  await key(MENU_KEY);
  await soon('an older row has the menu', () => subtitle().includes('Starts the agent'));
  await closeMenu();

  await chat.shutdown();
  window.destroy();
  writer.flush();
  rmSync(dir, { recursive: true, force: true });
}

/** Says where it hung: a run that is killed from outside loses what it printed. */
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 55, () => {
  console.log(`FAILED (${WIDTH}): not finished after 55 s`);
  imports.system.exit(1);
  return GLib.SOURCE_REMOVE;
});

main()
  .catch((error) => fail(error instanceof Error ? (error.stack ?? error.message) : String(error)))
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK (${WIDTH}): the reset menu, in the real chat`);
    loop.quit();
  });
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
