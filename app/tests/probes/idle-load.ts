/**
 * What an idle window with a long conversation costs, measured on the real transcript, composer and usage line.
 *
 * A synthetic transcript of `LOTSMAN_PROBE_TURNS` turns (default 250: a prompt, an answer and five tool
 * calls each, about 1,750 rows) is opened in a phone-sized window with the composer and the usage line
 * under it, the layout of a chat. Then nothing happens, in phases of `LOTSMAN_PROBE_PHASE_MS` (default
 * 8 s) each:
 *
 * - `idle`: no turn, no task, usage hidden;
 * - `working`: a turn runs with nothing streaming, so its line shows, the dots step and the clock counts;
 * - `tasks`: no turn, one background task, so the strip's spinner turns;
 * - `usage`: the usage line shows;
 * - `all`: the three at once, the state the person reported.
 *
 * Reported per phase: the process CPU time (all threads, from `/proc/self/stat`) as a share of one core,
 * frames and layouts per second, how often the transcript itself was snapshotted, and the main loop's
 * time per frame; once: the resident memory before and after the transcript, per row and per widget.
 * `LOTSMAN_PROBE_CHURN=1` adds a streamed answer and six re-opens, for where memory goes over time;
 * it fails when the six grow resident memory by more than `CHURN_MIB`.
 *
 * **Exits 1 when any phase draws more than `MAX_FPS` frames a second**, a running turn included:
 * nothing streams here, so the two steps a second of its line are all a turn may draw. Every frame
 * walks the whole transcript in the renderer, about 10 ms at 1,750 rows on the phone, so anything that
 * keeps the frame clock running costs a core (docs/surface-rules.md, "Motion costs a whole frame").
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/idle-load.ts --app gjs --outfile /tmp/idle-load.gjs.mjs
 * <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/idle-load.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  TASK_LINE_STAYS_MS,
  agentStatus,
  agentTasksView,
  type AgentTask,
  type UsageView,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';
// Reached past the barrel on purpose: the probe measures the widgets themselves.
import { Composer } from '../../../packages/widget/src/composer.ts';
import { ConfigRow } from '../../../packages/widget/src/config-row.ts';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';
import { UsageIndicator } from '../../../packages/widget/src/usage-indicator.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

const TURNS = Number(GLib.getenv('LOTSMAN_PROBE_TURNS') ?? '250');
const PHASE_MS = Number(GLib.getenv('LOTSMAN_PROBE_PHASE_MS') ?? '8000');
const SETTLE_MS = 1500;
/** Six re-opens may grow resident memory this much: one transcript's worth, not six. */
const CHURN_MIB = 60;
const AT = '2026-09-30T10:00:00.000Z';
const ANSWER =
  'A synthetic answer with **bold** words, `inline code` and a [link](https://example.org), long enough ' +
  'to wrap over several lines at the phone width so that Pango has real layout work to do for it. ';

const decoder = new TextDecoder();
function readProc(name: string): string {
  const [, bytes] = GLib.file_get_contents(`/proc/self/${name}`);
  return decoder.decode(bytes);
}
/** utime + stime of every thread, in clock ticks (USER_HZ, 100 on Linux). */
function cpuTicks(): number {
  const stat = readProc('stat');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(fields[11]) + Number(fields[12]);
}
function rssMiB(): number {
  const match = /VmRSS:\s+(\d+) kB/.exec(readProc('status'));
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

const HIDDEN_USAGE: UsageView = {
  visible: false,
  severity: 'normal',
  contextFree: null,
  context: null,
  contextSize: null,
  compactAt: null,
  contextSeverity: 'normal',
  limit: null,
  limitSeverity: 'normal',
  cost: null,
  rows: [],
  description: '',
  refreshAt: null,
};
const SHOWN_USAGE: UsageView = {
  ...HIDDEN_USAGE,
  visible: true,
  contextFree: 0.62,
  context: '62 % free',
  contextSize: 200_000,
  limit: '5 h: 40 %, resets 07:00',
  cost: '0.42 USD',
  description: '62 % free',
  // A reset an hour ahead: the indicator's own timer is armed, as in a real session.
  refreshAt: Date.now() + 3_600_000,
};
const TASK: AgentTask = {
  id: 'task-1',
  kind: 'background',
  title: 'npm test',
  lastStep: null,
  state: 'running',
  startedAt: AT,
  endedAt: null,
};

/** A widget at the end of the transcript that counts how often GTK snapshots it: the transcript redrawn. */
let snapshots = 0;
const Sentinel = GObject.registerClass(
  { GTypeName: 'LotsmanProbeSentinel' },
  class extends Gtk.Widget {
    override vfunc_snapshot(_snapshot: Gtk.Snapshot): void {
      snapshots++;
    }
  },
);

const view = new TranscriptView();
let usageView = HIDDEN_USAGE;
const usage = new UsageIndicator(() => usageView, {
  sections: ({ rows }) => [{ title: null, note: null, rows }],
});
const agent = agentStatus({ status: 'attached', name: 'Probe' });
const composer = new Composer({
  onSend: () => {},
  onStop: () => {},
  input: { state: 'idle', agent, sessionId: 's1' },
  config: new ConfigRow({ onSelect: () => {} }),
});
const content = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
view.widget.vexpand = true;
content.append(view.widget);
content.append(usage.widget);
content.append(composer.widget);
const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 720, content });
window.present();

interface Phase {
  readonly name: string;
  readonly working: boolean;
  readonly tasks: boolean;
  readonly usage: boolean;
}
/** `working` before the still ones after it on purpose: a line that is gone must stop drawing too. */
const PHASES: readonly Phase[] = [
  { name: 'idle', working: false, tasks: false, usage: false },
  { name: 'working', working: true, tasks: false, usage: false },
  { name: 'tasks', working: false, tasks: true, usage: false },
  { name: 'usage', working: false, tasks: false, usage: true },
  { name: 'all', working: true, tasks: true, usage: true },
];
/** Any phase may draw this many frames a second at most: a turn's line steps twice, plus a tooltip or a fade. */
const MAX_FPS = 3;
let failures = 0;

async function measure(phase: Phase): Promise<string> {
  composer.setInput({ state: phase.working ? 'thinking' : 'idle', agent, sessionId: 's1' });
  view.setTurnNote(phase.working ? 'The agent is working' : '', phase.working ? 'working' : 'still');
  composer.setTasks(agentTasksView(phase.tasks ? [TASK] : []));
  usageView = phase.usage ? SHOWN_USAGE : HIDDEN_USAGE;
  usage.setView(usageView);
  // Long enough for the overlay scrollbar to fade out after the open: that is a settle, not a cost.
  // And for the task line of the phase before, which stays for a moment after its last task.
  await pause(SETTLE_MS * 2 + TASK_LINE_STAYS_MS);
  let frames = 0;
  const clock = window.get_frame_clock();
  // `paint`, not `after-paint`: that one also comes for the empty cycle GDK adds after a drawn one.
  const paint = clock?.connect('paint', () => frames++);
  let layouts = 0;
  let paintStart = 0;
  let paintUs = 0;
  const layout = clock?.connect('layout', () => layouts++);
  const started = clock?.connect('before-paint', () => (paintStart = GLib.get_monotonic_time()));
  const painted = clock?.connect('after-paint', () => {
    if (paintStart) paintUs += GLib.get_monotonic_time() - paintStart;
    paintStart = 0;
  });
  snapshots = 0;
  const ticks = cpuTicks();
  const start = GLib.get_monotonic_time();
  await pause(PHASE_MS);
  const seconds = (GLib.get_monotonic_time() - start) / 1e6;
  const cpu = (cpuTicks() - ticks) / 100 / seconds;
  if (paint !== undefined) clock?.disconnect(paint);
  if (layout !== undefined) clock?.disconnect(layout);
  if (painted !== undefined) clock?.disconnect(painted);
  if (started !== undefined) clock?.disconnect(started);
  const fps = frames / seconds;
  const failed = fps > MAX_FPS;
  if (failed) failures++;
  return (
    `${failed ? 'FAIL ' : ''}${phase.name.padEnd(8)} cpu=${(cpu * 100).toFixed(1)}% frames=${fps.toFixed(1)}/s ` +
    `layouts=${(layouts / seconds).toFixed(1)}/s transcript-snapshots=${(snapshots / seconds).toFixed(1)}/s ` +
    `paint=${frames ? (paintUs / frames / 1000).toFixed(2) : '0'}ms/frame rss=${rssMiB().toFixed(0)}MiB`
  );
}

/**
 * Where resident memory goes once the transcript is open: a streamed answer (each chunk rebuilds the
 * last bubble), then the same conversation opened again six times, collected after each, the way switching chats does.
 * A number that keeps climbing here is memory the process never gets back.
 */
async function churn(): Promise<void> {
  const seconds = 20;
  for (let n = 0; n < (seconds * 1000) / 30; n++) {
    view.appendEntries([{ kind: 'agent', text: `word${n} `, at: AT }]);
    if (n % 50 === 0) await pause(30);
  }
  await pause(SETTLE_MS);
  let line = `churn: after ${seconds} s of chunks rss=${rssMiB().toFixed(0)}MiB`;
  const first = rssMiB();
  let open = 0;
  for (open = 1; open <= 6; open++) {
    const start = GLib.get_monotonic_time();
    view.setEntries(history);
    const ms = (GLib.get_monotonic_time() - start) / 1000;
    await pause(SETTLE_MS);
    line += `, reopen ${open} rss=${rssMiB().toFixed(0)}MiB (${ms.toFixed(0)} ms)`;
  }
  print(line);
  // Each re-open drops a whole transcript; the view collects after it, so six of them stay near one.
  if (rssMiB() - first > CHURN_MIB) {
    failures++;
    print(`FAIL churn: rss grew ${(rssMiB() - first).toFixed(0)} MiB over six re-opens (limit ${CHURN_MIB})`);
  }
}

async function main(): Promise<void> {
  await pause(SETTLE_MS);
  const before = rssMiB();
  const widgetsBefore = countWidgets(content);
  view.setEntries(history);
  await pause(SETTLE_MS * 2);
  // The column the rows live in: scroller → viewport → clamp → column.
  const column = view.widget.get_first_child()?.get_first_child()?.get_first_child();
  if (column instanceof Gtk.Box) column.append(new Sentinel({ heightRequest: 1 }));
  else print('no transcript column found; transcript-snapshots will read 0');
  const after = rssMiB();
  const widgets = countWidgets(content) - widgetsBefore;
  const rows = TURNS * 7;
  print(
    `turns=${TURNS} rows≈${rows} widgets=${widgets} rss ${before.toFixed(0)}→${after.toFixed(0)}MiB ` +
      `(+${(((after - before) * 1024) / rows).toFixed(1)} KiB/row, ` +
      `${(((after - before) * 1024 * 1024) / widgets).toFixed(0)} B/widget)`,
  );
  if (GLib.getenv('LOTSMAN_PROBE_CHURN') === '1') await churn();
  // The compositor's own start (gnome-shell's, where there is no mutter binary) still sends the window
  // a few frames' worth of events for some seconds; measured without this, the first phase read 4 frames
  // a second and the same phase a minute later 0.6.
  await pause(SETTLE_MS * 4);
  const only = GLib.getenv('LOTSMAN_PROBE_PHASES')?.split(',');
  for (const phase of PHASES) if (!only || only.includes(phase.name)) print(await measure(phase));
}

main()
  .catch((error: unknown) => {
    failures++;
    print(`probe failed: ${error instanceof Error ? error.stack : String(error)}`);
  })
  .finally(() => loop.quit());
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failures === 0 ? 0 : 1);
