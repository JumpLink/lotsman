/**
 * The main session's page (ADR 0061, point 7) in the real `MainWindow`, on the stand-in agent with a scripted microphone
 * and a voice that only notes its sentences (`lib/silent-voice.ts`): nothing is heard and nothing sounds.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/main-page.ts --app gjs --outfile app/dist/main-page.gjs.mjs
 * GSETTINGS_BACKEND=memory HOME=<empty> XDG_DATA_HOME=<empty> XDG_CONFIG_HOME=<empty> XDG_STATE_HOME=<empty> \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run app/dist/main-page.gjs.mjs
 * ```
 *
 * `LOTSMAN_PROBE_ONLY`, one part per run, so that they can run side by side:
 * - `page` (default): what stands on it, writing, the way to the text and back and what is remembered, a question of a
 *   child without a conversation, the talk key and `app.listen` from another chat, the switch in a conversation, a locked
 *   screen, 150 % text, typing above an on-screen keyboard;
 * - `starts`: proposed starts in a conversation, by tap and by voice, and what needs a tap;
 * - `bare`: no recogniser at all;
 * - `offer`: a recogniser without its model, which is fetched after a tap and not before;
 * - `costs`: frames and processor per state.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-<state>.png`, `LOTSMAN_PROBE_DARK=1` in dark. Exits 1 on a failure.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  conversationRecord,
  holdGesture,
  listenSwitch,
  SessionService,
  standInCommand,
  type AgentCommand,
  type McpServer,
} from '@lotsman/core';
import { appendTurns, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { controlInbox } from '../../src/core/control-inbox.ts';
import { MAIN_PIN_FILE, writeMainPin } from '../../src/core/main-session.ts';
import { DEFAULT_MAIN_SESSION_KEY } from '../../src/core/settings.ts';
import { APP_CSS } from '../../src/frontends/gui/css.ts';
import {
  FakeRecorder,
  FakeTranscriber,
  unavailableDictation,
} from '../../src/frontends/gui/dictation-hook.ts';
import { readHooks } from '../../src/frontends/gui/hooks.ts';
import { windowPngBase64, type SelfControlHost } from '../../src/frontends/gui/self-control-host.ts';
import { MainWindow } from '../../src/frontends/gui/window.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { sourceOf } from '../support/session-source.ts';
import { notingVoice, scriptedEar } from './lib/silent-voice.ts';

const PART = GLib.getenv('LOTSMAN_PROBE_ONLY') ?? 'page';
const TARGET_PX = 44;
const ABOVE_KEYBOARD_PX = 440;
const PHASE_MS = Number(GLib.getenv('LOTSMAN_PROBE_PHASE_MS') ?? '4000');
/** An answer counts only when its text cannot belong to a sound under Lotsman's voice. */
const ANSWER_AFTER_MS = 2500;
const GERMAN = (GLib.getenv('LANGUAGE') ?? '').startsWith('de');

// headless-run switches accessibility off; the test backend keeps names in the process, on no bus.
GLib.setenv('GTK_A11Y', 'test', true);
initI18n();
Adw.init();
// `Gtk.Accessible.announce` crashes on GTK 4.24's test backend.
(Gtk.Button.prototype as unknown as { announce: (text: string) => void }).announce = () => {};

const loop = new GLib.MainLoop(null, false);
let failures = 0;
function check(what: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++;
  const more = detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'ok     ' : 'FAILED '} ${what}${more}`);
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
async function until(what: string, holds: () => boolean, ms = 10_000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (holds()) return;
    await pause(20);
  }
  throw new Error(`waited in vain: ${what}`);
}
function* walk(widget: Gtk.Widget): Generator<Gtk.Widget> {
  yield widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield* walk(child);
}
const buttons = (root: Gtk.Widget): Gtk.Button[] =>
  [...walk(root)].filter((one): one is Gtk.Button => one instanceof Gtk.Button && one.get_mapped());

// ─── a desktop that can lock its screen ────────────────────────────────────────────────────────

const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
bus.call_sync(
  'org.freedesktop.DBus',
  '/org/freedesktop/DBus',
  'org.freedesktop.DBus',
  'RequestName',
  new GLib.Variant('(su)', ['org.gnome.ScreenSaver', 0]),
  null,
  Gio.DBusCallFlags.NONE,
  1000,
  null,
);
const lockScreen = (locked: boolean): void =>
  void bus.emit_signal(
    null,
    '/org/gnome/ScreenSaver',
    'org.gnome.ScreenSaver',
    'ActiveChanged',
    new GLib.Variant('(b)', [locked]),
  );

// ─── invented sessions ─────────────────────────────────────────────────────────────────────────

const words = GERMAN
  ? {
      main: 'Hauptsitzung',
      asked: 'Wie weit sind die Tests?',
      answered: 'Zwei von drei sind durch. Der Kalender braucht noch ein paar Minuten.',
      work: 'Begrüßung ändern',
      calendar: 'Kalender testen',
      photos: 'Fotos sortieren',
      write: 'Was steht heute an?',
      say: 'starte bitte die tests',
      start: 'Doku prüfen',
      startLong: 'Lies die Anleitung und melde, welche Schritte nicht mehr stimmen.',
      yes: 'ja',
      all: 'Alle Chats',
      reply: 'Gut, ich sehe nach. Die Tests laufen, und beim Kalender fehlt nur noch ein Schritt.',
    }
  : {
      main: 'Main session',
      asked: 'How far are the tests?',
      answered: 'Two of three are done. The calendar needs a few more minutes.',
      work: 'Change the greeting',
      calendar: 'Test the calendar',
      photos: 'Sort the photos',
      write: 'What is on today?',
      say: 'please start the tests',
      start: 'Check the docs',
      startLong: 'Read the guide and say which steps are out of date.',
      yes: 'yes',
      all: 'All chats',
      reply: 'All right, I will look. The tests are running, and the calendar needs one more step.',
    };

// Under the home folder, so that no picture shows a path of this computer.
const cwd = join(homedir(), 'greeting-app');
mkdirSync(cwd);
const stateDir = join(homedir(), 'lotsman');
mkdirSync(stateDir);
const stand = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
const launcher = (id: string, env: Record<string, string>): AgentCommand => ({
  ...stand,
  id,
  env: { LOTSMAN_STANDIN_DELAY_MS: '5', LOTSMAN_STANDIN_ANSWER: words.reply, ...env },
});
const launchers: Record<string, AgentCommand> = {
  talk: launcher('talk', {
    LOTSMAN_STANDIN_SESSION_ID: 'ses_main',
    ...(PART === 'costs' ? { LOTSMAN_STANDIN_HANG: '1' } : {}),
  }),
  work: launcher('work', { LOTSMAN_STANDIN_SESSION_ID: 'ses_work', LOTSMAN_STANDIN_PERMISSION: '1' }),
  other: launcher('other', { LOTSMAN_STANDIN_SESSION_ID: 'ses_photos' }),
  helper: launcher('helper', { LOTSMAN_STANDIN_UNIQUE_ID: '1' }),
};
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
function stored(id: string, title: string, agent: string, minutes: number, parent?: string): SessionRecord {
  const record = conversationRecord({
    id,
    agent,
    agentSource: 'host',
    cwd,
    prompt: title,
    at: ago(minutes),
    supportsLoadSession: true,
    supportsResumeSession: false,
  });
  return { ...record, title, ...(parent ? { parent } : {}) };
}
const line = (kind: TranscriptEntry['kind'], text: string, minutes: number): TranscriptEntry => ({
  kind,
  text,
  at: ago(minutes),
  ...(kind === 'user' ? { prompt: true } : {}),
});
const records = new Map<string, SessionRecord>([
  [
    'ses_main',
    appendTurns(stored('ses_main', words.main, 'talk', 9), [
      line('user', words.asked, 8),
      line('agent', words.answered, 8),
    ]),
  ],
  ['ses_work', stored('ses_work', words.work, 'work', 30, 'ses_main')],
  ['ses_calendar', stored('ses_calendar', words.calendar, 'other', 200, 'ses_main')],
  ['ses_photos', stored('ses_photos', words.photos, 'other', 26 * 60)],
]);

// ─── the window ────────────────────────────────────────────────────────────────────────────────

const say: string[] = [];
const said: string[] = [];
const faces: string[] = [];
let mainToken = '';
let heard = 0;
let fetched = 0;
const listen = listenSwitch();
const hold = holdGesture();
const inbox = controlInbox(stateDir);
const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.Probe' });

/** The real session host of a window, which also sees the token the main session's agent is given. */
class NotingService extends SessionService {
  override host(options: Parameters<SessionService['host']>[0]) {
    for (const server of (options.mcpServers ?? []) as McpServer[])
      if (Array.isArray(server.env))
        for (const { name, value } of server.env as { name: string; value: string }[])
          if (/MAIN/.test(name)) mainToken = value;
    return super.host(options);
  }
}

/** What the agents offer, as the cache of a used installation knows it. */
const offered = [
  {
    id: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }],
  },
  {
    id: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: 'small-5',
    options: [
      { value: 'small-5', name: 'Small 5' },
      { value: 'large-5', name: 'Large 5' },
    ],
  },
] as unknown as SessionConfigOption[];

function openWindow(): MainWindow {
  const keep = (id: string, change: (record: SessionRecord) => SessionRecord): void => {
    const record = records.get(id);
    if (record) records.set(id, change(record));
  };
  const ear = scriptedEar(say);
  const pinFile = join(stateDir, MAIN_PIN_FILE);
  writeMainPin(pinFile, DEFAULT_MAIN_SESSION_KEY, 'ses_main');
  const labels: Record<string, string> = {
    talk: 'Assistant',
    work: 'Worker',
    other: 'Sorter',
    helper: 'Helper',
  };
  return new MainWindow(app, {
    hooks: readHooks({}),
    loadSessions: () => [...records.values()],
    listed: sourceOf(() => [...records.values()]),
    loadSession: (id) => records.get(id),
    agent: launchers['talk']!,
    newChat: { cwd: () => cwd, home: homedir() },
    newChatAgents: Object.keys(launchers).map((id) => ({ id, source: 'host' as const, label: labels[id]! })),
    resolveAgent: async (id, source) => ({
      agent: { command: launchers[id]!, source: source ?? 'host', version: null, isolation: null },
    }),
    createSession: (record: SessionRecord) => void records.set(record.id, record),
    setParent: (id: string, parent: string) => keep(id, (record) => ({ ...record, parent })),
    renameSession: (id: string, title: string) => {
      keep(id, (record) => ({ ...record, title }));
      return records.get(id)!;
    },
    history: { read: (id) => records.get(id)?.turns ?? [], cut: () => {} },
    appendTurns: (id, entries) => keep(id, (record) => appendTurns(record, entries)),
    configCache: { read: () => offered, write: () => {} },
    sessionService: new NotingService({}),
    mcpServers: [{ name: 'lotsman', command: 'true', args: [], env: [] }],
    mainSession: {
      pinFile,
      dataDir: stateDir,
      settings: () => ({ askBeforeStart: true, maxChildren: 8 }),
    },
    selfControl: {
      inbox,
      stateDir,
      takeInterruption: () => null,
      takeAgain: () => {
        throw new Error('not in this probe');
      },
      journal: { sync: () => {} } as unknown as SelfControlHost['journal'],
      noteOpen: () => {},
      lastOpen: () => null,
    },
    speech: notingVoice(said),
    dictation:
      PART === 'bare'
        ? unavailableDictation('No recogniser here.')
        : {
            recorder: new FakeRecorder(),
            transcriber: new FakeTranscriber(),
            conversation: {
              ...ear,
              openSource: () => (heard++, ear.openSource()),
              availability: async () =>
                PART === 'offer' && fetched === 0
                  ? { kind: 'needs-model', model: 'a model', bytes: 68_000_000 }
                  : { kind: 'ready', local: true },
              install: async () => void fetched++,
            },
          },
    conversationIdleSeconds: 0,
    onMainFace: (face) => void faces.push(face),
    hold,
    listen,
  });
}

const chatOf = (window: MainWindow, id: string): LotsmanChat | undefined =>
  [...walk(window)].find((one): one is LotsmanChat => one instanceof LotsmanChat && one.openSessionId === id);
const shownChat = (window: MainWindow): LotsmanChat | undefined =>
  [...walk(window)].find((one): one is LotsmanChat => one instanceof LotsmanChat && one.get_mapped());

async function openMain(window: MainWindow): Promise<LotsmanChat> {
  window.activate_action('main-session', null);
  await until('the main session opens', () => chatOf(window, 'ses_main')?.get_mapped() === true);
  await pause(300);
  return chatOf(window, 'ses_main')!;
}
const pageList = (chat: LotsmanChat): Gtk.ListBox =>
  [...walk(chat.talkParts!.below)].find((one): one is Gtk.ListBox => one instanceof Gtk.ListBox)!;
function rows(chat: LotsmanChat): Gtk.ListBoxRow[] {
  const list = pageList(chat);
  const found: Gtk.ListBoxRow[] = [];
  for (let n = 0, row = list.get_row_at_index(0); row; row = list.get_row_at_index(++n)) found.push(row);
  return found;
}
const textOf = (row: Gtk.Widget): string =>
  [...walk(row)]
    .flatMap((one) => (one instanceof Gtk.Label && one.visible && one.label ? [one.label] : []))
    .join(' | ');
async function pressRow(chat: LotsmanChat, title: string): Promise<void> {
  const row = rows(chat).find((one) => textOf(one).includes(title));
  if (!row) throw new Error(`no row "${title}" among ${rows(chat).map(textOf).join(' / ')}`);
  pageList(chat).emit('row-activated', row);
  await pause(400);
}

async function shoot(name: string, window: MainWindow): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(250);
  GLib.file_set_contents(`${prefix}-${name}.png`, GLib.base64_decode(await windowPngBase64(window)));
}

let place = '';
/** What holds in every state of the page. */
async function sound(name: string, window: MainWindow, chat: LotsmanChat): Promise<void> {
  await pause(300);
  const parts = chat.talkParts!;
  const [, at] = parts.talk.compute_bounds(window);
  const now = [at.get_x(), at.get_y(), at.get_width(), at.get_height()].map(Math.round).join(' ');
  place ||= now;
  check(`${name}: the control stays`, now === place, now === place ? '' : `${place} -> ${now}`);
  for (const target of [...buttons(chat), ...rows(chat).filter((row) => row.get_mapped())]) {
    const [, box] = target.compute_bounds(window);
    if (Math.min(box.get_width(), box.get_height()) < TARGET_PX)
      check(
        `${name}: target`,
        false,
        `${target.name} ${textOf(target)} ${box.get_width()}x${box.get_height()}`,
      );
    const named =
      Gtk.test_accessible_has_property(target, Gtk.AccessibleProperty.LABEL) ||
      (target instanceof Gtk.Button && Boolean(target.label));
    if (!named)
      check(`${name}: has a name`, false, target instanceof Gtk.Button ? target.iconName : textOf(target));
  }
  const focus = window.get_focus();
  check(`${name}: no answer has the focus`, !(focus && focus.is_ancestor(parts.card)));
  console.log(
    `         "${parts.state.label}" / "${parts.tap.label}" / ${rows(chat).map(textOf).join(' / ')}`,
  );
  await shoot(name, window);
}

// ─── the parts ─────────────────────────────────────────────────────────────────────────────────

async function page(window: MainWindow): Promise<void> {
  const phone = window.get_width() <= 400;
  let main = await openMain(window);
  const parts = () => main.talkParts!;
  check('the main session opens on its page', main.face === 'talk');
  check('with the last words', parts().large.label === words.answered && parts().small.label === words.asked);
  check('no microphone before a tap', heard === 0);
  check(
    'its sessions, the newest first',
    textOf(rows(main)[0]!).includes(words.work),
    rows(main).map(textOf),
  );
  check(
    'the way to all chats is there when the list beside it is not',
    textOf(rows(main).at(-1)!).startsWith(words.all) ===
      [...walk(window)].some((one) => one instanceof Adw.NavigationSplitView && one.collapsed),
    rows(main).map(textOf),
  );
  await sound('rest', window, main);

  // The text, one tap away, whole; and it is remembered.
  buttons(main)
    .find((one) => one.iconName === 'format-justify-left-symbolic')!
    .emit('clicked');
  await pause(200);
  check('one tap to the text', main.face === 'text' && faces.join() === 'text', faces);
  check(
    'no message is marked by it',
    ![...walk(main)].some(
      (one) => one instanceof Gtk.Label && one.get_mapped() && one.get_selection_bounds()[0],
    ),
  );
  await shoot('text', window);
  buttons(main)
    .find((one) => one.has_css_class('lotsman-talk-switch'))!
    .emit('clicked');
  await pause(200);
  check('and one back', main.face === 'talk' && faces.join() === 'text,talk', faces);

  // Written.
  parts().entry.text = words.write;
  parts().entry.emit('activate');
  await until('it is answered', () => !main.turnRunning && parts().small.label === words.write);
  check('no conversation for it', heard === 0);

  // A child asks while the page is open and no conversation is on.
  await pressRow(main, words.work);
  const work = chatOf(window, 'ses_work')!;
  check('a row opens its session', work.get_mapped() && work.face === null);
  work.send(words.work);
  await until('the child asks', () => work.awaitingPerson);
  main = await openMain(window);
  await until('its question is on the page', () => parts().card.get_mapped());
  await sound('child-asks', window, main);
  check('nothing was said', said.length === 0, said);
  const [, allow] = buttons(parts().card);
  allow!.emit('clicked');
  await until('a tap answers it there', () => !work.awaitingPerson);
  await until('and it goes', () => !parts().card.visible);
  await until('its end has reached the main session', () =>
    records.get('ses_main')!.turns.some(({ text }) => text.includes(': finished.')),
  );
  await until('and was answered', () => !main.turnRunning && parts().state.label !== '');
  await pause(400);
  check(
    'a notice is not shown as the person’s words',
    !parts().small.label.includes('finished'),
    parts().small.label,
  );

  // The keys, from another chat.
  await pressRow(main, words.work);
  check(
    'another chat is on screen',
    shownChat(window) === work || shownChat(window) === chatOf(window, 'ses_work'),
  );
  listen.toggle();
  await until('`app.listen` brings the main session and talks', () => {
    main = chatOf(window, 'ses_main') ?? main;
    return main.get_mapped() && main.listening;
  });
  await sound('listening', window, main);
  const opened = heard;
  main.showFace('text');
  await pause(300);
  check('the switch cuts nothing off', main.listening && heard === opened);
  say.push(words.say);
  await until('heard in the text', () =>
    records.get('ses_main')!.turns.some(({ text }) => text.trim() === words.say),
  );
  main.showFace('talk');
  await until('answered aloud', () => said.length > 0 && !main.turnRunning && !main.speaking);
  check('still on', main.listening);
  await sound('answered', window, main);

  // The screen is locked: nothing moves and nothing is drawn.
  await until('the picture moves', () => parts().disc.moving);
  lockScreen(true);
  await until('it stands still on a locked screen', () => !parts().disc.moving);
  lockScreen(false);
  await until('and moves again', () => parts().disc.moving);
  listen.toggle();
  await until('the key ends the conversation too', () => !main.listening);

  // The hold, from another chat.
  await pressRow(main, words.work);
  hold.hold(true, false);
  await until('the hold brings the main session', () => chatOf(window, 'ses_main')?.get_mapped() ?? false);
  main = chatOf(window, 'ses_main')!;
  await until('and records', () => main.recording);
  await pause(400);
  hold.hold(false, false);
  await until('it is sent there', () =>
    records.get('ses_main')!.turns.some(({ text }) => text.includes('Diktat')),
  );
  await until('and answered', () => !main.turnRunning);

  if (!phone) return;
  buttons(main)
    .find((one) => one.iconName === 'input-keyboard-symbolic')!
    .emit('clicked');
  await pause(200);
  const [tall] = window.measure(Gtk.Orientation.VERTICAL, 360);
  check('typing fits above a phone keyboard', tall <= ABOVE_KEYBOARD_PX, `${tall} of ${ABOVE_KEYBOARD_PX}`);
  check('the entry has the focus', window.get_focus()?.is_ancestor(parts().entry) === true);
  await shoot('typing', window);
  buttons(main)
    .find((one) => one.iconName === 'input-keyboard-symbolic')!
    .emit('clicked');
  const settings = Gtk.Settings.get_for_display(Gdk.Display.get_default()!);
  const dpi = settings.gtkXftDpi;
  settings.gtkXftDpi = Math.round(dpi * 1.5);
  place = '';
  await sound('large-text', window, main);
  const [height] = window.measure(Gtk.Orientation.VERTICAL, 360);
  const [width] = window.measure(Gtk.Orientation.HORIZONTAL, -1);
  check('150 % text fits the phone', height <= 740 && width <= 360, `${width}x${height}`);
  settings.gtkXftDpi = dpi;
}

/** What an agent's `lotsman mcp` files for `lotsman_session_start`. */
const propose = (settings: Record<string, unknown>, prompt = words.startLong): string =>
  inbox.submit('session_start', {
    args: { settings: { agent: 'helper', cwd, mode: 'manual', ...settings }, prompt },
    token: mainToken,
  });

async function starts(window: MainWindow): Promise<void> {
  const main = await openMain(window);
  const parts = main.talkParts!;
  const count = () => records.size;
  check('the main session has its token', mainToken !== '');
  listen.toggle();
  await until('a conversation is on', () => main.listening);
  const opened = heard;
  const on = (what: string) =>
    check(`${what}: the conversation is still on`, main.listening && main.get_mapped(), heard - opened);

  // Only a tap: Auto.
  let before = count();
  propose({ mode: 'auto', title: words.start });
  await until('the start stands on the page', () => parts.card.get_mapped());
  await until('and is told', () => said.length > 0);
  check('as something for a tap', /tap|Tipp/.test(said.at(-1)!), said.at(-1));
  await sound('start-tap-only', window, main);
  await pause(ANSWER_AFTER_MS);
  say.push(words.yes);
  await pause(1500);
  check('a "yes" does not start it', count() === before && parts.card.get_mapped());
  const [no, yes] = buttons(parts.card);
  check(
    'No and Yes look the same',
    no!.cssClasses.join() === yes!.cssClasses.join() && Math.abs(no!.get_width() - yes!.get_width()) <= 1,
  );
  yes!.emit('clicked');
  await until('a tap starts it', () => count() === before + 1);
  await until('its card goes', () => !parts.card.visible);
  on('after a tap');
  const child = [...records.values()].at(-1)!;
  check(
    'it belongs to the main session',
    child.parent === 'ses_main' && child.title === words.start,
    child.parent,
  );
  await until('with the message', () =>
    records.get(child.id)!.turns.some(({ text }) => text === words.startLong),
  );

  // By voice.
  before = count();
  said.length = 0;
  propose({ title: `${words.start} B`, model: 'small-5' });
  await until('it is asked aloud', () => said.some((one) => one.endsWith('?')), 15_000);
  console.log(`         ${said.find((one) => one.endsWith('?'))}`);
  await sound('start-by-voice', window, main);
  await pause(ANSWER_AFTER_MS);
  say.push(words.yes);
  await until('a "yes" starts it', () => count() === before + 1, 15_000);
  on('after a "yes"');
  check(
    'the "yes" is no message',
    !records.get('ses_main')!.turns.some(({ text }) => text.trim() === words.yes),
  );

  // No, by tap.
  await until('the last card goes', () => !parts.card.visible);
  before = count();
  propose({ title: `${words.start} C`, mode: 'auto' });
  await until('another one', () => parts.card.get_mapped());
  buttons(parts.card)[0]!.emit('clicked');
  await until('No takes it away', () => !parts.card.visible);
  await until('and the main session is told', () =>
    records.get('ses_main')!.turns.some(({ text }) => text.includes('set it aside')),
  );
  check('nothing started', count() === before);
  on('after No');

  // In the text the banner says it, and the conversation goes on there too.
  main.showFace('text');
  propose({ title: `${words.start} D`, mode: 'auto' });
  const banner = () =>
    [...walk(window)].find((one): one is Adw.Banner => one instanceof Adw.Banner && one.revealed);
  await until('the banner stands over the text', () => banner() !== undefined);
  on('in the text');
  await shoot('start-in-text', window);
  main.showFace('talk');
  await until('on the page the card', () => parts.card.get_mapped());
  await until('and no banner', () => banner() === undefined);
  await until('nobody speaks', () => !main.speaking);
  buttons(parts.card).at(-1)!.emit('clicked');
  await until(
    'the whole card opens when asked for',
    () => shownChat(window) !== main && shownChat(window) !== undefined,
  );
  check(
    'with the message in its entry',
    shownChat(window)!.unsent === words.startLong,
    shownChat(window)!.unsent,
  );
  await shoot('start-full-card', window);
}

async function bare(window: MainWindow): Promise<void> {
  const main = await openMain(window);
  const parts = main.talkParts;
  check('the page is there without a recogniser', main.face === 'talk' && parts !== null);
  await sound('no-voice', window, main);
  parts!.talk.emit('clicked');
  await pause(200);
  check('a tap leads to writing', parts!.entry.get_mapped());
  parts!.entry.text = words.write;
  parts!.entry.emit('activate');
  await until('and is answered', () => !main.turnRunning && parts!.small.label === words.write);
}

async function offer(window: MainWindow): Promise<void> {
  const main = await openMain(window);
  const parts = main.talkParts!;
  await sound('voice-offered', window, main);
  check('the tap names what it fetches', parts.tap.label.includes('68 MB'), parts.tap.label);
  buttons(main)
    .find((one) => one.iconName === 'input-keyboard-symbolic')!
    .emit('clicked');
  parts.entry.text = words.write;
  parts.entry.emit('activate');
  await until('writing works without it', () => !main.turnRunning && parts.small.label === words.write);
  check('nothing was fetched and no microphone opened', fetched === 0 && heard === 0);
  parts.talk.emit('clicked');
  await until(
    'after a tap it is fetched, and the conversation begins',
    () => fetched === 1 && main.listening,
  );
}

/** utime + stime of every thread, in clock ticks (100 a second on Linux). */
function cpuTicks(): number {
  const [, bytes] = GLib.file_get_contents('/proc/self/stat');
  const stat = new TextDecoder().decode(bytes);
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(fields[11]) + Number(fields[12]);
}

async function cost(window: MainWindow, name: string, limit: number): Promise<void> {
  await pause(800);
  const clock = window.get_frame_clock()!;
  let frames = 0;
  let from = 0;
  let paintUs = 0;
  const ids = [
    clock.connect('before-paint', () => (from = GLib.get_monotonic_time())),
    clock.connect('after-paint', () => {
      frames++;
      paintUs += GLib.get_monotonic_time() - from;
    }),
  ];
  const ticks = cpuTicks();
  const start = GLib.get_monotonic_time();
  await pause(PHASE_MS);
  const seconds = (GLib.get_monotonic_time() - start) / 1e6;
  for (const id of ids) clock.disconnect(id);
  const fps = frames / seconds;
  check(
    `cost ${name}`,
    fps <= limit,
    `${fps.toFixed(1)} frames/s, cpu ${((cpuTicks() - ticks) / seconds).toFixed(1)} % of a core, ` +
      `${frames ? (paintUs / frames / 1000).toFixed(2) : '0'} ms/frame`,
  );
}

async function costs(window: MainWindow): Promise<void> {
  const main = await openMain(window);
  await pause(1500);
  await cost(window, 'rest', 0.5);
  listen.toggle();
  await until('it listens', () => main.listening);
  await cost(window, 'listening', 10);
  lockScreen(true);
  await cost(window, 'listening, locked', 0.5);
  lockScreen(false);
  const settings = Gtk.Settings.get_for_display(Gdk.Display.get_default()!);
  settings.gtkEnableAnimations = false;
  main.stop();
  say.push(words.say);
  await until('it works', () => main.turnRunning);
  await cost(window, 'waiting, animations off', 0.5);
  settings.gtkEnableAnimations = true;
  await until('nobody speaks', () => !main.speaking);
  await cost(window, 'waiting for the agent', 2);
  main.talkParts!.disc.setMotion('speak');
  await cost(window, 'speaking', 10);
}

app.connect('activate', () => {
  installWidgetCss();
  const css = new Gtk.CssProvider();
  css.load_from_string(APP_CSS);
  Gtk.StyleContext.add_provider_for_display(
    Gdk.Display.get_default()!,
    css,
    Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
  );
  // As installed: the boat is the app's own icon.
  Gtk.IconTheme.get_for_display(Gdk.Display.get_default()!).add_search_path(
    join(GLib.get_current_dir(), 'data', 'icons'),
  );
  if (GLib.getenv('LOTSMAN_PROBE_DARK'))
    Adw.StyleManager.get_default().colorScheme = Adw.ColorScheme.FORCE_DARK;
  const window = openWindow();
  window.maximize();
  window.present();
  void pause(700)
    .then(() => ({ page, starts, bare, offer, costs })[PART]!(window))
    .catch((error: unknown) => {
      failures++;
      console.log(`probe failed: ${String(error)}; said ${JSON.stringify(said)}`);
    })
    .finally(() => {
      console.log(failures ? `${failures} FAILED` : 'OK');
      loop.quit();
    });
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 90, () => {
  failures++;
  console.log('FAILED it took more than 90 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
app.register(null);
app.activate();
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failures ? 1 : 0);
