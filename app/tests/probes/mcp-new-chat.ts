/**
 * The MCP servers of a chat (ADR 0052), through the real `LotsmanChat` and the stand-in agent: the new-chat
 * card shows each server with its default and lets the person change it, the record names what the session
 * started with, a running chat can switch another one on, and an agent's proposal says which servers it asks
 * for. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{card,running,sheet,proposal}.png`; `PROBE_WIDTH` as in `mcp-page.ts`,
 * and run the same way. Synthetic servers only; none is started (the stand-in ignores the list).
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { _, mcpTitle, standInCommand } from '@lotsman/core';
import type { SessionRecord } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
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

function all<T extends Gtk.Widget>(root: Gtk.Widget, is: (w: Gtk.Widget) => w is T): T[] {
  const found: T[] = is(root) ? [root] : [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) found.push(...all(c, is));
  return found;
}

/** The server switches of the open sheet: name, on, usable. */
const sheetRows = (window: Adw.Window) =>
  all(window, (w): w is Adw.SwitchRow => w instanceof Adw.SwitchRow && w.get_mapped())
    .filter((row) =>
      ['notes', 'mail', 'calendar', 'Lotsman', 'Claude'].some((name) => row.title.includes(name)),
    )
    .map((row) => [row.title, row.active, row.sensitive] as const);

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
const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const inert = (name: string) => ({ name, command: `/usr/bin/${name}-mcp`, args: [], env: [] });

void (async () => {
  const created: SessionRecord[] = [];
  const saved: (readonly string[])[] = [];
  const START = ['lotsman', 'notes', '@claude'];
  let defaults = START;
  const namesOn = (toggles: readonly { name: string; on: boolean }[]) =>
    toggles.filter(({ on }) => on).map(({ name }) => name);
  const cwd = mkdtempSync(join(tmpdir(), 'lotsman-mcp-new-chat-'));
  // The stand-in under Claude's id: an agent whose own servers can be switched has one more row.
  const agent = {
    ...standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    id: 'claude',
  };
  const own = { agent: 'claude', where: 'npx', enabled: true, folder: '/synthetic' };
  const chat = new LotsmanChat({
    agent,
    agentSource: 'host',
    newChat: { cwd, home: null },
    mcpServers: ['notes', 'mail', 'calendar', 'lotsman'].map(inert),
    mcpDefaults: START,
    mcpDefaultsKeeper: {
      differ: (toggles) => namesOn(toggles).sort().join() !== [...defaults].sort().join(),
      keep: (toggles) => void (defaults = namesOn(toggles)),
    },
    ownMcpServers: () => ['files', 'wiki'].map((name) => ({ ...own, name })),
    createSession: (record) => void created.push(record),
    saveMcp: (_id, names) => void saved.push(names),
  });
  const window = new Adw.Window({ defaultWidth: width, defaultHeight: 740 });
  window.set_content(chat);
  window.present();
  chat.newChat();
  await pause(600);
  const rows = () =>
    all(chat, (w): w is Adw.SwitchRow => w instanceof Adw.SwitchRow && w.get_mapped()).map(
      (row) => [row.title, row.active] as const,
    );
  check('the card shows every server with its default', rows(), [
    ['notes', true],
    ['mail', false],
    ['calendar', false],
    ['lotsman', true],
    [mcpTitle('@claude'), true],
  ]);
  const scroller = all(
    chat,
    (w): w is Gtk.ScrolledWindow => w instanceof Gtk.ScrolledWindow && w.get_mapped(),
  )[0];
  if (scroller) scroller.vadjustment.value = scroller.vadjustment.upper;
  await shoot(window, 'card');

  const row = (title: string) =>
    all(chat, (w): w is Adw.SwitchRow => w instanceof Adw.SwitchRow).find((r) => r.title === title)!;
  row('mail').active = true;
  row('notes').active = false;
  const keep = () =>
    all(chat, (w): w is Adw.ButtonRow => w instanceof Adw.ButtonRow && w.get_mapped()).filter(
      (w) => w.title === _('Use as Default for New Chats'),
    );
  row('notes').active = true;
  row('mail').active = false;
  await pause(100);
  check('nothing to keep while the card is on the defaults', keep().length, 0);
  row('mail').active = true;
  row('notes').active = false;
  row(mcpTitle('@claude')).active = false;
  await pause(300);
  check('switches that differ can become the default', keep().length, 1);
  if (scroller) scroller.vadjustment.value = scroller.vadjustment.upper;
  await shoot(window, 'keep');
  keep()[0]?.emit('activated');
  await pause(100);
  check('they are kept, and the row goes', [defaults, keep().length], [['mail', 'lotsman'], 0]);
  chat.send('eins');
  for (let i = 0; i < 300 && (created.length === 0 || chat.turnRunning); i += 1) await pause(50);
  check('the record names what it started with', created[0]?.mcp, ['mail', 'lotsman']);
  check('a running chat can switch one on', chat.switchMcpServer('calendar', true), true);
  check('and it is kept', saved.at(-1), ['mail', 'lotsman', 'calendar']);
  await shoot(window, 'running');
  // Where the person does the same: the options sheet of the composer.
  check('the options page opens', chat.openComposerMenu('more'), true);
  await pause(400);
  check('it has a usable switch per server', sheetRows(window).filter(([, , usable]) => usable).length, 5);
  await shoot(window, 'sheet');
  window.visibleDialog?.force_close();

  chat.newChat();
  check('the next new chat is on the defaults again', chat.mcpServersOn, ['notes', 'lotsman', '@claude']);
  const spec = { agent: { id: agent.id }, mode: 'manual' as const, cwd, mcp: ['lotsman', 'mail', '@claude'] };
  check(
    'a proposal fills the card',
    chat.proposeNewChat(spec, 'Read the invoice.', false, ['mail', '@claude']),
    true,
  );
  check('with exactly its servers', chat.mcpServersOn, ['mail', 'lotsman', '@claude']);
  await shoot(window, 'proposal');
  window.destroy();
  loop.quit();
})().catch((error: unknown) => {
  failed = true;
  print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
  loop.quit();
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
