/**
 * The pages of the app's window with a real viewer (ADR 0066): low memory closes one and says why, and a missing part is
 * named before anything is pressed.
 *
 *   gjsify run build:page-viewer
 *   gjsify build tests/probes/window-pages.ts --app gjs --outfile dist/window-pages.gjs.mjs
 *   <werkstatt>/scripts/headless-run gjsify run dist/window-pages.gjs.mjs
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';

import { PAGES_LOOK_MS, type CardPage, type MemoryReading } from '@lotsman/core';

import { windowPages } from '../../src/frontends/gui/pages.ts';

const GIB = 1024 ** 3;
const PLENTY: MemoryReading = { total: 16 * GIB, available: 12 * GIB, some: 0, full: 0 };
const TIGHT: MemoryReading = { ...PLENTY, available: 0.05 * GIB };
const card: CardPage = {
  session: 'ses_fixture_a',
  fragment: 'f1',
  name: 'a'.repeat(32),
  title: 'Two plans',
  agent: 'opencode',
};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (isRight: boolean, text: string): void => {
  console.log(`${isRight ? 'ok  ' : 'FAIL'} ${text}`);
  if (!isRight) failed += 1;
};

async function run(): Promise<void> {
  Adw.init();
  const window = new Adw.Window({ title: 'A window', defaultWidth: 360, defaultHeight: 400 });
  window.present();
  await sleep(300);
  let reading = PLENTY;
  let looks = 0;
  const desk = windowPages({
    window,
    store: { page: () => '<p>Hello' },
    appId: 'eu.jumplink.Lotsman.Devel',
    reading: () => {
      looks += 1;
      return reading;
    },
  });
  check(JSON.stringify(desk.state(card)) === '{"kind":"closed","note":null}', 'a page can be opened here');
  await sleep(PAGES_LOOK_MS + 300);
  check(looks === 0, 'nobody looks at the memory while no page is open');

  desk.open(card, 'gone');
  await sleep(PAGES_LOOK_MS + 1500);
  check(desk.state(card).kind === 'open' && looks > 0, 'an open page stays while there is memory');
  reading = TIGHT;
  const since = Date.now();
  while (desk.size > 0 && Date.now() - since < 10_000) await sleep(20);
  const state = desk.state(card);
  check(
    state.kind === 'closed' && /memory is running low/.test(state.note ?? ''),
    'low memory closes it, and says so',
  );
  check(Date.now() - since < 2 * PAGES_LOOK_MS + 500, `within two looks (${Date.now() - since} ms)`);

  reading = PLENTY;
  desk.open(card, 'gone');
  check(desk.state(card).kind === 'open', 'it can be opened again');
  desk.close(({ session }) => session === 'another');
  check(desk.size === 1, 'the end of another session does not touch it');
  desk.close(({ session }) => session === card.session);
  check(desk.size === 0, 'the end of its session closes it');

  process.env['PATH'] = '/nonexistent';
  const missing = desk.state(card);
  check(
    missing.kind === 'none' && /Bubblewrap/.test(missing.why),
    'without bubblewrap the card has the reason',
  );
  const none = windowPages({ window, store: { page: () => null }, appId: 'x.y', viewer: '/nonexistent.mjs' });
  process.env['PATH'] = '/usr/bin';
  const gone = none.state(card);
  check(gone.kind === 'none' && /did not start/.test(gone.why), 'and without the viewer too');
}

const loop = GLib.MainLoop.new(null, false);
void run()
  .catch((error: unknown) => check(false, String(error)))
  .finally(() => loop.quit());
await loop.runAsync();
console.log(failed === 0 ? 'all cases ok' : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
