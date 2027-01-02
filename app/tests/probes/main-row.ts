/**
 * The main session's row over the chat list before there is a main session, in the real `MainWindow` on the
 * stand-in agent: it is there with an empty list, a press begins the main session and a second one comes back
 * to it, and the first prompt makes it an ordinary row of the list. The row does not show before the records are
 * there, and says "Not started yet" only while no main session is pinned.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/main-row.ts --app gjs --outfile app/dist/main-row.gjs.mjs
 * GSETTINGS_BACKEND=memory HOME=<empty> XDG_DATA_HOME=<empty> XDG_CONFIG_HOME=<empty> XDG_STATE_HOME=<empty> \
 *   <werkstatt>/scripts/headless-run --size 1100x700 -- ./node_modules/.bin/gjsify run app/dist/main-row.gjs.mjs
 * ```
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-<state>.png`. Exits 1 on a failure.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { SessionService, standInCommand } from '@lotsman/core';
import { appendTurns, type SessionRecord } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { MAIN_PIN_FILE, readMainPins } from '../../src/core/main-session.ts';
import { APP_CSS } from '../../src/frontends/gui/css.ts';
import { readHooks } from '../../src/frontends/gui/hooks.ts';
import { windowPngBase64 } from '../../src/frontends/gui/self-control-host.ts';
import { SessionList } from '../../src/frontends/gui/session-list.ts';
import { MainWindow } from '../../src/frontends/gui/window.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { sourceOf } from '../support/session-source.ts';

// The checks read the English texts, whatever the desktop speaks.
GLib.setenv('LANGUAGE', 'en', true);
initI18n();
Adw.init();

const loop = new GLib.MainLoop(null, false);
let failures = 0;
function check(what: string, ok: boolean): void {
  if (!ok) failures++;
  console.log(`${ok ? 'ok     ' : 'FAILED '} ${what}`);
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
function* walk(widget: Gtk.Widget): Generator<Gtk.Widget> {
  yield widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield* walk(child);
}

const home = join(homedir(), 'greeting-app');
mkdirSync(home);
const stateDir = join(homedir(), 'lotsman');
mkdirSync(stateDir);
const pinFile = join(stateDir, MAIN_PIN_FILE);
const agent = {
  ...standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
  env: { LOTSMAN_STANDIN_DELAY_MS: '5', LOTSMAN_STANDIN_SESSION_ID: 'ses_main' },
};
const records = new Map<string, SessionRecord>();

const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.Probe' });

/** The row named "Main session" that is on screen, whichever list holds it. */
const mainRows = (window: MainWindow): Gtk.Label[] =>
  [...walk(window)].filter(
    (one): one is Gtk.Label =>
      one instanceof Gtk.Label && one.get_mapped() && one.label === 'Not started yet',
  );
const shownChat = (window: MainWindow): LotsmanChat | undefined =>
  [...walk(window)].find((one): one is LotsmanChat => one instanceof LotsmanChat && one.get_mapped());
async function press(window: MainWindow): Promise<void> {
  const label = mainRows(window)[0];
  if (!label) throw new Error('no row for the main session');
  const row = label.get_ancestor(Gtk.ListBoxRow.$gtype) as Gtk.ListBoxRow;
  (row.get_parent() as Gtk.ListBox).emit('row-activated', row);
  await pause(400);
}
async function shoot(name: string, window: MainWindow): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(250);
  GLib.file_set_contents(`${prefix}-${name}.png`, GLib.base64_decode(await windowPngBase64(window)));
}

/** The list on its own: what the window cannot be stopped at. */
function listAlone(): void {
  const list = new SessionList({ onOpen: () => {}, onOpenMain: () => {} });
  const labels = (): string[] =>
    [...walk(list.widget)].flatMap((one) => (one instanceof Gtk.Label && isShown(one) ? [one.label] : []));
  /** Visible up to the list itself, which no window holds here. */
  const isShown = (widget: Gtk.Widget): boolean => {
    for (let one: Gtk.Widget | null = widget; one; one = one.get_parent()) if (!one.visible) return false;
    return true;
  };
  check('no row before the first records', !labels().includes('Main session'));
  list.setMainId('ses_not_read');
  check('nor with a pin before them', !labels().includes('Main session'));
  list.setSessions([]);
  check('a pinned one without a drawn row has its row', labels().includes('Main session'));
  check('which does not say it was not started', !labels().includes('Not started yet'));
  list.setMainId(null);
  check('unpinned, it says so', labels().includes('Not started yet'));
}

async function run(window: MainWindow): Promise<void> {
  await pause(500);
  check('with no session at all the row is there', mainRows(window).length === 1);
  await shoot('empty', window);

  await press(window);
  const first = shownChat(window);
  check('a press begins the main session', first !== undefined && first.openSessionId === null);
  await press(window);
  check('a second press stays with it', shownChat(window) === first);
  window.activate_action('new-chat', null);
  await pause(400);
  check('a new chat is another one', shownChat(window) !== first);
  await press(window);
  check('and the row comes back to the main session', shownChat(window) === first);
  await shoot('begun', window);

  first!.send('What is on today?');
  for (let waited = 0; waited < 10_000 && mainRows(window).length > 0; waited += 100) await pause(100);
  check('the first prompt pins it', Object.values(readMainPins(pinFile)).includes('ses_main'));
  check('and it is a row of the list from then on', mainRows(window).length === 0);
  await shoot('spoken', window);
}

app.connect('activate', () => {
  installWidgetCss();
  listAlone();
  const css = new Gtk.CssProvider();
  css.load_from_string(APP_CSS);
  Gtk.StyleContext.add_provider_for_display(
    new Gtk.Label().get_display(),
    css,
    Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
  );
  const keep = (id: string, change: (record: SessionRecord) => SessionRecord): void => {
    const record = records.get(id);
    if (record) records.set(id, change(record));
  };
  const window = new MainWindow(app, {
    hooks: readHooks({}),
    loadSessions: () => [...records.values()],
    listed: sourceOf(() => [...records.values()]),
    loadSession: (id) => records.get(id),
    agent,
    newChat: { cwd: () => home, home: homedir() },
    createSession: (record: SessionRecord) => void records.set(record.id, record),
    history: { read: (id) => records.get(id)?.turns ?? [], cut: () => {} },
    appendTurns: (id, entries) => keep(id, (record) => appendTurns(record, entries)),
    sessionService: new SessionService({}),
    mainSession: { pinFile, dataDir: stateDir, settings: () => undefined },
  });
  window.present();
  run(window)
    .catch((error) => check(String(error instanceof Error ? (error.stack ?? error.message) : error), false))
    .finally(() => loop.quit());
});
app.register(null);
app.activate();
await loop.runAsync();
console.log(failures === 0 ? 'all checks passed' : `${failures} checks failed`);
process.exit(failures === 0 ? 0 : 1);
