/**
 * Going on with another account (ADR 0056) through the real `LotsmanChat` and the stand-in agent: the banner of
 * a used-up limit and its one press, the accounts in the chat's menu, and a move that fails. The files are not
 * this probe's (`change-account.ts` has them). At the end the usage sheet with what is left on each account.
 * Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{banner,moved,menu,ends,failed,usage}.png`; `PROBE_WIDTH` as in
 * `mcp-page.ts`, and run the same way.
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
  quotaFromStatus,
  quotaView,
  STAND_IN_AGENT_ID,
  standInCommand,
  turnFailureEntry,
  type NewChatAgent,
} from '@lotsman/core';
import { appendTurns, withAccount, type SessionRecord, type TranscriptEntry } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window | Gtk.Popover, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(600);
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

/** Every mapped widget of a kind under `root`, popovers and dialogs included. */
function all<T extends Gtk.Widget>(root: Gtk.Widget, kind: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) {
    if (c instanceof kind && c.get_mapped()) found.push(c);
    found.push(...all(c, kind));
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
const cwd = GLib.get_current_dir();
const agents: NewChatAgent[] = [
  { id: STAND_IN_AGENT_ID, source: 'host', label: 'Claude Code' },
  { id: STAND_IN_AGENT_ID, source: 'host', label: 'Claude Code · Work', account: 'work' },
];

void (async () => {
  await pause(200);
  const id = 'ses_fixture_probe_account';
  const start = Date.now() - 60_000;
  const at = (n: number) => new Date(start + n * 1000).toISOString();
  const until = new Date(start + 3 * 24 * 3600_000).toISOString();
  const turns: TranscriptEntry[] = [
    { kind: 'user', text: 'Bitte räum die Tests auf', at: at(1), sessionId: id, prompt: true },
    { kind: 'agent', text: 'Ich habe die Hälfte sortiert.', at: at(2), sessionId: id },
    turnFailureEntry(at(3), { kind: 'usage-limit', reason: 'You have hit your limit', until }, id),
  ];
  let record: SessionRecord = appendTurns(
    conversationRecord({
      id,
      agent: STAND_IN_AGENT_ID,
      agentSource: 'host',
      cwd,
      prompt: 'Hallo',
      at: at(0),
      supportsLoadSession: true,
      supportsResumeSession: false,
    }),
    turns,
  );
  const log: string[] = [];
  let refuse = false;
  const command = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
  // What the stand-in sends then has a limit and a cost, so the usage line is there.
  GLib.setenv('LOTSMAN_STANDIN_RICH', '1', true);
  // Its first turn leaves a script and a watcher behind.
  GLib.setenv('LOTSMAN_STANDIN_TASKS', '600000', true);
  const refusal = quotaFromRefusal(STAND_IN_AGENT_ID, null, 3 * 24 * 3600, start);
  let views = quotaView([refusal], Date.now());
  const chat = new LotsmanChat({
    agent: command,
    agentSource: 'host',
    newChat: { cwd, home: homedir() },
    createSession: () => {},
    appendTurns: (_id, entries) => void (record = appendTurns(record, entries)),
    history: { read: () => record.turns, cut: () => {} },
    resolveAgent: async (_id, _source, account) => ({
      agent: {
        command: { ...command, ...(account === undefined ? {} : { account }) },
        source: 'host',
        version: null,
        isolation: null,
      },
    }),
    accountsFor: (agent, model) => accountChoices(agents, agent, model, views),
    toAccount: async (_session, account) => {
      if (refuse) throw new Error('Der Chat konnte nicht umziehen: synthetisch');
      log.push(`to ${account}`);
      return {
        label: account === null ? 'Claude Code' : 'Claude Code · Work',
        note: null,
        settle: () => {},
        undo: () => {},
      };
    },
    saveAccount: (_id, account) => void (record = withAccount(record, account)),
    onLeftLimit: (from, account) => void log.push(`left ${from.account ?? null} for ${account}`),
  });
  const window = new Adw.Window({
    defaultWidth: Number(GLib.getenv('PROBE_WIDTH') ?? '360'),
    defaultHeight: 740,
  });
  window.set_content(chat);
  window.present();
  chat.open(record);
  await pause(400);
  const button = (part: string) =>
    all(window, Gtk.Button).find((one) => all(one, Gtk.Label).some(({ label }) => label.includes(part)));
  check('the banner offers the other account', button('Claude Code · Work')?.sensitive, true);
  await shoot(window, 'banner');
  button('Claude Code · Work')?.emit('clicked');
  await pause(300);
  for (let i = 0; i < 100 && chat.turnRunning; i += 1) await pause(50);
  await pause(300);
  check('one press moved it and said so to the host', log, ['to work', 'left null for work']);
  check('the record has the account', record.agentAccount, 'work');
  const said = record.turns.filter(({ kind }) => kind === 'user').map(({ text }) => text);
  check('one message went out after it', said.length, 2);
  check('the banner is gone', button('Claude Code'), undefined);
  await shoot(window, 'moved');

  check('the menu has the accounts', chat.openComposerMenu('account'), true);
  await pause(500);
  const rows = all(window, Adw.ActionRow).map(({ title }) => title);
  check('both are listed', rows.filter((title) => title.startsWith('Claude Code')).length >= 2, true);
  // On a wide window it is a surface of its own.
  await shoot(all(window, Gtk.Popover)[0] ?? window, 'menu');
  const choose = async (account: string): Promise<void> => {
    if (!all(window, Adw.ActionRow).some(({ title }) => title === account)) {
      chat.openComposerMenu('account');
      await pause(500);
    }
    all(window, Adw.ActionRow)
      .find(({ title }) => title === account)
      ?.emit('activated');
    await pause(700);
  };
  const asked = () => all(window, Adw.AlertDialog)[0];
  check('a script runs in the background', chat.tasksRunning, true);
  await choose('Claude Code');
  check(
    'it is named before it ends',
    all(window, Gtk.Label).some(({ label }) => label.includes('Build the release for every platform')),
    true,
  );
  await shoot(window, 'ends');
  asked()?.emit('response', 'cancel');
  asked()?.force_close();
  await pause(500);
  check('a no changes nothing', [record.agentAccount, chat.tasksRunning], ['work', true]);
  await choose('Claude Code');
  asked()?.emit('response', 'end');
  asked()?.force_close();
  await pause(1200);
  check('a yes ends it and moves', [record.agentAccount ?? null, chat.tasksRunning], [null, false]);
  await choose('Claude Code · Work');
  check('with nothing left to end nobody is asked', record.agentAccount, 'work');
  refuse = true;
  await choose('Claude Code');
  check('a move that fails keeps the account', record.agentAccount, 'work');
  await shoot(window, 'failed');
  all(window, Adw.Dialog).forEach((dialog) => dialog.force_close());
  await pause(500);

  const figures = (agent: string, ago: number, percents: readonly (readonly [string, number, number])[]) =>
    quotaFromStatus(
      agent,
      {
        pools: [
          {
            poolId: 'plan',
            state: 'available',
            meters: percents.map(([meterId, usedPercent, hours]) => ({
              meterId,
              usedPercent,
              status: 'ok',
              resetsAt: new Date(Date.now() + hours * 3600_000).toISOString(),
            })),
          },
          { poolId: 'extra_usage', state: 'unavailable', meters: [] },
        ],
      },
      Date.now() - ago,
    )!;
  views = quotaView(
    [
      figures(STAND_IN_AGENT_ID, 26 * 3600_000, [['seven_day', 97, 9]]),
      figures(`${STAND_IN_AGENT_ID}@work`, 0, [
        ['five_hour', 6, 3],
        ['seven_day', 1, 100],
      ]),
    ],
    Date.now(),
  );
  check('the usage sheet opens', chat.openComposerMenu('usage'), true);
  await pause(500);
  const words = all(window, Gtk.Label).map(({ label }) => label);
  check(
    'it has both accounts, the chat’s own first',
    words.filter((text) => text === 'Claude Code' || text === 'Claude Code · Work').slice(-2),
    ['Claude Code · Work', 'Claude Code'],
  );
  check(
    'each with its own figures',
    ['6 %', '1 %', '97 %'].filter((share) => !words.some((text) => text.startsWith(share))),
    [],
  );
  await shoot(all(window, Gtk.Popover)[0] ?? window, 'usage');
  await chat.shutdown();
  loop.quit();
})().catch((error: unknown) => {
  failed = true;
  print(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  loop.quit();
});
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
