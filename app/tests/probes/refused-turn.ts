/**
 * What the chat says when a provider refuses a turn (issue #598), through the real `LotsmanChat` and the stand-in
 * agent. `LOTSMAN_STANDIN_PROMPT_ERROR=model`: the sentence arrives, so its link is a button. `LOTSMAN_STANDIN_PROMPT_AUTH=1`:
 * only `-32000` arrives, as from opencode for a provider without a login, and the banner names the login. Exits 1
 * on a failure. `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{reason,login}.png`; `PROBE_WIDTH` and the command as
 * in `model-list.ts`.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { failureNotice, standInCommand } from '@lotsman/core';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { paintWindow } from './lib/pointer.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failed = true;
  printerr(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
}
function mapped(root: Gtk.Widget): Gtk.Widget[] {
  if (!root.get_mapped()) return [];
  const found = [root];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) found.push(...mapped(c));
  return found;
}

initI18n();
Adw.init();
installWidgetCss();
const loop = new GLib.MainLoop(null, false);
const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const window = new Adw.Window({ defaultWidth: width, defaultHeight: 740 });
window.present();

/** A new chat whose first message is refused as `env` says. */
async function refused(name: string, env: Record<string, string>): Promise<Gtk.Widget[]> {
  const agent = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
  const chat = new LotsmanChat({
    agent: { ...agent, env: { ...agent.env, LOTSMAN_STANDIN_CONFIG: '1', ...env } },
    agentSource: 'host',
    newChat: { cwd: mkdtempSync(join(tmpdir(), 'refused-')), home: null },
  });
  window.content = chat;
  chat.newChat();
  chat.send('Hello');
  await pause(300);
  for (let step = 0; step < 100 && chat.turnRunning; step++) await pause(50);
  await pause(700);
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (prefix) paintWindow(window, `${prefix}-${name}.png`);
  const seen = mapped(window);
  await chat.shutdown();
  return seen;
}
const textsOf = (widgets: Gtk.Widget[]): string[] =>
  widgets.flatMap((widget) => (widget instanceof Gtk.Label ? [widget.get_text()] : []));

void (async () => {
  const reason = await refused('reason', { LOTSMAN_STANDIN_PROMPT_ERROR: 'model' });
  const said = textsOf(reason);
  check(
    'the sentence of the provider is in the chat',
    said.some((text) => text.includes('privacy settings')),
    said,
  );
  const links = reason.flatMap((widget) => (widget instanceof Gtk.LinkButton ? [widget] : []));
  check(
    'its link is one button',
    links.map(({ uri }) => uri).join() === 'https://provider.example/settings/privacy',
    links.map(({ uri }) => uri),
  );
  // With its padding, which `get_height` leaves out.
  const sizes = links.map((link) => {
    const { width: across, height } = link.compute_bounds(link)[1].size;
    return { across, height };
  });
  check(
    'that fits the window and a finger',
    sizes.length === 1 && sizes.every(({ across, height }) => across > 0 && across <= width && height >= 44),
    sizes,
  );

  const login = textsOf(await refused('login', { LOTSMAN_STANDIN_PROMPT_AUTH: '1' }));
  const notice = failureNotice('model')!;
  check('without a sentence the banner names the login', login.includes(notice.body), login);
  loop.quit();
})().catch((error: unknown) => {
  failed = true;
  printerr(error instanceof Error ? `${error.message}\n${error.stack}` : String(error));
  loop.quit();
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
