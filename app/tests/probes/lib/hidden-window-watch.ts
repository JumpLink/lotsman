/**
 * The measuring half of `hidden-window.ts`; loaded before the app, whose module only returns when it ends.
 *
 * It stands in for the desktop's screen saver service on the private bus (a small process of its own), locks or
 * minimizes the window once it is up, and then reads what the process used: processor time from `/proc/self`,
 * wake-ups as the voluntary context switches of the main thread. Which timers ran, and for how long, is counted
 * around every callback of `GLib.timeout_add` and `setInterval`; what follows a promise is not in there, so the
 * timers' time is less than the whole.
 *
 * With `LOTSMAN_PROBE_WAIT=1` it measures what a person waits for instead: how long a question of the other device
 * takes to become a notification here, and one answered there to go away again, while nobody looks; then the window
 * is back in sight. It tells the driver what the other device should do in lines `PROBE-SAY <command>`.
 */
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

const HIDE = GLib.getenv('LOTSMAN_PROBE_HIDE') ?? 'lock';
const SECONDS = Number(GLib.getenv('LOTSMAN_PROBE_SECONDS') ?? '40');
const SETTLE = Number(GLib.getenv('LOTSMAN_PROBE_SETTLE') ?? '15');

const SAVER = `
const { Gio, GLib } = imports.gi;
let active = false;
const node = Gio.DBusExportedObject.wrapJSObject(
  '<node><interface name="org.gnome.ScreenSaver"><method name="GetActive"><arg type="b" direction="out"/></method>' +
  '<method name="SetActive"><arg type="b" direction="in"/></method>' +
  '<signal name="ActiveChanged"><arg type="b"/></signal></interface></node>',
  { GetActive: () => active, SetActive: (on) => {
    active = on;
    node.emit_signal('ActiveChanged', new GLib.Variant('(b)', [on]));
  } });
node.export(Gio.DBus.session, '/org/gnome/ScreenSaver');
Gio.bus_own_name(Gio.BusType.SESSION, 'org.gnome.ScreenSaver', 0, null, null, () => imports.system.exit(1));
new GLib.MainLoop(null, false).run();
`;
const saver = Gio.Subprocess.new(['gjs', '-c', SAVER], Gio.SubprocessFlags.NONE);
const bus = Gio.DBus.session;
const callSaver = (method: string, args: GLib.Variant | null) =>
  bus.call_sync(
    'org.gnome.ScreenSaver',
    '/org/gnome/ScreenSaver',
    'org.gnome.ScreenSaver',
    method,
    args,
    null,
    Gio.DBusCallFlags.NO_AUTO_START,
    2000,
    null,
  );
for (let tries = 0; ; tries++) {
  try {
    callSaver('GetActive', null);
    break;
  } catch (error) {
    if (tries > 100) throw error;
    GLib.usleep(50_000);
  }
}

// ─── the timers ──────────────────────────────────────────────────────────────────────────────

interface Timer {
  runs: number;
  us: number;
}
let timers = new Map<string, Timer>();
function timed<A extends unknown[], R>(name: string, run: (...args: A) => R): (...args: A) => R {
  return (...args) => {
    const start = GLib.get_monotonic_time();
    try {
      return run(...args);
    } finally {
      const timer = timers.get(name) ?? { runs: 0, us: 0 };
      timer.runs++;
      timer.us += GLib.get_monotonic_time() - start;
      timers.set(name, timer);
    }
  };
}
/** Where a timer was made: the first frame outside this file. */
const maker = (): string =>
  (new Error().stack ?? '')
    .split('\n')
    .slice(2, 5)
    .map((line) => line.replace(/@.*?:(\d+):(\d+)$/, '@$1:$2'))
    .join(' < ');
const glib = GLib as unknown as Record<string, (...args: never[]) => number>;
for (const name of ['timeout_add', 'timeout_add_seconds'] as const) {
  const original = glib[name] as unknown as (p: number, every: number, run: () => boolean) => number;
  (glib as Record<string, unknown>)[name] = (priority: number, every: number, run: () => boolean) =>
    original.call(GLib, priority, every, timed(`${name} ${every} ${maker()}`, run));
}
const every = globalThis.setInterval;
(globalThis as { setInterval: unknown }).setInterval = (run: () => void, ms: number, ...rest: unknown[]) =>
  every(timed(`setInterval ${ms} ${maker()}`, run), ms, ...(rest as []));

// ─── the process ─────────────────────────────────────────────────────────────────────────────

const decoder = new TextDecoder();
const read = (path: string): string => decoder.decode(GLib.file_get_contents(path)[1]);
function used() {
  const fields = (path: string): string[] => {
    const text = read(path);
    return text.slice(text.lastIndexOf(')') + 2).split(' ');
  };
  const pid = new Gio.Credentials().get_unix_pid();
  const ticks = (path: string): number => Number(fields(path)[11]) + Number(fields(path)[12]);
  const main = `/proc/self/task/${pid}`;
  return {
    at: GLib.get_monotonic_time() / 1e6,
    all: ticks('/proc/self/stat') / 100,
    main: Number(read(`${main}/schedstat`).split(' ')[0]) / 1e9,
    wakes: Number(/^voluntary_ctxt_switches:\s+(\d+)/m.exec(read(`${main}/status`))?.[1]),
    reads: Number(/syscr: (\d+)/.exec(read('/proc/self/io'))?.[1]),
  };
}

function hide(): string {
  const window = Gtk.Window.get_toplevels().get_item(0) as Gtk.Window | null;
  if (!window) return 'there is no window';
  if (HIDE === 'lock') callSaver('SetActive', new GLib.Variant('(b)', [true]));
  if (HIDE === 'minimize') window.minimize();
  return '';
}

const later = (seconds: number, run: () => void): void =>
  void GLib.timeout_add(GLib.PRIORITY_DEFAULT, seconds * 1000, () => (run(), GLib.SOURCE_REMOVE));

/** Resolves with the milliseconds until the app calls this one of its own methods; -1 after 15 s. */
function called(method: 'send_notification' | 'withdraw_notification'): Promise<number> {
  const app = Gio.Application.prototype as unknown as Record<string, (...args: unknown[]) => void>;
  const original = app[method]!;
  const start = GLib.get_monotonic_time();
  return new Promise((resolve) => {
    app[method] = function (this: unknown, ...args: unknown[]) {
      app[method] = original;
      resolve(Math.round((GLib.get_monotonic_time() - start) / 1000));
      original.apply(this, args);
    };
    later(15, () => resolve(-1));
  });
}

async function waits(): Promise<void> {
  const pause = (seconds: number) => new Promise<void>((resolve) => later(seconds, resolve));
  const say = (command: string): void => print(`PROBE-SAY ${command}`);
  const notified = called('send_notification');
  say('ask');
  const notifiedMs = await notified;
  await pause(1);
  const withdrawn = called('withdraw_notification');
  say('answer');
  const withdrawnMs = await withdrawn;
  say('hidden');
  await pause(1);
  if (HIDE === 'lock') callSaver('SetActive', new GLib.Variant('(b)', [false]));
  else (Gtk.Window.get_toplevels().get_item(0) as Gtk.Window).present();
  await pause(1);
  say('back');
  await pause(1);
  print(`PROBE ${JSON.stringify({ hide: HIDE, notifiedMs, withdrawnMs })}`);
  // From a timer: `exit` in a promise job never returns.
  later(0, () => (saver.force_exit(), imports.system.exit(0)));
}

later(SETTLE, () => {
  const problem = hide();
  if (problem) print(`PROBE ${JSON.stringify({ problem })}`);
  if (GLib.getenv('LOTSMAN_PROBE_WAIT') === '1') return later(6, () => void waits());
  // The desktop tells a window some seconds later that it is out of sight.
  later(6, () => {
    timers = new Map();
    const from = used();
    const bursts: number[] = [];
    let last = from.main;
    const beat = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
      const now = used().main;
      bursts.push(Math.round((now - last) * 1000));
      last = now;
      return GLib.SOURCE_CONTINUE;
    });
    later(SECONDS, () => {
      const to = used();
      GLib.source_remove(beat);
      const seconds = to.at - from.at;
      const window = Gtk.Window.get_toplevels().get_item(0) as Gtk.Window | null;
      print(
        `PROBE ${JSON.stringify({
          hide: HIDE,
          suspended: window?.suspended ?? null,
          seconds: Math.round(seconds),
          mainMsPerSecond: +(((to.main - from.main) * 1000) / seconds).toFixed(2),
          allPercent: +(((to.all - from.all) * 100) / seconds).toFixed(2),
          wakesPerSecond: +((to.wakes - from.wakes) / seconds).toFixed(1),
          readsPerSecond: +((to.reads - from.reads) / seconds).toFixed(1),
          msPerSecondOfTheRun: bursts,
          timers: [...timers]
            .map(([name, { runs, us }]) => ({ name, runs, ms: +(us / 1000).toFixed(1) }))
            .sort((a, b) => b.ms - a.ms),
        })}`,
      );
      saver.force_exit();
      imports.system.exit(0);
    });
  });
});
