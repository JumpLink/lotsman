/**
 * What goes first when a page eats the memory of a small device (ADR 0066), with a real page in its real box. The device
 * is made up: what it has free is a number, less what the page's group really holds. Beside the window runs the watchdog's
 * clock (`MemoryStages`), looking every half second: the page has to be gone before it would end an agent.
 *
 *   gjsify run build:page-viewer
 *   gjsify build tests/probes/page-memory.ts --app gjs --outfile dist/page-memory.gjs.mjs
 *   <werkstatt>/scripts/headless-run gjsify run dist/page-memory.gjs.mjs
 *
 * Takes about 40 s and at most 1 GB of real memory. Exits 1 when an agent would have been ended.
 */

import { readdirSync, readFileSync } from 'node:fs';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';

import { memoryMarks, MemoryStages, STAGE, type CardPage, type MemoryReading } from '@lotsman/core';

import { windowPages } from '../../src/frontends/gui/pages.ts';

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/** Grows by `mb` every `ms`. */
const eater = (mb: number, ms: number): string =>
  `<p>Grows<script>const kept = []; setTimeout(() => setInterval(() => kept.push(new Uint8Array(${mb} << 20).fill(kept.length + 1)), ${ms}), 500)</script>`;

const CASES = [
  { name: '6 GB, 900 MB free, all at once', total: 6 * GIB, free: 900 * MIB, html: eater(32, 20) },
  { name: '6 GB, 900 MB free, 100 MB a second', total: 6 * GIB, free: 900 * MIB, html: eater(10, 100) },
  { name: '6 GB, 900 MB free, 30 MB a second', total: 6 * GIB, free: 900 * MIB, html: eater(3, 100) },
  { name: '8 GB, 1200 MB free, all at once', total: 8 * GIB, free: 1200 * MIB, html: eater(32, 20) },
  { name: '8 GB, 1200 MB free, 100 MB a second', total: 8 * GIB, free: 1200 * MIB, html: eater(10, 100) },
];

const card: CardPage = {
  session: 'ses_fixture_a',
  fragment: 'f1',
  name: 'a'.repeat(32),
  title: 'Grows',
  agent: 'opencode',
};
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const read = (path: string): string => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
};

let failed = 0;
let group: string | null = null;
/** The group of the page this process opened. */
function findGroup(): string | null {
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    const path = /^0::(.*)$/m.exec(read(`/proc/${pid}/cgroup`))?.[1];
    if (path?.includes(`/lotsman-page-${process.pid}-`)) return path;
  }
  return null;
}
const held = (): number => (group === null ? 0 : Number(read(`/sys/fs/cgroup${group}/memory.current`)) || 0);

async function one(window: Adw.Window, { name, total, free, html }: (typeof CASES)[number]): Promise<void> {
  const reading = (): MemoryReading => ({ total, available: Math.max(0, free - held()), some: 0, full: 0 });
  const desk = windowPages({
    window,
    store: { page: () => html },
    appId: 'eu.jumplink.Lotsman.Devel',
    reading,
  });
  const marks = memoryMarks(total);
  const watchdog = new MemoryStages(marks);
  group = null;
  desk.open(card, 'gone');
  const began = Date.now();
  let [most, least, limit, nextLook, wouldEnd] = [0, free, 0, 0, false];
  let tightSince: number | null = null;
  while (desk.size > 0 && Date.now() - began < 25_000) {
    group ??= findGroup();
    if (group !== null && limit === 0) limit = Number(read(`/sys/fs/cgroup${group}/memory.max`)) || 0;
    const now = reading();
    most = Math.max(most, held());
    least = Math.min(least, now.available);
    if (now.available < marks.veryTight) tightSince ??= Date.now();
    if (Date.now() >= nextLook) {
      nextLook = Date.now() + 500;
      wouldEnd ||= watchdog.look(now, Date.now()) >= STAGE.veryTight;
    }
    await sleep(20);
  }
  const isGone = desk.size === 0;
  const state = desk.state(card);
  const after =
    tightSince === null ? 'never very tight' : `${Date.now() - tightSince} ms after it got very tight`;
  if (!isGone || wouldEnd) failed += 1;
  console.log(
    `${isGone && !wouldEnd ? 'ok  ' : 'FAIL'} ${name}: limit ${Math.round(limit / MIB)} MB, page at most ${Math.round(most / MIB)} MB, free at least ${Math.round(least / MIB)} MB, gone ${after}; "${state.kind === 'closed' ? state.note : state.kind}"`,
  );
  desk.close();
  await sleep(300);
}

async function run(): Promise<void> {
  Adw.init();
  const window = new Adw.Window({ title: 'A host', defaultWidth: 360, defaultHeight: 400 });
  window.present();
  await sleep(300);
  for (const next of CASES) await one(window, next);
}

const loop = GLib.MainLoop.new(null, false);
void run()
  .catch((error: unknown) => {
    failed += 1;
    console.log(`FAIL ${String(error)}`);
  })
  .finally(() => loop.quit());
await loop.runAsync();
console.log(failed === 0 ? 'all cases ok' : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
