/**
 * Subagents of an agent that has its own channel for them (opencode, ADR 0051), through the real
 * `LotsmanChat` and the stand-in agent.
 *
 * It proves: two child sessions are two rows with a name and a step after the turn has ended, and the chat
 * counts as working; the question one of them asks under the parent's id is labelled and Auto leaves it to
 * the person; how each ended stands in the transcript.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/subagents.ts --app gjs --outfile /tmp/subagents.gjs.mjs
 * PROBE_WIDTH=360 PROBE_PNG=/tmp/subagents <werkstatt>/scripts/headless-run --size 360x740 -- \
 *   ./node_modules/.bin/gjsify run /tmp/subagents.gjs.mjs
 * ```
 *
 * `PROBE_PNG` is a path prefix: `<prefix>-<width>-{running,asked,ended}.png`. Exits 1 on any failure.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand } from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';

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

/** Every mapped widget of a kind under `root`. */
function all<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child instanceof type && child.get_mapped() ? [child] : []), ...all(child, type));
  return found;
}
const expanders = (root: Gtk.Widget) => all(root, Gtk.Expander);
const labels = (root: Gtk.Widget) => all(root, Gtk.Label).map((label) => label.label);
const named = (root: Gtk.Widget, text: string) =>
  all(root, Gtk.Button).find((button) => button.label === text || labels(button).includes(text));

async function main(): Promise<void> {
  Adw.init();
  installWidgetCss();
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '60', true);
  GLib.setenv('LOTSMAN_STANDIN_SUBAGENTS', '2500', true);
  const stored: TranscriptEntry[] = [];
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd: mkdtempSync(join(tmpdir(), 'lotsman-subagents-')), home: null },
    // Auto would answer an edit of the chat's own; a subagent's is still a question.
    permissionMode: 'auto',
    appendTurns: (_id, entries) => void stored.push(...entries),
  });
  const window = new Gtk.Window({ defaultWidth: width, defaultHeight: 740, child: chat });
  window.present();
  chat.newChat();
  await sleep(500);
  chat.send('Write the notes and look for the parser, each in a subagent');
  const strip = (): Gtk.Expander | null =>
    expanders(chat).find((one) => labels(one).some((label) => label.includes('running'))) ?? null;
  await soon('no strip', () => strip() !== null, 4000);
  await soon('the turn did not end', () => !chat.turnRunning, 2000);
  const shown = strip();
  if (!shown) return;
  if (!chat.tasksRunning) fail('the chat does not count as working');
  shown.expanded = true;
  await sleep(500);
  const rows = labels(shown);
  for (const text of ['Write the notes', 'Look for the parser'])
    if (rows.filter((label) => label === text).length !== 1)
      fail(`not one row "${text}": ${rows.join(' | ')}`);
  for (const step of ['read notes.md', 'grep src'])
    if (!rows.some((label) => label.startsWith('Subagent running') && label.endsWith(step)))
      fail(`no row doing "${step}": ${rows.join(' | ')}`);
  if (window.get_width() > width) fail(`the window grew to ${window.get_width()} px`);
  shoot(window, 'running');

  await soon('the subagent did not ask', () => labels(chat).includes('Subagent: Write the notes'), 4000);
  await sleep(500);
  if (!labels(chat).includes('Subagent: Write the notes')) fail('something answered before the person');
  shoot(window, 'asked');
  const allow = named(chat, 'Allow');
  if (!allow) return fail('no button to allow it once');
  allow.emit('clicked');
  const note = (text: string) =>
    stored.some((entry) => entry.task?.event === 'ended' && entry.text.includes(text));
  await soon(
    'the end is not on record',
    () => note('Subagent finished after < 1 min: Write the notes'),
    2000,
  );
  await soon(
    'the failure is not on record',
    () => note('Subagent failed after < 1 min: Look for the parser'),
    5000,
  );
  if (chat.tasksRunning || strip() !== null) fail('it still counts as working');
  await sleep(300);
  shoot(window, 'ended');
  window.destroy();
}

main()
  .catch((error) => fail(`${error}\n${error?.stack ?? ''}`))
  .finally(() => {
    console.log(failed ? 'FAILED' : `OK: shown, asked, ended (${width} px)`);
    loop.quit();
  });
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
