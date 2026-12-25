/**
 * The switch *Own Working Folder* on the new-chat card (ADR 0060), through the real `LotsmanChat`, the stand-in
 * agent and git on small repositories of its own: where the switch is offered, that a chat with it runs in a new
 * worktree and one without in the folder itself, that a name git refuses gives the message back, and that the next
 * new chat starts where this one came from. Last the card of a start an agent asks for, with branch and start.
 * Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{off,on,setup,making,refused,started,asked}.png`; `PROBE_WIDTH` as in
 * `mcp-page.ts`, `PROBE_DARK=1` for the dark style, and run the same way.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand, type OwnFolderOffer } from '@lotsman/core';
import type { SessionRecord } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { runQuietly } from '../../src/core/disk-script.ts';
import { OwnFolders } from '../../src/core/own-folders.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
async function until(seen: () => boolean, ms = 8000): Promise<boolean> {
  for (let at = 0; at < ms && !seen(); at += 20) await pause(20);
  return seen();
}

async function shoot(window: Gtk.Window, name: string, wait = 600): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(wait);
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

initI18n();
Adw.init();
installWidgetCss();
Adw.StyleManager.get_default().colorScheme =
  GLib.getenv('PROBE_DARK') === '1' ? Adw.ColorScheme.FORCE_DARK : Adw.ColorScheme.FORCE_LIGHT;
const loop = new GLib.MainLoop(null, false);
const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const root = mkdtempSync(join(tmpdir(), 'lotsman-own-'));

const SETUP = `
set -e; cd "$1"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=Test GIT_AUTHOR_EMAIL=test@example.org GIT_COMMITTER_NAME=Test GIT_COMMITTER_EMAIL=test@example.org
git init -q --bare -b main origin.git; git clone -q origin.git example 2>/dev/null; cd example
echo one > one; echo '*.big filter=slow' > .gitattributes; echo x > a.big
git add -A; git commit -qm first; git push -q origin main; git remote set-head origin main; git branch taken
git config filter.slow.smudge 'sleep 2; cat'
touch -d '3 days ago' .git/logs/refs/remotes/origin/*`;

void (async () => {
  const { code } = await runQuietly(['bash', '-c', SETUP, 'setup', root], { limitMs: 20_000 });
  check('the repository is there', code, 0);
  const repository = join(root, 'example');
  const plain = join(root, 'plain');
  mkdirSync(plain);
  let setup = '';
  const folders = new OwnFolders({
    root: join(root, 'data', 'worktrees'),
    log: print,
    setup: () => setup || null,
  });
  const created: SessionRecord[] = [];
  const remembered: boolean[] = [];
  let start = plain;
  let longest = 0;
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd: () => start, home: homedir() },
    createSession: (record) => void created.push(record),
    ownFolder: {
      look: (cwd, from) => folders.look(cwd, from),
      make: (cwd, wish, signal) => folders.make(cwd, wish, signal),
      remembered: () => remembered.at(-1) === true,
      remember: (_offer: OwnFolderOffer, on) => void remembered.push(on),
      setup: () => setup,
      saveSetup: (_offer, command) => void (setup = command),
    },
  });
  const window = new Adw.Window({ defaultWidth: width, defaultHeight: 900 });
  window.set_content(chat);
  window.present();
  const shown = () =>
    all(chat, (w): w is Adw.SwitchRow => w instanceof Adw.SwitchRow && w.get_mapped()).at(0) ?? null;
  const name = () =>
    all(chat, (w): w is Adw.EntryRow => w instanceof Adw.EntryRow && w.get_mapped()).at(0) ?? null;
  const settled = async (before: number) => {
    await until(() => created.length > before && !chat.turnRunning);
    return created.at(-1)?.cwd;
  };

  chat.newChat();
  await pause(800);
  check('a folder without git has no switch', shown(), null);

  start = repository;
  chat.newChat();
  check('a repository has one', await until(() => shown() !== null), true);
  check('it is off', shown()!.active, false);
  check('and asks for no name', name(), null);
  await shoot(window, 'off');
  chat.send('eins');
  check('off is the folder itself', await settled(0), repository);
  check('and that is remembered', remembered, [false]);

  chat.newChat();
  await until(() => shown() !== null);
  shown()!.active = true;
  check('on asks for a name', await until(() => name() !== null), true);
  const command = () =>
    all(chat, (w): w is Adw.EntryRow => w instanceof Adw.EntryRow && w.get_mapped()).at(1) ?? null;
  check('and for a setup command', command()?.text, '');
  await shoot(window, 'on');
  command()!.text = 'cat one > built';
  await pause(50);
  await shoot(window, 'setup');
  check('typing it keeps nothing', setup, '');
  name()!.text = 'a b';
  check('a name git does not take is marked', name()!.has_css_class('error'), true);
  name()!.text = 'taken';
  check('any other is not', name()!.has_css_class('error'), false);
  chat.send('zwei');
  check('one that is taken gives the message back', await until(() => chat.unsent === 'zwei'), true);
  check('no chat came about', created.length, 1);
  // Its page slides in.
  check('the card is back', await until(() => name() !== null), true);
  check('with the name', name()?.text, 'taken');
  await shoot(window, 'refused');
  check('and nothing is left of it', folders.ids(), []);

  chat.clearDraft();
  name()!.text = '';
  // How long the main loop is held up while git makes a worktree.
  let last = GLib.get_monotonic_time();
  const beat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
    const now = GLib.get_monotonic_time();
    longest = Math.max(longest, (now - last) / 1000 - 5);
    last = now;
    return GLib.SOURCE_CONTINUE;
  });
  chat.send('zwei');
  await shoot(window, 'making', 1000);
  const own = await settled(1);
  GLib.source_remove(beat);
  print(`     the main loop waited ${Math.round(longest)} ms at most, pictures included`);
  check('it runs in a worktree of its own', own?.startsWith(`${folders.root}/`), true);
  check('which is there', existsSync(join(own ?? '', 'one')), true);
  check('and is written down as its', folders.note(folders.ids()[0]!)?.sessions, [created[1]!.id]);
  check(
    'and nothing is said of the first try any more',
    all(chat, (w): w is Gtk.Label => w instanceof Gtk.Label && w.get_mapped()).some((label) =>
      label.label.includes('taken'),
    ),
    false,
  );
  check('what was typed is kept', setup, 'cat one > built');
  check('and ran before the chat began', existsSync(join(own ?? '', 'built')), true);
  await shoot(window, 'started');

  chat.newChat();
  await until(() => shown() !== null);
  check('the next one starts from the repository, switched on again', shown()?.active, true);
  shown()!.active = false;
  chat.send('drei');
  check('and off is the folder itself', await settled(2), repository);
  check('remembered each time', remembered, [false, true, false]);

  const spec = { agent: created[0]!.agent, mode: 'manual' as const, cwd: repository };
  remembered.push(true);
  chat.proposeNewChat({ ...spec, agent: { id: spec.agent } }, 'vier', false);
  await until(() => shown() !== null);
  check('one an agent proposes is off', shown()?.active, false);

  const common = join(repository, '.git');
  const asked = {
    ...spec,
    agent: { id: spec.agent },
    worktree: { branch: 'feat/part', from: 'taken', common },
  };
  check(
    'one that asks for a worktree is filled in',
    await chat.proposeInWorktree(asked, 'fünf', false),
    true,
  );
  check('switched on', await until(() => shown()?.active === true), true);
  check('with its branch', name()?.text, 'feat/part');
  check('and where it starts', shown()?.subtitle?.includes('taken'), true);
  await shoot(window, 'asked');
  check('nothing is made before the yes', [created.length, folders.ids().length], [3, 1]);
  check('the entry has the prompt', chat.unsent, 'fünf');
  chat.send('fünf');
  await settled(3);
  check('then it runs on that branch', folders.bySession().get(created[3]!.id)?.branch, 'feat/part');
  check('a choice an agent made is not remembered', remembered.length, 4);
  window.destroy();
  loop.quit();
})()
  .catch((error: unknown) => {
    failed = true;
    print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
    loop.quit();
  })
  .finally(() => rmSync(root, { recursive: true, force: true }));
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
