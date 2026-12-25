/**
 * The session host under the real `LotsmanChat` (plan session-host 3.6). The agent is the stand-in, slow
 * enough that a turn is still running when its chat goes away.
 *
 * It proves:
 * - a chat built on `SessionService.backend` runs its turn through the hosted session;
 * - the chat's `shutdown` (a window closing, a retire) only detaches: the turn goes on and is stored
 *   whole, and the service still holds the session;
 * - a second chat attached to the same hosted session gets its state and drives it (a second turn);
 * - `release` ends it.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/host-viewer.ts --app gjs --outfile /tmp/host-viewer.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/host-viewer.gjs.mjs
 * ```
 *
 * Exits 1 on any failure.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SessionService, standInCommand, type HostedSession } from '@lotsman/core';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { usePriel } from '../../../packages/widget/src/message-bar.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const DELAY_MS = 400;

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
async function soon(what: string, holds: () => boolean, withinMs: number): Promise<boolean> {
  for (let waited = 0; waited < withinMs; waited += 10) {
    if (holds()) return true;
    await sleep(10);
  }
  fail(what);
  return false;
}

async function main(): Promise<void> {
  installWidgetCss();
  usePriel(null);
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', String(DELAY_MS), true);
  const stored: string[] = [];
  const cwd = mkdtempSync(join(tmpdir(), 'lotsman-host-viewer-'));
  const service = new SessionService();
  const agent = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
  let hosted: HostedSession | null = null;
  const first = new LotsmanChat({
    agent,
    agentSource: 'host',
    newChat: { cwd, home: null },
    appendTurns: (_id, entries) => void stored.push(...entries.map((entry) => JSON.stringify(entry))),
    backend: (options) => {
      const made = service.host(options);
      hosted = made.hosted;
      return made.view;
    },
  });
  const window = new Gtk.Window({ defaultWidth: 360, defaultHeight: 740 });
  window.set_child(first);
  window.present();
  first.newChat();
  await sleep(400);

  if (first.send('eins') !== 'sent') fail('the first message was not sent');
  if (!(await soon('no turn started', () => first.turnRunning, 6000))) return;
  await soon('nothing streamed', () => first.streamed > 0, 6 * DELAY_MS);
  const id = first.openSessionId;
  const streamedAtClose = stored.length;
  await first.shutdown();
  window.set_child(null);
  const held = hosted as HostedSession | null;
  if (!held) return fail('the chat was not built on the service');
  if (held.viewers !== 0) fail(`a shut-down chat still watches (${held.viewers})`);
  if (!held.controller.turnRunning) fail('the turn ended with the chat');
  await soon('the turn did not finish without its chat', () => !held.controller.turnRunning, 20 * DELAY_MS);
  if (stored.length <= streamedAtClose) fail('nothing was stored after the chat went away');
  if (id === null || service.find(id) !== held) fail('the service lost the session');

  const second = new LotsmanChat({
    agent,
    agentSource: 'host',
    newChat: { cwd, home: null },
    backend: (options) => held.attach(options.events),
  });
  window.set_child(second);
  if (held.viewers !== 1) fail('the second chat did not attach');
  const before = stored.length;
  await held.controller.prompt('zwei');
  if (stored.length <= before) fail('a turn through the hosted session stored nothing');
  await service.release(held);
  if (id !== null && service.find(id)) fail('release kept the session');
  window.destroy();
}

main()
  .catch((error) => fail(error instanceof Error ? (error.stack ?? error.message) : String(error)))
  .finally(() => {
    console.log(failed ? 'host-viewer: FAILED' : 'host-viewer: ok');
    loop.quit();
  });
loop.run();
process.exit(failed ? 1 : 0);
