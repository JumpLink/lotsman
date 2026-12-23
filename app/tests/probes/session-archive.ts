/**
 * Archive, find, bring back, tidy up and delete in the real window (ADR 0055), over a store of synthetic
 * sessions the probe writes itself, with the stand-in agent. It also looks into every file of the profile
 * after the delete: the id must be nowhere.
 *
 * The app's own `main.ts` runs here, so the store, the session host and the list are the real ones. With
 * `lotsman listen` of the same profile running beside it, the same steps go over the host's link. Every XDG
 * directory must point at an empty one; the probe refuses to run on a person's.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/session-archive.ts --app gjs --profile development --outfile /tmp/session-archive.gjs.mjs
 * d=$(mktemp -d); export XDG_DATA_HOME=$d/data XDG_CONFIG_HOME=$d/config XDG_STATE_HOME=$d/state XDG_CACHE_HOME=$d/cache
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/session-archive LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_CWD=$d \
 *   <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run /tmp/session-archive.gjs.mjs
 * ```
 *
 * `PROBE_MANY=1500` adds that many archived sessions and prints how long the list, the archive and a search take.
 */
import type Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { createSessionStore, newSession, type TranscriptEntry } from '@lotsman/session';

import { sessionsFile } from '../../src/core/paths.ts';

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
const labels = (root: Gtk.Widget): string[] => all(root, Gtk.Label).map((label) => label.label);
const shows = (root: Gtk.Widget, text: string): boolean => labels(root).some((label) => label.includes(text));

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

/** Wait until it holds; a wait that runs out is a failure and ends the probe. */
async function until(what: string, holds: () => boolean, withinMs = 6000): Promise<number> {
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
  readonly _searchBar: Gtk.SearchBar;
  readonly _searchEntry: Gtk.SearchEntry;
  readonly _archivedBanner: Adw.Banner;
  readonly _chatHost: Adw.Bin;
}

const file = sessionsFile();

function seed(): void {
  const store = createSessionStore(file);
  const add = (id: string, title: string, daysAgo: number, said: string, more: object = {}): void => {
    const at = new Date(Date.now() - daysAgo * DAY).toISOString();
    const turns: TranscriptEntry[] = [
      { kind: 'user', text: title, at, sessionId: id, prompt: true },
      { kind: 'agent', text: said, at, sessionId: id },
    ];
    store.create({
      ...newSession({ id, agent: 'stand-in', cwd: GLib.getenv('LOTSMAN_APP_CWD') ?? '/tmp', title, at }),
      turns,
      ...more,
    });
  };
  add('ses_probe_garden', 'Plan the garden', 0.01, 'Beans go along the fence.');
  add('ses_probe_beds', 'Measure the beds', 0.02, 'Each bed is two metres long.', {
    parent: 'ses_probe_garden',
  });
  add(
    'ses_probe_recipe',
    'A recipe for bread',
    0.05,
    'Knead the dough and let it rest in a warm lighthouse.',
  );
  add('ses_probe_letter', 'Write a letter', 1, 'Dear neighbour, the hedge is trimmed.');
  add('ses_probe_boat', 'Repair the boat', 20, 'The keel needs new paint.');
  add('ses_probe_shelf', 'Build a shelf', 40, 'Four boards and eight screws.');
  add('ses_probe_songs', 'Collect songs for the choir', 100, 'Start with a round in three parts.');
  const filler = 'A line that says nothing of importance about anything at all. '.repeat(40);
  for (let n = 0; n < many; n++) {
    const at = new Date(Date.now() - (30 + n / 10) * DAY).toISOString();
    add(
      `ses_probe_many_${n}`,
      `Old session number ${n}`,
      30 + n / 10,
      `${filler}${n % 100 === 7 ? 'zeppelin' : ''}`,
      {
        archivedAt: at,
      },
    );
  }
}

/** Every file of the profile that holds `text`, in its name or inside. */
function holding(text: string): string[] {
  const found: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (name.includes(text)) found.push(path);
      if (statSync(path).isDirectory()) walk(path);
      else if (readFileSync(path, 'utf8').includes(text)) found.push(path);
    }
  };
  for (const key of ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME']) {
    const dir = GLib.getenv(key)!;
    if (existsSync(dir)) walk(dir);
  }
  return found;
}

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()! as unknown as Adw.ApplicationWindow & Parts;
  const { _split: split, _sidebarNav: nav, _chatHost: chat, _archivedBanner: banner } = window;
  const rowsIn = (page: Gtk.Widget): Gtk.ListBoxRow[] => all(page, Gtk.ListBoxRow);
  const rowOf = (text: string, page: Gtk.Widget = window._listPage) =>
    rowsIn(page).find((row) => labels(row)[0] === text);
  const act = (name: string, id: string, page: Gtk.Widget = window._listPage): void =>
    void all(page, Gtk.ListBox)[0]!.activate_action(`row.${name}`, GLib.Variant.new_string(id));
  const dialog = (): Adw.Dialog | null => window.visibleDialog;
  const button = (root: Gtk.Widget, text: string): Gtk.Button | undefined =>
    all(root, Gtk.Button).find((one) => one.label === text || labels(one).includes(text));
  const open = (row: Gtk.ListBoxRow): void => {
    (row.get_parent() as Gtk.ListBox).emit('row-activated', row);
  };
  const archivedOnDisk = (id: string) => createSessionStore(file).get(id)?.archivedAt !== undefined;

  await until('the list', () => rowOf('Plan the garden') !== undefined);
  await sleep(1200);
  shoot(window, '1-list');
  if (many === 0 && shows(window._listPage, 'Archived')) fail('there is a way to an archive that is empty');

  act('archive', 'ses_probe_garden');
  if (rowOf('Plan the garden')) fail('the row waits for the host');
  await until('the toast', () => shows(window, 'Session archived'));
  if (!archivedOnDisk('ses_probe_garden')) fail('the store does not say so');
  if (rowOf('Measure the beds')) fail('what it started stayed in the list');
  await sleep(500);
  shoot(window, '2-archived');
  button(window, 'Undo')!.emit('clicked');
  await until('it is back', () => rowOf('Plan the garden') !== undefined);
  await until('the store says so too', () => !archivedOnDisk('ses_probe_garden'));

  act('archive', 'ses_probe_garden');
  act('archive', 'ses_probe_recipe');
  await until('both gone', () => archivedOnDisk('ses_probe_garden') && archivedOnDisk('ses_probe_recipe'));
  await sleep(300);
  const opening = Date.now();
  button(window._listPage, 'Archived')!.emit('clicked');
  await until('the archive', () => rowOf('Plan the garden', window._archivePage) !== undefined);
  if (many)
    console.log(
      `archive opened after ${Date.now() - opening} ms, ${rowsIn(window._archivePage).length} rows`,
    );
  await sleep(600);
  shoot(window, '3-archive');

  open(rowOf('A recipe for bread', window._archivePage)!);
  await until('its transcript', () => shows(chat, 'warm lighthouse'));
  await until('the banner', () => banner.revealed);
  await sleep(400);
  button(banner, 'Unarchive')!.emit('clicked');
  await until('the banner’s button', () => !archivedOnDisk('ses_probe_recipe') && !banner.revealed);
  window.activate_action('archive', null);
  await until('the menu’s entry', () => archivedOnDisk('ses_probe_recipe'));
  await until('the page closed', () => !shows(chat, 'warm lighthouse'));
  await until(
    'its row',
    () => rowOf('A recipe for bread', window._archivePage) !== undefined || !split.collapsed,
  );
  open(rowOf('A recipe for bread', window._archivePage)!);
  await until('the banner again', () => banner.revealed);
  await sleep(500);
  shoot(window, '4-archived-session');
  const entry = all(chat, Gtk.TextView).find((view) => view.editable);
  if (!entry) throw new Error('nothing can be written in it');
  entry.buffer.text = 'And how long does it bake?';
  await sleep(200);
  all(chat, Gtk.Button)
    .find((one) => one.tooltipText?.startsWith('Send'))!
    .emit('clicked');
  await until('it is back in the list', () => !archivedOnDisk('ses_probe_recipe'));
  await until('the banner goes', () => !banner.revealed);
  if (split.collapsed) split.showContent = false;
  await sleep(400);
  if (rowOf('A recipe for bread', window._archivePage)) fail('it is still in the archive');
  nav.pop();
  await until('its row', () => rowOf('A recipe for bread') !== undefined);
  await sleep(500);

  window.activate_action('search', null);
  const entered = Date.now();
  window._searchEntry.text = 'fence';
  await until('found by what was written', () => rowOf('Plan the garden') !== undefined, 30_000);
  console.log(`search: first result after ${Date.now() - entered} ms`);
  if (!shows(rowOf('Plan the garden')!, 'Archived')) fail('the result does not say that it is archived');
  if (!shows(rowOf('Plan the garden')!, 'along the fence')) fail('the result does not show the message');
  if (!window._searchBar.searchModeEnabled) fail('the search is not open');
  await sleep(500);
  shoot(window, '5-search');
  if (many) {
    const all16 = Date.now();
    window._searchEntry.text = 'zeppelin';
    await until(
      'every one',
      () => rowsIn(window._listPage).length >= Math.min(60, Math.floor(many / 100)),
      60_000,
    );
    console.log(`search: every result after ${Date.now() - all16} ms`);
  }
  window._searchEntry.text = 'quasar';
  await until('nothing', () => shows(window._listPage, 'No results found'), 60_000);
  await sleep(400);
  shoot(window, '6-nothing');
  window._searchBar.searchModeEnabled = false;
  await until('the list again', () => rowOf('Write a letter') !== undefined);

  window.activate_action('tidy-up', null);
  await until('the dialog', () => dialog() !== null && shows(dialog()!, 'Repair the boat'));
  await sleep(700);
  shoot(window, '7-tidy');
  if (shows(dialog()!, 'Write a letter')) fail('it offers a session of yesterday');
  button(dialog()!, 'Archive 3')!.emit('clicked');
  await until('three went', () => archivedOnDisk('ses_probe_boat') && archivedOnDisk('ses_probe_songs'));
  await until('the rows', () => rowOf('Repair the boat') === undefined);
  await until('the toast says how many', () => shows(window, '3 sessions archived'));
  await sleep(600);
  shoot(window, '8-tidied');

  open(rowOf('Write a letter')!);
  await until('the letter', () => shows(chat, 'the hedge is trimmed'));
  if (holding('ses_probe_letter').length === 0) fail('the probe does not see the files');
  window.activate_action('delete', null);
  await until('the question', () => dialog() !== null);
  await sleep(150);
  shoot(window, '9-delete-asking');
  const yes = (): Gtk.Button => button(dialog()!, 'Delete')!;
  const asked = await until('the agent answered', () => yes().sensitive, 40_000);
  console.log(`delete: the agent answered after ${asked} ms`);
  await sleep(300);
  shoot(window, '10-delete');
  yes().emit('clicked');
  // Not by reading the profile in a loop: that leaves the window no time to do it.
  await until(
    'it says so',
    () => shows(window, 'Session deleted') || shows(window, 'Not everything'),
    15_000,
  );
  if (holding('ses_probe_letter').length > 0) fail(`still in ${holding('ses_probe_letter').join(', ')}`);
  await until('the page closed', () => !shows(chat, 'the hedge is trimmed'));
  if (split.collapsed && split.showContent) fail('it did not go back to the list');
  if (rowOf('Write a letter')) fail('its row is there');
  await sleep(5000);
  if (holding('ses_probe_letter').length > 0) fail(`it came back: ${holding('ses_probe_letter').join(', ')}`);
  shoot(window, '11-deleted');
  // The stand-in agent is not installed as far as its record says, so its copy was not deleted, and that is said.
  if (dialog()) button(dialog()!, 'Close')?.emit('clicked');
  await sleep(500);

  // One that works: the question says that it is stopped, and nothing it still writes brings it back. A new
  // chat, because `lotsman listen` does not know the stand-in agent of a stored one.
  window.activate_action('new-chat', null);
  await sleep(500);
  const again = all(chat, Gtk.TextView).find((view) => view.editable)!;
  again.buffer.text = 'Say it slowly';
  await sleep(200);
  all(chat, Gtk.Button)
    .find((one) => one.tooltipText?.startsWith('Send'))!
    .emit('clicked');
  const fresh = () =>
    createSessionStore(file)
      .heads()
      .find(({ id }) => !id.startsWith('ses_probe'))?.id;
  await until('it works', () => all(chat, Gtk.Button).some((one) => one.tooltipText?.startsWith('Stop')));
  await until('its session', () => fresh() !== undefined);
  const id = fresh()!;
  if (split.collapsed) split.showContent = false;
  await until('its row', () => rowOf('Say it slowly') !== undefined);
  act('archive', id);
  await until('it stays', () => shows(window, 'A session that works or waits for you stays'));
  if (archivedOnDisk(id)) fail('a working session was archived');
  split.showContent = true;
  window.activate_action('delete', null);
  await until('the question says it', () => dialog() !== null && shows(dialog()!, 'and is stopped'));
  await until('the answer', () => yes().sensitive, 40_000);
  await sleep(300);
  shoot(window, '12-delete-working');
  yes().emit('clicked');
  await until(
    'it says so',
    () => shows(window, 'Session deleted') || shows(window, 'Not everything'),
    15_000,
  );
  if (holding(id).length > 0) fail(`still in ${holding(id).join(', ')}`);
  await sleep(4000);
  if (holding(id).length > 0) fail(`it came back: ${holding(id).join(', ')}`);
  if (window.get_width() > Math.max(width, 360)) fail(`the window grew to ${window.get_width()} px`);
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
    console.log(failed ? 'FAILED' : `OK: archived, found, brought back, tidied up and deleted (${width} px)`);
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
