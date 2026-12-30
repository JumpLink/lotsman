/**
 * What an agent shows (ADR 0065) on the real `TranscriptView`: how it looks among answers, and what must hold.
 *
 * - `LOTSMAN_PROBE_WIDTH` (360) and `LOTSMAN_PROBE_HEIGHT` (1500): the window.
 * - `LOTSMAN_PROBE_TEXT` (1): the text size, 1.5 for large text.
 * - `PROBE_DARK=1`: the dark style. High contrast: `ADW_DEBUG_HIGH_CONTRAST=1`.
 * - `LOTSMAN_PROBE_SHOT=<file.png>`: a picture of the first case, with `LOTSMAN_PROBE_SHOW=charts` of the charts,
 *   with `tables` of the same as tables.
 *
 * Cases: every kind but charts is drawn and in its place between two answers; a call's row becomes what it showed; the
 * window never gets wider; roles and names for a screen reader; a hostile text stays text; one of a newer
 * version is its text; nothing is drawn while it rests; a chart becomes its table and
 * comes back; a card under the same agent's words has no caption. Exits 1 when a case fails.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/fragments.ts --app gjs --outfile /tmp/fr.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 900x1600 -- gjs -m /tmp/fr.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { checkFragment, fragmentText } from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

// Reached past the barrel on purpose: the probe measures the view itself.
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
installWidgetCss();
if (GLib.getenv('PROBE_DARK') === '1')
  Adw.StyleManager.get_default().colorScheme = Adw.ColorScheme.FORCE_DARK;
const settings = Gtk.Settings.get_default()!;
settings.gtkXftDpi = Math.round(96 * 1024 * Number(GLib.getenv('LOTSMAN_PROBE_TEXT') ?? '1'));

const WIDTH = Number(GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360');
const HEIGHT = Number(GLib.getenv('LOTSMAN_PROBE_HEIGHT') ?? '1500');
const SHOT = GLib.getenv('LOTSMAN_PROBE_SHOT');
const AT = '2026-12-01T10:00:00.000Z';
const loop = new GLib.MainLoop(null, false);

let failures = 0;
function check(name: string, ok: boolean, detail: unknown): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name}: ${String(detail)}`);
  if (!ok) failures += 1;
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
function* descendants(root: Gtk.Widget): Generator<Gtk.Widget> {
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    yield child;
    yield* descendants(child);
  }
}
const withClass = (root: Gtk.Widget, name: string): Gtk.Widget[] =>
  [...descendants(root)].filter((each) => each.has_css_class(name));

const say = (text: string): TranscriptEntry => ({ kind: 'agent', text, at: AT });
const ask = (text: string): TranscriptEntry => ({ kind: 'user', text, at: AT, prompt: true });
function show(id: string, value: unknown): TranscriptEntry {
  const checked = checkFragment(value);
  if (!checked.ok) throw new Error(checked.problems.join('\n'));
  const { fragment } = checked;
  return {
    kind: 'agent',
    text: `\n\n${fragmentText(fragment)}\n\n`,
    at: AT,
    toolCallId: id,
    fragment: { id, data: fragment },
  };
}

const TRIP = {
  title: 'Three nights by the sea',
  summary: 'The trip costs about 410 €, more than half of it for the room.',
  blocks: [
    {
      kind: 'figures',
      items: [
        { label: 'Total', value: '410 €', note: 'two people' },
        { label: 'Per person and night', value: '68 €' },
        { label: 'By train', value: '3 h 20 min', note: 'one change' },
      ],
    },
    {
      kind: 'table',
      columns: ['Room', 'Nights', 'Price'],
      rows: [
        ['Harbour view', 3, 240],
        ['Garden, with breakfast', 3, 285],
        ['Attic', 3, 195],
      ],
    },
  ],
};
const RELEASE = {
  title: 'Where the release stands',
  summary: 'Two of three parts are done. The packages wait for the tests on the second runtime.',
  blocks: [
    {
      kind: 'progress',
      items: [
        { label: 'Translations', value: 100 },
        { label: 'Tests on the second runtime, which take the longest', value: 1240, max: 2210 },
        { label: 'Packages', value: 0, max: 4 },
      ],
    },
    { kind: 'text', text: 'What is **left**:\n\n- sign the packages\n- write the notes, see `CHANGELOG.md`' },
    {
      kind: 'table',
      columns: ['Part', 'Owner', 'What to do next'],
      rows: [
        [
          'Notes',
          'nobody yet',
          'Collect what changed since the last release and leave out what nobody sees.',
        ],
        ['Packages', 'the build', 'Starts by itself when the tests are green.'],
      ],
    },
  ],
};
const COSTS = {
  title: 'Where the money goes',
  summary: 'The room is by far the largest part, and by train you save half of the way.',
  blocks: [
    {
      kind: 'chart',
      type: 'bar',
      unit: '€',
      labels: ['Room', 'Train', 'Food', 'Ferry'],
      series: [{ name: 'Cost', values: [240, 98, 72, 18.5] }],
    },
    {
      kind: 'chart',
      type: 'bar',
      unit: 'min',
      labels: ['To the harbour, with two changes', 'From the harbour to the island'],
      series: [
        { name: 'By train', values: [200, 45] },
        { name: 'By car', values: [260, 45] },
      ],
    },
  ],
};
const COURSE = {
  title: 'How the tests grew',
  summary: 'They doubled since spring; the time they take grew more slowly.',
  blocks: [
    {
      kind: 'chart',
      type: 'line',
      labels: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August'],
      series: [
        { name: 'Core', values: [820, 900, 1100, 1180, 1500, 1900, 2150, 2400] },
        { name: 'Widget', values: [300, 340, 420, 640, 700, 910, 980, 1010] },
        { name: 'App', values: [610, 600, 640, 700, 690, 720, 800, 860] },
        { name: 'Devices', values: [40, 60, 90, 140, 150, 210, 320, 330] },
      ],
    },
    {
      kind: 'chart',
      type: 'line',
      unit: '°C',
      labels: Array.from({ length: 48 }, (_, i) => `${String(i % 24).padStart(2, '0')}:00`),
      series: [
        {
          name: 'Outside',
          values: Array.from({ length: 48 }, (_, i) => Math.round(80 * Math.sin(i / 7.6 - 2)) / 10),
        },
      ],
    },
  ],
};
const HOSTILE = {
  title: '<b>not bold</b> & "quoted"',
  summary: `<span size="xx-large">large</span> ${'W'.repeat(300)}`,
  blocks: [
    {
      kind: 'figures',
      items: Array.from({ length: 8 }, (_, i) => ({
        label: `<i>${'x'.repeat(70)}`,
        value: `${i}`.repeat(40),
      })),
    },
    { kind: 'table', columns: ['W'.repeat(80), '<u>b</u>'], rows: [['&amp;', 'y'.repeat(200)]] },
    { kind: 'progress', items: [{ label: 'W'.repeat(80), value: 123456789.25, max: 987654321.5 }] },
    ...['bar', 'line'].map((type) => ({
      kind: 'chart',
      type,
      unit: 'W'.repeat(12),
      labels: ['W'.repeat(80), '<b>b</b>', '&amp;'],
      series: ['W'.repeat(40), '<i>', '&'].map((name, i) => ({ name, values: [-1e15, 0, 1e15 / (i + 1)] })),
    })),
  ],
};

/** What a picture of its own is taken of (`LOTSMAN_PROBE_SHOW=charts`). */
const CHARTS: TranscriptEntry[] = [
  ask('And how did it go?'),
  say('I added up the bills and looked at the last months.'),
  show('c1', COSTS),
  show('c2', COURSE),
];

async function stage(entries: readonly TranscriptEntry[], streaming = false) {
  const view = new TranscriptView({});
  view.setAgentName('Agent');
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: HEIGHT, content: view.widget });
  window.present();
  view.setEntries([]);
  view.setStreaming(streaming);
  view.appendEntries(entries);
  await pause(600);
  return { view, window };
}

function shoot(window: Gtk.Window, file: string): void {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(file);
}

async function main(): Promise<void> {
  {
    const { view, window } = await stage([
      ask('What would three nights by the sea cost? And where is the release?'),
      say('I compared three rooms in the same street and took the train at noon.'),
      show('c1', TRIP),
      say('The attic is cheaper, but has no window to the sea. For the release:'),
      show('c2', RELEASE),
      say('Shall I book the first one?'),
    ]);
    if (SHOT && !GLib.getenv('LOTSMAN_PROBE_SHOW')) shoot(window, SHOT);
    const cards = withClass(view.widget, 'lotsman-fragment');
    check('both are drawn', cards.length === 2, `${cards.length} cards`);
    check('the window keeps its width', window.get_width() === WIDTH, `${window.get_width()}px`);
    const bars = [...descendants(view.widget)].filter((each) => each instanceof Gtk.LevelBar);
    check('every bar is there', bars.length === 3, bars.length);
    const roles = new Set(cards.flatMap((card) => [...descendants(card)].map((each) => each.accessibleRole)));
    const { HEADING, TABLE, LIST, LIST_ITEM, METER } = Gtk.AccessibleRole;
    const missing = Object.entries({ HEADING, TABLE, LIST, LIST_ITEM, METER }).filter(
      ([, role]) => !roles.has(role),
    );
    check('roles', missing.length === 0, `missing: ${missing.map(([name]) => name).join() || 'none'}`);
    // The scroll bar of any chat that is longer than its window takes 2.5 s to fade out.
    await pause(3000);
    let frames = 0;
    window.get_frame_clock()?.connect('after-paint', () => void frames++);
    await pause(1500);
    check('nothing is drawn while it rests', frames === 0, `${frames} frames in 1.5 s`);
    window.destroy();
  }

  {
    const { view, window } = await stage(CHARTS);
    if (SHOT && GLib.getenv('LOTSMAN_PROBE_SHOW') === 'charts') shoot(window, SHOT);
    const heads = withClass(view.widget, 'lotsman-answer-head').length;
    check('a card under the same agent’s words has no caption of its own', heads === 1, `${heads} captions`);
    const copies = withClass(view.widget, 'lotsman-fragment').flatMap((card) =>
      withClass(card, 'lotsman-md-copy'),
    );
    const small = copies.filter((each) => each.get_width() < 44 || each.get_height() < 44);
    const hit = copies.filter((each) => {
      const [, area] = each.compute_bounds(view.widget);
      const picked = view.widget.pick(
        area.get_x() + area.get_width() / 2,
        area.get_y() + area.get_height() / 2,
        Gtk.PickFlags.DEFAULT,
      );
      return picked === each || picked?.is_ancestor(each);
    });
    check(
      'each card has a copy button of 44 px',
      copies.length === 2 && small.length === 0 && hit.length === 2,
      copies.length,
    );
    const all = [...descendants(view.widget)];
    const plots = all.filter(
      (each) => each.accessibleRole === Gtk.AccessibleRole.IMG && each.has_css_class('lotsman-chart'),
    );
    check('every chart is there', plots.length === 4, plots.length);
    check('the window keeps its width with charts', window.get_width() === WIDTH, `${window.get_width()}px`);
    const buttons = withClass(view.widget, 'lotsman-chart-switch') as Gtk.Button[];
    const button = buttons[0]!;
    const face = button.child as Adw.ButtonContent;
    const tables = (): number =>
      withClass(view.widget, 'lotsman-fragment-table').filter((each) => each.get_mapped()).length;
    const before = [tables(), face.label, button.get_height()];
    button.emit('clicked');
    await pause(300);
    const during = [tables(), plots[0]!.get_mapped(), face.label];
    button.emit('clicked');
    await pause(300);
    const after = [tables(), plots[0]!.get_mapped(), face.label];
    check(
      'a chart is a table and a chart again',
      JSON.stringify([before, during, after]) ===
        JSON.stringify([
          [0, 'Show as table', 44],
          [1, false, 'Show as chart'],
          [0, true, 'Show as table'],
        ]),
      JSON.stringify([before, during, after]),
    );
    if (SHOT && GLib.getenv('LOTSMAN_PROBE_SHOW') === 'tables') {
      for (const each of buttons) each.emit('clicked');
      await pause(300);
      shoot(window, SHOT);
    }
    await pause(3000);
    let frames = 0;
    window.get_frame_clock()?.connect('after-paint', () => void frames++);
    await pause(1500);
    check('no chart is drawn while it rests', frames === 0, `${frames} frames in 1.5 s`);
    window.destroy();
  }

  {
    const call = (status: string, title?: string): TranscriptEntry => ({
      kind: 'tool',
      text: `${title ?? ''} — ${status}`,
      at: AT,
      toolCallId: 'c1',
      tool: { status, ...(title ? { title } : {}) },
    });
    const other: TranscriptEntry = { ...call('in_progress', 'List files'), toolCallId: 'c9' };
    const { view, window } = await stage([ask('Show it'), call('in_progress', 'my-app: show'), other], true);
    const rows = () => withClass(view.widget, 'lotsman-tool-row').length;
    const before = rows();
    view.appendEntries([call('completed'), show('c1', TRIP)]);
    await pause(500);
    const cards = withClass(view.widget, 'lotsman-fragment');
    check(
      'the row of a call becomes what it showed',
      before === 2 && rows() === 1 && cards.length === 1,
      `${before} rows, then ${rows()}`,
    );
    const row = withClass(view.widget, 'lotsman-tool-row')[0]!;
    const [, below] = row.compute_bounds(view.widget);
    const [, card] = cards[0]!.compute_bounds(view.widget);
    const gap = below.get_y() - card.get_y() - card.get_height();
    check('the row under it keeps its distance', gap >= 14, `${gap.toFixed(0)}px`);
    window.destroy();
  }

  for (const text of [1, 1.5]) {
    const dpi = settings.gtkXftDpi;
    settings.gtkXftDpi = Math.round(96 * 1024 * text);
    const { view, window } = await stage([ask('Show it'), show('c1', HOSTILE)]);
    const least = view.scroller.measure(Gtk.Orientation.HORIZONTAL, -1)[0];
    check(`the longest words fit 360px at ${text}× text`, least <= 360, `needs ${least}px`);
    const words = [...descendants(view.widget)].flatMap((each) =>
      each instanceof Gtk.Label ? [each.get_text()] : [],
    );
    check(
      'markup in a text stays text',
      words.includes('<b>not bold</b> & "quoted"') && words.includes('<u>b</u>'),
      words.length,
    );
    window.destroy();
    settings.gtkXftDpi = dpi;
  }

  {
    const newer = { ...show('c1', TRIP), fragment: { id: 'c1', data: { v: 2, kind: 'page' } } };
    const { view, window } = await stage([ask('Show it'), newer]);
    const tables = withClass(view.widget, 'lotsman-md-card').length;
    check(
      'one of a newer version is its text',
      withClass(view.widget, 'lotsman-fragment').length === 0 && tables === 1,
      `${tables} table`,
    );
    window.destroy();
  }
}

main()
  .catch((error: unknown) => check('the probe runs to its end', false, String(error)))
  .finally(() => {
    print(failures === 0 ? '\nall cases passed' : `\n${failures} case(s) failed`);
    loop.quit();
  });
// Not `run()`: after a top-level await that would block the promise queue it runs in.
await loop.runAsync();
imports.system.exit(failures === 0 ? 0 : 1);
