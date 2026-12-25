/**
 * The way on for a chat whose folder is gone (ADR 0045), through the real `LotsmanChat` and the stand-in agent:
 * the card, the folder made again with the waiting messages, another folder, and one that cannot be made.
 * Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{card,made,moved,problem}.png`; `PROBE_WIDTH` as in
 * `mcp-page.ts`, and run the same way.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { conversationRecord, STAND_IN_AGENT_ID, standInCommand } from '@lotsman/core';
import { appendTurns, type SessionRecord, type TranscriptEntry, withFolder } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { _ } from '../../../packages/core/src/i18n.ts';
import { createFolderLabel } from '../../../packages/core/src/restore-folder.ts';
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

/** Every button with a label on screen. */
function buttons(root: Gtk.Widget): Gtk.Button[] {
  const found: Gtk.Button[] = [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) {
    if (c instanceof Gtk.Button && c.label && c.get_mapped()) found.push(c);
    found.push(...buttons(c));
  }
  return found;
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
const cwd = mkdtempSync(join(tmpdir(), 'lotsman-missing-folder-'));
const folder = (there: boolean): void =>
  there ? void mkdirSync(cwd, { recursive: true }) : rmSync(cwd, { recursive: true, force: true });

/** One chat over records in memory, as a window has it. */
function open(
  records: Map<string, SessionRecord>,
  saved: string[] = [],
): { chat: LotsmanChat; window: Adw.Window } {
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd, home: homedir() },
    createSession: (record) => void records.set(record.id, record),
    appendTurns: (id, entries) => void records.set(id, appendTurns(records.get(id)!, entries)),
    saveFolder: (id, to, news) => {
      saved.push(`${to === cwd ? 'here' : 'other'} ${news?.how ?? 'told'}`);
      records.set(id, withFolder(records.get(id)!, to, news));
    },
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
  // The loop runs from here on, so a failure can end it.
  await pause(200);
  const id = 'ses_fixture_probe_folder';
  const at = (n: number) => new Date(Date.UTC(2026, 9, 1, 12, 0, n)).toISOString();
  const line = (kind: 'user' | 'agent', text: string, n: number): TranscriptEntry => ({
    kind,
    text,
    at: at(n),
    ...(kind === 'user' ? { prompt: true as const } : {}),
  });
  const stored = (...more: TranscriptEntry[]): Map<string, SessionRecord> => {
    const record = conversationRecord({
      id,
      agent: STAND_IN_AGENT_ID,
      agentSource: 'host',
      cwd,
      prompt: 'Hallo',
      at: at(0),
      supportsLoadSession: true,
      supportsResumeSession: false,
    });
    const turns = [line('user', 'Bitte räum die Tests auf', 1), line('agent', 'Die Tests sind sortiert.', 2)];
    return new Map([[id, appendTurns(record, [...turns, ...more])]]);
  };
  const shown = (chat: LotsmanChat, label: string) => buttons(chat).find((one) => one.label === label);
  const press = async (chat: LotsmanChat, label: string): Promise<void> => {
    const button = shown(chat, label);
    if (!button?.sensitive) throw new Error(`no button “${label}” to press`);
    button.emit('clicked');
    await pause(300);
    for (let i = 0; i < 200 && chat.turnRunning; i += 1) await pause(50);
  };
  const create = createFolderLabel();
  const other = _('Choose Another Folder…');
  const mine = (records: Map<string, SessionRecord>) =>
    records.get(id)!.turns.filter((one) => one.kind === 'user').length;

  // Two messages without an answer, as the chat that made this necessary had them.
  folder(false);
  const saved: string[] = [];
  const first = stored(line('user', 'Bist du noch da?', 3), line('user', 'Bitte mach weiter', 4));
  const a = open(first, saved);
  a.chat.open(first.get(id)!);
  await pause(400);
  check('the card is there before anybody writes', shown(a.chat, create) !== undefined, true);
  check('nothing was made yet', existsSync(cwd), false);
  await shoot(a.window, 'card');
  await press(a.chat, create);
  check('one tap makes the folder, empty', existsSync(cwd) && readdirSync(cwd).length === 0, true);
  const sent = first.get(id)!.turns.find((one) => one.delivery?.state === 'sent');
  check('and sends both messages', sent?.delivery?.of, [at(3), at(4)]);
  check('without a second bubble', mine(first), 3);
  check('the agent was told once', saved, ['here made', 'here told']);
  check('the card is gone', shown(a.chat, create), undefined);
  await shoot(a.window, 'made');
  await a.chat.shutdown();
  a.window.destroy();

  // Another folder, for an agent that can; the file dialog is answered here.
  folder(false);
  const elsewhere = mkdtempSync(join(tmpdir(), 'lotsman-other-folder-'));
  const picked: string[] = [];
  Gtk.FileDialog.prototype.select_folder = function (this: Gtk.FileDialog, ...args: unknown[]) {
    picked.push('asked');
    (args.at(-1) as (source: Gtk.FileDialog, result: null) => void)(this, null);
  } as unknown as typeof Gtk.FileDialog.prototype.select_folder;
  Gtk.FileDialog.prototype.select_folder_finish = () => Gio.File.new_for_path(elsewhere);
  const moves: string[] = [];
  const second = stored();
  const b = open(second, moves);
  b.chat.open(second.get(id)!);
  await pause(400);
  await press(b.chat, other);
  check('another folder is asked for once', picked, ['asked']);
  check('and stored', [second.get(id)!.cwd === elsewhere, moves], [true, ['other moved']]);
  check('the old one was not made', existsSync(cwd), false);
  check('nothing was sent', mine(second), 1);
  check('the card is gone there too', shown(b.chat, create), undefined);
  await shoot(b.window, 'moved');
  await b.chat.shutdown();
  b.window.destroy();
  rmSync(elsewhere, { recursive: true, force: true });

  // It cannot be made: a file stands where a folder above it was.
  writeFileSync(cwd, '');
  const third = stored(line('user', 'Bitte mach weiter', 3));
  const deep = withFolder(third.get(id)!, join(cwd, 'tree'), null);
  third.set(id, deep);
  const c = open(third);
  c.chat.open(deep);
  await pause(400);
  await press(c.chat, create);
  check('a folder that cannot be made keeps the card', shown(c.chat, create)?.sensitive, true);
  check('and sends nothing', third.get(id)!.turns.length, 3);
  await shoot(c.window, 'problem');
  await c.chat.shutdown();
  c.window.destroy();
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
