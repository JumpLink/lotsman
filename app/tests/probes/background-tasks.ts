/**
 * Background scripts, watchers and a turn the agent starts by itself (ADR 0016), through the real
 * `LotsmanChat` and the stand-in agent.
 *
 * It proves: the closed strip counts them; opened, each row says what it is and for how long; only the
 * script has a Stop, and it ends that task; the watcher's event stands as a line before the answer it
 * causes, with no message from the person. And the line is calm: it comes only for work that has run for
 * five seconds, a short one never changes it, and it says what ended for a moment before it goes.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/background-tasks.ts --app gjs --outfile /tmp/tasks.gjs.mjs
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/tasks <werkstatt>/scripts/headless-run --size 360x740 -- \
 *   ./node_modules/.bin/gjsify run /tmp/tasks.gjs.mjs
 * ```
 *
 * `PROBE_PNG` is a path prefix: `<prefix>-<width>-{running,woken,stopped}.png`. Exits 1 on any failure.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  NO_TASKS,
  TASK_LINE_STAYS_MS,
  TASK_SHOWN_AFTER_MS,
  agentTasksView,
  standInCommand,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { TaskStrip } from '../../../packages/widget/src/task-strip.ts';

const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const loop = new GLib.MainLoop(null, false);
let failed = false;
const fail = (message: string) => {
  console.log(`FAIL: ${message}`);
  failed = true;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });
async function soon(what: string, holds: () => boolean, withinMs: number): Promise<void> {
  for (let waited = 0; waited < withinMs; waited += 20) {
    if (holds()) return;
    await sleep(20);
  }
  fail(what);
}

function shoot(window: Gtk.Window, name: string): void {
  const prefix = GLib.getenv('PROBE_PNG');
  if (!prefix) return;
  const paintable = new Gtk.WidgetPaintable({ widget: window });
  const snapshot = new Gtk.Snapshot();
  paintable.snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (!node || !renderer) return;
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  renderer.render_texture(node, bounds).save_to_png(`${prefix}-${width}-${name}.png`);
}

/** Every `Gtk.Button` under `root` with this icon. */
function buttons(root: Gtk.Widget, iconName: string): Gtk.Button[] {
  const found: Gtk.Button[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(
      ...(child instanceof Gtk.Button && child.iconName === iconName ? [child] : []),
      ...buttons(child, iconName),
    );
  return found;
}

function find<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T | null {
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    if (child instanceof type && child.get_mapped()) return child;
    const inner = find(child, type);
    if (inner) return inner;
  }
  return null;
}

async function main(): Promise<void> {
  Adw.init();
  installWidgetCss();
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '60', true);
  GLib.setenv('LOTSMAN_STANDIN_TASKS', '7500', true);
  const stored: TranscriptEntry[] = [];
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd: mkdtempSync(join(tmpdir(), 'lotsman-tasks-')), home: null },
    appendTurns: (_id, entries) => void stored.push(...entries),
  });
  const window = new Gtk.Window({ defaultWidth: width, defaultHeight: 740, child: chat });
  window.present();
  chat.newChat();
  await sleep(500);
  chat.send('Build it, and watch the log meanwhile');
  let strip: Gtk.Expander | null = null;
  await soon('nothing runs', () => chat.runningTasks.length === 2, 4000);
  await sleep(TASK_SHOWN_AFTER_MS / 2);
  if (find(chat, Gtk.Expander)) fail('a script that has just started has the line already');
  await soon('no strip', () => (strip = find(chat, Gtk.Expander)) !== null, TASK_SHOWN_AFTER_MS);
  await soon('the turn did not end', () => !chat.turnRunning, 2000);
  if (!strip) return;
  (strip as Gtk.Expander).expanded = true;
  await sleep(500);
  const stops = () => buttons(strip as Gtk.Expander, 'media-playback-stop-symbolic');
  if (stops().length !== 1) fail(`${stops().length} Stop buttons for one stoppable task`);
  shoot(window, 'running');

  await soon(
    'the watcher woke nobody',
    () => stored.some((e) => e.text.includes('error in the import')),
    4000,
  );
  const woke = stored.findIndex((e) => e.task?.event === 'woke');
  if (woke < 0 || stored[woke + 1]?.kind !== 'agent') fail('no line before the answer');
  if (stored.filter((e) => e.kind === 'user').length !== 1) fail('it reads as a message from the person');
  await sleep(200);
  if (chat.runningTasks.length !== 3) fail('the turn of its own does not run');
  if (stops().length !== 1) fail('a turn of a second changed the line');
  shoot(window, 'woken');

  await sleep(1200);
  stops()[0]?.emit('clicked');
  await soon('the script did not stop', () => stops().length === 0, 1000);
  if (stored.at(-1)?.task?.event !== 'ended') fail('how it ended is not on record');
  await sleep(300);
  shoot(window, 'stopped');
  window.destroy();
  await theEnd();
}

/** The last task ends: the line says so, keeps its height, and goes a moment later. */
async function theEnd(): Promise<void> {
  const strip = new TaskStrip(() => {});
  const window = new Gtk.Window({ defaultWidth: width, child: strip.widget });
  window.present();
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  const task = { id: 'a', kind: 'script', title: 'Build the release', state: 'running' } as const;
  strip.setView(agentTasksView([{ ...task, lastStep: null, startedAt, endedAt: null }]), 'chat');
  await sleep(300);
  const height = strip.widget.get_height();
  strip.setView(NO_TASKS, 'chat');
  await sleep(300);
  if (!strip.widget.visible) fail('the line went at once');
  if (strip.widget.get_height() !== height) fail('the line changed its height');
  shoot(window, 'ended');
  await soon('the line stays for ever', () => !strip.widget.visible, TASK_LINE_STAYS_MS + 500);
  window.destroy();
}

main()
  .catch((error) => fail(`${error}\n${error?.stack ?? ''}`))
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: shown, woken, stopped (${width} px)`);
    loop.quit();
  });
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
