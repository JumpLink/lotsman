/**
 * What a long conversation costs on open, per streamed chunk, per frame and per keystroke.
 *
 * A synthetic transcript of `LOTSMAN_PROBE_ENTRIES` entries (default 2,000) is built from turns of ten
 * lines: a prompt, a thought, three tool calls with their updates, and an answer in two chunks with a code
 * block and a long paragraph of markdown. It is opened in a phone-sized window with a text view under it
 * where the composer sits, and measured:
 *
 * With `LOTSMAN_PROBE_FRAGMENTS=1` each answer is followed by what the agent showed (ADR 0065).
 *
 * - `open`: `setEntries` in JS, and from the call to the first painted frame;
 * - `rows`/`widgets`/`rss`: what the open left built, and resident memory after it;
 * - `frame`: one forced redraw of the window, before-paint to after-paint (the renderer's walk);
 * - `chunk`: `appendEntries` of one chunk extending the last answer, plus the frame that draws it;
 * - `tool`: `appendEntries` of a new tool row, plus its frame;
 * - `key`: one character typed into the text view, plus its frame;
 * - `older`: from `showEarlier()` until its page is built, and the longest frame on the way.
 *
 * A frame is `JS+frame(layout part)`; each is the median of `REPEAT` runs. Synthetic text only.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/long-transcript.ts --app gjs --outfile /tmp/long-transcript.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 720x1480 -- ./node_modules/.bin/gjsify run /tmp/long-transcript.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { checkFragment, fragmentText } from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';
// Reached past the barrel on purpose: the probe measures the view itself.
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

const ENTRIES = Number(GLib.getenv('LOTSMAN_PROBE_ENTRIES') ?? '2000');
const FRAGMENTS = GLib.getenv('LOTSMAN_PROBE_FRAGMENTS') === '1';
const REPEAT = 7;
const AT = '2026-09-30T10:00:00.000Z';
const PARAGRAPH =
  'A synthetic paragraph with **bold** words, `inline code`, a [link](https://example.org) and enough ' +
  'plain text to wrap over several lines at the phone width, so Pango has real layout work to do. ';
const CODE = '```ts\nfunction add(a: number, b: number): number {\n  return a + b;\n}\n```\n';

const decoder = new TextDecoder();
function rssMiB(): number {
  const [, bytes] = GLib.file_get_contents('/proc/self/status');
  const match = /VmRSS:\s+(\d+) kB/.exec(decoder.decode(bytes));
  return match ? Number(match[1]) / 1024 : 0;
}
function countWidgets(root: Gtk.Widget): number {
  let n = 1;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) n += countWidgets(child);
  return n;
}
function pause(ms: number): Promise<void> {
  return new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
}
function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function tool(id: string, status: 'pending' | 'completed'): TranscriptEntry {
  return {
    kind: 'tool',
    text: `Read src/file-${id}.ts`,
    at: AT,
    toolCallId: id,
    sessionId: 's1',
    tool: { kind: 'read', title: `Read src/file-${id}.ts`, status, rawInput: { path: `src/file-${id}.ts` } },
  };
}

function shown(turn: number): TranscriptEntry[] {
  const checked = checkFragment({
    title: `Result ${turn}`,
    summary: 'A synthetic summary of what the turn found.',
    blocks: [
      { kind: 'figures', items: ['Files', 'Lines', 'Tests'].map((label) => ({ label, value: '1,240' })) },
      { kind: 'table', columns: ['Part', 'Lines'], rows: ['a', 'b', 'c', 'd'].map((part) => [part, turn]) },
      { kind: 'progress', items: [{ label: 'Done', value: 40 }] },
    ],
  });
  if (!checked.ok) throw new Error(checked.problems.join());
  const { fragment } = checked;
  const id = `f${turn}`;
  const text = `\n\n${fragmentText(fragment)}\n\n`;
  return [{ kind: 'agent', text, at: AT, toolCallId: id, fragment: { id, data: fragment } }];
}

const history: TranscriptEntry[] = [];
for (let turn = 0; history.length < ENTRIES; turn++) {
  const lines: TranscriptEntry[] = [
    { kind: 'user', text: `Question ${turn}: please look at the synthetic module.`, at: AT, prompt: true },
    { kind: 'thought', text: `Thinking about step ${turn}.`, at: AT },
  ];
  for (let call = 0; call < 3; call++)
    lines.push(tool(`t${turn}-${call}`, 'pending'), tool(`t${turn}-${call}`, 'completed'));
  lines.push({ kind: 'agent', text: `## Result ${turn}\n\n${PARAGRAPH.repeat(3)}\n\n`, at: AT });
  lines.push({ kind: 'agent', text: `${CODE}\n- one point\n- another point\n\n${PARAGRAPH}`, at: AT });
  if (FRAGMENTS) lines.push(...shown(turn));
  for (const line of lines) if (history.length < ENTRIES) history.push(line);
}

const view = new TranscriptView();
const composer = new Gtk.TextView({ wrapMode: Gtk.WrapMode.WORD_CHAR, heightRequest: 48 });
const content = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
view.widget.vexpand = true;
content.append(view.widget);
content.append(composer);
const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 720, content });
window.present();

/** Run `action`, then wait for the frame it causes; returns [JS ms, frame ms, of which layout ms]. */
function timed(action: () => void, force = false): Promise<[number, number, number]> {
  return new Promise((resolve) => {
    const clock = window.get_frame_clock();
    if (!clock) throw new Error('no frame clock');
    let paintStart = 0;
    let layoutStart = 0;
    let layoutEnd = 0;
    const before = clock.connect('before-paint', () => (paintStart = GLib.get_monotonic_time()));
    const layout = clock.connect('layout', () => (layoutStart = GLib.get_monotonic_time()));
    const paint = clock.connect('paint', () => (layoutEnd = GLib.get_monotonic_time()));
    const after = clock.connect('after-paint', () => {
      const frameMs = (GLib.get_monotonic_time() - paintStart) / 1000;
      const layoutMs = layoutStart && layoutEnd ? (layoutEnd - layoutStart) / 1000 : 0;
      for (const id of [before, layout, paint, after]) clock.disconnect(id);
      resolve([jsMs, frameMs, layoutMs]);
    });
    const start = GLib.get_monotonic_time();
    action();
    const jsMs = (GLib.get_monotonic_time() - start) / 1000;
    if (force) content.queue_draw();
    // An action that changed nothing draws no frame; a forced one after a while keeps the probe going.
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => (content.queue_draw(), GLib.SOURCE_REMOVE));
  });
}

async function repeat(name: string, action: (n: number) => void, force = false): Promise<string> {
  const js: number[] = [];
  const frame: number[] = [];
  const layout: number[] = [];
  for (let n = 0; n < REPEAT; n++) {
    const [a, b, c] = await timed(() => action(n), force);
    js.push(a);
    frame.push(b);
    layout.push(c);
    // Past the stream throttle and the follow idles, so each run starts from a still window.
    await pause(250);
  }
  return `${name}=${median(js).toFixed(1)}+${median(frame).toFixed(1)}ms(layout ${median(layout).toFixed(1)})`;
}

/** The first built row: older ones sit in boxes of their own, and those are not rows. */
function firstRow(root: Gtk.Widget): Gtk.Widget | null {
  if (root.has_css_class('lotsman-gap')) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const row = firstRow(child);
    if (row) return row;
  }
  return null;
}

/** `showEarlier` builds over several frames: how long until the rows stop coming, and the longest frame. */
async function older(show: () => void): Promise<string> {
  const clock = window.get_frame_clock();
  if (!clock) throw new Error('no frame clock');
  let began = 0;
  let longest = 0;
  let last = 0;
  let count = countWidgets(view.widget);
  const start = GLib.get_monotonic_time();
  const before = clock.connect('before-paint', () => (began = GLib.get_monotonic_time()));
  const after = clock.connect_after('after-paint', () => {
    const now = GLib.get_monotonic_time();
    longest = Math.max(longest, now - began);
    const widgets = countWidgets(view.widget);
    if (widgets !== count) last = now - start;
    count = widgets;
  });
  show();
  await pause(1500);
  clock.disconnect(before);
  clock.disconnect(after);
  return `older=${(last / 1000).toFixed(0)}ms(longest frame ${(longest / 1000).toFixed(0)})`;
}

function shows(root: Gtk.Widget, text: string): boolean {
  if (root instanceof Gtk.Label && root.label.includes(text)) return true;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    if (shows(child, text)) return true;
  return false;
}

/** A hidden chat draws no chunk, and shows all of them, at the end, once it is back. */
async function hidden(): Promise<string> {
  view.followEnd();
  view.appendEntries([{ kind: 'agent', text: 'before ', at: AT }]);
  view.setShown(false);
  for (let n = 0; n < 20; n++) {
    view.appendEntries([{ kind: 'agent', text: `unseen${n} `, at: AT }]);
    await pause(20);
  }
  await pause(200);
  const drawn = shows(view.widget, 'unseen');
  view.setShown(true);
  const back = shows(view.widget, 'unseen19');
  await pause(300);
  const adjustment = view.scroller.get_vadjustment();
  const gap = adjustment ? adjustment.get_upper() - adjustment.get_page_size() - adjustment.get_value() : 0;
  return `hidden: drawn=${drawn} after=${back} end-gap=${gap.toFixed(0)}px`;
}

/**
 * How far the text on screen moves when the reader scrolls near the top and the older page is built
 * above it, in pixels: the first built row's place in the pane one frame after the scroll, and again
 * once the page has come. 0 is a stable anchor. Also how many widgets the page added.
 */
async function anchorDrift(): Promise<[number, number]> {
  const scroller = view.scroller as Gtk.ScrolledWindow;
  const anchor = firstRow(scroller);
  if (!anchor) return [Number.NaN, 0];
  const y = (): number => anchor.compute_bounds(scroller)[1].get_y();
  const widgets = countWidgets(view.widget);
  // A scroll that is not the view's own, as a reader's is.
  await timed(() => scroller.get_vadjustment()?.set_value(40));
  const before = y();
  await pause(1500);
  return [y() - before, countWidgets(view.widget) - widgets];
}

async function main(): Promise<void> {
  await pause(1500);
  const rssBefore = rssMiB();
  const [openJs, openFrame, openLayout] = await timed(() => view.setEntries(history));
  // The open's own idles (the follow, the one collection a switch schedules) settle first.
  await pause(2000);
  const rows = countWidgets(view.widget);
  const rss = rssMiB();
  const parts = [
    `entries=${ENTRIES}`,
    `open=${openJs.toFixed(0)}ms(+${openFrame.toFixed(0)}ms frame, layout ${openLayout.toFixed(0)})`,
    `widgets=${rows}`,
    `rss=+${(rss - rssBefore).toFixed(0)}MiB`,
  ];
  parts.push(await repeat('frame', () => {}, true));
  parts.push(
    await repeat('chunk', (n) => {
      view.appendEntries([{ kind: 'agent', text: `more${n} `, at: AT }]);
    }),
  );
  parts.push(await repeat('tool', (n) => view.appendEntries([tool(`x${n}`, 'pending')])));
  parts.push(await repeat('key', () => composer.buffer.insert_at_cursor('a', -1)));
  // A long stream while following: the view must stay on the end and keep its widget count.
  for (let n = 0; n < 120; n++) {
    view.appendEntries([tool(`y${n}`, 'completed')]);
    if (n % 10 === 0) await pause(50);
  }
  await pause(1000);
  const adjustment = view.scroller.get_vadjustment();
  const short = adjustment ? adjustment.get_upper() - adjustment.get_page_size() - adjustment.get_value() : 0;
  parts.push(`after-120-rows: widgets=${countWidgets(view.widget)} end-gap=${short.toFixed(0)}px`);
  const earlier = (view as unknown as { showEarlier?: () => void }).showEarlier;
  if (earlier) {
    parts.push(await older(() => earlier.call(view)));
    const [drift, added] = await anchorDrift();
    parts.push(`scroll-to-top: +${added} widgets, drift=${drift.toFixed(1)}px`);
  }
  parts.push(await hidden());
  print(parts.join(' '));
  loop.quit();
}

main().catch((error: unknown) => {
  print(`probe failed: ${String(error)}`);
  loop.quit();
});
loop.run();
