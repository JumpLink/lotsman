/**
 * "Send now" while Claude runs a script (ADR 0037, point 9), through the real `LotsmanChat` and the
 * stand-in agent: the script goes to the background, the transcript says so, the strip shows it, and the
 * message is read long before the script would have ended.
 *
 * Built and run like `steer-running-turn.ts`; pictures `<prefix>-<width>-{moving,moved}.png`.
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

const SCRIPT_MS = 20_000;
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
  GLib.setenv('LOTSMAN_STANDIN_STEER', 'background', true);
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
  await soon('no line about the move', () => notice.visible, 500);
  if (!chat._steerLabel.label.includes('background')) fail(`the line says "${chat._steerLabel.label}"`);
  if (chat._steerStop.visible) fail('"Stop and send" is offered while the script moves');
  shoot(window, 'moving');
  await soon('the transcript does not say it', () => stored.some((e) => e.task?.event === 'moved'), 1000);
  await soon('the message was not read at once', () => has('agent', 'Read in this turn'), 2000);
  if (notice.visible) fail('the line is still there');
  if (stored.some((e) => e.task?.event === 'ended')) fail('the script is not in the background, it ended');
  await sleep(300);
  shoot(window, 'moved');
  window.destroy();
}

main()
  .catch((error) => fail(`${error}\n${error?.stack ?? ''}`))
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: moved to the background, read at once (${width} px)`);
    loop.quit();
  });
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
