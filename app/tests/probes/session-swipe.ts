/**
 * The sidebar's swipe actions against the libpriel that is actually loaded: which bins wrap a row,
 * which action each side carries, and that a swipe reaches the same `row.*` handler as the menu.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/session-swipe.ts --app gjs --outfile /tmp/session-swipe.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x640 -- ./node_modules/.bin/gjsify run /tmp/session-swipe.gjs.mjs
 * ```
 *
 * Synthetic records only. The sides are fired through the bin's own `swipe.start` / `swipe.end`
 * widget actions (the gesture-free path, swipe-bin.md M15): the headless seat has no touch device.
 * `LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js` presses the Menu key for real.
 * `LOTSMAN_PROBE_SHOT=<path>` saves the list at rest as a PNG. Exits 1 when a case fails; a libpriel
 * without a swipe bin checks only that the rows are built as before.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { SessionRecord } from '@lotsman/session';

import { loadPriel } from '../../src/frontends/gui/priel.ts';
import { SessionList } from '../../src/frontends/gui/session-list.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name} — ${detail}`);
  if (!ok) failures += 1;
}

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

function record(id: string, title: string, minutesAgo: number): SessionRecord {
  const at = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  return {
    id,
    agent: 'stand-in',
    cwd: '/tmp/probe',
    principal: 'local',
    boundTo: null,
    createdAt: at,
    updatedAt: at,
    title,
    reattach: null,
    turns: [],
  };
}

const typeName = (widget: Gtk.Widget): string =>
  (widget.constructor as unknown as { $gtype: { name: string } }).$gtype.name;

/** The widget types from the row down to the content, first child each step. */
function chainOf(row: Gtk.Widget): string[] {
  const names: string[] = [];
  for (let widget = row.get_first_child(); widget && names.length < 6; widget = widget.get_first_child()) {
    names.push(typeName(widget));
  }
  return names;
}

function findSwipeBin(widget: Gtk.Widget | null): Gtk.Widget | null {
  for (let child = widget; child; child = child.get_next_sibling()) {
    if (typeName(child) === 'PrielSwipeBin') return child;
    const inner = findSwipeBin(child.get_first_child());
    if (inner) return inner;
  }
  return null;
}

async function main(): Promise<void> {
  const { kit, note } = await loadPriel();
  print(note);
  const fired: string[] = [];
  const interests: Record<string, 'main' | 'held' | 'subscribed' | null> = {
    main: 'main',
    free: null,
    held: 'held',
    told: 'subscribed',
  };
  const list = new SessionList({
    onOpen: () => {},
    priel: kit ?? undefined,
    onRename: (r) => fired.push(`rename:${r.id}`),
    interest: (id) => interests[id] ?? null,
    onHandOver: (r) => fired.push(`hand-over:${r.id}`),
    onSubscribe: (r) => fired.push(`subscribe:${r.id}`),
    shelf: {
      archive: (r) => fired.push(`archive:${r.id}`),
      unarchive: (r) => fired.push(`unarchive:${r.id}`),
      delete: (r) => fired.push(`delete:${r.id}`),
      favourite: (r, on) => void fired.push(`favourite:${r.id}:${on}`),
    },
  });
  list.setMainId('main');
  list.setSessions([
    record('main', 'Main session', 1),
    record('free', 'A session nobody watches', 2),
    record('held', 'A session the main one holds', 3),
    record('told', 'A session the main one waits for', 4),
  ]);

  const window = new Adw.Window({
    defaultWidth: 360,
    defaultHeight: 480,
    content: list.widget,
  });
  window.present();
  await pause(800);

  const listBox = findListBox(list.widget);
  const rows: Gtk.Widget[] = [];
  for (let row = listBox?.get_first_child() ?? null; row; row = row.get_next_sibling()) {
    if (row instanceof Gtk.ListBoxRow) rows.push(row);
  }
  check('rows built', rows.length === 4, `${rows.length} rows`);
  if (!kit?.newSwipeBin) {
    check(
      'no swipe bin without one in Priel',
      rows.every((row) => !findSwipeBin(row)),
      'none found',
    );
    return finish(window);
  }

  print(`chain of the free row: ${chainOf(rows[1]!).join(' > ')}`);
  const sides = rows.map((row) => {
    const bin = findSwipeBin(row) as unknown as {
      startAction: { actionName: string } | null;
      endAction: { actionName: string } | null;
    } | null;
    return bin ? `${bin.startAction?.actionName ?? '-'}|${bin.endAction?.actionName ?? '-'}` : 'none';
  });
  // The main session is not put away, so its side renames.
  const expected = [
    '-|row.rename',
    'row.hand-over|row.archive',
    '-|row.archive',
    'row.hand-over|row.archive',
  ];
  check('sides per row', sides.join() === expected.join(), sides.join(', '));

  for (const [index, side] of [
    [1, 'swipe.start'],
    [1, 'swipe.end'],
    [3, 'swipe.start'],
  ] as const) {
    findSwipeBin(rows[index]!)?.activate_action(side, null);
  }
  await pause(300);
  check(
    'a swipe reaches the menu’s handler',
    fired.join() === 'hand-over:free,archive:free,hand-over:told',
    fired.join(),
  );

  // Only the row at hand has a menu, and what it offers is asked as it opens.
  interface ContextBin extends Gtk.Widget {
    menuModel: object | null;
    popup(): void;
    popdown(): void;
  }
  const binOf = (index: number): ContextBin => rows[index]!.get_first_child() as ContextBin;
  const withMenu = (): string =>
    rows.map((_row, index) => (binOf(index).menuModel === null ? '-' : index)).join('');
  const wordsIn = (widget: Gtk.Widget): string[] => {
    const found: string[] = widget instanceof Gtk.Label && widget.get_mapped() ? [widget.label] : [];
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
      found.push(...wordsIn(child));
    return found;
  };
  const middleOf = (index: number): [number, number] => {
    const [, bounds] = rows[index]!.compute_bounds(listBox!);
    return [bounds.get_x() + bounds.get_width() / 2, bounds.get_y() + bounds.get_height() / 2];
  };
  const input = GLib.getenv('LOTSMAN_PROBE_INPUT');
  const real = async (...steps: string[]): Promise<void> => {
    const flags = GLib.SpawnFlags.SEARCH_PATH | GLib.SpawnFlags.DO_NOT_REAP_CHILD;
    const [, pid] = GLib.spawn_async(null, ['gjs', '-m', input!, ...steps], null, flags, null);
    await new Promise<void>((done) => GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid!, () => done()));
    await pause(300);
  };
  const said = (index: number): Promise<string[]> => {
    const closed = wordsIn(rows[index]!);
    binOf(index).popup();
    return pause(300).then(() => wordsIn(rows[index]!).slice(closed.length));
  };
  const start = withMenu();
  const press = [...controllersOf(listBox!)].find(
    (each) =>
      each instanceof Gtk.GestureClick &&
      each.get_button() === 0 &&
      each.propagationPhase === Gtk.PropagationPhase.CAPTURE,
  );
  const [x, y] = middleOf(1);
  (press as Gtk.GestureClick).emit('pressed', 1, x, y);
  check('a press gives its row a menu, and no other', start === '----' && withMenu() === '-1--', withMenu());
  const offered = await said(1);
  check('which opens with the row’s actions', offered.length >= 3, offered.join(', '));
  binOf(1).popdown();
  await pause(300);
  rows[2]!.grab_focus();
  if (input) {
    const closed = wordsIn(rows[2]!).length;
    // Shift first: the virtual keyboard is new, and its first key gets lost.
    await real('key', '0xffe1', 'key', '0xff67');
    const byKey = wordsIn(rows[2]!).slice(closed);
    check('the Menu key opens it for the focused row', byKey.length >= 3, byKey.join(', '));
    await real('key', '0xffe1', 'key', '0xff1b');
  } else {
    const key = [...controllersOf(listBox!)].find(
      (each) =>
        each instanceof Gtk.EventControllerKey && each.propagationPhase === Gtk.PropagationPhase.CAPTURE,
    );
    (key as Gtk.EventControllerKey).emit('key-pressed', 0xff67, 0, 0);
  }
  check('and only one row has one', withMenu() === '--2-', withMenu());

  return finish(window);
}

function* controllersOf(widget: Gtk.Widget): Generator<Gtk.EventController> {
  const all = widget.observe_controllers();
  for (let index = 0; index < all.get_n_items(); index++) yield all.get_item(index) as Gtk.EventController;
}

function findListBox(widget: Gtk.Widget | null): Gtk.ListBox | null {
  for (let child = widget; child; child = child.get_next_sibling()) {
    if (child instanceof Gtk.ListBox) return child;
    const inner = findListBox(child.get_first_child());
    if (inner) return inner;
  }
  return null;
}

async function finish(window: Gtk.Window): Promise<void> {
  const shot = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (shot) {
    const paintable = new Gtk.WidgetPaintable({ widget: window });
    await pause(300);
    const snapshot = new Gtk.Snapshot();
    paintable.snapshot(snapshot, window.get_width(), window.get_height());
    const node = snapshot.to_node();
    const renderer = window.get_renderer();
    if (node && renderer) renderer.render_texture(node, null).save_to_png(shot);
    print(`shot: ${shot}`);
  }
  // Not destroyed: without Priel the list-wide row popover is parented to the list, and disposing
  // the list then spins on "Tried to remove non-child" (the same trap `#rows` documents).
  window.hide();
  loop.quit();
}

main().catch((error: unknown) => {
  print(`FAILED  probe threw — ${error instanceof Error ? error.stack : String(error)}`);
  failures += 1;
  loop.quit();
});
// `run()` would hold the promise jobs `main` waits for, as this module is awaited itself.
await loop.runAsync();
if (failures > 0) imports.system.exit(1);
