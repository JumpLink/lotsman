/**
 * Messages that never reached the agent, through the real `LotsmanChat` and the stand-in agent: the marks, a
 * new message that takes them along in their order, "Send again" on an old transcript, a chat opened again,
 * and a new chat that could not start. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{missed,sent,old,new}.png`; `PROBE_WIDTH` as in `mcp-page.ts`,
 * and run the same way.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { conversationRecord, standInCommand } from '@lotsman/core';
import { appendTurns, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { sendAgainLabel } from '../../../packages/core/src/steering.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(500);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

function buttons(root: Gtk.Widget): Gtk.Button[] {
  const found: Gtk.Button[] = [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) {
    if (c instanceof Gtk.Button && c.label === sendAgainLabel() && c.get_mapped()) found.push(c);
    found.push(...buttons(c));
  }
  return found;
}

/** Press Send as the person does: only what they send takes earlier messages along. */
function pressSend(root: Gtk.Widget): boolean {
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) {
    const bar = c as { actionButton?: Gtk.Button; get_entry?: () => { emit(signal: string): void } };
    if (/ComposerBar/.test(c.constructor.name)) {
      if (bar.actionButton) bar.actionButton.emit('clicked');
      else bar.get_entry?.().emit('submit');
      return true;
    }
    if (pressSend(c)) return true;
  }
  return false;
}

let failed = false;
function check(what: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed = true;
  print(
    `${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`,
  );
}

initI18n();
Adw.init();
installWidgetCss();
const loop = new GLib.MainLoop(null, false);
const cwd = mkdtempSync(join(tmpdir(), 'lotsman-undelivered-'));
const folder = (there: boolean): void =>
  there ? void mkdirSync(cwd, { recursive: true }) : rmSync(cwd, { recursive: true, force: true });

/** One chat over records in memory, as a window has it. */
function open(records: Map<string, SessionRecord>): { chat: LotsmanChat; window: Adw.Window } {
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd, home: homedir() },
    createSession: (record) => void records.set(record.id, record),
    appendTurns: (id, entries) => void records.set(id, appendTurns(records.get(id)!, entries)),
    history: { read: (id) => records.get(id)?.turns ?? [], cut: () => {} },
  });
  const window = new Adw.Window({
    defaultWidth: Number(GLib.getenv('PROBE_WIDTH') ?? '360'),
    defaultHeight: 740,
  });
  window.set_content(chat);
  window.present();
  return { chat, window };
}

void (async () => {
  const records = new Map<string, SessionRecord>();
  const states = (id: string) => records.get(id)!.turns.flatMap((one) => one.delivery?.state ?? []);
  const type = async (chat: LotsmanChat, text: string): Promise<void> => {
    chat.startDraft(text);
    if (!pressSend(chat)) throw new Error('no composer bar');
    await pause(200);
    for (let i = 0; i < 200 && chat.turnRunning; i += 1) await pause(50);
  };

  // The loop runs from here on, so a failure can end it.
  await pause(200);
  // An old transcript: two messages without an answer and without a mark.
  const at = (n: number) => new Date(Date.UTC(2026, 9, 1, 12, 0, n)).toISOString();
  const line = (kind: 'user' | 'agent', text: string, n: number): TranscriptEntry => ({
    kind,
    text,
    at: at(n),
    ...(kind === 'user' ? { prompt: true as const } : {}),
  });

  const first = open(records);
  folder(false);
  first.chat.newChat();
  await type(first.chat, 'Schau dir bitte die Tests an');
  check(
    'a new chat that cannot start has its message in the entry',
    first.chat.unsent,
    'Schau dir bitte die Tests an',
  );
  check('and nothing on record', records.size, 0);
  await shoot(first.window, 'new');
  folder(true);
  first.chat.clearDraft();
  await type(first.chat, 'Hallo');
  const id = first.chat.openSessionId!;
  check(
    'the chat runs',
    records.get(id)?.turns.some((one) => one.kind === 'agent'),
    true,
  );
  // Its agent is there, so a folder that is gone does not matter to it: a chat opened later has none.
  await first.chat.shutdown();
  first.window.destroy();

  folder(false);
  const second = open(records);
  second.chat.open(records.get(id)!);
  await type(second.chat, 'Wie weit bist du?');
  await type(second.chat, 'Und bitte auch die Doku');
  check('two are marked', [states(id).at(-1), buttons(second.chat).length], ['missed', 2]);
  check('the list says so', second.chat.lastTurnFailed, true);
  await shoot(second.window, 'missed');
  await second.chat.shutdown();
  second.window.destroy();

  // As after a restart: another chat, from the record alone.
  const third = open(records);
  third.chat.open(records.get(id)!);
  await pause(200);
  check('they are marked in a chat opened again', buttons(third.chat).length, 2);
  folder(true);
  await type(third.chat, 'Geht es jetzt?');
  const turns = records.get(id)!.turns;
  const sent = turns.find((one) => one.delivery?.state === 'sent');
  check('both went out with the next one', sent?.delivery?.of.length, 2);
  check(
    'and nothing is marked any more',
    [buttons(third.chat).length, third.chat.lastTurnFailed],
    [0, false],
  );
  await shoot(third.window, 'sent');

  const old = conversationRecord({
    id,
    agent: 'opencode',
    agentSource: 'host',
    cwd,
    prompt: 'Hallo',
    at: at(0),
    supportsLoadSession: true,
    supportsResumeSession: false,
  });
  records.set(id, appendTurns(old, [line('user', 'Hallo', 1), line('agent', 'Guten Tag.', 2)]));
  records.set(id, appendTurns(records.get(id)!, [line('user', 'Bist du noch da?', 3)]));
  records.set(id, appendTurns(records.get(id)!, [line('user', 'Bitte mach weiter', 4)]));
  third.chat.open(records.get(id)!);
  await pause(200);
  check('an old transcript offers its last messages', buttons(third.chat).length, 2);
  await shoot(third.window, 'old');
  buttons(third.chat)[0]!.emit('clicked');
  await pause(300);
  for (let i = 0; i < 200 && third.chat.turnRunning; i += 1) await pause(50);
  check(
    'one tap sends them together',
    records
      .get(id)!
      .turns.filter((one) => one.delivery)
      .at(-1)?.delivery,
    {
      of: [at(3), at(4)],
      state: 'sent',
    },
  );
  check('without a second bubble', records.get(id)!.turns.filter((one) => one.kind === 'user').length, 3);
  check('and they are answered', buttons(third.chat).length, 0);
  await third.chat.shutdown();
  third.window.destroy();
  loop.quit();
})()
  .catch((error: unknown) => {
    failed = true;
    print(`FAILED ${String(error)}\n${error instanceof Error ? error.stack : ''}`);
    loop.quit();
  })
  .finally(() => rmSync(cwd, { recursive: true, force: true }));
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 45, () => {
  failed = true;
  print('FAILED it took more than 45 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
