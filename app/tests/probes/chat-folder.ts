/**
 * Where a chat runs (ADR 0068) in the real window, with the stand-in agent and folders the probe makes itself: the
 * folder on the New Chat card, *Always Start Here*, a remembered worktree that is passed over, and *Change Folder…* for
 * a chat that exists. Every XDG directory and `HOME` must point at an empty one, outside `/tmp`, or each folder is
 * called a temporary one. Built and run like `favourites.ts`, without `LOTSMAN_APP_CWD`: that hook names the folder.
 */
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { createSessionStore, newSession } from '@lotsman/session';

import { readSettings } from '../../src/core/settings.ts';
import { sessionsFile, settingsFile } from '../../src/core/paths.ts';
import { _ } from '../../src/i18n.ts';

const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const home = GLib.get_home_dir();
if (!home.includes('lotsman-probe')) throw new Error('HOME must be a throwaway folder named lotsman-probe…');
let failed = false;
const check = (what: string, ok: boolean): void => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed = true;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE));
  });
function all<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child instanceof type && child.get_mapped() ? [child] : []), ...all(child, type));
  return found;
}
function shoot(window: Gtk.Window | Gtk.Popover, name: string): void {
  const prefix = GLib.getenv('PROBE_PNG');
  const renderer = window.get_renderer();
  if (!prefix || !renderer) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  if (!node) return;
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  renderer.render_texture(node, bounds).save_to_png(`${prefix}-${width}-${name}.png`);
}
async function until(what: string, holds: () => boolean, withinMs = 10_000): Promise<void> {
  const begin = Date.now();
  while (Date.now() - begin < withinMs) {
    if (holds()) return;
    await sleep(20);
  }
  throw new Error(`never: ${what}`);
}

const folder = (name: string, git: string | null = null): string => {
  const path = join(home, 'Projects', name);
  mkdirSync(path, { recursive: true });
  if (git === null) mkdirSync(join(path, '.git'), { recursive: true });
  else writeFileSync(join(path, '.git'), git);
  return path;
};
const game = folder('space-game');
const hub = folder('workshop');
const books = folder('bookkeeping');
const tree = folder('space-game-fix', `gitdir: ${game}/.git/worktrees/space-game-fix\n`);

const store = createSessionStore(sessionsFile());
const BOOKS = 'ses_probe_books';
const settings = () => readSettings(settingsFile()).settings;

function seed(): void {
  mkdirSync(dirname(settingsFile()), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify({ version: 1, lastCwd: tree, earlierCwds: [game, books] }));
  const add = (id: string, agent: string, cwd: string, title: string, hoursAgo: number): void => {
    const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
    store.create({
      ...newSession({ id, agent, cwd, title, at }),
      turns: [
        { kind: 'user', text: title, at, sessionId: id, prompt: true },
        { kind: 'agent', text: 'Which invoices are still missing?', at, sessionId: id },
      ],
    });
  };
  add('ses_probe_hub', 'stand-in', hub, 'Tidy the workshop', 30);
  add('ses_probe_other', 'opencode', game, 'Draw a new level', 5);
  add(BOOKS, 'stand-in', game, 'Sort the invoices of December', 1);
}

let answer = '';
Object.assign(Gtk.FileDialog.prototype, {
  select_folder(this: Gtk.FileDialog, _parent: unknown, _cancel: unknown, done: Gio.AsyncReadyCallback) {
    done(this as never, null as never, null);
  },
  select_folder_finish: () => Gio.File.new_for_path(answer),
});

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()! as unknown as Adw.ApplicationWindow;
  if (GLib.getenv('PROBE_LARGE')) {
    const gtk = Gtk.Settings.get_default()!;
    gtk.gtkXftDpi = Math.round(gtk.gtkXftDpi * 1.5);
  }
  const rows = () => all(window, Adw.ActionRow);
  const row = (text: string) => rows().find((one) => one.title === text);
  const start = () =>
    all(window, Adw.SwitchRow).find((one) => one.title === GLib.dgettext('lotsman', 'Always Start Here'));
  const act = (name: string) => void window.activate_action(name, null);
  const newChat = async (): Promise<void> => {
    act('new-chat');
    await until('the card', () => start() !== undefined);
    await sleep(700);
  };

  await newChat();
  check('a remembered worktree is passed over', row('space-game') !== undefined);
  check('nothing is fixed at first', start()!.active === false);
  shoot(window, '1-card');

  answer = hub;
  row('space-game')!.emit('activated');
  await until('the other folder', () => row('workshop') !== undefined);
  start()!.active = true;
  await until('it is kept', () => settings().startFolder === hub);
  await sleep(400);
  shoot(window, '2-always-here');
  answer = books;
  row('workshop')!.emit('activated');
  await until('one chat elsewhere', () => row('bookkeeping') !== undefined);
  check('that changes nothing for the next', settings().startFolder === hub && !start()!.active);
  await newChat();
  check('the next one starts in the fixed folder', row('workshop') !== undefined && start()!.active);

  const { _split: split, _listPage: list } = window as unknown as {
    readonly _split: Adw.NavigationSplitView;
    readonly _listPage: Adw.NavigationPage;
  };
  const open = async (title: string): Promise<void> => {
    split.showContent = false;
    await sleep(500);
    const labelled = (one: Gtk.Widget) => all(one, Gtk.Label).some((label) => label.label === title);
    const found = all(list, Gtk.ListBoxRow).find(labelled);
    if (!found) throw new Error(`no row ${title}`);
    (found.get_parent() as Gtk.ListBox).emit('row-activated', found);
    await sleep(900);
  };
  await open('Sort the invoices of December');
  const menu = all(window, Gtk.MenuButton).find((one) => one.tooltipText === _('Session menu'));
  if (menu) {
    menu.popup();
    await sleep(500);
    shoot(menu.popover as Gtk.Popover, '3-menu');
    menu.popdown();
    await sleep(300);
  } else check('the session menu is there', false);
  act('change-folder');
  await until('the dialog', () => all(window, Adw.ButtonRow).some((one) => one.title === _('Other Folder…')));
  await sleep(700);
  const offered = rows().filter((one) => one.activatable && one.subtitle?.includes('Projects'));
  console.log(`offered: ${offered.map((one) => one.title).join(', ')}`);
  check('no worktree is offered', !offered.some((one) => one.title === 'space-game-fix'));
  shoot(window, '4-change-folder');
  offered.find((one) => one.title === 'bookkeeping')!.emit('activated');
  await until('the chat has moved', () => store.get(BOOKS)?.cwd === books, 20_000);
  await sleep(900);
  check('and its agent will hear of it', store.get(BOOKS)?.folderNews?.how === 'changed');
  shoot(window, '5-moved');

  await open('Draw a new level');
  act('change-folder');
  await until('the reason', () => row('space-game') !== undefined);
  await sleep(700);
  check(
    'an agent that cannot offers nothing',
    !all(window, Adw.ButtonRow).some((one) => one.title === _('Other Folder…')),
  );
  shoot(window, '6-cannot');
  (window.visibleDialog as Adw.Dialog | null)?.close();
  await sleep(400);

  app()!.activate_action('preferences', null);
  await until('the setting', () => row(_('New chats start in')) !== undefined);
  const setting = row(_('New chats start in'))!;
  setting.grab_focus();
  await sleep(700);
  check('it names the folder', setting.subtitle?.includes('workshop') === true);
  shoot(window, '7-preferences');
  all(setting, Gtk.Button)[0]!.emit('clicked');
  await until('the one used last again', () => settings().startFolder === undefined);
  check('and says so', setting.subtitle === _('The folder used last'));
}

seed();
drive()
  .catch((error: unknown) => {
    failed = true;
    console.log(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) shoot(window, 'failed');
  })
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: where a chat runs (${width} px)`);
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
