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
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/markdown-answer.ts --app gjs --outfile /tmp/md.gjs.mjs
 * <werkstatt>/scripts/headless-run -- gjs -m /tmp/md.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';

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
        if (ok) now.set(block, `${bounds.get_y()}+${bounds.get_height()}`);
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
  // The answer's button gives the agent's Markdown back, a code block's button its code.
  const buttons = [...descendants(view.widget)].filter((each) => each.has_css_class('lotsman-md-copy'));
  const copied = async (button: Gtk.Widget | undefined): Promise<string | null> => {
    (button as Gtk.Button | undefined)?.emit('clicked');
    await pause(200);
    return new Promise((resolve) => {
      const clipboard = window.get_clipboard();
      clipboard.read_text_async(null, (_source, result) => {
        try {
          resolve(clipboard.read_text_finish(result));
        } catch (error) {
          resolve(String(error));
        }
      });
    });
  };
  if (buttons.length > 0) {
    const [answer, code] = [await copied(buttons[0]), await copied(buttons[1])];
    print(`  copied answer=${answer === ANSWER.trim()} code=${ANSWER.includes(`\`\`\`ts\n${code}\n\`\`\``)}`);
    const small = buttons.filter((each) => each.get_width() < 44 || each.get_height() < 44).length;
    print(`  copy buttons=${buttons.length} under 44 px=${small}`);
  }
  if (widest > WIDTH) print(`FAIL: the window grew to ${widest}px`);
  loop.quit();
}

main().catch((error: unknown) => {
  print(`probe failed: ${String(error)}`);
  loop.quit();
});
// Not `run()`: after a top-level await that would block the promise queue it runs in.
await loop.runAsync();
