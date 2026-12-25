/**
 * "Disk Use" (ADR 0057) over real git: a repository with a remote and seven worktrees, made in `app/dist` and
 * removed again. It opens the page, leaves one done worktree out, presses *Remove* and says no, then yes, and
 * checks which folders are gone. A file that appears while the question is open keeps its worktree, and one that git
 * refuses is shown as such while the others go on. Exits 1 on a
 * failure; nothing outside its own folder is touched.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{looking,list,details,ask,after,kept}.png`; `PROBE_WIDTH` and the
 * way to run it as in `mcp-page.ts`.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { runQuietly } from '../../src/core/disk-script.ts';
import { readFileSystems } from '../../src/core/disk-watch.ts';
import {
  lookAtWorktrees,
  measureWorktrees,
  removeWorktree,
  type SessionFolder,
} from '../../src/core/worktree-desk.ts';
import { showDiskUse } from '../../src/frontends/gui/disk-page.ts';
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
const root = mkdtempSync(join(resolve('app/dist'), 'disk-probe-'));
const NAMES = [
  'search-in-lists',
  'a-rather-long-name-for-a-branch-about-settings',
  'late-change',
  'left-out',
  'still-going',
  'half-done',
  'with-settings',
];
const MAKE = `
set -e
cd "$ROOT"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null HOME="$ROOT"
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.org GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.org
git init -q --bare -b main origin.git
git clone -q origin.git example-app 2>/dev/null
cd example-app
printf 'node_modules/\\n.env\\n*.db\\n' > .gitignore
git add . ; git commit -qm first; git push -q origin main; git remote set-head origin main
for name in ${NAMES.join(' ')}; do
  git worktree add -q "$ROOT/$name" -b "feat/$name" origin/main
  mkdir "$ROOT/$name/node_modules"; head -c 3000000 /dev/urandom > "$ROOT/$name/node_modules/blob"
done
cd "$ROOT/half-done"; echo x > x; git add x; git commit -qm x; echo y > y
cd "$ROOT/with-settings"; echo KEY=example > .env; echo x > test.db
for name in ${NAMES.join(' ')}; do
  dir=$(git -C "$ROOT/$name" rev-parse --absolute-git-dir)
  touch -d '3 days ago' "$ROOT/$name" "$dir/HEAD" "$dir/index" "$dir/logs/HEAD"
done
`;

async function probe(window: Adw.ApplicationWindow): Promise<void> {
  // A process started before the loop below runs would bring a loop of its own.
  await pause(300);
  const made = await runQuietly(['env', `ROOT=${root}`, 'bash', '-c', MAKE], { limitMs: 30_000 });
  check('the repository was made', made.code, 0);
  const sessions: SessionFolder[] = [
    { id: 'ses_done', cwd: join(root, 'search-in-lists'), goesOn: false },
    { id: 'ses_going', cwd: join(root, 'still-going'), goesOn: true },
  ];
  const opened: string[] = [];
  const dialog = showDiskUse(window, {
    host: {
      fileSystems: () => readFileSystems(),
      look: (folders, signal, onProgress) => lookAtWorktrees({ sessions: folders, signal, onProgress }),
      measure: measureWorktrees,
      // The first in the list: a refusal must not end the round.
      remove: async (shown, folders) =>
        shown.path.endsWith('about-settings')
          ? { removed: false, because: [], refused: true }
          : removeWorktree(shown, folders),
      chatFolders: async () => [],
      removeChatFolder: async () => ({ removed: false, stays: ['busy'], ignored: null, toSave: null }),
      // A page of its own, with a probe of its own (`old-files.ts`); nothing is looked for here.
      oldFiles: {
        look: async () => ({ roots: [], files: [], blind: [], more: false }),
        remove: async () => ({ removed: [], stayed: [] }),
        resting: async () => [],
        removeResting: async () => false,
      },
    },
    sessions: () => sessions,
    users: () => [],
    keep: () => undefined,
    titleOf: (id) => (id === 'ses_done' ? 'Search in long lists' : 'The new settings page'),
    open: (id) => opened.push(id),
  });
  await shoot(window, 'looking');
  const isRow = (w: Gtk.Widget): w is Adw.ExpanderRow => w instanceof Adw.ExpanderRow;
  const rows = () => all(dialog, isRow);
  for (let i = 0; i < 100 && rows().length < NAMES.length; i += 1) await pause(100);
  await pause(800);
  const row = (name: string) => rows().find(({ title }) => title === `feat/${name}`)!;
  const box = (name: string) =>
    all(row(name), (w): w is Gtk.CheckButton => w instanceof Gtk.CheckButton)[0] ?? null;
  check('all are listed', rows().length, NAMES.length);
  check(
    'only those that are done can be ticked',
    NAMES.filter((name) => box(name) !== null),
    NAMES.slice(0, 4),
  );
  await shoot(window, 'list');
  row('with-settings').expanded = true;
  row('search-in-lists').expanded = true;
  await pause(400);
  const words = () =>
    all(dialog, (w): w is Gtk.Label => w instanceof Gtk.Label && w.get_mapped()).map(({ label }) => label);
  check(
    'a row opens on its files and its session',
    [words().some((text) => text.includes('test.db')), words().includes('Search in long lists')],
    [true, true],
  );
  const toEnd = (): void => {
    for (const scroller of all(dialog, (w): w is Gtk.ScrolledWindow => w instanceof Gtk.ScrolledWindow))
      scroller.vadjustment.value = scroller.vadjustment.upper;
  };
  toEnd();
  await shoot(window, 'details');

  const button = (style: string) =>
    all(window, (w): w is Gtk.Button => w instanceof Gtk.Button && w.has_css_class(style) && w.get_mapped());
  const there = () => NAMES.filter((name) => existsSync(join(root, name)));
  const answer = async (yes: boolean): Promise<void> => {
    button('pill')[0]!.emit('clicked');
    await pause(500);
    const ask = window.visibleDialog as Adw.AlertDialog;
    if (yes) {
      check(
        'the question names each, and no other',
        NAMES.filter((name) => ask.body.includes(`feat/${name} `)),
        NAMES.slice(0, 3),
      );
      await shoot(window, 'ask');
      writeFileSync(join(root, 'late-change', 'new'), 'written while the question was open');
    }
    ask.emit('response', yes ? 'remove' : 'cancel');
    ask.force_close();
  };
  box('left-out')!.active = false;
  await answer(false);
  await pause(500);
  check('a no removes nothing', there(), NAMES);
  await answer(true);
  for (let i = 0; i < 100 && there().length > 6; i += 1) await pause(100);
  await pause(1500);
  check(
    'the yes removed what was still done, past a refusal',
    there(),
    NAMES.filter((name) => name !== 'search-in-lists'),
  );
  const refusedRow = row(NAMES[1]!);
  check(
    'the refused one says so and is not offered again',
    [box(NAMES[1]!), /Git did not remove it|Git hat ihn nicht entfernt/.test(refusedRow.subtitle)],
    [null, true],
  );
  const left = await runQuietly(['git', '-C', join(root, 'example-app'), 'branch', '--list', 'feat/*'], {
    limitMs: 5000,
  });
  check('every branch is still there', left.stdout.trim().split('\n').length, NAMES.length);
  check('what was left out before is still left out', box('left-out')?.active, false);
  await shoot(window, 'after');
  toEnd();
  await shoot(window, 'kept');
  dialog.close();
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
  void probe(window)
    .catch((error: unknown) => {
      failed = true;
      print(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    })
    .finally(() => loop.quit());
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 45, () => {
  failed = true;
  print('FAIL it took more than 45 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
app.register(null);
app.activate();
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
rmSync(root, { recursive: true, force: true });
imports.system.exit(failed ? 1 : 0);
