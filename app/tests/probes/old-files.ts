/**
 * "Old Temporary Files" in "Disk Use" (ADR 0057 point 17), the real page over a folder made in `app/dist` and
 * removed again. It leaves one row out, presses *Remove* and says no, then yes, and checks what is gone. Something
 * that gets a git folder while the question is open stays and is named. Then the page once more with invented
 * numbers, for the pictures. Exits 1 on a failure; **nothing outside its own folder is looked at or removed**.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{entry,list,end,ask,after,staged,staged-hand,staged-kept}.png`;
 * `PROBE_WIDTH` and the way to run it as in `mcp-page.ts`. `PROBE_MANY=200000` only measures a look at that many files
 * and what it costs the main loop.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  stagedDisk,
  stagedFileSystems,
  stagedOldFiles,
  stagedChatFolders,
  stagedWorktrees,
} from '../../src/core/disk-notice.ts';
import { runQuietly } from '../../src/core/disk-script.ts';
import { lookAtOldFiles, removeOldFiles } from '../../src/core/old-files.ts';
import type { SessionFolder } from '../../src/core/worktree-desk.ts';
import { showDiskUse } from '../../src/frontends/gui/disk-page.ts';
import type { OldFilesHost } from '../../src/frontends/gui/old-files-page.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const pause = (ms: number) =>
  new Promise<void>((done) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (done(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(500);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

function all<T extends Gtk.Widget>(root: Gtk.Widget, is: (w: Gtk.Widget) => w is T): T[] {
  const found: T[] = is(root) ? [root] : [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) found.push(...all(c, is));
  return found;
}

let failed = false;
function check(what: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed = true;
  print(
    `${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`,
  );
}

mkdirSync('app/dist', { recursive: true });
const root = mkdtempSync(join(resolve('app/dist'), 'old-probe-'));
/** The kernel's time for a change cannot be set back, so the page's clock runs ahead. */
const later = (): number => Date.now() + 2 * 24 * 60 * 60 * 1000;
const sessions: readonly SessionFolder[] = [
  { id: 'ses_one', cwd: '/synthetic/one', goesOn: false },
  { id: 'ses_two', cwd: '/synthetic/two', goesOn: false },
];

/** `lookAtOldFiles` keeps everything while a program on this computer hides what it uses: then the probe says so. */
const oldFiles = (removedFolders: string[]): OldFilesHost => ({
  look: (_sessions, signal, onProgress) =>
    lookAtOldFiles({ roots: [root], folders: [], signal, onProgress, now: later }),
  remove: (chosen, _sessions, onProgress) =>
    removeOldFiles(chosen, { roots: [root], folders: () => [], onProgress, now: later }),
  resting: async () => [{ name: 'abc123', sessions: ['ses_one'], bytes: 12_000_000 }],
  removeResting: async (name) => (removedFolders.push(name), true),
});

const isRow = (w: Gtk.Widget): w is Adw.ExpanderRow => w instanceof Adw.ExpanderRow;
const isLabel = (w: Gtk.Widget): w is Gtk.Label => w instanceof Gtk.Label;
const isCheck = (w: Gtk.Widget): w is Gtk.CheckButton => w instanceof Gtk.CheckButton;

function open(window: Adw.ApplicationWindow, files: OldFilesHost, staged: boolean): Adw.Dialog {
  return showDiskUse(window, {
    host: {
      fileSystems: async () => stagedFileSystems(stagedDisk('low')!),
      look: async () => ({ worktrees: staged ? stagedWorktrees(sessions) : [], more: false }),
      measure: async (paths, onSize) => paths.forEach((path, at) => onSize(path, (at + 3) * 217_000_000)),
      remove: async () => ({ removed: false, because: [] }),
      oldFiles: files,
      chatFolders: async () => (staged ? stagedChatFolders([]) : []),
      removeChatFolder: async () => ({ removed: false, stays: ['busy'], ignored: null, toSave: null }),
    },
    sessions: () => sessions,
    users: () => [],
    keep: () => undefined,
    titleOf: (id) => (id === 'ses_one' ? 'Search in long lists' : 'The new settings page'),
    open: () => undefined,
  });
}

/** The line in *Disk Use*, once it knows. */
async function entryOf(dialog: Adw.Dialog): Promise<Adw.ActionRow> {
  const find = () =>
    all(dialog, (w): w is Adw.ActionRow => w instanceof Adw.ActionRow).find(({ title }) =>
      /Old Temporary Files|Alte temporäre Dateien/.test(title),
    );
  for (let i = 0; i < 100 && !find()?.activatable; i += 1) await pause(100);
  return find()!;
}

async function scroll(dialog: Adw.Dialog, to: number): Promise<void> {
  for (const scroller of all(dialog, (w): w is Gtk.ScrolledWindow => w instanceof Gtk.ScrolledWindow))
    if (scroller.get_mapped()) scroller.vadjustment.value = scroller.vadjustment.upper * to;
  await pause(200);
}

const removeButton = (window: Gtk.Window): Gtk.Button =>
  all(
    window,
    (w): w is Gtk.Button => w instanceof Gtk.Button && w.has_css_class('pill') && w.get_mapped(),
  )[0]!;

async function probe(window: Adw.ApplicationWindow): Promise<void> {
  const folder = (name: string, file: string, bytes: number): void => {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, file), new Uint8Array(bytes).fill(7));
  };
  for (let at = 0; at < 30; at += 1) folder(`test-run-${100100 + at}`, 'data.bin', 40_000);
  folder('build-output', 'app.bin', 3_000_000);
  folder('late-change', 'data.bin', 1_000_000);
  folder('left-out', 'data.bin', 900_000);
  folder('sketches', 'logo.svg', 5000);
  writeFileSync(join(root, 'plan.md'), 'words');
  folder('claude-1000', 'x', 10);
  mkdirSync(join(root, 'clone', '.git'), { recursive: true });

  const removedFolders: string[] = [];
  const dialog = open(window, oldFiles(removedFolders), false);
  const entry = await entryOf(dialog);
  await shoot(window, 'entry');
  entry.emit('activated');
  await pause(700);
  const row = (title: string) => all(dialog, isRow).find((one) => one.title === title);
  const box = (title: string) => all(row(title)!, isCheck)[0];
  check('what one program made is one row', row('test-run-…') !== undefined, true);
  check(
    'ticked, but for what may be written by hand',
    ['test-run-…', 'build-output', 'late-change', 'left-out', 'sketches', 'plan.md'].map(
      (name) => box(name)?.active,
    ),
    [true, true, true, true, false, false],
  );
  row('sketches')!.expanded = true;
  await shoot(window, 'list');
  await scroll(dialog, 1);
  await shoot(window, 'end');
  box('left-out')!.active = false;
  box('plan.md')!.active = true;
  all(dialog, isCheck).at(-1)!.active = true;

  const answer = async (yes: boolean): Promise<string> => {
    removeButton(window).emit('clicked');
    await pause(500);
    const ask = window.visibleDialog as Adw.AlertDialog;
    const { body } = ask;
    if (yes) {
      await shoot(window, 'ask');
      mkdirSync(join(root, 'late-change', '.git'));
    }
    ask.emit('response', yes ? 'remove' : 'cancel');
    ask.force_close();
    await pause(300);
    return body;
  };
  const there = (name: string) => existsSync(join(root, name));
  await answer(false);
  check(
    'a no removes nothing',
    [there('build-output'), there('plan.md'), removedFolders.length],
    [true, true, 0],
  );
  const body = await answer(true);
  check(
    'the question names what may be written by hand, and no other',
    [body.includes('plan.md'), body.includes('sketches')],
    [true, false],
  );
  check('and the session', body.includes('Search in long lists'), true);
  for (let i = 0; i < 100 && there('build-output'); i += 1) await pause(100);
  await pause(1500);
  check(
    'gone is what was ticked and still free',
    [
      'test-run-100100',
      'test-run-100129',
      'build-output',
      'plan.md',
      'late-change',
      'left-out',
      'sketches',
      'clone',
      'claude-1000',
    ].map(there),
    [false, false, false, false, true, true, true, true, true],
  );
  check('and the session’s folder', removedFolders, ['abc123']);
  await scroll(dialog, 0);
  const words = all(dialog, isLabel)
    .filter((one) => one.get_mapped())
    .map(({ label }) => label);
  check('what stayed is named', words.includes('late-change'), true);
  check('what was left out before is still left out', box('left-out')?.active, false);
  await shoot(window, 'after');
  dialog.force_close();
  await pause(500);

  const stagedHost: OldFilesHost = {
    look: async () => stagedOldFiles(),
    remove: async (chosen) => ({ removed: [], stayed: chosen }),
    resting: async () =>
      sessions.map(({ id }, at) => ({ name: `s${at}`, sessions: [id], bytes: (2 - at) * 180_000_000 })),
    removeResting: async () => false,
  };
  const staged = open(window, stagedHost, true);
  (await entryOf(staged)).emit('activated');
  await pause(700);
  await shoot(window, 'staged');
  await scroll(staged, 0.45);
  await shoot(window, 'staged-hand');
  await scroll(staged, 1);
  await shoot(window, 'staged-kept');
  removeButton(window).emit('clicked');
  await pause(500);
  await shoot(window, 'staged-ask');
  (window.visibleDialog as Adw.AlertDialog).force_close();
  staged.force_close();
}

/** How long the main loop did not get its turn, while `work` ran. */
async function longestWait<T>(work: () => Promise<T>): Promise<{ result: T; ms: number; longest: number }> {
  const begun = GLib.get_monotonic_time();
  let [last, longest] = [begun, 0];
  const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2, () => {
    const now = GLib.get_monotonic_time();
    longest = Math.max(longest, now - last);
    last = now;
    return GLib.SOURCE_CONTINUE;
  });
  const result = await work();
  GLib.source_remove(timer);
  return { result, ms: (GLib.get_monotonic_time() - begun) / 1000, longest: longest / 1000 };
}

async function measure(window: Adw.ApplicationWindow, many: number): Promise<void> {
  const make = `cd "$ROOT"; i=0; n=$(($1 / 12)); seq 1 $n | sed 's/.*/example-test-1&/' | xargs mkdir
    seq 1 $n | awk '{ for (f = 0; f < 10; f++) print "example-test-1" $1 "/file" f }' | xargs touch
    seq 1 $n | sed 's/.*/loose-1&.log/' | xargs touch`;
  await runQuietly(['env', `ROOT=${root}`, 'sh', '-c', make, 'sh', String(many)], { limitMs: 60_000 });
  const whole = await longestWait(() => lookAtOldFiles({ roots: [root], folders: [], now: later }));
  const files = whole.result.files.reduce((sum, one) => sum + one.files, 0);
  print(
    `look: ${files} files in ${whole.result.files.length} entries, more=${whole.result.more}: ` +
      `${Math.round(whole.ms)} ms, the main loop waited ${Math.round(whole.longest)} ms at most`,
  );
  const shown = await longestWait(async () => {
    const dialog = open(window, { ...oldFiles([]), look: async () => whole.result }, false);
    (await entryOf(dialog)).emit('activated');
    await pause(1000);
    return dialog;
  });
  print(`page: the main loop waited ${Math.round(shown.longest)} ms at most`);
  const chosen = whole.result.files.slice(0, 2000);
  const gone = await longestWait(() =>
    removeOldFiles(chosen, { roots: [root], folders: () => [], now: later }),
  );
  print(
    `remove: ${gone.result.removed.length} of ${chosen.length} entries in ${Math.round(gone.ms)} ms, ` +
      `the main loop waited ${Math.round(gone.longest)} ms at most`,
  );
  shown.result.force_close();
}

initI18n();
const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.Probe' });
const loop = new GLib.MainLoop(null, false);
app.connect('activate', () => {
  const window = new Adw.ApplicationWindow({
    application: app,
    defaultWidth: Number(GLib.getenv('PROBE_WIDTH') ?? 360),
    defaultHeight: 700,
    content: new Adw.StatusPage({ title: 'Disk Use' }),
  });
  window.present();
  const many = Number(GLib.getenv('PROBE_MANY') ?? 0);
  // A process started before the loop below runs would bring a loop of its own.
  void pause(300)
    .then(() => (many > 0 ? measure(window, many) : probe(window)))
    .catch((error: unknown) => {
      failed = true;
      print(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    })
    .finally(() => loop.quit());
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 90, () => {
  failed = true;
  print('FAIL it took more than 90 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
app.register(null);
app.activate();
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
rmSync(root, { recursive: true, force: true });
imports.system.exit(failed ? 1 : 0);
