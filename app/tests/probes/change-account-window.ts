/**
 * Several chats at one used-up limit (ADR 0056) in the real `MainWindow`: the first is moved from its banner, the
 * dialog offers the rest, one press takes them, and one that cannot go is said. Records in memory, the stand-in
 * agent, no files of any agent. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{offer,after}.png`; `PROBE_WIDTH` as in `mcp-page.ts`, and run
 * the same way, with HOME and the XDG directories in an empty folder: the window keeps its notes there.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { homedir } from 'node:os';
import { join } from 'node:path';

import {
  accountChoices,
  conversationRecord,
  quotaFromRefusal,
  quotaView,
  standInCommand,
  turnFailureEntry,
  type NewChatAgent,
} from '@lotsman/core';
import { appendTurns, withAccount, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { sourceOf } from '../support/session-source.ts';
import { readHooks } from '../../src/frontends/gui/hooks.ts';
import { MainWindow } from '../../src/frontends/gui/window.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(600);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

/** The words of every label on screen, each with the button it is in. */
function labels(
  root: Gtk.Widget,
  button: Gtk.Button | null = null,
): { text: string; button: Gtk.Button | null }[] {
  const found: { text: string; button: Gtk.Button | null }[] = [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) {
    if (c instanceof Gtk.Label && c.get_mapped()) found.push({ text: c.label, button });
    found.push(...labels(c, c instanceof Gtk.Button ? c : button));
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
const cwd = GLib.get_current_dir();
const stand = standInCommand(join(cwd, 'scripts', 'stand-in-agent.mjs'));
const start = Date.now() - 60_000;
const at = (n: number) => new Date(start + n * 1000).toISOString();
const until = new Date(start + 3 * 24 * 3600_000).toISOString();
const agents: NewChatAgent[] = [
  { id: 'claude', source: 'host', label: 'Claude Code' },
  { id: 'claude', source: 'host', label: 'Claude Code · Work', account: 'work' },
];

/** A stored chat that a limit stopped; `kind` for one that stands for another reason. */
function stopped(id: string, title: string, kind = 'usage-limit'): SessionRecord {
  const turns: TranscriptEntry[] = [
    { kind: 'user', text: title, at: at(1), sessionId: id, prompt: true },
    turnFailureEntry(at(2), { kind, ...(kind === 'usage-limit' ? { until } : {}) }, id),
  ];
  const record = conversationRecord({
    id,
    agent: 'claude',
    agentSource: 'host',
    cwd,
    prompt: title,
    at: at(0),
    supportsLoadSession: true,
    supportsResumeSession: false,
  });
  return appendTurns(record, turns);
}
const records = new Map(
  [
    stopped('ses_one', 'Tests aufräumen'),
    stopped('ses_two', 'Die Doku schreiben'),
    stopped('ses_three', 'Das Update bauen'),
    stopped('ses_stuck', 'Ohne Datei'),
    stopped('ses_error', 'Anderer Fehler', 'error'),
    withAccount(stopped('ses_other', 'Auf dem anderen Konto'), 'work'),
  ].map((record) => [record.id, record]),
);
const keep = (id: string, change: (record: SessionRecord) => SessionRecord): void =>
  void records.set(id, change(records.get(id)!));
const views = quotaView([quotaFromRefusal('claude', null, 3 * 24 * 3600, start)], Date.now());

const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.Probe' });
const loop = new GLib.MainLoop(null, false);

async function probe(window: MainWindow): Promise<void> {
  await pause(700);
  const has = (part: string) => labels(window).find(({ text }) => text.includes(part));
  has('Claude Code · Work')?.button?.emit('clicked');
  await pause(1500);
  check('the opened chat moved', records.get('ses_one')!.agentAccount, 'work');
  check(
    'the others are offered, those at this limit only',
    (has('3 weitere') ?? has('3 More')) !== undefined,
    true,
  );
  await shoot(window, 'offer');
  const offer = labels(window).find(
    ({ text, button }) => button !== null && /^(Move and|Umziehen)/.test(text),
  );
  offer?.button?.emit('clicked');
  for (let i = 0; i < 60 && records.get('ses_three')!.turns.length < 5; i += 1) await pause(200);
  await pause(500);
  const on = (id: string) => records.get(id)!.agentAccount ?? null;
  check('they moved', [on('ses_two'), on('ses_three')], ['work', 'work']);
  check('the one without a file stayed', on('ses_stuck'), null);
  check('one that failed for another reason was left alone', on('ses_error'), null);
  check('nothing was sent to the one that stayed', records.get('ses_stuck')!.turns.length, 2);
  await shoot(window, 'after');
}

app.connect('activate', () => {
  installWidgetCss();
  const window = new MainWindow(app, {
    hooks: { ...readHooks({}), session: 'ses_one' },
    loadSessions: () => [...records.values()],
    listed: sourceOf(() => [...records.values()]),
    loadSession: (id) => records.get(id),
    agent: stand,
    newChat: { cwd: () => cwd, home: homedir() },
    newChatAgents: agents,
    resolveAgent: async (id, source, account) => ({
      agent: {
        command: { ...stand, id, ...(account === undefined ? {} : { account }) },
        source: source ?? 'host',
        version: null,
        isolation: null,
      },
    }),
    history: { read: (id) => records.get(id)?.turns ?? [], cut: () => {} },
    appendTurns: (id, entries) => keep(id, (record) => appendTurns(record, entries)),
    accountsFor: (agent, model) => accountChoices(agents, agent, model, views),
    toAccount: async ({ id }, account) => {
      if (id === 'ses_stuck') throw new Error('synthetic: no file');
      return {
        label: account === null ? 'Claude Code' : 'Claude Code · Work',
        note: null,
        settle: () => {},
        undo: () => {},
      };
    },
    saveAccount: (id, account) => keep(id, (record) => withAccount(record, account)),
  });
  window.set_default_size(Number(GLib.getenv('PROBE_WIDTH') ?? '360'), 740);
  window.present();
  void probe(window)
    .catch((error: unknown) => {
      failed = true;
      print(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    })
    .finally(() => loop.quit());
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 45, () => {
  failed = true;
  print('FAILED it took more than 45 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
app.register(null);
app.activate();
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
