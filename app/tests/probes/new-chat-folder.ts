/**
 * Which folder a new chat starts in, through the real `LotsmanChat` and the stand-in agent: only one the
 * person chose on the card is told to the host, one an agent proposes never is, and the card says when the
 * folder may not last. An agent's start does not change the agent, model and effort of the next new chat
 * either. Exits 1 on a failure. The folder dialog is answered by the probe.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{temporary,worktree}.png`; `PROBE_WIDTH` as in `mcp-page.ts`,
 * and run the same way.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand } from '@lotsman/core';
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

const root = mkdtempSync(join(tmpdir(), 'lotsman-folder-'));
const folder = (name: string, git?: string): string => {
  const path = join(root, name);
  mkdirSync(path);
  if (git) writeFileSync(join(path, '.git'), git);
  return path;
};

let answer = '';
Object.assign(Gtk.FileDialog.prototype, {
  select_folder(this: Gtk.FileDialog, _parent: unknown, _cancel: unknown, done: Gio.AsyncReadyCallback) {
    done(this as never, null as never, null);
  },
  select_folder_finish: () => Gio.File.new_for_path(answer),
});

void (async () => {
  const created: SessionRecord[] = [];
  const chosen: string[] = [];
  let remembered = 0;
  let start = folder('start');
  const agent = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
  const chat = new LotsmanChat({
    agent,
    agentSource: 'host',
    newChat: { cwd: () => start, home: homedir() },
    createSession: (record) => void created.push(record),
    onFolderUsed: (cwd) => void chosen.push(cwd),
    onNewSessionUsed: () => void (remembered += 1),
  });
  const window = new Adw.Window({ defaultWidth: width, defaultHeight: 740 });
  window.set_content(chat);
  window.present();
  const send = async (text: string): Promise<string | undefined> => {
    const before = created.length;
    if (text !== '') chat.send(text);
    for (let i = 0; i < 300 && (created.length === before || chat.turnRunning); i += 1) await pause(50);
    return created.at(-1)?.cwd;
  };
  const row = () =>
    all(chat, (w): w is Adw.ActionRow => w instanceof Adw.ActionRow && w.get_mapped()).find((it) =>
      it.subtitle?.includes(root),
    )!;

  chat.newChat();
  await pause(600);
  check('a temporary folder is named as one', row().subtitle!.split('\n').length, 2);
  await shoot(window, 'temporary');
  check('a chat starts in the default', await send('eins'), start);
  check('which is no choice of the person', chosen, []);
  check('its agent and model are for the next one', remembered, 1);

  const tree = folder('tree');
  const spec = { agent: { id: agent.id }, mode: 'manual' as const, cwd: tree };
  check('an agent starts one in its worktree', chat.proposeNewChat(spec, 'zwei', true), true);
  check('and it runs there', await send(''), tree);
  check('that is not the person’s choice either', chosen, []);
  check('nor are its agent and model', remembered, 1);
  check('one an agent proposes is filled in', chat.proposeNewChat(spec, 'zwei b', false), true);
  chat.clearDraft();
  await send('zwei b');
  check('and not remembered when the person sends it', remembered, 1);

  chat.newChat();
  answer = folder('mine');
  row().emit('activated');
  check('the person chooses a folder', await send('drei'), answer);
  check('and the host is told', chosen, [answer]);
  check('a chat of the person’s own is remembered again', remembered, 2);

  start = folder('later');
  chat.newChat();
  check('the next chat asks the host again', await send('vier'), start);
  check('and a default is still no choice', chosen.length, 1);

  // Outside every temporary folder there is only the checkout this runs in: a picture with it, no chat.
  start = GLib.get_current_dir();
  chat.newChat();
  await pause(300);
  await shoot(window, 'worktree');
  window.destroy();
  loop.quit();
})()
  .catch((error: unknown) => {
    failed = true;
    print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
    loop.quit();
  })
  .finally(() => rmSync(root, { recursive: true, force: true }));
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
