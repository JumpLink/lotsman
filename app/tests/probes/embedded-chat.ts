/**
 * `EmbeddedChat` (ADR 0062) as an app gets it, over a computer made up here: a folder of small programs is all of
 * `PATH`. First nothing is there, then agents that cannot start or cannot be held, then an opencode without a
 * login, which is the stand-in on a free model. Checks what is on screen before the first message, and after the
 * free models' limit. Fetches nothing. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{first,loading,failed,offers,chat,limit}.png`; `PROBE_WIDTH` and the
 * way to run it as in `mcp-page.ts`. `PROBE_DOWNLOAD=1` presses the button instead: it fetches the pinned opencode for
 * real, starts it and sends nothing.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AgentSetup,
  firstRunView,
  FREE_MODEL_WARNING,
  _,
  whichAsync,
  type FirstRunState,
} from '@lotsman/core';

import { EmbeddedChat } from '../../../packages/widget/src/embedded-chat.ts';
import { FirstRunPage } from '../../../packages/widget/src/first-run-page.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(700);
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
const shown = (root: Gtk.Widget) => (text: string) =>
  all(root, (w): w is Gtk.Label => w instanceof Gtk.Label && w.get_mapped()).some((w) =>
    w.label.includes(text),
  );
const button = (root: Gtk.Widget, text: string) =>
  all(root, (w): w is Gtk.Button => w instanceof Gtk.Button && w.get_mapped()).find((w) => w.label === text);

let failed = false;
function check(what: string, ok: boolean): void {
  if (!ok) failed = true;
  print(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
}

initI18n();
Adw.init();
const loop = new GLib.MainLoop(null, false);
const root = mkdtempSync(join(tmpdir(), 'embedded-'));
const bin = join(root, 'bin');
mkdirSync(bin);
const program = (name: string, script: string) =>
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });

void (async () => {
  const node = await whichAsync('node');
  // `tar` is all the download needs.
  process.env['PATH'] = process.env['PROBE_DOWNLOAD'] ? `${bin}:/usr/bin:/bin` : bin;
  const window = new Adw.Window({
    defaultWidth: Number(GLib.getenv('PROBE_WIDTH') ?? '360'),
    defaultHeight: 740,
  });
  const has = shown(window);
  const chat = new EmbeddedChat({
    dir: join(root, 'app'),
    accounts: () => undefined,
    onNotice: (line) => print(`     ${line}`),
  });
  window.set_content(chat);
  window.present();
  await chat.ready;
  await pause(300);
  const press = _('Download and Start');
  if (process.env['PROBE_DOWNLOAD']) {
    const start = Date.now();
    check('no agent is here', chat.setup.found.agent === null);
    button(window, press)?.emit('clicked');
    await pause(2000);
    await shoot(window, 'fetching');
    for (let i = 0; i < 1000 && !chat.chat; i += 1) await pause(100);
    check(`the chat is there after ${Math.round((Date.now() - start) / 1000)} s`, chat.chat !== null);
    const model = chat.setup.cache.read('opencode')?.find(({ category }) => category === 'model');
    print(`     it takes ${String(model?.currentValue)}`);
    await pause(500);
    check('with the warning about the free model', has(_(FREE_MODEL_WARNING)));
    await shoot(window, 'fetched');
  } else {
    check('the first page has its one button', button(window, press)?.get_mapped() === true);
    check('and says from where', has('registry.npmjs.org'));
    check('there is no chat yet', chat.chat === null);
    await shoot(window, 'first');

    // The other faces of that page, without a download.
    const face = new Adw.Window({ defaultWidth: window.defaultWidth, defaultHeight: 740 });
    const { found } = chat.setup;
    const view = (state: FirstRunState) => firstRunView(found, state)!;
    const half = (found.download?.bytes ?? 0) / 2;
    const page = new FirstRunPage(view({ kind: 'loading', received: half }), {
      onFetch: () => undefined,
      onStop: () => undefined,
      onInstallAdapter: () => undefined,
    });
    face.set_content(page.widget);
    face.present();
    await pause(300);
    check('while it loads it can be stopped', button(face, _('Stop')) !== undefined);
    await shoot(face, 'loading');
    page.update(view({ kind: 'failed', why: 'download' }));
    await pause(100);
    check('after a failure it can be tried again', button(face, _('Try Again')) !== undefined);
    await shoot(face, 'failed');
    face.destroy();

    program('pi', 'echo 1.0.0');
    program('pi-acp', 'exit 1');
    program('claude', 'echo 99.0.0');
    await chat.look();
    await pause(300);
    check('an agent without its adapter is offered', button(window, _('Install…')) !== undefined);
    check('one that cannot be held is named with the reason', has('Pi') && has('1.0.0'));
    await shoot(window, 'offers');

    const standIn = join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs');
    const env =
      'LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_CONFIG_FREE=1 LOTSMAN_STANDIN_PROMPT_ERROR=free-limit';
    program('opencode', `[ "$1" = --version ] && echo 99.0.0 && exit\n${env} exec ${node} ${standIn}`);
    await chat.look();
    await pause(500);
    check('the chat is there', chat.chat !== null);
    check('the warning stands there before the first message', has(_(FREE_MODEL_WARNING)));
    check('with the other way beside it', button(window, _('Connect a Provider…')) !== undefined);
    check('and no folder, which means nothing here', !has(_('Folder')));
    check('the card says what is not available', has(_('Not Available in This App')));
    check('nothing was written down yet', chat.sessions.heads().length === 0);
    await shoot(window, 'chat');

    chat.chat?.send('Hello');
    for (let i = 0; i < 200 && !has(_('The limit of the free models is reached')); i += 1) await pause(50);
    check('the limit is said', has(_('The limit of the free models is reached')));
    check('the conversation is in the folder of the app', chat.sessions.heads().length === 1);
    check('begun under limits', chat.sessions.heads()[0]?.hostOnly === true);
    await shoot(window, 'limit');
    check('the last choice is remembered', chat.setup.memory.read().agent?.id === 'opencode');
    const free = new AgentSetup({
      paths: { dataDir: root } as never,
      limits: 'none',
      accounts: () => undefined,
    });
    check(
      'without limits the old Pi is offered',
      (await free.look()).agents.some(({ id }) => id === 'pi'),
    );
  }
  await chat.shutdown();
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
