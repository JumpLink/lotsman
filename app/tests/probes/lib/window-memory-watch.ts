/**
 * The measuring half of `window-memory.ts`; loaded before the app, whose module only returns when it ends.
 *
 * It works the real window the way a person does (a click on a row of the list, a message in a chat) and says after
 * every step what the process holds, always after a collection, so that what is counted is kept and not garbage:
 *
 * - `rss`, and of it `heap` (malloc) and `anon` (everything else that is anonymous, the JS heap among it);
 * - `js`: the JS engine's cells, and `jsMalloc`: what it keeps in malloc for them, long strings above all. What
 *   `heap` has beyond `jsMalloc` is GTK's;
 * - `gcMs`: how long that collection took, which is how long the window stands still for one;
 * - `chats`: how many chat widgets are alive, and `inStack`, how many the window still has;
 * - `rows` and `shown`: the same of the list's rows, and `pieces` and `drawn` of the transcripts' rows;
 * - `menus`: how many of the settings menus opened are alive; all of them are closed.
 *
 * **It fails on what stays, not on how much there is** (`hold`): what is alive beyond what is on screen, and
 * how much the heap grew per round.
 */
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import System from 'system';

const env = (name: string, otherwise: number): number =>
  Number(GLib.getenv(`LOTSMAN_PROBE_${name}`) ?? otherwise);
const DIR = GLib.getenv('LOTSMAN_PROBE_DIR') ?? '/tmp';
const ROUNDS = env('ROUNDS', 20);
const STREAM_SECONDS = env('STREAM_SECONDS', 0);
const STREAM_CHATS = env('STREAM_CHATS', 3);
/** `heap`: write a heap dump at the end, for a look at what holds what. Only with a small store. */
const DUMP = GLib.getenv('LOTSMAN_PROBE_DUMP');

/** `CSS.optionsButton` of `@lotsman/widget`. */
const OPTIONS_BUTTON = 'lotsman-options-button';

/** What the probe needs of a `LotsmanChat`. */
interface Chat extends Gtk.Widget {
  readonly openSessionId: string | null;
  readonly turnRunning: boolean;
  send(text: string): string;
}

const decoder = new TextDecoder();
const read = (path: string): string => decoder.decode(GLib.file_get_contents(path)[1]);
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

function* below(widget: Gtk.Widget): Generator<Gtk.Widget> {
  yield widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield* below(child);
}
const window = (): Gtk.Window => Gtk.Window.get_toplevels().get_item(0) as Gtk.Window;
const isChat = (widget: Gtk.Widget): widget is Chat => widget.constructor.name === 'LotsmanChat';

/** Counts widgets that are alive, whether the window still has them or not. */
class Census<T extends Gtk.Widget> {
  readonly #alive = new Set<number>();
  readonly #registry = new FinalizationRegistry<number>((n) => this.#alive.delete(n));
  readonly #seen = new WeakSet<T>();
  #count = 0;

  see(widgets: readonly T[]): readonly T[] {
    for (const widget of widgets) {
      if (this.#seen.has(widget)) continue;
      this.#seen.add(widget);
      this.#alive.add(++this.#count);
      if (DUMP) (widget as unknown as Record<string, string>)['probeMark'] = `${this.name} ${this.#count}`;
      this.#registry.register(widget, this.#count);
    }
    return widgets;
  }

  constructor(readonly name: string) {}

  get made(): number {
    return this.#count;
  }
  get alive(): number {
    return this.#alive.size;
  }
}
const chats = new Census<Chat>('chat');
const rows = new Census<Gtk.ListBoxRow>('row');
const pieces = new Census<Gtk.Widget>('piece');
const menus = new Census<Gtk.Popover>('menu');

/** The chats the window has now; each is remembered until it is collected. */
const chatsNow = (): readonly Chat[] => chats.see([...below(window())].filter(isChat));
const rowsNow = (): readonly Gtk.ListBoxRow[] =>
  rows.see([...below(window())].filter((widget) => widget instanceof Gtk.ListBoxRow));
/** What a transcript is made of: every message and tool line is a box with one of these classes in it. */
const piecesNow = (): readonly Gtk.Widget[] =>
  pieces.see([...below(window())].filter((widget) => widget.has_css_class('lotsman-gap')));

/** The longest the main loop stood still since the last look, and how often for more than 100 ms. */
let late: number[] = [];
let due = 0;
GLib.timeout_add(GLib.PRIORITY_HIGH, 20, () => {
  const now = GLib.get_monotonic_time() / 1000;
  if (due > 0 && now - due > 100) late.push(Math.round(now - due));
  due = now + 20;
  return GLib.SOURCE_CONTINUE;
});

function mib(kib: number): number {
  return Math.round(kib / 102.4) / 10;
}
let dumps = 0;
function memory() {
  let [heap, anon, rss, inHeap, named] = [0, 0, 0, false, false];
  for (const line of read('/proc/self/smaps').split('\n')) {
    const map = /^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \S+\s*(.*)$/.exec(line);
    if (map) {
      inHeap = map[1] === '[heap]';
      named = map[1]!.startsWith('/');
    } else if (line.startsWith('Rss:')) {
      const kib = Number(/\d+/.exec(line)![0]);
      rss += kib;
      if (inHeap) heap += kib;
      else if (!named) anon += kib;
    }
  }
  // A file of its own each time: the dump is added to one that is there.
  const path = `${DIR}/memory-info-${++dumps}`;
  System.dumpMemoryInfo(path);
  const js = JSON.parse(/\{[^]*?\n\}/.exec(read(path))![0]) as { gcBytes: number; mallocBytes: number };
  return {
    rss: mib(rss),
    heap: mib(heap),
    anon: mib(anon),
    js: mib(js.gcBytes / 1024),
    jsMalloc: mib(js.mallocBytes / 1024),
  };
}

/** Alive though it left the window. A few are allowed: a closure that was just compiled can hold the last one. */
const SPARE = 3;
/** How much the heap may grow per round: malloc keeps its peak. A chat that stays costs 7 to 13, a search used to cost 50. */
const MIB_PER_ROUND = 4;
const failures: string[] = [];
function hold(name: string, what: string, is: number, most: number): void {
  if (is > most) failures.push(`${name}: ${what} ${is}, at most ${most}`);
}

let base = 0;
let heapBefore = 0;
async function step(name: string, rounds = 0): Promise<void> {
  const [inStack, shown, drawn] = [chatsNow().length, rowsNow().length, piecesNow().length];
  const stood = late;
  const before = memory().rss;
  await pause(1200);
  System.gc();
  await pause(200);
  const start = GLib.get_monotonic_time();
  System.gc();
  const gcMs = Math.round((GLib.get_monotonic_time() - start) / 1000);
  await pause(200);
  const now = memory();
  base ||= now.rss;
  print(
    `PROBE ${JSON.stringify({ step: name, ...now, grown: Math.round(now.rss - base), before, gcMs, chats: chats.alive, inStack, rows: rows.alive, shown, rowsMade: rows.made, pieces: pieces.alive, drawn, menus: menus.alive, stood: stood.length, worst: Math.max(0, ...stood) })}`,
  );
  hold(name, 'chats alive', chats.alive, inStack + SPARE);
  hold(name, 'rows alive', rows.alive, shown + SPARE + Math.round(shown / 20));
  // The rows of one spare chat, as many as a transcript builds.
  hold(name, 'transcript rows alive', pieces.alive, drawn + 200);
  hold(name, 'closed menus alive', menus.alive, SPARE);
  if (rounds > 0) hold(name, 'heap grown by', Math.round(now.heap - heapBefore), rounds * MIB_PER_ROUND);
  heapBefore = now.heap;
  late = [];
  due = 0;
}

/** The row whose title is `title`: what a person would click. */
function row(title: string): Gtk.ListBoxRow {
  for (const widget of below(window()))
    if (widget instanceof Gtk.Label && widget.label === title)
      return widget.get_ancestor(Gtk.ListBoxRow.$gtype) as Gtk.ListBoxRow;
  throw new Error(`no row "${title}"`);
}
const openMs: number[] = [];
async function open(title: string): Promise<void> {
  const target = row(title);
  const start = GLib.get_monotonic_time();
  (target.get_parent() as Gtk.ListBox).emit('row-activated', target);
  // Until the first frame after it is drawn.
  await new Promise<void>((resolve) => {
    const clock = window().get_frame_clock()!;
    const id: number = clock.connect('after-paint', () => {
      clock.disconnect(id);
      resolve();
    });
    window().queue_draw();
  });
  openMs.push((GLib.get_monotonic_time() - start) / 1000);
  await pause(250);
  chatsNow();
}
function openTimes(name: string): void {
  const sorted = openMs.splice(0).sort((a, b) => a - b);
  const at = (share: number) => Math.round(sorted[Math.floor((sorted.length - 1) * share)] ?? 0);
  print(`PROBE ${JSON.stringify({ step: name, openMs: { median: at(0.5), p90: at(0.9), max: at(1) } })}`);
}

/** Rows go and come: every search builds a list of its own and the one before is dropped. */
async function search(): Promise<void> {
  const bar = [...below(window())].find((widget) => widget instanceof Gtk.SearchBar)!;
  const entry = [...below(bar)].find((widget) => widget instanceof Gtk.SearchEntry)!;
  bar.searchModeEnabled = true;
  for (let n = 0; n < ROUNDS; n++) {
    entry.text = n % 2 === 0 ? 'Short' : 'Long';
    await pause(350);
    rowsNow();
  }
  bar.searchModeEnabled = false;
  await pause(350);
}

/** The settings of the chat on screen, opened and closed, as a person who looks at the model does. */
async function openMenus(): Promise<void> {
  for (let n = 0; n < ROUNDS; n++) {
    const button = [...below(window())]
      .filter((widget) => widget instanceof Gtk.Button)
      .find((widget) => widget.get_mapped() && widget.has_css_class(OPTIONS_BUTTON));
    if (!button) throw new Error('no settings button');
    button.emit('clicked');
    await pause(150);
    const open = [...below(button)].filter((widget) => widget instanceof Gtk.Popover);
    if (open.length === 0) throw new Error('no settings menu');
    menus.see(open);
    for (const menu of open) menu.popdown();
    await pause(150);
  }
}

async function stream(): Promise<void> {
  const until = GLib.get_monotonic_time() / 1e6 + STREAM_SECONDS;
  for (let n = 0; n < STREAM_CHATS; n++) {
    await open(`Long ${n}`);
    chatsNow()
      .find((chat) => chat.get_mapped())!
      .send('go on');
  }
  let turns = STREAM_CHATS;
  while (GLib.get_monotonic_time() / 1e6 < until) {
    await pause(300);
    piecesNow();
    for (const chat of chatsNow())
      if (chat.openSessionId !== null && !chat.turnRunning && chat.send('go on') === 'sent') turns++;
  }
  print(`PROBE ${JSON.stringify({ step: 'streamed', turns })}`);
  while (chatsNow().some((chat) => chat.turnRunning)) await pause(200);
}

async function run(): Promise<void> {
  await pause(env('SETTLE', 4) * 1000);
  await step('started');
  await open('Short 0');
  await open('Long 0');
  await open('Short 0');
  openMs.length = 0;
  await step('opened one');
  for (let n = 0; n < ROUNDS; n++) {
    await open('Long 0');
    await open('Short 0');
  }
  openTimes('open the same');
  // No bound on the heap yet: the first long chat sets the high-water mark that malloc keeps.
  await step(`the same ${ROUNDS} times`);
  for (let n = 0; n < ROUNDS; n++) await open(`Long ${n % env('LONG', 20)}`);
  await open('Short 0');
  openTimes('open others');
  await step(`${ROUNDS} others`, ROUNDS);
  await openMenus();
  await step(`${ROUNDS} menus`, ROUNDS);
  await search();
  await step(`searched ${ROUNDS} times`, ROUNDS);
  if (STREAM_SECONDS > 0) {
    await stream();
    await step('streamed, still open');
    await open('Short 0');
    await pause(1500);
    await step(`${STREAM_SECONDS} s of ${STREAM_CHATS} streaming`);
  }
  if (env('IDLE', 0) > 0) {
    await pause(env('IDLE', 0) * 1000);
    await step('idle');
  }
  if (DUMP) System.dumpHeap(DUMP);
  print(`PROBE ${JSON.stringify({ kept: failures.length > 0 ? failures : 'nothing' })}`);
}

run()
  .catch((error: unknown) => print(`PROBE ${JSON.stringify({ problem: String(error) })}`))
  // From a timer: `exit` in a promise job never returns.
  .finally(() => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 0, () => imports.system.exit(0)));
