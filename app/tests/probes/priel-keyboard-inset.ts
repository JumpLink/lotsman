/**
 * #139 part 2: Priel's keyboard inset helper as lotsman wires it (`keyboardInsetFor`), against the
 * libpriel that is actually loaded. Three facts, each only true on a real library and a real bus:
 *
 * - a libpriel without `KeyboardInset` builds no helper, and nothing else changes;
 * - with the helper but no `vibeos.Shell` on the bus, the composer and the transcript are untouched;
 * - with a stand-in `vibeos.Shell` that has only `KeyboardOverlap` (VibeOS before pulpoff/vibeos#58),
 *   the composer jumps up by the overlap and the transcript stays at its end, and back down again.
 *
 * The stand-in owns `vibeos.Shell` on the session bus, so run it only under the private one:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/priel-keyboard-inset.ts --app gjs --outfile /tmp/priel-keyboard-inset.gjs.mjs
 * GI_TYPELIB_PATH=<prefix>/lib/<triplet>/girepository-1.0 LD_LIBRARY_PATH=<prefix>/lib/<triplet> \
 *   <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/priel-keyboard-inset.gjs.mjs
 * ```
 *
 * The helper applies an overlap only while its window is active, and the headless compositor does
 * not focus a new window by itself: the probe waits up to 10 s for focus and reports the jump as
 * skipped, not passed, without it. Start the probe in the background inside the same `headless-run
 * --size 1280x800`, and after 4 s click it with `gjs -m scripts/lib/headless-input.js click 960 400`
 * (measured to land on the window).
 *
 * `LOTSMAN_PROBE_SCROLLER=priel` puts the transcript into Priel's `ScrollView`, as the app does on a
 * touch host. A helper that takes any scroller (JumpLink/priel#9) keeps it at its end as well. On an
 * older one the scroller is not handed over: the composer still jumps, and the transcript is not anchored.
 *
 * Exits 1 when a case fails; a libpriel without the helper is a pass of the first case and the end.
 */
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { TranscriptEntry } from '@lotsman/session';
import { keyboardInsetFor, loadPriel, usePriel } from '@lotsman/widget';
// Reached past the barrel on purpose: the probe builds the two widgets the chat would hand over.
import { TranscriptView, type TranscriptScroller } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
const SETTLE_MS = 700;
const KEYBOARD = 300;
const TOLERANCE = 24;

const SHELL_XML = `<node><interface name="vibeos.Shell">
  <property name="KeyboardOverlap" type="u" access="read"/>
</interface></node>`;

let failures = 0;
function check(name: string, ok: boolean, detail: string): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name} — ${detail}`);
  if (!ok) failures += 1;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
}

function text(kind: 'user' | 'agent', index: number): TranscriptEntry {
  return {
    kind,
    text: `${kind} message ${index}. `.repeat(12),
    at: new Date(2026, 0, 1, 0, 0, index).toISOString(),
  };
}

/** A stand-in for VibeOS's `vibeos.Shell`, overlap only. */
class StandInShell {
  #overlap = 0;
  readonly #exported = Gio.DBusExportedObject.wrapJSObject(SHELL_XML, this);
  get KeyboardOverlap(): number {
    return this.#overlap;
  }
  constructor(connection: Gio.DBusConnection) {
    this.#exported.export(connection, '/vibeos/Shell');
  }
  set(overlap: number): void {
    this.#overlap = overlap;
    this.#exported.emit_property_changed('KeyboardOverlap', GLib.Variant.new_uint32(overlap));
  }
}

function own(connection: Gio.DBusConnection): Promise<boolean> {
  return new Promise((resolve) => {
    Gio.bus_own_name_on_connection(
      connection,
      'vibeos.Shell',
      Gio.BusNameOwnerFlags.NONE,
      () => resolve(true),
      () => resolve(false),
    );
  });
}

function gap(adjustment: Gtk.Adjustment): number {
  return adjustment.get_upper() - adjustment.get_page_size() - adjustment.get_value();
}

async function main(): Promise<void> {
  const loaded = await loadPriel({});
  print(loaded.note);
  usePriel(loaded.namespace);

  const ScrollView: unknown =
    process.env.LOTSMAN_PROBE_SCROLLER === 'priel' && loaded.namespace
      ? Reflect.get(loaded.namespace, 'ScrollView')
      : null;
  const view =
    typeof ScrollView === 'function'
      ? new TranscriptView({
          scroller: (child) =>
            new (ScrollView as new (props: object) => TranscriptScroller)({
              child,
              hexpand: true,
              vexpand: true,
            }),
        })
      : new TranscriptView();
  print(`scroller: ${view.scroller.constructor.name}`);
  view.setEntries(Array.from({ length: 16 }, (_unused, i) => text(i % 2 === 0 ? 'user' : 'agent', i)));
  const composer = new Gtk.Box({ heightRequest: 80, marginBottom: 6 });
  const toolbar = new Adw.ToolbarView({ content: view.widget });
  toolbar.add_bottom_bar(composer);
  const window = new Adw.Window({ defaultWidth: 360, defaultHeight: 720, content: toolbar });
  window.present();
  await pause(SETTLE_MS);

  const inset = keyboardInsetFor(window);
  const helperInLibrary = loaded.namespace !== null && 'KeyboardInset' in loaded.namespace;
  check(
    'a helper exactly when the library has one',
    (inset !== null) === helperInLibrary,
    `helper: ${inset !== null}`,
  );
  if (!inset) return;

  const adjustment = view.scroller.get_vadjustment();
  if (!adjustment) {
    check('the transcript has a vertical adjustment', false, 'none');
    return;
  }
  const pageBefore = adjustment.get_page_size();
  inset.follow({ bottom: composer, scroller: view.scroller });
  await pause(SETTLE_MS);
  check(
    'no vibeos.Shell: composer and transcript untouched',
    composer.marginBottom === 6 && adjustment.get_page_size() === pageBefore,
    `margin ${composer.marginBottom}, page ${adjustment.get_page_size()}`,
  );

  const connection = Gio.bus_get_sync(Gio.BusType.SESSION, null);
  const shell = new StandInShell(connection);
  if (!(await own(connection))) {
    check('the stand-in owns vibeos.Shell', false, 'name taken: is this the real session bus?');
    return;
  }
  for (let waited = 0; !window.isActive && waited < 10_000; waited += 250) await pause(250);
  if (!window.isActive) {
    print('skip    overlap-only shell — the window never became active, so the helper rightly waits');
    window.destroy();
    return;
  }
  shell.set(KEYBOARD);
  await pause(SETTLE_MS);
  check(
    'overlap-only shell, keys up: the composer jumps above them',
    composer.marginBottom === 6 + KEYBOARD,
    `margin ${composer.marginBottom}, active ${window.isActive}`,
  );
  check(
    '…and the transcript stays at its end',
    gap(adjustment) <= TOLERANCE,
    `gap ${Math.round(gap(adjustment))}`,
  );
  shell.set(0);
  await pause(SETTLE_MS);
  check(
    'keys down: the composer has its margin back',
    composer.marginBottom === 6,
    `margin ${composer.marginBottom}`,
  );
  check(
    '…and the transcript is still at its end',
    gap(adjustment) <= TOLERANCE,
    `gap ${Math.round(gap(adjustment))}`,
  );
  inset.follow(null);
  window.destroy();
}

main()
  .catch((error) => {
    print(`FAILED: ${error}`);
    failures += 1;
  })
  .finally(() => {
    print(failures === 0 ? '\nall cases passed' : `\n${failures} case(s) failed`);
    loop.quit();
  });
loop.run();
imports.system.exit(failures === 0 ? 0 : 1);
