/**
 * An agent proposes another folder for its chat (ADR 0068), end to end: the stand-in agent calls the real
 * `lotsman mcp`, the card appears in the real window, and a click on it moves the chat, which goes on by itself.
 * `PROBE_ANSWER=no` clicks "Stay Here" instead. Build this as `app/dist/lotsman-app.proposal.gjs.mjs` and the
 * CLI beside it as `lotsman.proposal.gjs.mjs`: that is how the window finds its own server. Run like `chat-folder.ts`.
 */
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { createSessionStore, newSession } from '@lotsman/session';
import { LotsmanChat } from '@lotsman/widget';

import { sessionsFile } from '../../src/core/paths.ts';
import { _ } from '../../src/i18n.ts';

const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const yes = GLib.getenv('PROBE_ANSWER') !== 'no';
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
function shoot(window: Gtk.Window, name: string): void {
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
async function until(what: string, holds: () => boolean, withinMs = 25_000): Promise<void> {
  const begin = Date.now();
  while (Date.now() - begin < withinMs) {
    if (holds()) return;
    await sleep(20);
  }
  throw new Error(`never: ${what}`);
}

const folder = (name: string): string => {
  const path = join(home, 'Projects', name);
  mkdirSync(join(path, '.git'), { recursive: true });
  return path;
};
const game = folder('space-game');
const books = folder('bookkeeping');
const CHAT = 'ses_probe_books';
const TITLE = 'Sort the invoices of December';
const question = GLib.getenv('LANGUAGE')?.startsWith('de')
  ? 'Es geht um Rechnungen, und die liegen dort. Hier ist nur das Spiel.'
  : 'This is about invoices, and they are there. Here is only the game.';
// Read by the stand-in, which is started later with this environment.
process.env['LOTSMAN_STANDIN_TOOL'] = `lotsman_ask_person ${JSON.stringify({ folder: books, question })}`;

const store = createSessionStore(sessionsFile());
const at = new Date(Date.now() - 3_600_000).toISOString();
store.create({
  ...newSession({ id: CHAT, agent: 'stand-in', cwd: game, title: TITLE, at }),
  turns: [
    { kind: 'user', text: TITLE, at, sessionId: CHAT, prompt: true },
    { kind: 'agent', text: 'Which invoices are still missing?', at, sessionId: CHAT },
  ],
});

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()! as unknown as Adw.ApplicationWindow;
  if (GLib.getenv('PROBE_LARGE')) {
    const gtk = Gtk.Settings.get_default()!;
    gtk.gtkXftDpi = Math.round(gtk.gtkXftDpi * 1.5);
  }
  const { _split: split, _listPage: list } = window as unknown as {
    readonly _split: Adw.NavigationSplitView;
    readonly _listPage: Adw.NavigationPage;
  };
  split.showContent = false;
  await sleep(500);
  const row = all(list, Gtk.ListBoxRow).find((one) =>
    all(one, Gtk.Label).some(({ label }) => label === TITLE),
  );
  if (!row) throw new Error('the chat is not in the list');
  (row.get_parent() as Gtk.ListBox).emit('row-activated', row);
  await sleep(700);
  const chat = all(window, LotsmanChat)[0]!;
  chat.send('The invoices of December are complete now.');
  const button = (label: string) => all(window, Gtk.Button).find((one) => one.label === label);
  await until('the card', () => button(_('Change Folder')) !== undefined);
  await until('the turn has ended', () => !chat.turnRunning);
  const asked = button(_('Change Folder'))!;
  const view = asked.get_ancestor(Gtk.ScrolledWindow.$gtype) as Gtk.ScrolledWindow;
  const [, box] = asked.compute_bounds(view);
  view.vadjustment.value += box.get_y() - view.get_height() / 2;
  await sleep(900);
  check('nothing has moved without an answer', store.get(CHAT)?.cwd === game);
  shoot(window, '1-asked');
  const users = () => store.get(CHAT)!.turns.filter(({ kind }) => kind === 'user').length;
  const before = users();
  button(yes ? _('Change Folder') : _('Stay Here'))!.emit('clicked');
  if (yes) await until('the chat has moved', () => store.get(CHAT)?.cwd === books);
  await until('it goes on by itself', () => users() === before + 1);
  await until('the turn has ended', () => !chat.turnRunning);
  await sleep(900);
  check(yes ? 'it works there now' : 'it works where it was', store.get(CHAT)?.cwd === (yes ? books : game));
  const told = store
    .get(CHAT)!
    .turns.filter(({ kind }) => kind === 'user')
    .at(-1)!.text;
  check('the agent hears the decision', told.includes(yes ? `works in ${books}` : 'stays in its folder'));
  shoot(window, yes ? '2-moved' : '2-stays');
}

drive()
  .catch((error: unknown) => {
    failed = true;
    console.log(`FAIL: ${error instanceof Error ? error.message : String(error)}`);
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) shoot(window, 'failed');
  })
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: an agent proposes a folder (${width} px)`);
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
