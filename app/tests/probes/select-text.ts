/**
 * "Select text" in the menu of a message: the whole message on a sheet, with handles for a finger.
 *
 * It proves, through the real `LotsmanChat`:
 * - the menu's row opens the sheet with the message as it reads, all paragraphs in one text;
 * - the paragraph that was pressed is in view, also at the end of a long message;
 * - a selection shows BOTH handles, and nothing can be typed;
 * - a word that is held, or tapped twice, is selected and KEEPS both handles after the finger is gone;
 * - a tap into the selection leaves the handles, and the sheet's own Copy copies what is between them.
 *
 * The compositor has no finger to inject. `GTK_DEBUG=touch-ui` makes GTK take the pointer for one,
 * which is what draws the handles; the long press on the message itself is emitted.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/select-text.ts --app gjs --outfile /tmp/select-text.gjs.mjs
 * GTK_DEBUG=touch-ui PROBE_WIDTH=360 PROBE_PNG=/tmp/select LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/select-text.gjs.mjs
 * ```
 *
 * `PROBE_PNG` is a path prefix: `<prefix>-<width>-{sheet,handles,dragged}.png`. Exits 1 on any failure.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { newSession, type TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { usePriel } from '../../../packages/widget/src/message-bar.ts';
import { calibratePointer, centreOf, paintWindow, pointerDo, pointerInput } from './lib/pointer.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const WIDTH = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const AT = '2026-12-01T10:00:00.000Z';

let failed = false;
const expect = (what: string, ok: boolean): void => {
  console.log(`${ok ? 'ok' : 'FAIL'} (${WIDTH}): ${what}`);
  if (!ok) failed = true;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

/** Every mapped widget under `root` of `type`, in tree order; surfaces of their own (popovers) included. */
function all<T extends Gtk.Widget>(root: Gtk.Widget, is: (widget: Gtk.Widget) => widget is T): T[] {
  const found: T[] = [];
  const walk = (widget: Gtk.Widget): void => {
    if (!widget.get_mapped()) return;
    if (is(widget)) found.push(widget);
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) walk(child);
  };
  walk(root);
  return found;
}
const isLabel = (widget: Gtk.Widget): widget is Gtk.Label => widget instanceof Gtk.Label;
const isRow = (widget: Gtk.Widget): widget is Adw.ActionRow => widget instanceof Adw.ActionRow;
const isText = (widget: Gtk.Widget): widget is Gtk.TextView => widget instanceof Gtk.TextView;
const isButton = (widget: Gtk.Widget): widget is Gtk.Button => widget instanceof Gtk.Button;
const isHandle = (widget: Gtk.Widget): widget is Gtk.Widget => widget.get_css_name() === 'cursor-handle';

const ANSWER = [
  '# A heading',
  'The **first** paragraph, with `code` in it.',
  '- one point\n- another point',
  ...Array.from(
    { length: 30 },
    (_, n) => `Paragraph number ${n + 1} says a little more than the one before.`,
  ),
  'The last paragraph.',
].join('\n\n');

async function main(): Promise<void> {
  if (!pointerInput) throw new Error('set LOTSMAN_PROBE_INPUT, see the header');
  installWidgetCss();
  usePriel(null);
  const cwd = GLib.get_current_dir();
  const turns: TranscriptEntry[] = [
    { kind: 'user', text: 'Tell me', at: AT, prompt: true },
    { kind: 'agent', text: ANSWER, at: AT },
  ];
  const record = { ...newSession({ id: 'ses_select', agent: 'stand-in', cwd, at: AT }), turns };
  const chat = new LotsmanChat({
    agent: { id: 'stand-in', title: 'stand-in', argv: ['false'] },
    agentSource: 'host',
    newChat: { cwd, home: null },
  } as unknown as ConstructorParameters<typeof LotsmanChat>[0]);
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 740, content: chat });
  window.present();
  chat.open(record);
  await sleep(800);
  if (!(await calibratePointer(window))) throw new Error('no injected click arrives');
  const shoot = (name: string): void => {
    const prefix = GLib.getenv('PROBE_PNG');
    if (prefix) paintWindow(window, `${prefix}-${WIDTH}-${name}.png`);
  };

  const last = all(window, isLabel).find((label) => label.get_text().endsWith('The last paragraph.'));
  if (!last) throw new Error('the last paragraph is not on screen');
  // The column's long press, found upwards from the paragraph.
  let hold: Gtk.GestureLongPress | null = null;
  let column: Gtk.Widget = last;
  for (let widget: Gtk.Widget | null = last.get_parent(); widget && !hold; widget = widget.get_parent()) {
    const controllers = widget.observe_controllers();
    for (let i = 0; i < controllers.get_n_items(); i++) {
      const one = controllers.get_item(i);
      if (one instanceof Gtk.GestureLongPress && one.touchOnly) [hold, column] = [one, widget];
    }
  }
  if (!hold) throw new Error('the column has no long press');
  const [, box] = last.compute_bounds(column);
  hold.emit('pressed', box.origin.x + 10, box.origin.y + box.size.height - 10);
  await sleep(600);
  const row = all(window, isRow).find((one) => one.title === 'Select text');
  expect('the menu offers it', row !== undefined);
  row?.activate();
  await sleep(900);

  const view = all(window, isText).find((one) => !one.editable);
  if (!view) throw new Error('no sheet with a text');
  const { buffer } = view;
  const text = buffer.get_text(buffer.get_start_iter(), buffer.get_end_iter(), false);
  expect(
    'the message as it reads',
    text.startsWith(
      'A heading\n\nThe first paragraph, with code in it.\n\n• one point\n• another point\n\nParagraph',
    ),
  );
  expect('to its end', text.endsWith('The last paragraph.'));
  const insert = buffer.get_iter_at_mark(buffer.get_insert());
  expect('the cursor is where the finger was', text.slice(insert.get_offset()) === 'The last paragraph.');
  const at = view.get_iter_location(insert);
  const seen = view.get_visible_rect();
  expect('what was pressed is in view', at.y >= seen.y && at.y + at.height <= seen.y + seen.height);
  shoot('sheet');

  // On the first letters of a line in view: beside a line there is no word to take.
  const word = buffer.get_iter_at_offset(text.indexOf('Paragraph number 29'));
  const line = view.get_iter_location(word);
  const [left, top] = view.buffer_to_window_coords(Gtk.TextWindowType.WIDGET, line.x, line.y);
  const [midX, midY] = centreOf(view, window);
  const x = Math.round(midX - view.get_width() / 2 + left + 20);
  const y = Math.round(midY - view.get_height() / 2 + top + line.height / 2);
  const handles = (): number => all(view, isHandle).length;
  const selected = (): string => {
    const [some, from, to] = buffer.get_selection_bounds();
    return some ? buffer.get_text(from, to, false) : '';
  };
  const end = (): Gtk.TextIter => buffer.get_selection_bounds()[2];
  // The pointer stands in for the finger, so the gestures that want a real one take it too. GTK's own already do.
  const controllers = view.observe_controllers();
  for (let i = 0; i < controllers.get_n_items(); i++) {
    const one = controllers.get_item(i);
    if (one instanceof Gtk.GestureSingle && one.touchOnly) one.touchOnly = false;
  }
  // Injected steps are 600 ms apart.
  Gtk.Settings.get_default()!.gtkDoubleClickTime = 2000;

  await pointerDo('hold', x, y, 900);
  await sleep(300);
  expect(`a held word is selected (${JSON.stringify(selected())})`, selected() === 'Paragraph');
  expect(`and keeps both handles (${handles()})`, handles() === 2);
  shoot('handles');

  await pointerDo('wait', 2100);
  await pointerDo('click', x, y);
  await sleep(500);
  expect(`a tap into it keeps both handles (${handles()})`, handles() === 2 && selected() === 'Paragraph');

  // Let go of it: a tap on the empty line below, then two on the word.
  await pointerDo(
    'wait',
    2100,
    'click',
    x,
    y + Math.round(line.height * 1.2),
    'wait',
    2100,
    'click',
    x,
    y,
    'click',
    x,
    y,
  );
  await sleep(300);
  expect(`tapped twice, it is selected (${JSON.stringify(selected())})`, selected() === 'Paragraph');
  expect(`with both handles (${handles()})`, handles() === 2);

  const copy = all(window, isButton).find((one) => one.label === 'Copy');
  copy?.emit('clicked');
  const clip = await new Promise<string>((resolve) => {
    view.get_clipboard().read_text_async(null, (clipboard, result) => {
      try {
        resolve(clipboard?.read_text_finish(result) ?? '');
      } catch {
        resolve('');
      }
    });
  });
  expect(`Copy copies the selection (${JSON.stringify(clip)})`, clip === 'Paragraph');
  expect(`and leaves the handles (${handles()})`, handles() === 2);

  // The handle hangs below the end of the word; to the right the selection grows with it.
  const tail = view.get_iter_location(end());
  const [tailX, tailY] = view.buffer_to_window_coords(
    Gtk.TextWindowType.WIDGET,
    tail.x,
    tail.y + tail.height,
  );
  const from = [
    Math.round(midX - view.get_width() / 2 + tailX) + 4,
    Math.round(midY - view.get_height() / 2 + tailY) + 8,
  ] as const;
  await pointerDo('drag', ...from, from[0] + 90, from[1]);
  await sleep(300);
  expect(
    `the end handle can be dragged (${JSON.stringify(selected())})`,
    selected().startsWith('Paragraph n') && handles() === 2,
  );
  shoot('dragged');
  await pointerDo('key', '0x61');
  expect('nothing can be typed', buffer.get_char_count() === Array.from(text).length);
}

main()
  .catch((error: unknown) => {
    console.log(`FAIL: ${error instanceof Error ? `${error.message}\n${error.stack}` : String(error)}`);
    failed = true;
  })
  .finally(() => loop.quit());
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
