/**
 * The measuring half of `window-typing.ts`: opens the first long chat, then types, moves the pointer's focus away and
 * back, and changes the window's width. Reported per phase: processor time and the longest pause of the main loop.
 */
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import System from 'system';

const MAX_MS = 400;
const pause = (ms: number): Promise<void> =>
  new Promise((done) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (done(), GLib.SOURCE_REMOVE)));
function* below(widget: Gtk.Widget): Generator<Gtk.Widget> {
  yield widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield* below(child);
}
const find = <T extends Gtk.Widget>(from: Gtk.Widget, is: (w: Gtk.Widget) => boolean): T => {
  for (const widget of below(from)) if (is(widget)) return widget as T;
  throw new Error('not found');
};
const cpu = (): number => {
  const text = new TextDecoder().decode(GLib.file_get_contents('/proc/self/stat')[1]);
  const fields = text.slice(text.lastIndexOf(')') + 2).split(' ');
  return (Number(fields[11]) + Number(fields[12])) * 10;
};
let due = 0;
let worst = 0;
GLib.timeout_add(GLib.PRIORITY_HIGH, 10, () => {
  const now = GLib.get_monotonic_time() / 1000;
  if (due > 0) worst = Math.max(worst, now - due);
  due = now + 10;
  return GLib.SOURCE_CONTINUE;
});
let slow = false;
async function phase(name: string, times: number, every: number, step: (n: number) => void): Promise<void> {
  await pause(700);
  worst = 0;
  const from = cpu();
  const at = GLib.get_monotonic_time();
  for (let n = 0; n < times; n += 1) {
    step(n);
    await pause(every);
  }
  await pause(200);
  // Opening builds the rows and may take longer.
  slow ||= name !== 'open the chat' && worst > MAX_MS;
  const ms = Math.round((GLib.get_monotonic_time() - at) / 1000);
  console.log(`PROBE ${JSON.stringify({ phase: name, ms, cpuMs: cpu() - from, longestPause: Math.round(worst) })}`);
}

async function run(): Promise<void> {
  await pause(4000);
  const window = Gtk.Window.get_toplevels().get_item(0) as Gtk.Window;
  const label = (row: Gtk.Widget): boolean =>
    [...below(row)].some((w) => w instanceof Gtk.Label && w.label === 'Long 0');
  await phase('open the chat', 1, 2500, () => {
    const row = find<Gtk.ListBoxRow>(window, (w) => w instanceof Gtk.ListBoxRow && label(w));
    (row.get_parent() as Gtk.ListBox).emit('row-activated', row);
  });
  const chat = find<Gtk.Widget>(window, (w) => w.constructor.name === 'LotsmanChat' && w.get_mapped());
  const entry = find<Gtk.TextView>(chat, (w) => w instanceof Gtk.TextView && w.get_mapped() && w.editable);
  entry.grab_focus();
  await phase('type', 60, 50, (n) => entry.buffer.insert_at_cursor(n % 7 === 6 ? ' ' : 'x', 1));
  await phase('no keys, focus stays', 1, 3000, () => undefined);
  await phase('narrower and wider', 20, 50, (n) => {
    chat.marginEnd = (n % 10) * 12;
  });
  console.log(`PROBE ${JSON.stringify({ kept: slow ? `a pause over ${MAX_MS} ms` : 'nothing' })}`);
}
void run()
  .catch((error: unknown) => console.log(`PROBE ${JSON.stringify({ problem: String(error) })}`))
  // From a timer: `exit` in a promise job never returns.
  .finally(() => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 0, () => System.exit(0)));
