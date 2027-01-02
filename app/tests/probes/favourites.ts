/**
 * Favourites and the archive that fills by itself (ADR 0067) in the real window, over a store of synthetic sessions the
 * probe writes itself, with the stand-in agent. The app's own `main.ts` runs here, so the timer, the shelf and the list
 * are the real ones. Every XDG directory must point at an empty one; the probe refuses to run on a person's.
 *
 * ```sh
 * ./node_modules/.bin/gjsify run i18n:compile   # for LANGUAGE=de
 * ./node_modules/.bin/gjsify build app/tests/probes/favourites.ts --app gjs --profile development --outfile app/dist/favourites.gjs.mjs
 * d=$(mktemp -d); export XDG_DATA_HOME=$d/data XDG_CONFIG_HOME=$d/config XDG_STATE_HOME=$d/state XDG_CACHE_HOME=$d/cache
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/favourites LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_CWD=$d LOTSMAN_DATA_DIR=$d/data/lotsman \
 *   LOTSMAN_AUTO_ARCHIVE_MS=4000 <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run app/dist/favourites.gjs.mjs
 * ```
 *
 * `headless-run --dark` and `PROBE_LARGE=1` for the other looks. `PROBE_MANY=500` adds that many sessions and prints how
 * long the list takes and how many rows it builds anew when one session moved.
 */
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createSessionStore, newSession, type SessionRecord } from '@lotsman/session';

import { listenPaths, sessionsFile } from '../../src/core/paths.ts';
import { _ } from '../../src/i18n.ts';

const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const many = Number(GLib.getenv('PROBE_MANY') ?? '0');
const DAY = 86_400_000;
let failed = false;
const fail = (message: string): void => {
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

function all<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child instanceof type && child.get_mapped() ? [child] : []), ...all(child, type));
  return found;
}
function* controllersOf(widget: Gtk.Widget): Generator<Gtk.EventController> {
  const model = widget.observe_controllers();
  for (let at = 0; at < model.get_n_items(); at++) yield model.get_item(at) as Gtk.EventController;
}
const labels = (root: Gtk.Widget): string[] => all(root, Gtk.Label).map((label) => label.label);

/** `window`: also a popover, which is a surface of its own. */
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

async function until(what: string, holds: () => boolean, withinMs = 8000): Promise<number> {
  const begin = Date.now();
  while (Date.now() - begin < withinMs) {
    if (holds()) return Date.now() - begin;
    await sleep(20);
  }
  throw new Error(`never: ${what}`);
}

interface Parts {
  readonly _split: Adw.NavigationSplitView;
  readonly _sidebarNav: Adw.NavigationView;
  readonly _archivePage: Adw.NavigationPage;
  readonly _listPage: Adw.NavigationPage;
  readonly _archivedBanner: Adw.Banner;
}

const file = sessionsFile();
const store = createSessionStore(file);

function seed(): void {
  const add = (id: string, title: string, daysAgo: number, more: Partial<SessionRecord> = {}): void => {
    const at = new Date(Date.now() - daysAgo * DAY).toISOString();
    store.create({
      ...newSession({ id, agent: 'stand-in', cwd: GLib.getenv('LOTSMAN_APP_CWD') ?? '/tmp', title, at }),
      turns: [{ kind: 'user', text: title, at, sessionId: id, prompt: true }],
      ...more,
    });
  };
  const star = { favouriteAt: new Date().toISOString() };
  add('ses_probe_main', 'The main session', 12);
  add('ses_probe_garden', 'Plan the garden', 30, star);
  add('ses_probe_beds', 'Measure the beds', 31, { parent: 'ses_probe_garden' });
  add('ses_probe_recipe', 'A recipe for bread', 0.05);
  add('ses_probe_letter', 'Write a long letter to the neighbours about the hedge', 1);
  add('ses_probe_boat', 'Repair the boat', 20);
  add('ses_probe_shelf', 'Build a shelf', 40);
  add('ses_probe_opened', 'Read again yesterday', 40, {
    touchedAt: new Date(Date.now() - DAY).toISOString(),
  });
  for (let n = 0; n < many; n++)
    add(`ses_probe_many_${n}`, `Session number ${n}`, 0.1 + n / 200, n % 50 === 0 ? star : {});
  const { stateDir } = listenPaths();
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    join(stateDir, 'main-session.json'),
    JSON.stringify({ version: 1, sessions: { default: 'ses_probe_main' } }),
  );
  // Somebody has looked for weeks; without that the time would begin now.
  writeFileSync(
    join(stateDir, 'auto-archive.json'),
    JSON.stringify({ clock: { lookedAt: Date.now() - 3_600_000, away: [] }, told: false }),
  );
}

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()! as unknown as Adw.ApplicationWindow & Parts;
  if (GLib.getenv('PROBE_LARGE')) {
    const settings = Gtk.Settings.get_default()!;
    settings.gtkXftDpi = Math.round(settings.gtkXftDpi * 1.5);
  }
  const page = window._listPage;
  const rows = (): Gtk.ListBoxRow[] => all(page, Gtk.ListBoxRow);
  const titles = (): string[] => rows().map((row) => labels(row).find((text) => text !== '') ?? '');
  const headers = (): string[] =>
    rows().flatMap((row) => {
      const header = row.get_header();
      return header instanceof Gtk.Label ? [`${header.label}: ${labels(row)[0]}`] : [];
    });
  const stars = (): number =>
    rows().filter((row) => all(row, Gtk.Image).some((image) => image.iconName === 'starred-symbolic')).length;
  const rowOf = (text: string) => rows().find((row) => labels(row)[0] === text);
  const act = (name: string, id: string): void =>
    void all(page, Gtk.ListBox)[0]!.activate_action(`row.${name}`, GLib.Variant.new_string(id));
  const button = (root: Gtk.Widget, text: string): Gtk.Button | undefined =>
    all(root, Gtk.Button).find((one) => one.label === text || labels(one).includes(text));
  const disk = (id: string) => store.get(id)!;

  await until('the list', () => rowOf('Plan the garden') !== undefined);
  await sleep(800);
  if (many > 0) {
    const before = new Set(rows());
    const begin = Date.now();
    store.updateHead('ses_probe_many_7', (record) => ({ ...record, favouriteAt: new Date().toISOString() }));
    act('unfavourite', 'ses_probe_many_0');
    await until('it is no favourite', () => disk('ses_probe_many_0').favouriteAt === undefined);
    await sleep(3000);
    const fresh = rows().filter((row) => !before.has(row)).length;
    console.log(
      `${before.size} rows; two sessions changed their star: ${fresh} rows built anew, ${Date.now() - begin - 3000} ms`,
    );
    if (fresh !== 2) fail(`${fresh} rows were built anew for two changes`);
  }
  console.log(`headers: ${headers().slice(0, 4).join(' | ')}; ${stars()} stars`);
  if (many === 0 && !headers()[1]?.startsWith(`${_('Favorites')}: Plan the garden`))
    fail('the favourites are not below the main session');
  if (titles()[0] !== 'The main session') fail('the main session is not first');
  shoot(window, '1-list');

  const listBox = all(page, Gtk.ListBox)[0]!;
  act('favourite', 'ses_probe_recipe');
  await until(
    'two stars',
    () => disk('ses_probe_recipe').favouriteAt !== undefined && rowOf('A recipe for bread') !== undefined,
  );
  await sleep(400);
  if (many === 0 && titles().slice(1, 3).join() !== 'A recipe for bread,Plan the garden')
    fail(`newest first: ${titles().join()}`);
  shoot(window, '2-two-favourites');

  // The row's own menu, as a long press opens it: with Priel each row has a bin, and the press comes first.
  const row = rowOf('Plan the garden')!;
  const press = [...controllersOf(listBox)].find(
    (one) =>
      one instanceof Gtk.GestureClick &&
      one.get_button() === 0 &&
      one.propagationPhase === Gtk.PropagationPhase.CAPTURE,
  );
  if (press) {
    const [, bounds] = row.compute_bounds(listBox);
    (press as Gtk.GestureClick).emit('pressed', 1, 100, bounds.get_y() + bounds.get_height() / 2);
    const bin = row.get_first_child() as Gtk.Widget & { popup(): void; popdown(): void };
    bin.popup();
    await sleep(600);
    const [popover] = all(row, Gtk.Popover);
    if (!popover || !labels(popover).includes(_('Remove from Favorites')))
      fail('the row’s menu has no such entry');
    else shoot(popover, '3-row-menu');
    bin.popdown();
    await sleep(300);
  } else console.log('without Priel: the row’s menu was not opened');

  act('archive', 'ses_probe_recipe');
  await until('archived', () => disk('ses_probe_recipe').archivedAt !== undefined);
  if (disk('ses_probe_recipe').favouriteAt !== undefined) fail('an archived one kept its star');
  await until('undo', () => button(window, _('Undo')) !== undefined);
  button(window, _('Undo'))!.emit('clicked');
  await until('undo brings both back', () => {
    const { archivedAt, favouriteAt } = disk('ses_probe_recipe');
    return archivedAt === undefined && favouriteAt !== undefined;
  });

  // The timer of the host: two go, everything else has a reason to stay.
  await until('the old ones went by themselves', () => disk('ses_probe_shelf').archivedBy === 'age', 20_000);
  await until('the notice', () => button(page, _('OK')) !== undefined);
  await sleep(500);
  shoot(window, '4-notice');
  for (const id of ['main', 'garden', 'beds', 'recipe', 'letter', 'opened'])
    if (disk(`ses_probe_${id}`).archivedAt !== undefined) fail(`${id} was archived`);
  if (disk('ses_probe_boat').archivedBy !== 'age') fail('the boat stayed');
  if (GLib.getenv('PROBE_UNDO')) {
    button(page, _('Undo'))!.emit('clicked');
    await until(
      'all back',
      () => rowOf('Build a shelf') !== undefined && rowOf('Repair the boat') !== undefined,
    );
  } else {
    button(page, _('OK'))!.emit('clicked');
    await until('the notice is gone', () => button(page, _('OK')) === undefined);
    await sleep(2500);
    if (button(page, _('OK'))) fail('the notice came back');
  }

  // The open chat: its menu, and that it was opened is written down.
  const letter = rowOf('Write a long letter to the neighbours about the hedge')!;
  listBox.emit('row-activated', letter);
  await until('it was opened', () => disk('ses_probe_letter').touchedAt !== undefined);
  await sleep(800);
  const menu = all(window._split.content!, Gtk.MenuButton).find(
    (one) => one.tooltipText === _('Session menu'),
  );
  if (!menu) fail('no session menu');
  else {
    menu.popup();
    await sleep(700);
    const entries = labels(menu.popover!);
    if (!entries.includes(_('Add to Favorites')) || entries.includes(_('Remove from Favorites')))
      fail(`the menu offers ${entries.join()}`);
    shoot(menu.popover!, '5-menu');
    menu.popdown();
  }
  window.activate_action('favourite', null);
  await until('starred from the header', () => disk('ses_probe_letter').favouriteAt !== undefined);
  await sleep(400);
  if (window.lookup_action('favourite')!.enabled) fail('a favourite can be added twice');

  app()!.activate_action('preferences', null);
  await until('the preferences', () => window.visibleDialog !== null);
  const setting = await (async () => {
    for (let n = 0; n < 50; n++, await sleep(100)) {
      const row = all(window.visibleDialog!, Adw.ComboRow).find(
        ({ title }) => title === _('Archive chats by themselves'),
      );
      if (row) return row;
    }
    throw new Error('never: the setting');
  })();
  if (setting.selected !== 2) fail(`the setting is choice ${setting.selected}`);
  setting.grab_focus();
  await sleep(900);
  shoot(window, '6-preferences');
}

if (!GLib.getenv('XDG_DATA_HOME')?.startsWith(GLib.get_tmp_dir())) {
  console.log('FAIL: XDG_DATA_HOME is not a temporary directory');
  imports.system.exit(1);
}
seed();
drive()
  .catch((error: unknown) => {
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) shoot(window, 'failed');
    fail(String(error));
  })
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: favourites, undo, the archive by itself (${width} px)`);
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
