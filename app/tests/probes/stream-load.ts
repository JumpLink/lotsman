/**
 * What streaming into a long conversation costs the main loop, measured on the real `TranscriptView`.
 *
 * A synthetic transcript of `LOTSMAN_PROBE_TURNS` turns (default 250: a prompt, an answer and five tool
 * calls each, about 1,750 rows) is opened, then an answer streams in at one chunk every 30 ms for six
 * seconds, with a tool call and its update every twentieth chunk, the shape a working agent has. Reported:
 * the JS time `appendEntries` takes per chunk, the main loop's lateness (a 10 ms timer: how late it
 * fires is how long the person's input would have waited), and frames drawn while it streams.
 *
 * Runs on any display; on a machine without a private compositor use GTK's own offscreen one, which
 * steals no focus:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/stream-load.ts --app gjs --outfile /tmp/stream-load.gjs.mjs
 * gtk4-broadwayd :5 & GDK_BACKEND=broadway BROADWAY_DISPLAY=:5 gjs -m /tmp/stream-load.gjs.mjs
 * ```
 *
 * Or `<werkstatt>/scripts/headless-run -- gjs -m /tmp/stream-load.gjs.mjs` where mutter exists.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { TranscriptEntry } from '@lotsman/session';
// Reached past the barrel on purpose: the probe measures the view itself.
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

const TURNS = Number(GLib.getenv('LOTSMAN_PROBE_TURNS') ?? '250');
const CHUNK_MS = 30;
const STREAM_MS = 6000;
const AT = '2026-09-30T10:00:00.000Z';
const ANSWER =
  'A synthetic answer with **bold** words, `inline code` and a [link](https://example.org), long enough ' +
  'to wrap over several lines at the phone width so that Pango has real layout work to do for it. ';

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

const history: TranscriptEntry[] = [];
for (let turn = 0; turn < TURNS; turn++) {
  history.push({ kind: 'user', text: `Question ${turn}`, at: AT, prompt: true });
  for (let call = 0; call < 5; call++) {
    history.push(tool(`t${turn}-${call}`, 'pending'));
    history.push(tool(`t${turn}-${call}`, 'completed'));
  }
  history.push({ kind: 'agent', text: ANSWER.repeat(3), at: AT });
}

const view = new TranscriptView();
const window = new Gtk.Window({ defaultWidth: 360, defaultHeight: 720, child: view.widget });
window.present();

const percentile = (values: number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0;
};

GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
  let t = GLib.get_monotonic_time();
  view.setEntries(history);
  const openMs = (GLib.get_monotonic_time() - t) / 1000;
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
    const appendMs: number[] = [];
    const lateMs: number[] = [];
    let frames = 0;
    const clock = window.get_frame_clock();
    const paint = clock?.connect('after-paint', () => frames++);
    let expected = GLib.get_monotonic_time() + 10_000;
    const tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 10, () => {
      const now = GLib.get_monotonic_time();
      lateMs.push(Math.max(0, (now - expected) / 1000));
      expected = now + 10_000;
      return GLib.SOURCE_CONTINUE;
    });
    // A reader who keeps the stream in view: the follow path runs too, which is the real case.
    let n = 0;
    const stream = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CHUNK_MS, () => {
      n++;
      const batch: TranscriptEntry[] =
        n % 20 === 0
          ? [
              tool(`s${n}`, 'pending'),
              tool(`s${n}`, 'completed'),
              { kind: 'agent', text: 'After the read, ', at: AT },
            ]
          : [{ kind: 'agent', text: `word${n} `, at: AT }];
      t = GLib.get_monotonic_time();
      view.appendEntries(batch);
      appendMs.push((GLib.get_monotonic_time() - t) / 1000);
      return GLib.SOURCE_CONTINUE;
    });
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, STREAM_MS, () => {
      GLib.source_remove(stream);
      GLib.source_remove(tick);
      if (paint !== undefined) clock?.disconnect(paint);
      const sum = appendMs.reduce((a, b) => a + b, 0);
      print(
        `turns=${TURNS} rows≈${TURNS * 7} open=${openMs.toFixed(0)}ms chunks=${appendMs.length} ` +
          `appendEntries mean=${(sum / appendMs.length).toFixed(2)}ms p95=${percentile(appendMs, 95).toFixed(1)}ms ` +
          `max=${Math.max(...appendMs).toFixed(1)}ms busy=${((sum / STREAM_MS) * 100).toFixed(0)}% | ` +
          `loop lateness p95=${percentile(lateMs, 95).toFixed(1)}ms max=${Math.max(...lateMs).toFixed(1)}ms | ` +
          `frames=${frames} (${((frames * 1000) / STREAM_MS).toFixed(0)} fps)`,
      );
      loop.quit();
      return GLib.SOURCE_REMOVE;
    });
    return GLib.SOURCE_REMOVE;
  });
  return GLib.SOURCE_REMOVE;
});

loop.run();
