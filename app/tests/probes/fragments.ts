/**
 * What an agent shows (ADR 0065) on the real `TranscriptView`: how it looks among answers, and what must hold.
 *
 * - `LOTSMAN_PROBE_WIDTH` (360) and `LOTSMAN_PROBE_HEIGHT` (1500): the window.
 * - `LOTSMAN_PROBE_TEXT` (1): the text size, 1.5 for large text.
 * - `PROBE_DARK=1`: the dark style. High contrast: `ADW_DEBUG_HIGH_CONTRAST=1`.
 * - `LOTSMAN_PROBE_SHOT=<file.png>`: a picture of the first case, with `LOTSMAN_PROBE_SHOW=charts` of the charts,
 *   with `tables` of the same as tables, with `buttons` of the answers,
 *   with `form` of a form, empty and sent, with
 *   `sliders` of sliders.
 * - `LOTSMAN_PROBE_LOCALE=<dir>`: only the numbers, in the language of the system, with the catalogues in this folder
 *   (`dev/i18n.sh compile` puts them in `app/dist/locale`; German: `LANGUAGE=de LC_ALL=de_DE.UTF-8`).
 *
 * Cases: every kind but charts is drawn and in its place between two answers; a call's row becomes what it showed; the
 * window never gets wider; roles and names for a screen reader; a hostile text stays text; one of a newer
 * version is its text; nothing is drawn while it rests; a chart becomes its table and
 * comes back; a card under the same agent's words has no caption; an answer is open, waiting, given or off, and is
 * given once. Exits 1 when a case fails.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/fragments.ts --app gjs --outfile /tmp/fr.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 900x1600 -- gjs -m /tmp/fr.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { checkFragment, fragmentText, shownValue } from '@lotsman/core';
import type { FragmentAnswer, TranscriptEntry } from '@lotsman/session';

// Reached past the barrel on purpose: the probe measures the view itself.
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { initWidgetI18n } from '../../../packages/widget/src/i18n.ts';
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
const LOCALE = GLib.getenv('LOTSMAN_PROBE_LOCALE');
if (LOCALE) initWidgetI18n(LOCALE);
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

/** Every place a number is written in. */
const NUMBERS = {
  title: 'What a night costs',
  summary: 'The ferry is the smallest part.',
  blocks: [
    { kind: 'figures', items: [{ label: 'Ferry, in €', value: 18.5 }] },
    { kind: 'table', columns: ['Part', 'Price'], rows: [['Ferry', 18.5]] },
    { kind: 'progress', items: [{ label: 'Paid, in €', value: 2.5, max: 7.5 }] },
    { kind: 'chart', type: 'bar', labels: [0.5, 1], series: [{ name: 'Cost', values: [18.5, 12345.5] }] },
  ],
};

/** What a picture of its own is taken of (`LOTSMAN_PROBE_SHOW=charts`). */
const CHARTS: TranscriptEntry[] = [
  ask('And how did it go?'),
  say('I added up the bills and looked at the last months.'),
  show('c1', COSTS),
  show('c2', COURSE),
];

const ROOM = {
  title: 'Which room?',
  summary: 'The attic is the cheapest, and the only one without a view of the sea.',
  blocks: [
    {
      kind: 'figures',
      items: [
        { label: 'Harbour view', value: '240 €' },
        { label: 'Attic', value: '195 €' },
      ],
    },
    { kind: 'buttons', items: ['Harbour view', 'Attic', 'Look for a cheaper one'] },
  ],
};
const BOOKING = {
  title: 'What I need for the booking',
  summary: 'With this I can write to the house. Nothing is booked yet.',
  blocks: [
    {
      kind: 'form',
      fields: [
        { type: 'text', label: 'Name', note: 'As it stands on the door, so that they find you' },
        {
          type: 'choice',
          label: 'Room',
          options: ['Attic', 'Harbour view, with a small balcony'],
          value: 'Attic',
        },
        { type: 'number', label: 'Nights', min: 1, max: 14, value: 3 },
        { type: 'date', label: 'From', min: '2026-07-01', max: '2026-08-31' },
        { type: 'switch', label: 'With breakfast', note: '9 € for each person' },
        { type: 'text', label: 'Anything else', optional: true },
      ],
    },
  ],
};
const PRICE = {
  title: 'What the trip costs',
  summary: 'For two people. Move the sliders to see what changes it most.',
  blocks: [
    {
      kind: 'sliders',
      items: [
        { name: 'nights', label: 'Nights', min: 1, max: 14, value: 3 },
        { name: 'room', label: 'Room per night', min: 60, max: 150, step: 5, value: 80, unit: '€' },
        {
          name: 'food',
          label: 'Food for each of you, per day',
          min: 0,
          max: 60,
          step: 2.5,
          value: 12.5,
          unit: '€',
        },
      ],
      results: [
        { name: 'total', label: 'Total', formula: 'nights * (room + 2 * food) + 98', unit: '€' },
        { label: 'Per person and night', formula: 'total / 2 / nights', unit: '€' },
      ],
      send: true,
    },
  ],
};
const TRY = {
  title: 'Only to try out',
  summary: 'Nothing is sent here.',
  blocks: [
    {
      kind: 'sliders',
      items: [
        { name: 'a', label: 'W'.repeat(80), min: -1e9, max: 1e9, step: 1e8, value: 0, unit: 'W'.repeat(12) },
      ],
      results: [{ label: 'W'.repeat(79), formula: '1 / a', unit: 'W'.repeat(12) }],
    },
    {
      kind: 'sliders',
      items: [{ name: 'b', label: 'Share', min: 0, max: 1, step: 0.1, value: 0.5 }],
      results: [{ label: 'Double', formula: 'b * 2' }],
    },
  ],
};
const LONG_FORM = {
  title: 'W'.repeat(100),
  summary: 'Long words.',
  blocks: [
    {
      kind: 'form',
      fields: [
        { type: 'text', label: 'W'.repeat(80), note: 'W'.repeat(120), value: 'W'.repeat(400) },
        { type: 'choice', label: '<b>a</b>', options: ['W'.repeat(80), '&amp;'], optional: true },
        { type: 'number', label: 'W'.repeat(79), max: 1e9, step: 0.0001, value: 999999999.1234 },
        { type: 'date', label: 'b', optional: true, value: '2026-09-30' },
        { type: 'switch', label: 'W'.repeat(78) },
      ],
    },
  ],
};
const choice = (title: string, ...items: string[]) => ({
  title,
  summary: 'It takes a minute either way.',
  blocks: [{ kind: 'buttons', items }],
});
const TRAVEL = choice('And how do we get there?', 'By train', 'By car');
const LONG = choice(
  'What about the way back?',
  'Take the last ferry and the night train, with one change',
  'Stay one night more',
  'Nothing yet',
);

/** A form: what stands in it stays, what is wrong is said, and it is sent once. */
async function form(): Promise<void> {
  const given: [FragmentAnswer, string][] = [];
  const { view, window } = await stage([ask('Book it, please.'), show('f1', BOOKING)], false, {
    onAnswer: (answer, text) => void given.push([answer, text]),
  });
  const card = (): Gtk.Widget => withClass(view.widget, 'lotsman-fragment')[0]!;
  const all = <T extends Gtk.Widget>(type: new (...args: never[]) => T): T[] =>
    [...descendants(card())].filter((each): each is T => each instanceof type);
  const send = (): Gtk.Button => (withClass(card(), 'lotsman-fragment-button') as Gtk.Button[]).at(-1)!;
  const said = (): string =>
    (withClass(card(), 'lotsman-form-problem') as Gtk.Label[])
      .flatMap((each) => (each.visible ? [each.label] : []))
      .join('|');
  const type = (index: number, text: string): void => void (all(Gtk.Entry)[index]!.text = text);
  if (SHOT && GLib.getenv('LOTSMAN_PROBE_SHOW') === 'form') shoot(window, SHOT);

  const targets = [...all(Gtk.Entry), ...all(Gtk.CheckButton), ...all(Gtk.Button)];
  const small = targets.filter((each) => {
    const [, area] = each.compute_bounds(view.widget);
    return area.get_width() < 44 || area.get_height() < 44;
  });
  check('a field is 44 px to press', small.length === 0, `${small.join()} of ${targets.length}`);
  check('no field takes the focus', !window.focusWidget?.is_ancestor(card()), String(window.focusWidget));

  type(1, '99');
  send().emit('clicked');
  check(
    'what is wrong is said, and nothing is sent',
    said() === 'Fill this in|From 1 to 14|Choose a day' && given.length === 0,
    said(),
  );
  const at = window.focusWidget;
  check('the first of them has the focus', !!at?.is_ancestor(all(Gtk.Entry)[0]!), String(at));
  await pause(300);
  if (SHOT) shoot(window, SHOT.replace('.png', '-problems.png'));

  type(0, 'A. Example');
  all(Gtk.Entry)[0]!.emit('activate');
  type(1, '4');
  (withClass(card(), 'lotsman-form-step') as Gtk.Button[])[1]!.emit('clicked');
  all(Gtk.CheckButton)[1]!.active = true;
  all(Gtk.Switch)[0]!.active = true;
  all(Gtk.ToggleButton)[0]!.active = true;
  await pause(100);
  const calendar = all(Gtk.Calendar)[0]!;
  if (SHOT) shoot(window, SHOT.replace('.png', '-calendar.png'));
  const wheels = [...Array(calendar.observe_controllers().get_n_items()).keys()].filter((index) => {
    const one = calendar.observe_controllers().get_item(index);
    return one instanceof Gtk.EventControllerScroll && one.propagationPhase !== Gtk.PropagationPhase.NONE;
  });
  check('the wheel does not turn the calendar', wheels.length === 0, wheels.length);
  const marked = calendar.get_date().format('%Y-%m-%d')!;
  const face = [...descendants(all(Gtk.ToggleButton)[0]!)].flatMap((each) =>
    each instanceof Gtk.Label ? [each.label] : [],
  );
  check(
    'the marked day is one it takes, and the chosen one',
    marked >= '2026-07-01' && marked <= '2026-08-31' && face[0]!.startsWith(`${calendar.day} `),
    `${marked}, ${face.join()}`,
  );
  calendar.set_date(GLib.DateTime.new_local(2026, 8, 1, 12, 0, 0)!);
  view.appendEntries([say('There is no hurry.')]);
  await pause(300);
  check(
    'what is typed stays when more comes',
    all(Gtk.Entry)[0]!.text === 'A. Example',
    all(Gtk.Entry)[0]!.text,
  );
  view.setEntries([]);
  view.setEntries([ask('Book it, please.'), show('f1', BOOKING)]);
  await pause(300);
  check('and when the row is built again', all(Gtk.Entry)[0]!.text === 'A. Example', all(Gtk.Entry)[0]!.text);

  send().grab_focus();
  send().emit('clicked');
  const values = ['A. Example', 'Harbour view, with a small balcony', '5', '2026-08-01', '✓', ''];
  check(
    'it gives every value',
    JSON.stringify(given[0]?.[0].values) === JSON.stringify(values),
    given[0]?.[1],
  );
  const [answer, text] = given[0]!;
  const line: TranscriptEntry = { ...ask(text), at: '2026-12-01T10:01:00.000Z', answers: answer };
  view.sendingAnswer(answer);
  view.appendEntries([line]);
  view.answerSettled(answer);
  send().emit('clicked');
  const off = all(Gtk.Entry).every((each) => !each.is_sensitive());
  check('it is sent once, and can be read', off && given.length === 1, given.length);
  check('"Send" keeps the focus', send() === window.focusWidget, String(window.focusWidget));
  await pause(300);
  if (SHOT) shoot(window, SHOT.replace('.png', '-sent.png'));
  check('nothing is drawn while a sent form rests', ...(await rests(window)));
  view.cutAt(line.at);
  await pause(50);
  check(
    'a reset opens it with what was sent',
    all(Gtk.Entry)[1]!.is_sensitive() && all(Gtk.Entry)[1]!.text === '5',
    all(Gtk.Entry)[1]!.text,
  );
  check('the window keeps its width with a form', window.get_width() === WIDTH, `${window.get_width()}px`);
  window.destroy();

  // Low enough that the form does not fit: what matters is where the field is.
  const low = await stage(
    [ask('Book it.'), show('f1', BOOKING), say('Take your time.')],
    true,
    { onAnswer: () => undefined },
    420,
  );
  const inView = (widget: Gtk.Widget): boolean => {
    const [, area] = widget.compute_bounds(low.view.widget);
    return area.get_y() >= 0 && area.get_y() + area.get_height() <= low.view.widget.get_height();
  };
  const fields = withClass(low.view.widget, 'lotsman-form-field');
  low.view.followEnd();
  await pause(200);
  const before = inView(fields[0]!);
  (withClass(low.view.widget, 'lotsman-fragment-button') as Gtk.Button[]).at(-1)!.emit('clicked');
  await pause(300);
  check(
    'a field that needs the person comes into view',
    !before && inView(fields[0]!),
    `${before}, then ${inView(fields[0]!)}`,
  );
  fields.at(-1)!.get_last_child()!.get_prev_sibling()!.grab_focus();
  low.view.followEnd();
  await pause(300);
  const seen = inView(fields.at(-1)!);
  for (let i = 0; i < 8; i++) {
    low.view.appendEntries([
      say(` And one more thing, number ${i}, which is long enough for a line of its own.\n\n`),
    ]);
    await pause(120);
  }
  check(
    'it stays there while the agent goes on',
    seen && inView(fields.at(-1)!),
    `${seen}, then ${inView(fields.at(-1)!)}`,
  );
  low.window.destroy();

  const elsewhere = await stage([ask('Book it.'), show('f1', BOOKING), line], false, {
    onAnswer: () => undefined,
  });
  const shown = [...descendants(elsewhere.view.widget)].flatMap((each) =>
    each instanceof Gtk.Entry ? [each.text] : [],
  );
  check('one answered on another device shows its values', shown.join() === 'A. Example,5,', shown.join());
  elsewhere.window.destroy();
}

/** Sliders: the results follow, the wheel does nothing, and they are sent once with what came out. */
async function sliders(): Promise<void> {
  const given: [FragmentAnswer, string][] = [];
  const { view, window } = await stage(
    [ask('What would it cost?'), show('s1', PRICE), show('s2', TRY)],
    false,
    {
      onAnswer: (answer, text) => void given.push([answer, text]),
    },
  );
  const cards = (): Gtk.Widget[] => withClass(view.widget, 'lotsman-fragment');
  const scales = (card = 0): Gtk.Scale[] => withClass(cards()[card]!, 'lotsman-slider') as Gtk.Scale[];
  const results = (card = 0): string =>
    (withClass(cards()[card]!, 'lotsman-fragment-value') as Gtk.Label[]).map((each) => each.label).join('|');
  const send = (): Gtk.Button => withClass(cards()[0]!, 'lotsman-fragment-button')[0] as Gtk.Button;
  if (SHOT && GLib.getenv('LOTSMAN_PROBE_SHOW') === 'sliders') shoot(window, SHOT);

  const heights = scales().map((each) => each.compute_bounds(view.widget)[1].get_height());
  check(
    'a slider is 44 px to take hold of',
    heights.every((each) => each >= 44),
    heights.join(),
  );
  const amounts = (withClass(view.widget, 'lotsman-form-field') as Gtk.Box[]).map(
    (field) => field.get_first_child()!.get_last_child() as Gtk.Label,
  );
  const lines = amounts.map((each) => each.get_layout().get_line_count());
  check(
    'a value is on one line, however long its label is',
    lines.length === 5 && lines.every((each) => each === 1),
    lines.join(),
  );
  check('the results of the start', results() === '413 €|68.83 €', results());
  const wheels = scales().flatMap((scale) => {
    const all = scale.observe_controllers();
    return [...Array(all.get_n_items()).keys()].filter((index) => {
      const one = all.get_item(index);
      return one instanceof Gtk.EventControllerScroll && one.propagationPhase !== Gtk.PropagationPhase.NONE;
    });
  });
  check('the wheel moves none', wheels.length === 0, wheels.length);

  scales()[0]!.set_value(5.4);
  scales()[1]!.set_value(151);
  check(
    'it stands on a step, and the results follow',
    scales()[0]!.get_value() === 5 && results() === '973 €|97.3 €',
    `${scales()[0]!.get_value()}: ${results()}`,
  );
  scales()[0]!.emit('move-slider', Gtk.ScrollType.STEP_RIGHT);
  check('an arrow key is one step', scales()[0]!.get_value() === 6, scales()[0]!.get_value());
  check('one that gives no number says so', results(1) === '–|1', results(1));
  scales(1)[1]!.set_value(0.7);
  check('two in one fragment go by themselves', results(1) === '–|1.4', results(1));
  check(
    'one without "send" has no button',
    withClass(cards()[1]!, 'lotsman-fragment-button').length === 0,
    'none',
  );

  view.setClosed('This session continues on Desk.');
  scales()[0]!.set_value(5);
  send().emit('clicked');
  check(
    'where nothing can be written it still calculates',
    scales()[0]!.is_sensitive() && results() === '973 €|97.3 €' && given.length === 0,
    results(),
  );
  view.setClosed(undefined);
  await pause(300);
  if (SHOT) shoot(window, SHOT.replace('.png', '-moved.png'));

  send().grab_focus();
  send().emit('clicked');
  const text = given[0]?.[1] ?? '';
  check(
    'it gives the values and what came out',
    text.endsWith('- Total: 973 €\n- Per person and night: 97.3 €'),
    text,
  );
  const [answer] = given[0]!;
  const line: TranscriptEntry = { ...ask(text), at: '2026-12-01T10:01:00.000Z', answers: answer };
  view.sendingAnswer(answer);
  view.appendEntries([line]);
  view.answerSettled(answer);
  send().emit('clicked');
  check(
    'it is sent once, and stays as it was sent',
    given.length === 1 &&
      !scales()[0]!.is_sensitive() &&
      scales(1)[0]!.is_sensitive() &&
      send() === window.focusWidget,
    results(),
  );
  await pause(300);
  if (SHOT) shoot(window, SHOT.replace('.png', '-sent.png'));
  check('nothing is drawn while sliders rest', ...(await rests(window)));
  view.setEntries([]);
  view.setEntries([ask('What would it cost?'), show('s1', PRICE), show('s2', TRY)]);
  await pause(300);
  check(
    'what is set stays when the row is built again',
    results() + results(1) === '973 €|97.3 €–|1.4',
    results(1),
  );
  check('the window keeps its width with sliders', window.get_width() === WIDTH, `${window.get_width()}px`);
  window.destroy();
}

/** The answers, in every state there is. */
async function answers(): Promise<void> {
  const given: [FragmentAnswer, string][] = [];
  const { view, window } = await stage([ask('Plan three nights by the sea.'), show('b1', ROOM)], false, {
    onAnswer: (answer, text) => void given.push([answer, text]),
  });
  const buttons = (): Gtk.Button[] => withClass(view.widget, 'lotsman-fragment-button') as Gtk.Button[];
  const state = (): string =>
    buttons()
      .map((each) => {
        const mark = each.child!.get_first_child()!;
        return mark.visible ? 'x' : each.sensitive ? 'o' : '-';
      })
      .join('');
  const small = buttons().filter((each) => {
    const [, area] = each.compute_bounds(view.widget);
    return area.get_width() < 44 || area.get_height() < 44;
  });
  check('a button is 44 px to press', small.length === 0 && buttons().length === 3, buttons().length);
  const loud = buttons().filter((each) => /suggested|destructive|accent/.test(each.cssClasses.join()));
  check(
    'none has an accent or is a default',
    loud.length === 0 && window.defaultWidget === null,
    loud.length,
  );
  check(
    'none takes the focus',
    !buttons().some((each) => each === window.focusWidget),
    String(window.focusWidget),
  );

  buttons()[1]!.grab_focus();
  buttons()[1]!.emit('clicked');
  const [first] = given;
  check(
    'a tap gives the answer and its message',
    given.length === 1 &&
      JSON.stringify(first) === '[{"fragment":"b1","values":["Attic"]},"\\"Which room?\\": Attic"]',
    JSON.stringify(given),
  );
  view.setWaitingAnswers([first![0]]);
  const waits = state();
  view.setWaitingAnswers([]);
  const back = state();
  view.sendingAnswer(first![0]);
  buttons()[1]!.emit('clicked');
  const sending = state();
  const line: TranscriptEntry = { ...ask(first![1]), at: '2026-12-01T10:01:00.000Z', answers: first![0] };
  view.appendEntries([line]);
  view.answerSettled(first![0]);
  buttons()[0]!.emit('clicked');
  check(
    'it waits, is open when taken out, and is given once',
    [waits, back, sending, state(), given.length].join() === '-x-,ooo,-x-,-x-,1',
    [waits, back, sending, state(), given.length].join(),
  );
  check('the pressed one keeps the focus', buttons()[1] === window.focusWidget, 'as pressed');
  view.cutAt(line.at);
  await pause(50);
  check('a reset opens it again', state() === 'ooo', state());
  view.setClosed('This session continues on Desk.');
  const off = state();
  view.setClosed(undefined);
  check('it is off where nothing can be written', off === '---' && state() === 'ooo', `${off} ${state()}`);

  view.appendEntries([
    line,
    say('The attic then.'),
    show('b2', TRAVEL),
    say('One more thing:'),
    show('b3', LONG),
  ]);
  view.setWaitingAnswers([{ fragment: 'b3', values: [LONG.blocks[0]!.items[0]!] }]);
  await pause(600);
  if (SHOT && GLib.getenv('LOTSMAN_PROBE_SHOW') === 'buttons') shoot(window, SHOT);
  check('the window keeps its width with buttons', window.get_width() === WIDTH, `${window.get_width()}px`);
  window.destroy();

  const reader = await stage([show('b1', TRAVEL)]);
  const only = withClass(reader.view.widget, 'lotsman-fragment-button');
  const says = [...descendants(reader.view.widget)].some(
    (each) =>
      each instanceof Gtk.Label && each.label === 'You can only read along here.' && each.get_mapped(),
  );
  check('a page that only shows says so', says && only.every((each) => !each.sensitive), only.length);
  reader.window.destroy();
}

async function stage(
  entries: readonly TranscriptEntry[],
  streaming = false,
  options: ConstructorParameters<typeof TranscriptView>[0] = {},
  height = HEIGHT,
) {
  const view = new TranscriptView(options);
  view.setAgentName('Agent');
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: height, content: view.widget });
  window.present();
  view.setEntries([]);
  view.setStreaming(streaming);
  view.appendEntries(entries);
  await pause(600);
  return { view, window };
}

/**
 * Whether it comes to rest: 1.5 s without a frame. The scroll bar of any chat that is longer than its window fades
 * out first, on a busy computer later, so it is given up to 12 s.
 */
async function rests(window: Gtk.Window): Promise<[boolean, string]> {
  let frames = 0;
  window.get_frame_clock()?.connect('after-paint', () => void frames++);
  for (let round = 1; round <= 8; round++) {
    frames = 0;
    await pause(1500);
    if (frames === 0) return [true, `after ${(round - 1) * 1.5} s`];
  }
  return [false, `${frames} frames in the last 1.5 s of 12`];
}

function shoot(window: Gtk.Window, file: string): void {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(file);
}

/** Numbers have the decimal sign of the catalogue. What the chart paints is only in the picture. */
async function numbers(): Promise<void> {
  const { view, window } = await stage([ask('What does it cost?'), show('n1', NUMBERS)]);
  if (SHOT) shoot(window, SHOT);
  const words = [...descendants(view.widget)].flatMap((each) =>
    each instanceof Gtk.Label ? [each.get_text()] : [],
  );
  const sign = shownValue(0.5)[1]!;
  const found = words.filter((each) => /\d[.,]\d/.test(each)).map((each) => each.replace(/\s+/g, ' '));
  check(
    'numbers have the sign of the language',
    ['18.5', '2.5 / 7.5'].every((each) => found.includes(each.replaceAll('.', sign))) &&
      found.every((each) => !each.includes(sign === '.' ? ',' : '.')),
    found.join(' · '),
  );
  window.destroy();
}

async function main(): Promise<void> {
  if (LOCALE) return numbers();
  await answers();
  await form();
  await sliders();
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
    check('nothing is drawn while it rests', ...(await rests(window)));
    window.destroy();
  }

  {
    const { view, window } = await stage([ask('And how did it go?'), show('c1', COSTS)], true);
    const button = withClass(view.widget, 'lotsman-chart-switch')[0] as Gtk.Button;
    button.emit('clicked');
    // What comes later does not touch a card: the end of the turn, a new line.
    view.setStreaming(false);
    await pause(200);
    view.appendEntries([ask('Thanks.')]);
    await pause(200);
    const kept = [(button.child as Adw.ButtonContent).label, button.get_root() !== null];
    check('a table asked for stays when more comes', kept.join() === 'Show as chart,true', kept.join());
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
    check('no chart is drawn while it rests', ...(await rests(window)));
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
    const { view, window } = await stage([
      ask('Show it'),
      show('c1', HOSTILE),
      show('c2', LONG_FORM),
      show('c3', TRY),
    ]);
    for (const each of descendants(view.widget)) if (each instanceof Gtk.ToggleButton) each.active = true;
    const calendars = [...descendants(view.widget)].filter((each) => each instanceof Gtk.Calendar).length;
    check('a calendar is open among them', calendars === 1, calendars);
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
