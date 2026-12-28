/**
 * Speaking to a session on another device (ADR 0034, ADR 0009): the app's own window with this device's stand-in
 * microphone and voice, and `standin-device.ts` as the other device with a fixture agent. A held recording becomes
 * a message there, and its answer is read here. No microphone, no speaker, synthetic texts only.
 *
 * Every XDG directory must point at an empty one; the probe refuses to run on a person's.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/standin-device.ts --app node --outfile /tmp/standin-device.mjs
 * ./node_modules/.bin/gjsify build app/tests/probes/remote-voice.ts --app gjs --profile development --outfile /tmp/remote-voice.gjs.mjs
 * d=$(mktemp -d); export XDG_DATA_HOME=$d/data XDG_CONFIG_HOME=$d/config XDG_STATE_HOME=$d/state XDG_CACHE_HOME=$d/cache
 * export LOTSMAN_STATE_DIR=$d/state/lotsman-devel
 * node /tmp/standin-device.mjs & sleep 3
 * PROBE_PNG=/tmp/remote-voice LOTSMAN_APP_AGENT=stand-in LOTSMAN_APP_CWD=$d LOTSMAN_APP_DICTATION=1 LOTSMAN_APP_SPEECH=1 \
 *   <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run /tmp/remote-voice.gjs.mjs
 * ```
 */
import type Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { LotsmanChat } from '@lotsman/widget';

import { FAKE_DICTATION_TEXT } from '../../src/frontends/gui/dictation-hook.ts';

let failed = false;
function check(name: string, ok: boolean, detail = ''): void {
  failed ||= !ok;
  console.log(`${ok ? 'ok' : 'FAIL'}: ${name}${detail && !ok ? ` (${detail})` : ''}`);
}
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

function all<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child instanceof type && child.get_mapped() ? [child] : []), ...all(child, type));
  return found;
}
const count = (root: Gtk.Widget, text: string): number =>
  all(root, Gtk.Label).filter((label) => label.label.includes(text)).length;

async function until(what: string, holds: () => boolean, withinMs = 15_000): Promise<void> {
  for (const begin = Date.now(); Date.now() - begin < withinMs; await sleep(50)) if (holds()) return;
  throw new Error(`never: ${what}`);
}

function shoot(window: Gtk.Window, name: string): void {
  const prefix = GLib.getenv('PROBE_PNG');
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  if (node) window.get_renderer()?.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

/** What the silent stand-in voice was given to say: it logs each sentence. */
const said: string[] = [];
const { log } = console;
console.log = (...args: unknown[]) => {
  const line = args.map(String).join(' ');
  if (line.includes('would speak')) said.push(line);
  log.apply(console, args);
};

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()!;
  const rows = () => all(window, Gtk.ListBoxRow).filter((row) => count(row, 'Synthetic refactor') > 0);
  await until('the session of the other device', () => rows().length > 0, 30_000);
  const row = rows()[0]!;
  (row.get_parent() as Gtk.ListBox).emit('row-activated', row);
  await until('its chat, live', () => count(window, 'Session on') > 0);
  const chat = all(window, LotsmanChat)[0]!;
  await sleep(800);
  check('a hold on the microphone is offered', chat.handsFreeOffered);
  check('reading aloud is offered', chat.readAloudOffered);
  shoot(window, '1-open');

  chat.setReadAloud(true);
  await sleep(500);
  check('it is switched on', chat.readAloudOn);
  await chat.holdPress(() => true);
  await sleep(400);
  check('it records', chat.recording);
  shoot(window, '2-recording');
  chat.holdRelease();
  await until('what was said is in the chat', () => count(chat, FAKE_DICTATION_TEXT) > 0);
  // The fixture agent asks before it ends its turn.
  const allow = () => all(chat, Gtk.Button).find((button) => button.label === 'Allow');
  await until('its question', () => allow() !== undefined);
  allow()!.emit('clicked');
  await until('the answer is said here', () => said.length > 0);
  await sleep(500);
  shoot(window, '3-answered');

  // Another chat, or none: nothing of this one is heard any more.
  await chat.holdPress(() => true);
  await until('it records again', () => chat.recording);
  (window as unknown as Gio.ActionMap).lookup_action('new-chat')?.activate(null);
  await sleep(600);
  check('leaving the chat ends the recording', !chat.recording);
}

if (!GLib.getenv('XDG_STATE_HOME')?.startsWith(GLib.get_tmp_dir()))
  throw new Error('XDG_STATE_HOME is not a temporary directory');
drive()
  .catch((error: unknown) => {
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) shoot(window, 'failed');
    check(error instanceof Error ? error.message : String(error), false);
  })
  .finally(() => {
    console.log(failed ? 'RESULT: failed' : 'RESULT: ok');
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
