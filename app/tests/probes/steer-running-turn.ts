/**
 * "Send now" into the running turn (ADR 0037), through the real `LotsmanChat` and the stand-in agent.
 *
 * It proves: the turn is not cancelled; the message stands in the transcript under its caption; the line
 * over the composer names the running script and offers "Stop and send"; it goes when the script ends and
 * the agent reads the message in the same turn; and "Stop and send" ends the turn and sends the message
 * again, without a second bubble. A plain Stop right after a steered message works, and offers "Send again".
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/steer-running-turn.ts --app gjs --outfile /tmp/steer.gjs.mjs
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/steer <werkstatt>/scripts/headless-run --size 360x740 -- \
 *   ./node_modules/.bin/gjsify run /tmp/steer.gjs.mjs
 * ```
 *
 * `PROBE_PNG` is a path prefix: `<prefix>-<width>-{waiting,read,again,lost}.png`. Exits 1 on any failure.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand } from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';

const SCRIPT_MS = 4000;
const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const loop = new GLib.MainLoop(null, false);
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
async function soon(what: string, holds: () => boolean, withinMs: number): Promise<void> {
  for (let waited = 0; waited < withinMs; waited += 20) {
    if (holds()) return;
    await sleep(20);
  }
  fail(what);
}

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
  renderer.render_texture(node, bounds).save_to_png(`${prefix}-${width}-${name}.png`);
}

async function main(): Promise<void> {
  Adw.init();
  installWidgetCss();
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '60', true);
  GLib.setenv('LOTSMAN_STANDIN_STEER', '1', true);
  GLib.setenv('LOTSMAN_STANDIN_SCRIPT_MS', String(SCRIPT_MS), true);
  const stored: TranscriptEntry[] = [];
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd: mkdtempSync(join(tmpdir(), 'lotsman-steer-')), home: null },
    appendTurns: (_id, entries) => void stored.push(...entries),
  });
  const window = new Gtk.Window({ defaultWidth: width, defaultHeight: 740, child: chat });
  window.present();
  chat.newChat();
  await sleep(500);
  const notice = chat._steerNotice;
  const users = () => stored.filter((e) => e.kind === 'user').map((e) => e.text);
  const has = (kind: string, text: string) => stored.some((e) => e.kind === kind && e.text.includes(text));

  chat.send('Run all the tests, please');
  await soon('no script runs', () => has('tool', 'run-the-long-tests'), 5000);
  if (chat.send('Only the unit tests are enough') !== 'queued') fail('not queued behind the turn');
  if (chat.sendNow() !== 'steering') fail('"Send now" did not steer');
  await soon('the message was not taken', () => chat.queued === 0 && users().length === 2, 1000);
  await soon('no line about the waiting message', () => notice.visible && chat._steerStop.visible, 500);
  if (!chat._steerLabel.label.includes('run-the-long-tests')) fail('the line does not name the script');
  // The second tap of a double tap: the button is Stop by now.
  chat.pressAction();
  await sleep(300);
  if (!chat.turnRunning) fail('the second tap stopped the turn');
  shoot(window, 'waiting');
  await soon('the line stayed after the script', () => !notice.visible, SCRIPT_MS + 1000);
  await soon('not read in the same turn', () => has('agent', 'Read in this turn'), 1000);
  await soon('the turn did not end', () => !chat.turnRunning, 2000);
  if (users().length !== 2) fail(`the message was sent again: ${users().join(' | ')}`);
  await sleep(200);
  shoot(window, 'read');

  chat.send('And once more');
  await soon('no second script', () => stored.filter((e) => e.kind === 'tool').length > 4, 5000);
  await sleep(200);
  chat.send('No, stop that');
  chat.sendNow();
  await soon('no line the second time', () => notice.visible && chat._steerStop.visible, 1000);
  chat._steerStop.emit('clicked');
  await soon('the message did not go out again', () => has('system', 'sent again'), 1500);
  if (!chat.turnRunning) fail('no new turn runs for it');
  if (users().filter((text) => text === 'No, stop that').length !== 1) fail('it has two bubbles');
  if (notice.visible) fail('the line is still there');
  await sleep(300);
  shoot(window, 'again');

  // Right after a steered message only the button is guarded: Escape and a host really stop the turn.
  const repeated = stored.findIndex((e) => e.kind === 'system' && e.text.includes('sent again'));
  await soon('no third script', () => stored.slice(repeated).some((e) => e.kind === 'tool'), 5000);
  // Past the guard of the press before.
  await sleep(900);
  chat.send('One more thing');
  if (chat.sendNow() !== 'steering') fail('the third message did not steer');
  await soon('no line the third time', () => notice.visible && chat._steerStop.visible, 600);
  chat.stop();
  await soon('a stop right after a steered message did nothing', () => !chat.turnRunning, 1500);
  await soon('unread after a plain Stop, and no way to send it again', () => notice.visible, 500);
  await sleep(200);
  shoot(window, 'lost');
  chat._steerStop.emit('clicked');
  await soon('"Send again" started no turn', () => chat.turnRunning, 1000);
  if (users().filter((text) => text === 'One more thing').length !== 1) fail('sent again with two bubbles');
  if (notice.visible) fail('the line stayed after "Send again"');
  window.destroy();
}

main()
  .catch((error) => fail(`${error}\n${error?.stack ?? ''}`))
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: steered, waited, read, and stop-and-send (${width} px)`);
    loop.quit();
  });
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
