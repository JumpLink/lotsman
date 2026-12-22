/**
 * An answer with every Markdown block on the real `TranscriptView`: what must hold, and what it costs.
 *
 * The answer streams in pieces of 24 characters into a transcript that follows its end, as a turn does.
 *
 * - `LOTSMAN_PROBE_WIDTH` (360): the window. It must never get wider than that.
 * - `LOTSMAN_PROBE_PRIEL=1`: in the app's touch scroller instead of a `Gtk.ScrolledWindow`.
 * - `LOTSMAN_PROBE_REPEAT` (6): how often the sample is repeated in the one answer, for a long one.
 *
 * Prints, for the stream: the main thread's CPU time per chunk and the length of a frame (median, 95th
 * percentile, and the last tenth, where the answer is longest); how many widgets were built in all; how often a finished
 * block changed its place or height. It uses only what `TranscriptView` always had, `setStreaming` when
 * present, so an older version of the view can be measured with the same file.
 *
 * Then the cases, each in a small window: a table is built once and finished blocks stay, a half-received
 * table shows no pipes until `setStreaming(false)`, wide and narrow tables, accessible roles, both copy
 * buttons and every row of their 44 px, the narrowest window at 1 and 1.5 times the text size, and a code
 * card dragged sideways. The drag is emitted on GTK's own gesture: the headless seat has no touch device,
 * so how it shares a finger with the transcript's scroller is NOT covered. Exits 1 when a case fails.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/markdown-answer.ts --app gjs --outfile /tmp/md.gjs.mjs
 * <werkstatt>/scripts/headless-run -- gjs -m /tmp/md.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

// Reached past the barrel on purpose: the probe measures the view itself.
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { loadPriel } from '../../src/frontends/gui/priel.ts';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
installWidgetCss();
const loop = new GLib.MainLoop(null, false);
const WIDTH = Number(GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360');
const REPEAT = Number(GLib.getenv('LOTSMAN_PROBE_REPEAT') ?? '6');
const AT = '2026-12-01T10:00:00.000Z';

const SAMPLE = `## Section

A paragraph with **bold**, *italic* and \`inline code\`, long enough to wrap over several lines at a phone's width. It names /a/very/long/path/without/any/space/that/would/widen/the/window/if/it/could/not/break.ts too.

| Name | Count | State | What to do next |
|:-----|------:|:-----:|-----------------|
| first | 1 | ok | Nothing, but the sentence is long enough to need more than one line in its column. |
| second | 22 | \`a|b\` | Another sentence \\| with an escaped pipe in the middle of it. |
| third | 333 | open | Short. |

1. one
   - nested item that is long enough to wrap, so that its hanging indent has something to do
2. two

\`\`\`ts
const line = 'a line of code that is much longer than a phone is wide, so it has to scroll sideways';
\`\`\`

> A quote.

`;
const CHUNK = Number(GLib.getenv('LOTSMAN_PROBE_CHUNK') ?? '24');
/** Past the redraw throttle, so every chunk is drawn on its own. */
const STEP_MS = 60;
const ANSWER = SAMPLE.repeat(REPEAT);

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name}: ${detail}`);
  if (!ok) failures += 1;
}

const priel = GLib.getenv('LOTSMAN_PROBE_PRIEL') === '1' ? (await loadPriel()).kit : null;
const view = new TranscriptView(
  priel
    ? { scroller: (child) => priel.newScrollView(child), textGuard: (label) => priel.guardText(label) }
    : {},
) as TranscriptView & { setStreaming?: (on: boolean) => void };
const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 720, content: view.widget });
window.present();

const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
const rank = (values: number[], p: number): string => {
  const sorted = values.slice().sort((a, b) => a - b);
  return (sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0).toFixed(1);
};
function* descendants(root: Gtk.Widget): Generator<Gtk.Widget> {
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    yield child;
    yield* descendants(child);
  }
}

/** This process's CPU time in ms: redraws run on a timer and in frames, so no single call holds them. */
function cpuMs(): number {
  const [, bytes] = GLib.file_get_contents('/proc/self/schedstat');
  return Number(new TextDecoder().decode(bytes).split(' ')[0]) / 1e6;
}

/**
 * How far the newest line is below the pane, in pixels: read from where it is placed, not from the
 * adjustment, which can say "at the end" while the content still stands at its old offset.
 */
function endGap(): number {
  const note = [...descendants(view.widget)].find((each) => each.has_css_class('lotsman-turn-note'));
  const [ok, bounds] = note?.compute_bounds(view.scroller) ?? [false, null];
  if (!ok || !bounds) return Number.NaN;
  return Math.max(0, bounds.get_y() + bounds.get_height() - view.scroller.get_height());
}

async function main(): Promise<void> {
  await pause(500);
  view.setEntries([{ kind: 'user', text: 'Please report.', at: AT, prompt: true }]);
  view.setTurnNote('Working');
  view.setStreaming?.(true);
  await pause(200);
  const seen = new Set<Gtk.Widget>();
  const cpu: number[] = [];
  const frame: number[] = [];
  const gaps: number[] = [];
  let started = 0;
  const clock = window.get_frame_clock();
  clock?.connect('before-paint', () => (started = GLib.get_monotonic_time()));
  clock?.connect('after-paint', () => frame.push((GLib.get_monotonic_time() - started) / 1000));
  let widest = 0;
  let moved = 0;
  let places = new Map<Gtk.Widget, string>();
  const column = (): Gtk.Widget | undefined =>
    [...descendants(view.widget)].find((each) => each.has_css_class('lotsman-agent-text'));
  for (let i = 0; i < ANSWER.length; i += CHUNK) {
    const before = cpuMs();
    view.appendEntries([{ kind: 'agent', text: ANSWER.slice(i, i + CHUNK), at: AT }]);
    await pause(STEP_MS);
    cpu.push(cpuMs() - before);
    gaps.push(endGap());
    widest = Math.max(widest, window.get_width());
    // Every eighth step: the walk is the probe's own cost, outside the timed part.
    if ((i / CHUNK) % 8 === 0) {
      for (const widget of descendants(view.widget)) seen.add(widget);
      const now = new Map<Gtk.Widget, string>();
      const body = column();
      const blocks: Gtk.Widget[] = [];
      for (let child = body?.get_first_child(); child; child = child.get_next_sibling()) blocks.push(child);
      for (const block of blocks.slice(0, -1)) {
        const [ok, bounds] = block.compute_bounds(body!);
        // One built in this very step has no height yet, and no place to move from.
        if (ok && bounds.get_height() > 0) now.set(block, `${bounds.get_y()}+${bounds.get_height()}`);
      }
      for (const [block, place] of places) if (now.has(block) && now.get(block) !== place) moved++;
      places = now;
    }
  }
  view.setStreaming?.(false);
  await pause(300);
  const tail = (values: number[]): number[] => values.slice(Math.floor(values.length * 0.9));

  print(
    `answer=${ANSWER.length} chars in ${cpu.length} chunks, width=${WIDTH}\n` +
      `  cpu per chunk  p50=${rank(cpu, 0.5)} p95=${rank(cpu, 0.95)} last tenth p50=${rank(tail(cpu), 0.5)} ms, ` +
      `total=${cpu.reduce((sum, ms) => sum + ms, 0).toFixed(0)} ms\n` +
      `  frame          p50=${rank(frame, 0.5)} p95=${rank(frame, 0.95)} last tenth p50=${rank(tail(frame), 0.5)} ms\n` +
      `  widgets seen=${seen.size} left=${[...descendants(view.widget)].length}\n` +
      `  widest window=${widest}px  finished blocks moved=${moved}  newest line below the pane p50=${rank(gaps, 0.5)} p95=${rank(gaps, 0.95)} times=${gaps.filter((gap) => gap > 1).length} after=${endGap().toFixed(0)}px`,
  );
  if (!view.setStreaming) return;
  check('the window keeps its width', widest <= WIDTH, `${widest}px`);
  check('finished blocks stay in place', moved === 0, `${moved} moved`);
  window.destroy();
  await cases();
}

const withClass = (root: Gtk.Widget, name: string): Gtk.Widget[] =>
  [...descendants(root)].filter((each) => each.has_css_class(name));

/** `text` as an answer in a window of its own, in steps of 4 characters when `streaming`. */
async function show(
  text: string,
  { width = 360, height = 720, streaming = false, step = (_blocks: Gtk.Widget[]): void => {} } = {},
): Promise<{ view: TranscriptView; window: Adw.Window }> {
  const view = new TranscriptView({});
  const window = new Adw.Window({ defaultWidth: width, defaultHeight: height, content: view.widget });
  window.present();
  view.setEntries([{ kind: 'user', text: 'Please report.', at: AT, prompt: true }]);
  view.setStreaming(streaming);
  for (let i = 0; i < text.length; i += streaming ? 4 : text.length) {
    const piece = streaming ? text.slice(i, i + 4) : text;
    view.appendEntries([{ kind: 'agent', text: piece, at: AT }]);
    if (!streaming) break;
    await pause(STEP_MS);
    const body = withClass(view.widget, 'lotsman-agent-text')[0];
    const blocks: Gtk.Widget[] = [];
    for (let child = body?.get_first_child(); child; child = child.get_next_sibling()) blocks.push(child);
    step(blocks);
  }
  await pause(400);
  return { view, window };
}

async function copied(button: Gtk.Widget | undefined, window: Gtk.Window): Promise<string> {
  (button as Gtk.Button | undefined)?.emit('clicked');
  await pause(200);
  const clipboard = window.get_clipboard();
  return new Promise((resolve) => {
    clipboard.read_text_async(null, (_source, result) => {
      try {
        resolve(clipboard.read_text_finish(result) ?? '');
      } catch (error) {
        resolve(String(error));
      }
    });
  });
}

/** How many of the button's pixel rows take a press at its middle. */
function pressableRows(button: Gtk.Widget, root: Gtk.Widget): number {
  const [, bounds] = button.compute_bounds(root);
  let rows = 0;
  for (let y = 0; y < bounds.get_height(); y++) {
    const x = bounds.get_x() + bounds.get_width() / 2;
    const hit = root.pick(x, bounds.get_y() + y + 0.5, Gtk.PickFlags.DEFAULT);
    if (hit && (hit === button || hit.is_ancestor(button))) rows++;
  }
  return rows;
}

async function cases(): Promise<void> {
  const tables = {
    'outer pipes': '| Name | Note |\n|---|---|\n| one | some words |\n| two | more words |\n',
    'no outer pipes': 'Name | Note\n--- | ---\none | some words\ntwo | more words\n',
  };
  for (const [name, table] of Object.entries(tables)) {
    const built = new Set<Gtk.Widget>();
    const headings = new Set<Gtk.Widget>();
    let raw = 0;
    const { view, window } = await show(`# Title\n\n${table}`, {
      streaming: true,
      step: (blocks) => {
        if (blocks[0]) headings.add(blocks[0]);
        for (const block of blocks)
          if (block.has_css_class('lotsman-md-card')) built.add(block);
          else if (block instanceof Gtk.Label && block.label.includes('|')) raw++;
      },
    });
    check(
      `a streamed table with ${name} is built once`,
      built.size === 1 && headings.size === 1 && raw === 0,
      `${built.size} tables, ${headings.size} headings, ${raw} steps with raw pipes`,
    );
    view.setStreaming(false);
    await pause(300);
    const after = withClass(view.widget, 'lotsman-md-card');
    const rows = withClass(view.widget, 'lotsman-md-table-row').length;
    check(
      `the end of the turn keeps the table with ${name}`,
      after.length === 1 && built.has(after[0]!) && rows === 2,
      `${after.length} tables, ${rows} rows`,
    );
    window.destroy();
  }

  {
    const { view, window } = await show('Left | right', { streaming: true });
    const text = (): string =>
      (withClass(view.widget, 'lotsman-agent-text')[0]?.get_first_child() as Gtk.Label | null)?.label ?? '';
    const before = text();
    view.setStreaming(false);
    await pause(300);
    check(
      'setStreaming(false) shows what was held back',
      !before.includes('|') && text() === 'Left | right',
      `${JSON.stringify(before)} then ${JSON.stringify(text())}`,
    );
    window.destroy();
  }

  const wideTable = `| Name | Next | Why | Who |\n|---|---|---|---|\n|${` ${'word '.repeat(12)}|`.repeat(4)}`;
  for (const [width, grid] of [
    [360, false],
    [900, true],
  ] as const) {
    const { view, window } = await show(wideTable, { width });
    const card = withClass(view.widget, 'lotsman-md-card')[0];
    const shapes = [card?.get_first_child()?.get_mapped(), card?.get_last_child()?.get_mapped()];
    check(
      `a table at ${width}px is ${grid ? 'a grid' : 'stacked'}`,
      shapes[0] === grid && shapes[1] === !grid,
      `grid ${shapes[0]}, entries ${shapes[1]}`,
    );
    window.destroy();
  }

  {
    const { view, window } = await show(SAMPLE, { width: 900, height: 1100 });
    const roles = new Set([...descendants(view.widget)].map((each) => each.accessibleRole));
    const { HEADING, TABLE, ROW, COLUMN_HEADER, CELL, LIST, LIST_ITEM, GROUP, BLOCK_QUOTE } =
      Gtk.AccessibleRole;
    const wanted = { HEADING, TABLE, ROW, COLUMN_HEADER, CELL, LIST, LIST_ITEM, GROUP, BLOCK_QUOTE };
    const missing = Object.entries(wanted).filter(([, role]) => !roles.has(role));
    check(
      'every block has its role',
      missing.length === 0,
      `missing: ${missing.map(([n]) => n).join() || 'none'}`,
    );

    const buttons = withClass(view.widget, 'lotsman-md-copy');
    const code = SAMPLE.split('```')[1]!.replace(/^ts\n|\n$/g, '');
    const answer = await copied(buttons[0], window);
    check("the answer's button copies its Markdown", answer === SAMPLE.trim(), `${answer.length} characters`);
    const snippet = await copied(buttons[1], window);
    check("the code's button copies the code", snippet === code, `${snippet.length} characters`);
    const rows = buttons.map((button) => pressableRows(button, view.widget));
    check(
      'a copy button takes a press on all of its 44 px',
      rows.length === 2 && rows.every((each) => each >= 44),
      `rows ${rows.join()}`,
    );
    window.destroy();
  }

  {
    const { view, window } = await show(`\`\`\`ts\n${'const wide = 1; '.repeat(12)}\n\`\`\``);
    const card = withClass(view.widget, 'lotsman-md-card')[0]!;
    const pane = [...descendants(card)].find((each) => each instanceof Gtk.ScrolledWindow)!;
    const controllers = pane.observe_controllers();
    let drag: Gtk.GestureDrag | null = null;
    for (let i = 0; i < controllers.get_n_items(); i++) {
      const each = controllers.get_item(i);
      if (each instanceof Gtk.GestureDrag && !(each instanceof Gtk.GesturePan) && each.touchOnly) drag = each;
    }
    const outer = view.scroller.get_vadjustment()?.get_value();
    drag?.emit('drag-begin', 200, 20);
    for (const x of [-20, -60, -120]) drag?.emit('drag-update', x, 0);
    drag?.emit('drag-end', -120, 0);
    await pause(100);
    const moved = (pane as Gtk.ScrolledWindow).get_hadjustment().get_value();
    check(
      'a sideways drag scrolls the code and not the transcript',
      moved > 0 && view.scroller.get_vadjustment()?.get_value() === outer,
      `code moved ${moved.toFixed(0)}px, gesture ${drag ? 'found' : 'missing'}`,
    );
    window.destroy();
  }

  const settings = Gtk.Settings.get_default()!;
  const dpi = settings.gtkXftDpi;
  const list = (depth: number, word: string): string =>
    Array.from({ length: depth }, (_, i) => `${' '.repeat(i * 2)}- see ${word} now`).join('\n');
  const narrow: Record<string, string> = {
    'a heading of one constant': '# WINDOW_MIN_WIDTH_PX',
    'a heading in capitals': `# ${'W'.repeat(20)}`,
    'a paragraph in capitals': 'W'.repeat(16),
    'a list 16 levels deep': list(16, 'transcript-view.ts'),
    'a deep list of constants': list(16, 'WINDOW_MIN_WIDTH_PX'),
    'a deep list in a deep quote': list(8, 'WINDOW_MIN_WIDTH_PX').replace(/^/gm, '> > > > '),
    'a table of constants': '| WINDOW_MIN_WIDTH_PX | B | C |\n|---|---|---|\n| TABLE_COLUMNS_MAX | b | c |',
  };
  for (const scale of [1, 1.5]) {
    settings.gtkXftDpi = Math.round(96 * 1024 * scale);
    for (const [name, text] of Object.entries(narrow)) {
      const { view, window } = await show(text);
      const least = view.scroller.measure(Gtk.Orientation.HORIZONTAL, -1)[0];
      check(`${name} fits 360px at ${scale}× text`, least <= 360, `needs ${least}px`);
      window.destroy();
    }
  }
  settings.gtkXftDpi = dpi;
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
