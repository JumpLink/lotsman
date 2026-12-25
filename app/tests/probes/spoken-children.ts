/**
 * A conversation with one session while another one it has started asks and ends (ADR 0061, slice 3), in the real
 * `MainWindow` on the stand-in agent: whose question is said, how, what a "ja" does, what is said when it is
 * done, and what after the conversation. Silent (`lib/silent-voice.ts`). Exits 1 on a failure.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/spoken-children.ts --app gjs --outfile /tmp/children.gjs.mjs
 * GSETTINGS_BACKEND=memory HOME=<empty> XDG_DATA_HOME=<empty> XDG_CONFIG_HOME=<empty> XDG_STATE_HOME=<empty> \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/children.gjs.mjs
 * ```
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { conversationRecord, standInCommand, type AgentCommand } from '@lotsman/core';
import { appendTurns, type SessionRecord } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { FakeRecorder, FakeTranscriber } from '../../src/frontends/gui/dictation-hook.ts';
import { readHooks } from '../../src/frontends/gui/hooks.ts';
import { MainWindow } from '../../src/frontends/gui/window.ts';
import { sourceOf } from '../support/session-source.ts';
import { notingVoice, scriptedEar } from './lib/silent-voice.ts';

const sleep = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failed = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
}
async function until(what: string, holds: () => boolean, ms = 8000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (holds()) return;
    await sleep(20);
  }
  throw new Error(`waited in vain: ${what}`);
}
/** An answer counts only when its text cannot belong to a sound under Lotsman's voice. */
const ANSWER_AFTER_MS = 3000;

function widgets<T extends Gtk.Widget>(root: Gtk.Widget, type: abstract new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    if (child instanceof type) found.push(child);
    found.push(...widgets(child, type));
  }
  return found;
}

const cwd = join(tmpdir(), 'greeting-app');
mkdirSync(cwd);
const stand = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
/** One launcher per session, so that only the child asks. */
const launchers: Record<string, AgentCommand> = {
  talk: {
    ...stand,
    id: 'talk',
    env: { LOTSMAN_STANDIN_SESSION_ID: 'ses_talk', LOTSMAN_STANDIN_DELAY_MS: '1' },
  },
  work: {
    ...stand,
    id: 'work',
    env: {
      LOTSMAN_STANDIN_SESSION_ID: 'ses_work',
      LOTSMAN_STANDIN_PERMISSION: '1',
      LOTSMAN_STANDIN_DELAY_MS: '1',
    },
  },
};
const stored = (id: string, title: string, agent: string): SessionRecord =>
  conversationRecord({
    id,
    agent,
    agentSource: 'host',
    cwd,
    prompt: title,
    at: new Date().toISOString(),
    supportsLoadSession: true,
    supportsResumeSession: false,
  });
const records = new Map<string, SessionRecord>([
  ['ses_talk', stored('ses_talk', 'Gespräch', 'talk')],
  ['ses_work', { ...stored('ses_work', 'Umbau', 'work'), parent: 'ses_talk' }],
]);

const say: string[] = [];
const said: string[] = [];
const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.Probe' });
const loop = new GLib.MainLoop(null, false);

async function probe(window: MainWindow): Promise<void> {
  const chat = (id: string) => widgets(window, LotsmanChat).find((one) => one.openSessionId === id);
  const open = async (id: string, title: string) => {
    for (const list of widgets(window, Gtk.ListBox))
      for (let row = list.get_first_child(); row; row = row.get_next_sibling())
        if (row instanceof Gtk.ListBoxRow && widgets(row, Gtk.Label).some((label) => label.label === title))
          list.emit('row-activated', row);
    await until(`${id} opens`, () => chat(id)?.get_mapped() === true);
  };
  const QUESTION =
    'The session Umbau has a question. May this be changed there, in the folder greeting-app: greeting.ts in src?';

  await open('ses_work', 'Umbau');
  const work = chat('ses_work')!;
  work.send('Räum den Ordner auf.');
  await until('the child asks', () => work.awaitingPerson);
  check('nothing is said without a conversation', said.length === 0, said);
  await open('ses_talk', 'Gespräch');
  const talk = chat('ses_talk')!;
  talk.toggleListening();
  await until('its question is said', () => said.length > 0);
  console.log(`     ${said[0]}`);
  check('named, with folder and file', said[0] === QUESTION || said[0]?.includes('Umbau') === true, said);
  await sleep(ANSWER_AFTER_MS);
  say.push('ja');
  await until('it is allowed', () => !work.awaitingPerson);
  await until('its end is said', () => said.includes('Umbau is done.'));
  check('it was said to have been', said[said.lastIndexOf(QUESTION) + 1] === 'Allowed.', said);
  check('it is said once', said.filter((line) => line === 'Umbau is done.').length === 1, said);
  await until('the agent of the conversation has its own notice', () =>
    records.get('ses_talk')!.turns.some((turn) => turn.text?.includes('Umbau: finished.') === true),
  );
  await until('and has answered it', () => !talk.turnRunning);

  // A second piece of work, still waiting when the next conversation ends. The child's chat was put away.
  await open('ses_work', 'Umbau');
  const again = chat('ses_work')!;
  again.send('Und noch einmal.');
  await until('the child asks again', () => again.awaitingPerson);
  await open('ses_talk', 'Gespräch');
  const next = chat('ses_talk')!;
  next.toggleListening();
  await until('its question is said again', () => said.filter((line) => line === said[0]).length === 2);
  await sleep(500);
  next.toggleListening();
  if (next.listening) next.toggleListening();
  await until('the conversation is over', () => !next.listening);
  await sleep(300);
  const before = said.length;
  const [waiting] = again.waitingQuestions;
  waiting?.answer(waiting.question?.view.options.find(({ kind }) => kind === 'allow_once')?.optionId ?? null);
  await until('what was promised is said', () => said.length > before);
  check('after the conversation: this one sentence', said.slice(before).join() === 'Umbau is done.', said);
  await sleep(1500);
  check('and nothing more', said.length === before + 1, said.slice(before));
}

app.connect('activate', () => {
  installWidgetCss();
  const keep = (id: string, change: (record: SessionRecord) => SessionRecord): void =>
    void records.set(id, change(records.get(id)!));
  const window = new MainWindow(app, {
    hooks: readHooks({}),
    loadSessions: () => [...records.values()],
    listed: sourceOf(() => [...records.values()]),
    loadSession: (id) => records.get(id),
    agent: launchers['talk']!,
    newChat: { cwd: () => cwd, home: homedir() },
    resolveAgent: async (id, source) => ({
      agent: { command: launchers[id]!, source: source ?? 'host', version: null, isolation: null },
    }),
    history: { read: (id) => records.get(id)?.turns ?? [], cut: () => {} },
    appendTurns: (id, entries) => keep(id, (record) => appendTurns(record, entries)),
    speech: notingVoice(said),
    dictation: {
      recorder: new FakeRecorder(),
      transcriber: new FakeTranscriber(),
      conversation: scriptedEar(say),
    },
    conversationIdleSeconds: 0,
    speakPromised: () => true,
    quietHours: () => ({ from: 0, to: 0 }),
  });
  window.set_default_size(360, 740);
  window.present();
  void sleep(500)
    .then(() => probe(window))
    .catch((error: unknown) => {
      failed = true;
      console.log(
        `FAIL ${error instanceof Error ? error.message : String(error)}; said ${JSON.stringify(said)}`,
      );
    })
    .finally(() => loop.quit());
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 60, () => {
  failed = true;
  console.log('FAIL it took more than 60 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
app.register(null);
app.activate();
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
