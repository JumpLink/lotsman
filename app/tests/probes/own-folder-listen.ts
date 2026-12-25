/**
 * *Own Working Folder* where `lotsman listen` holds the sessions and the window only views them (ADR 0060). The
 * app's own `main.ts` runs here; `scripts/probes/own-folder-listen.mjs` starts it beside a real `listen` in a
 * throwaway home, says how to build it, and looks at what the service did. Exits 1 on a failure.
 */
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createSessionStore } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { ownFoldersRoot, sessionsFile } from '../../src/core/paths.ts';

const env = (name: string): string => GLib.getenv(name) ?? '';
const repository = env('LOTSMAN_APP_CWD');
const sleep = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, got: unknown, want: unknown = true): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed = true;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`,
  );
}
async function until(what: string, holds: () => boolean, withinMs = 20_000): Promise<void> {
  for (const end = Date.now() + withinMs; Date.now() < end; await sleep(20)) if (holds()) return;
  throw new Error(`never: ${what}`);
}
function all<T extends Gtk.Widget>(root: Gtk.Widget, type: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    found.push(...(child instanceof type && child.get_mapped() ? [child] : []), ...all(child, type));
  return found;
}
const shows = (root: Gtk.Widget, text: string): boolean =>
  all(root, Gtk.Label).some((label) => label.label.includes(text));

async function shoot(window: Gtk.Window, name: string, wait = 700): Promise<void> {
  await sleep(wait);
  const prefix = env('PROBE_SHOT');
  const renderer = window.get_renderer();
  if (prefix === '' || !renderer) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const bounds = new Graphene.Rect().init(0, 0, window.get_width(), window.get_height());
  if (node) renderer.render_texture(node, bounds).save_to_png(`${prefix}-${name}.png`);
}

const notesDir = `${ownFoldersRoot()}.d`;
const notes = (): { path: string; state: string; sessions: string[] }[] =>
  existsSync(notesDir)
    ? readdirSync(notesDir).map((file) => JSON.parse(readFileSync(join(notesDir, file), 'utf8')))
    : [];
const heads = () => createSessionStore(sessionsFile()).heads();

async function drive(): Promise<void> {
  const app = () => Gio.Application.get_default() as Adw.Application | null;
  await until('a window', () => app()?.get_active_window()?.get_mapped() === true, 30_000);
  const window = app()!.get_active_window()! as unknown as Adw.ApplicationWindow & { _chatHost: Adw.Bin };
  const chat = (): LotsmanChat => all(window._chatHost, LotsmanChat)[0]!;
  const toggle = () =>
    all(window._chatHost, Adw.SwitchRow).find((row) => row.subtitle?.includes('Git')) ?? null;
  const name = () => all(window._chatHost, Adw.EntryRow)[0] ?? null;
  const newChat = async (): Promise<void> => {
    window.activate_action('new-chat', null);
    await until('the new chat', () => all(window._chatHost, Adw.PreferencesGroup).length > 0);
  };
  const send = (text: string): void => check(`"${text}" is sent`, chat().send(text), 'sent');

  await sleep(1500);
  await newChat();
  if (env('PROBE_OLDER') !== '') {
    await sleep(4000);
    check('an older host: no switch', toggle(), null);
    await shoot(window, 'older');
    send('eins');
    await until('its session', () => heads().length === 1 && !chat().turnRunning);
    check('and it runs in the folder itself', heads()[0]!.cwd, repository);
    return;
  }
  await until('the switch', () => toggle() !== null);
  check('the switch is there, and off', toggle()!.active, false);
  toggle()!.active = true;
  await until('the name', () => name() !== null);
  name()!.text = 'taken';
  await shoot(window, '1-on');
  send('zwei');
  await until('the message is back', () => chat().unsent === 'zwei');
  await until('the card is back', () => name() !== null);
  check('with the name', name()!.text, 'taken');
  check('and the reason', shows(window._chatHost, 'taken'));
  check('nothing is left of it', [notes().length, heads().length], [0, 0]);
  await shoot(window, '2-refused');

  // The checkout takes some seconds here.
  chat().clearDraft();
  name()!.text = 'feat/slow';
  send('drei');
  await until('the service begins', () => notes()[0]?.state === 'making');
  await until('and the window says so', () => shows(window._chatHost, env('PROBE_MAKING')));
  await shoot(window, '3-making', 300);
  const stopping = Date.now();
  chat().stop();
  await until('Stop gives the message back', () => chat().unsent === 'drei');
  console.log(`     stopped after ${Date.now() - stopping} ms`);
  await until('and nothing is left', () => notes().length === 0);
  check('no session came about', heads().length, 0);

  await until('the card is back', () => name() !== null);
  chat().clearDraft();
  send('vier');
  await until('its session', () => heads().length === 1 && !chat().turnRunning);
  const { cwd, id } = heads()[0]!;
  check('it runs in a worktree of its own', cwd.startsWith(`${ownFoldersRoot()}/`));
  check('written down as its', [notes()[0]!.path, notes()[0]!.sessions], [cwd, [id]]);
  check('with the files', existsSync(join(cwd, 'one')));
  await shoot(window, '4-started');
  window.activate_action('open-folder', null);
  await until('the file manager', () => existsSync(env('PROBE_OPENED')));
  check('Open Folder shows it', readFileSync(env('PROBE_OPENED'), 'utf8').trim(), cwd);

  await newChat();
  await until('the switch', () => toggle() !== null);
  check('the next one has it switched on again', toggle()!.active);
  check('from the repository, without the name', name()?.text, '');
  toggle()!.active = false;
  send('fünf');
  await until('its session', () => heads().length === 2 && !chat().turnRunning);
  check('off is the folder itself', heads().find((one) => one.id !== id)!.cwd, repository);
  await newChat();
  await until('the switch', () => toggle() !== null);
  check('and that is remembered too', toggle()!.active, false);

  // The rest is the crash of the service, which `own-folder-listen.mjs` sees to.
  toggle()!.active = true;
  send('sechs');
  await until('the service begins', () => notes().some(({ state }) => state === 'making'));
  console.log('MAKING');
  await sleep(1500);
}

if (!env('XDG_DATA_HOME').startsWith(GLib.get_tmp_dir())) {
  console.log('FAIL: XDG_DATA_HOME is not a temporary directory');
  imports.system.exit(1);
}
drive()
  .catch(async (error: unknown) => {
    failed = true;
    console.log(`FAIL ${String(error)}`);
    const window = (Gio.Application.get_default() as Adw.Application | null)?.get_active_window();
    if (window) await shoot(window, 'failed');
  })
  .finally(() => {
    // Not from here: GJS does not leave out of a promise job while the app's loop runs.
    GLib.idle_add(GLib.PRIORITY_DEFAULT, () => imports.system.exit(failed ? 1 : 0));
  });
await import('../../src/frontends/gui/main.ts');
