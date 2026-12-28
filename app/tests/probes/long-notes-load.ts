/**
 * What a chat with very long texts costs per layout, on the real `TranscriptView`: 205 lines about finished
 * scripts of 370 characters each and a message of 20,000 characters, as chats had them that stood still for
 * many seconds. Reported per phase: the longest main loop pause and the work of one step.
 *
 * **Exits 1 when the main loop pauses anywhere for longer than `MAX_MS`.**
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/long-notes-load.ts --app gjs --outfile /tmp/long-notes.gjs.mjs
 * <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/long-notes.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import System from 'system';

import type { TranscriptEntry } from '@lotsman/session';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

const MAX_MS = 400;
const AT = '2026-12-01T10:00:00.000Z';
const command = 'cd ~/fixture/project; ./run-the-check.sh --all 2>&1 | tail -5 && echo done; '.repeat(5);

Adw.init();
const now = () => GLib.get_monotonic_time() / 1000;

const notes = Array.from({ length: 205 }, (_each, n): TranscriptEntry => {
  const title = `${n} ${command}`.slice(0, 370);
  const to = new Date(Date.parse(AT) + 180_000).toISOString();
  return {
    kind: 'system',
    text: `Background script finished after 3 min: ${title}`,
    at: AT,
    sessionId: 's1',
    task: { event: 'ended', kind: 'script', state: 'completed', title, from: AT, to },
  };
});
const view = new TranscriptView();
const bin = new Gtk.Box({ hexpand: true });
bin.append(view.widget);
const window = new Gtk.Window({ defaultWidth: 760, defaultHeight: 640, child: bin });
const message: TranscriptEntry = { kind: 'user', text: command.repeat(53), at: AT, sessionId: 's1' };
const answer: TranscriptEntry = { kind: 'agent', text: 'A synthetic answer.', at: AT, sessionId: 's1' };
window.present();

let last = now();
let worst = 0;
GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
  const at = now();
  worst = Math.max(worst, at - last);
  last = at;
  return GLib.SOURCE_CONTINUE;
});
const rest = (ms: number) =>
  new Promise<void>((done) => {
    GLib.timeout_add(GLib.PRIORITY_LOW, ms, () => (done(), GLib.SOURCE_REMOVE));
  });
const cpu = () => {
  const [, bytes] = GLib.file_get_contents('/proc/self/stat');
  const fields = new TextDecoder().decode(bytes).split(') ')[1]!.split(' ');
  return (Number(fields[11]) + Number(fields[12])) * 10;
};
let bad = false;
async function phase(name: string, times: number, step: (n: number) => void): Promise<void> {
  await rest(800);
  worst = 0;
  last = now();
  const from = cpu();
  for (let n = 0; n < times; n += 1) {
    step(n);
    await rest(40);
  }
  await rest(300);
  bad ||= worst > MAX_MS;
  console.log(
    `RESULT ${worst > MAX_MS ? 'FAIL' : 'ok'} ${name}: longest pause ${Math.round(worst)} ms (at most ${MAX_MS}), ` +
      `${Math.round((cpu() - from) / times)} ms of work per step`,
  );
}

await rest(500);
await phase('lines come one by one', 60, (n) => view.appendEntries([notes[n]!]));
view.setEntries([message, ...notes, answer]);
await rest(1500);
await phase('the width changes', 10, (n) => {
  bin.marginEnd = n % 2 === 0 ? 60 : 0;
});
const adjustment = view.scroller.get_vadjustment()!;
await phase('the reader scrolls', 30, (n) => adjustment.set_value(adjustment.get_upper() * (0.7 - n * 0.01)));
await phase('an answer streams in', 30, () => view.appendEntries([answer]));
System.exit(bad ? 1 : 0);
