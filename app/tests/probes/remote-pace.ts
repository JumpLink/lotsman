/**
 * How often the real window asks paired devices for their sessions, per state: the list on screen, a
 * conversation instead of it on a narrow window, the window out of sight, and back. One device is connected,
 * one is not; the host answers from memory. Synthetic throughout, no node, no agent. About 35 s.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/remote-pace.ts --app gjs --outfile app/dist/remote-pace.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run app/dist/remote-pace.gjs.mjs
 * ```
 *
 * Exits 1 when a state asks more or less often than `core/remote-pace.ts` says.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { standInCommand, type WireSession } from '@lotsman/core';
import { newSession } from '@lotsman/session';

import { readHooks } from '../../src/frontends/gui/hooks.ts';
import { MainWindow } from '../../src/frontends/gui/window.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { sourceOf } from '../support/session-source.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, got: number, least: number, most: number): void {
  const ok = got >= least && got <= most;
  if (!ok) failed = true;
  print(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${got} (${least} to ${most})`);
}

initI18n();
const cwd = GLib.get_current_dir();
const at = new Date().toISOString();
const record = newSession({ id: 'ses_here', agent: 'stand-in', cwd, title: 'Synthetic here', at });
const there: WireSession = {
  id: 'ses_there',
  agent: 'stand-in',
  folder: 'synthetic',
  label: 'Synthetic there',
  updatedAt: at,
};
const asked = { on: 0, off: 0 };

const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.Probe' });
const loop = new GLib.MainLoop(null, false);

/** How many lists the connected device was asked for within `ms`. */
async function listsIn(ms: number): Promise<number> {
  const before = asked.on;
  await pause(ms);
  return asked.on - before;
}

async function probe(window: MainWindow): Promise<void> {
  await pause(2500);
  check('the list on screen, 8 s', await listsIn(8000), 3, 5);
  window.lookup_action('new-chat')?.activate(null);
  await pause(500);
  check('a conversation on a narrow window, 11 s', await listsIn(11_000), 1, 2);
  window.set_visible(false);
  await pause(200);
  check('out of sight, 10 s', await listsIn(10_000), 0, 1);
  const back = listsIn(400);
  window.present();
  // The conversation is on screen again: asked once, as it is due after 10 s.
  check('back in sight, 0.4 s', await back, 1, 1);
  check('the device that is not connected', asked.off, 0, 0);
}

app.connect('activate', () => {
  const window = new MainWindow(app, {
    hooks: readHooks({}),
    loadSessions: () => [record],
    listed: sourceOf(() => [record]),
    loadSession: (id) => (id === record.id ? record : undefined),
    agent: standInCommand(join(cwd, 'scripts', 'stand-in-agent.mjs')),
    newChat: { cwd: () => cwd, home: homedir() },
    history: { read: () => [], cut: () => {} },
    appendTurns: () => {},
    remoteSessions: {
      peers: () => [
        { id: 'dev_on', name: 'Synthetic on', online: true },
        { id: 'dev_off', name: 'Synthetic off', online: false },
      ],
      questions: () => [],
      answer: () => {},
      fetcher: {
        listSessions: (device) => {
          asked[device === 'dev_on' ? 'on' : 'off'] += 1;
          return Promise.resolve([there]);
        },
        readSession: () => Promise.reject(new Error('nothing is open')),
      },
    },
  });
  window.set_default_size(360, 700);
  window.present();
  void probe(window)
    .catch((error: unknown) => {
      failed = true;
      print(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    })
    .finally(() => loop.quit());
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 55, () => {
  failed = true;
  print('FAIL it took more than 55 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
app.register(null);
app.activate();
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
