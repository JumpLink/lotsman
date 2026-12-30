/**
 * The model list in groups (issue #597) with 450 synthetic models, through the real `LotsmanChat`.
 *
 * It measures the longest time the main loop was held, by a timer that should run every millisecond, while
 * the list opens, the largest group unfolds and a search finds all 450, beside what one go over all rows
 * costs (the flat list until then). And it checks: every group and model can be reached, rows and the search
 * are 44 px high, the search field stays where it is however few are found, nothing is wider than the window, the arrow keys walk from the search through the groups,
 * Enter in the search picks nothing, a press on a row picks that model. Exits 1 on a failure.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/model-list.ts --app gjs --outfile app/dist/model-list.gjs.mjs
 * PROBE_WIDTH=360 LOTSMAN_PROBE_SHOT=/tmp/models LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run app/dist/model-list.gjs.mjs
 * ```
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{list,open,search,none}.png`.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionConfigOption } from '@lotsman/acp/types';
import { _, standInCommand } from '@lotsman/core';
import { createSessionStore, newSession, withReported } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { boxedList, choiceRow } from '../../../packages/widget/src/menu-rows.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { calibratePointer, paintWindow, pointerDo, pointerInput } from './lib/pointer.ts';

/** What one frame has at 60 Hz. */
const FRAME_MS = 16.7;
const KEY = { down: '0xff54', enter: '0xff0d', tab: '0xff09' };

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failed = true;
  printerr(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
}

/** The longest the main loop was held during `act` and `ms` after it. */
async function heldMs(act: () => void, ms: number): Promise<number> {
  let last = GLib.get_monotonic_time();
  let longest = 0;
  const timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2, () => {
    const now = GLib.get_monotonic_time();
    longest = Math.max(longest, (now - last) / 1000);
    last = now;
    return GLib.SOURCE_CONTINUE;
  });
  await pause(20);
  longest = 0;
  act();
  await pause(ms);
  GLib.source_remove(timer);
  return longest;
}

const commandDone = (argv: string[]): Promise<void> =>
  new Promise((resolve) => {
    const process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
    process.wait_async(null, () => resolve());
  });

/** Scroll the list so that `widget` is on top. */
function scrollTo(widget: Gtk.Widget): void {
  const scroller = widget.get_ancestor(Gtk.ScrolledWindow.$gtype) as Gtk.ScrolledWindow | null;
  const [ok, bounds] = scroller ? widget.compute_bounds(scroller) : [false, null];
  if (scroller && ok && bounds) scroller.vadjustment.value += bounds.origin.y - 12;
}

/** The middle one of three runs, `after` each of which everything is put back: other programs run here as well. */
async function ofThree(act: () => void, ms: number, after: () => Promise<void> | void): Promise<number> {
  const runs: number[] = [];
  for (let run = 0; run < 3; run++) {
    runs.push(await heldMs(act, ms));
    await after();
  }
  return runs.sort((a, b) => a - b)[1]!;
}

function all<T extends Gtk.Widget>(root: Gtk.Widget, is: (widget: Gtk.Widget) => widget is T): T[] {
  if (!root.get_mapped()) return [];
  const found = is(root) ? [root] : [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) found.push(...all(c, is));
  return found;
}
const isRow = (w: Gtk.Widget): w is Adw.ActionRow => w instanceof Adw.ActionRow;
const isGroup = (w: Gtk.Widget): w is Adw.ExpanderRow => w instanceof Adw.ExpanderRow;
const isPopover = (w: Gtk.Widget): w is Gtk.Popover => w instanceof Gtk.Popover;
const isSearch = (w: Gtk.Widget): w is Gtk.SearchEntry => w instanceof Gtk.SearchEntry;
/** The model rows: an expander's own head is an action row too, and has the group's title. */
const models = (root: Gtk.Widget): Adw.ActionRow[] => {
  const heads = new Set(all(root, isGroup).map(({ title }) => title));
  return all(root, isRow).filter(({ title }) => !heads.has(title));
};

const FAMILIES = ['Heron', 'Otter', 'Lynx', 'Marten', 'Plover', 'Stoat', 'Wren', 'Ibex'];
const offer = (provider: string, title: string, count: number, free = 0) =>
  Array.from({ length: count }, (_none, n) => {
    const family = FAMILIES[n % FAMILIES.length]!;
    const isFree = n < free;
    return {
      value: `${provider}/${family.toLowerCase()}-${n}${isFree ? '-free' : ''}`,
      name: `${title} / ${family} ${n}${n % 5 === 4 ? ' Preview Extended Thinking' : ''}`,
    };
  });
const offered = [
  ...offer('northwind', 'Northwind', 5, 2),
  ...offer('harbour', 'Harbour', 412),
  ...offer('lantern', 'Lantern', 24),
  ...offer('local', 'On This Computer', 9),
];
const options = [
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: offered[7]!.value,
    options: offered,
  },
] as unknown as SessionConfigOption[];

initI18n();
Adw.init();
installWidgetCss();
const loop = new GLib.MainLoop(null, false);
const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');

void (async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-model-list-'));
  const store = createSessionStore(join(dir, 'sessions.json'));
  const at = '2026-10-01T12:00:00.000Z';
  const agent = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
  store.create(
    withReported(newSession({ id: 'ses_probe', agent: agent.id, cwd: dir, title: 'Fixture', at }), {
      model: offered[7]!.value,
    }),
  );
  const picked: string[] = [];
  const chat = new LotsmanChat({
    agent,
    agentSource: 'host',
    newChat: null,
    configCache: { read: () => options, write: () => undefined },
    recentModels: () => [offered[7]!.value, offered[1]!.value, offered[430]!.value, 'gone/model'],
    saveWanted: (_id, wanted) => void picked.push(wanted.model ?? ''),
  });
  const window = new Adw.Window({ defaultWidth: width, defaultHeight: 740, content: chat });
  window.present();
  chat.open(store.get('ses_probe')!);
  await pause(700);
  const shoot = async (name: string): Promise<void> => {
    await pause(400);
    const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
    if (!prefix) return;
    // A popover is a surface of its own, so a wide window is taken off the monitor.
    const script = pointerInput?.replace(/[^/]*$/, 'window-shot.js');
    if (width >= 600 && script) await commandDone(['gjs', '-m', script, 'capture', `${prefix}-${name}.png`]);
    else paintWindow(window, `${prefix}-${name}.png`);
  };
  const search = (): Gtk.SearchEntry => all(window, isSearch)[0]!;
  const focused = (): string => {
    const at = window.get_focus();
    return at instanceof Adw.ActionRow ? at.title : (at?.constructor.name ?? 'nothing');
  };

  // The way it was: every row of the list in one go.
  const flat = GLib.get_monotonic_time();
  const list = boxedList();
  for (const { name } of offered) list.append(choiceRow(name, null, false));
  const flatMs = (GLib.get_monotonic_time() - flat) / 1000;

  if (pointerInput && !(await calibratePointer(window))) throw new Error('no injected input arrives');
  const shut = async (): Promise<void> => {
    // The sheet of a narrow window, the popover of a wide one.
    window.visibleDialog?.force_close();
    for (const popover of all(window, isPopover)) popover.popdown();
    await pause(350);
  };
  const quiet = await heldMs(() => undefined, 300);
  // The same menu with three rows on it: what opening one costs without any model.
  const sheet = await ofThree(() => void chat.openComposerMenu('mode'), 500, shut);
  const opening = await ofThree(() => void chat.openModelDropdown(), 500, shut);
  chat.openModelDropdown();
  await pause(500);
  // Wide, the list is a page behind the first one.
  const way = all(window, isRow).find(({ title }) => title === _('Model'));
  if (all(window, isSearch).length === 0) way?.activate();
  await pause(700);
  check('the list is on screen', all(window, isSearch).length === 1);
  const groups = all(window, isGroup);
  check(
    'one row per provider',
    groups.length === 4,
    groups.map(({ title }) => title),
  );
  check(
    'only the small one is open',
    groups.map(({ expanded }) => expanded).join() === 'true,false,false,false',
  );
  const tops = models(window)
    .slice(0, 3)
    .map(({ title }) => title);
  check('in use and recent on top, a gone one not', tops.join() === 'Lynx 2,Otter 1,Stoat 13', tops);
  printerr(`     top: ${tops.join(' | ')}`);
  await shoot('list');

  const query = async (text: string): Promise<void> => {
    search().text = text;
    await pause(400);
  };
  const searching = await ofThree(
    () => void (search().text = '-'),
    500,
    () => query(''),
  );
  await query('-');
  const narrowing = await ofThree(
    () => void (search().text = 'lynx'),
    500,
    () => query('-'),
  );
  await query('');

  // From the lower edge, on which the sheet and the popover stand: a popover's own top moves with its height.
  const fromBelow = (): number => {
    const surface = search().get_native() as unknown as Gtk.Widget;
    return Math.round(surface.get_height() - search().compute_bounds(surface)[1].origin.y);
  };
  const places = [fromBelow()];
  for (const text of ['-', 'lantern lynx', 'nothing like it', 'lantern lynx', '']) {
    await query(text);
    places.push(fromBelow());
  }
  printerr(`     the search field, px from the lower edge: ${places.join(', ')}`);
  check('the search field stays where it is: many, three, none', new Set(places).size === 1, places);

  const large = groups.find(({ title }) => title === 'Harbour')!;
  const unfolding = await heldMs(() => void (large.expanded = true), 700);
  check('the opened group has its first models', models(large).length === 51, models(large).length);
  scrollTo(large);
  await shoot('open');
  const more = (): Adw.ActionRow =>
    models(window).find(({ title }) => title.startsWith('Show ') || title.endsWith(' weitere zeigen'))!;
  const showingAll = await heldMs(() => more().activate(), 2000);
  check('and all of them after one press', models(large).length === 412, models(large).length);
  const rowHeights = [...models(window), ...groups, search()].map((widget) => widget.get_height());
  check('everything to press is 44 px high', Math.min(...rowHeights) >= 44, Math.min(...rowHeights));
  const wide = all(window, isRow).filter((row) => row.get_width() > width);
  check('no row is wider than the window', wide.length === 0, wide.length);

  const searchingOpen = await heldMs(() => void (search().text = '-'), 600);
  check('of a search, the first are there', models(window).length === 51, models(window).length);
  more().activate();
  await pause(1800);
  check('and the rest behind the last row', models(window).length === 450, models(window).length);
  await query('lantern lynx');
  check(
    'and finds by all words',
    models(window).every(({ title }) => title.startsWith('Lynx')),
  );
  await shoot('search');
  search().text = 'nothing like it';
  await pause(400);
  check('nothing found is said', models(window).length === 0);
  await shoot('none');
  search().text = '';
  await pause(400);
  check('without a search the groups are back', all(window, isGroup).length === 4);
  large.expanded = false;
  await pause(500);

  printerr(`     450 rows in one go: ${flatMs.toFixed(0)} ms, before they are laid out`);
  const measured = { quiet, sheet, opening, searching, narrowing, unfolding, showingAll, searchingOpen };
  for (const [what, ms] of Object.entries(measured))
    printerr(`     ${what}: main loop held ${ms.toFixed(1)} ms at most`);
  for (const [what, ms] of Object.entries({ unfolding, searching, narrowing }))
    check(`${what} holds no frame`, ms < FRAME_MS, ms);

  if (pointerInput) {
    const seen: string[] = [];
    const watch = window.connect('notify::focus-widget', () => void seen.push(focused()));
    // The first key of a new input device is lost, so each round begins with Shift.
    const keys = (...codes: string[]) => pointerDo(...['0xffe1', ...codes].flatMap((code) => ['key', code]));
    search().grab_focus();
    await keys(...Array.from({ length: 13 }, () => KEY.down));
    window.disconnect(watch);
    printerr(`     down: ${seen.join(' > ')}`);
    check(
      'the arrow keys reach every group',
      ['Harbour', 'Lantern', 'On This Computer'].every((t) => seen.includes(t)),
    );
    search().grab_focus();
    await pointerDo('key', '0xffe1', 'type', 'lantern lynx', 'key', KEY.enter);
    check(
      'Enter in the search picks nothing',
      picked.length === 0 && all(window, isSearch).length === 1,
      picked,
    );
    check('and goes to the first result', focused().startsWith('Lynx'), focused());
    await keys(KEY.enter);
    await pause(400);
    check(
      'Enter on a row picks that model',
      picked.length === 1 && picked[0]!.startsWith('lantern/lynx'),
      picked,
    );
  } else printerr('skip the keys: LOTSMAN_PROBE_INPUT is not set');

  await chat.shutdown();
  rmSync(dir, { recursive: true, force: true });
  printerr(failed ? 'FAILED' : 'all passed');
  loop.quit();
})().catch((error: unknown) => {
  printerr(String(error), error instanceof Error ? error.stack : '');
  failed = true;
  loop.quit();
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
