/**
 * Preferences → Accounts (ADR 0056) over the real edits, in a throwaway HOME: add one, sign in, rename, a folder
 * that is taken, remove it, and a new chat behind the dialog that offers each change at once. The agent is a
 * script called `claude` that this probe writes: its login makes a file, and no real login can be reached.
 * Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves one picture per step, `PROBE_WIDTH` is the window's width (360). Run it with
 * HOME in an empty folder and without `CLAUDE_CONFIG_DIR`:
 *
 *   gjsify build app/tests/probes/accounts-page.ts --app gjs --outfile app/dist/accounts-page.gjs.mjs
 *   <werkstatt>/scripts/headless-run --size 360x740 -- env -u CLAUDE_CONFIG_DIR HOME="$(mktemp -d)" gjsify run app/dist/accounts-page.gjs.mjs
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { signedIn, standInCommand, withAccounts, type NewChatAgent, type QuotaReport } from '@lotsman/core';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import {
  accountCommand,
  accountEntries,
  addAccount,
  removeAccount,
  renameAccount,
  type SessionOnAccount,
} from '../../src/core/account-edit.ts';
import { quotaStore } from '../../src/core/quota.ts';
import { readSettings } from '../../src/core/settings.ts';
import { AccountsPage } from '../../src/frontends/gui/accounts-page.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const home = homedir();
if (process.env['CLAUDE_CONFIG_DIR'] !== undefined || existsSync(join(home, '.claude')))
  throw new Error('this HOME has an account: run it as the comment above says');

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
const WIDTH = Number(GLib.getenv('PROBE_WIDTH') ?? '360');

let failed = false;
function check(what: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed = true;
  print(
    `${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`,
  );
}

/** Every mapped widget of a kind under `root`, dialogs included. */
function all<T extends Gtk.Widget>(root: Gtk.Widget, kind: new (...args: never[]) => T): T[] {
  const found: T[] = [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) {
    if (c instanceof kind && c.get_mapped()) found.push(c);
    found.push(...all(c, kind));
  }
  return found;
}

initI18n();
Adw.init();
installWidgetCss();

// The agent: signed in where its login has been. `sleep` keeps the wait dialog on screen for a picture.
const bin = join(home, 'bin');
for (const dir of [bin, join(home, '.claude')]) mkdirSync(dir);
writeFileSync(join(home, '.claude', 'signed-in'), '');
writeFileSync(
  join(bin, 'claude'),
  '#!/bin/sh\nd="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"\ncase "$2" in\n  status) test -e "$d/signed-in" ;;\n  login) sleep 2; : > "$d/signed-in" ;;\nesac\n',
  { mode: 0o755 },
);
process.env['PATH'] = `${bin}:${process.env['PATH']}`;
GLib.setenv('PATH', process.env['PATH']!, true);

const chats: SessionOnAccount[] = [];
const ports = {
  settingsFile: join(home, 'settings.json'),
  stateDir: join(home, 'state'),
  sessions: () => chats,
};
const report = (agent: string, usedPercent: number): QuotaReport => ({
  agent,
  provider: 'anthropic',
  source: 'agent-status',
  observedAt: Date.now(),
  windows: [
    {
      id: 'seven_day',
      label: 'Weekly limit',
      usedPercent,
      resetsAt: Date.now() + 9 * 3600_000,
      state: usedPercent > 80 ? 'warning' : 'ok',
    },
  ],
});
quotaStore(ports.stateDir).take({ kind: 'report', report: report('claude', 97) });

const loop = new GLib.MainLoop(null, false);
const own: NewChatAgent = { id: 'claude', source: 'host', label: 'Claude Code' };
const command = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
const chat = new LotsmanChat({
  agent: { ...command, id: 'claude' },
  agentSource: 'host',
  newChat: { cwd: GLib.get_current_dir(), home },
  newChatAgents: () => withAccounts([own], readSettings(ports.settingsFile).settings.agentAccounts),
  resolveAgent: async () => ({ problem: 'this probe starts nothing' }),
});
const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 740, content: chat });
window.present();
chat.newChat();

async function shoot(name: string): Promise<void> {
  await pause(500);
  check(`${name}: the window kept its width`, window.get_width(), WIDTH);
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

const words = (): string[] => all(window, Gtk.Label).map(({ label }) => label);
const says = (part: string): boolean => words().some((text) => text.includes(part));
const row = (title: RegExp): Adw.PreferencesRow | undefined =>
  all(window, Adw.PreferencesRow)
    .reverse()
    .find((one) => title.test(one.title));
/** A tap: an action row and a button row have the signal, a button is clicked. */
async function tap(title: RegExp): Promise<void> {
  const button = all(window, Gtk.Button)
    .reverse()
    .find((one) =>
      [one.label ?? '', ...all(one, Gtk.Label).map(({ label }) => label)].some((text) => title.test(text)),
    );
  const found = row(title);
  if (found instanceof Adw.ActionRow || found instanceof Adw.ButtonRow) found.emit('activated');
  else if (button) button.emit('clicked');
  else check(`there is something to tap called ${title}`, null, 'a row or a button');
  await pause(500);
}
const until = async (what: string, done: () => boolean): Promise<void> => {
  for (let i = 0; i < 60 && !done(); i += 1) await pause(100);
  check(what, done(), true);
};
/** What the card of the waiting new chat offers. */
const offered = (): string[] => {
  const model = all(window, Adw.ComboRow)[0]?.model;
  if (!(model instanceof Gtk.StringList)) return [];
  return Array.from({ length: model.get_n_items() }, (_, i) => model.get_string(i) ?? '');
};

void (async () => {
  await pause(500);
  const dialog = new Adw.PreferencesDialog({
    title: 'Preferences',
    // As tall as the real one, whose first page is long.
    contentWidth: 640,
    contentHeight: 660,
  });
  const signedInTo: (string | null)[] = [];
  const accounts = new AccountsPage(
    {
      list: () => accountEntries(ports),
      add: (given) => addAccount(ports, given),
      rename: (id, name) => renameAccount(ports, id, name),
      remove: (id) => removeAccount(ports, id),
      command: (account) => accountCommand(ports, account),
      signedIn: (account) => signedIn(accountCommand(ports, account)),
      onSignedIn: (account) => void signedInTo.push(account),
      onChanged: () => chat.refreshNewChatAgents(),
    },
    (page) => dialog.push_subpage(page),
    () => dialog.pop_subpage(),
  );
  const page = new Adw.PreferencesPage();
  const group = new Adw.PreferencesGroup();
  group.add(accounts.row);
  page.add(group);
  dialog.add(page);
  dialog.present(window);
  await pause(400);
  accounts.show();
  await until('the agent’s own login is signed in', () => /signed in|^Angemeldet/im.test(words().join('\n')));
  await shoot('one');

  await tap(/^(Add Account…|Konto hinzufügen …)$/);
  const [name, folder] = all(window, Adw.EntryRow);
  name!.text = 'Arbeit';
  check('the folder follows the name', folder!.text, '~/.claude-arbeit');
  await shoot('add');
  folder!.text = '~/.claude';
  await tap(/^(Add Account|Konto hinzufügen)$/);
  check(
    'a folder that is taken is refused, on the page',
    says('Claude Code already') || says('schon der Ordner'),
    true,
  );
  await shoot('taken');
  folder!.text = '~/.claude-arbeit';
  await tap(/^(Add Account|Konto hinzufügen)$/);
  check('its folder is there', existsSync(join(home, '.claude-arbeit')), true);
  await until('it is not signed in', () => says('Not signed in') || says('Nicht angemeldet'));
  await shoot('added');

  await tap(/^(Sign In…|Anmelden …)$/);
  await shoot('signing-in');
  await until('the login went through, and the row says so', () =>
    words().some((text) => text === 'Signed in' || text === 'Angemeldet'),
  );
  check('the host heard of it', signedInTo, ['arbeit']);
  check('the login is in the account’s folder', existsSync(join(home, '.claude-arbeit', 'signed-in')), true);
  const field = all(window, Adw.EntryRow).at(-1)!;
  field.text = 'Büro';
  field.emit('apply');
  await pause(300);
  quotaStore(ports.stateDir).take({ kind: 'report', report: report('claude@arbeit', 4) });
  chats.push(
    { id: 'syn-1', agent: 'claude', agentAccount: 'arbeit' },
    { id: 'syn-2', agent: 'claude', agentAccount: 'arbeit' },
  );
  await shoot('renamed');
  dialog.pop_subpage();
  await pause(500);
  await shoot('two');

  dialog.force_close();
  await pause(500);
  check('the waiting new chat offers it without a restart', offered(), ['Claude Code', 'Claude Code · Büro']);
  await shoot('new-chat');
  dialog.present(window);
  await pause(500);
  await tap(/^Claude Code · Büro$/);
  await tap(/^(Remove Account…|Konto entfernen …)$/);
  check('the question says what happens to the chats', says('2 chats') || says('2 Chats'), true);
  await shoot('remove');
  await tap(/^(Remove|Entfernen)$/);
  await until('it is off the list', () => accountEntries(ports).length === 1);
  check('its folder stays', existsSync(join(home, '.claude-arbeit', 'signed-in')), true);
  await shoot('removed');
  dialog.force_close();
  await pause(500);
  check('the new chat offers it no more', offered().includes('Claude Code · Büro'), false);
  accounts.dispose();
  await chat.shutdown();
  loop.quit();
})().catch((error: unknown) => {
  failed = true;
  print(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  loop.quit();
});
// A probe that hangs is a failed one.
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 50, () => {
  failed = true;
  print('FAIL it took more than 50 s');
  loop.quit();
  return GLib.SOURCE_REMOVE;
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
