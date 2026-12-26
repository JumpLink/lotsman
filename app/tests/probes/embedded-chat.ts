/**
 * `EmbeddedChat` (ADR 0062) as an app gets it, over a computer made up here: a folder of small programs is all of
 * `PATH`. First nothing is there, then agents that cannot start or cannot be held, then an opencode without a
 * login, which is the stand-in with nothing but free models, then the same after a login, then one with a free model in
 * use and others beside it, as with a model server on this computer. Checks that nothing
 * promises a free model, that no message goes to one, and that a chat runs once there is another. Last two agents, and
 * the login of the one picked by hand. Fetches nothing.
 * Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{first,loading,failed,offers,connect,chat,answer,local,both,picked}.png`; `PROBE_WIDTH` and the
 * way to run it as in `mcp-page.ts`. `PROBE_DOWNLOAD=1` presses the button instead: it fetches the pinned opencode for
 * real, starts it and sends nothing. `PROBE_AGENT=<path of an opencode>` does the same with one that is here.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  AgentSetup,
  firstRunView,
  FREE_MODEL_WARNING,
  FREE_MODELS_NOT_USED,
  MODEL_DENIED_REASON,
  modelPolicyUnder,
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
  process.env['PATH'] =
    process.env['PROBE_DOWNLOAD'] || process.env['PROBE_AGENT'] ? `${bin}:/usr/bin:/bin` : bin;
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
  const looking = has(_('Looking for an agent…'));
  await chat.ready;
  await pause(300);
  const press = _('Download and Start');
  const real = process.env['PROBE_AGENT'];
  if (process.env['PROBE_DOWNLOAD'] || real) {
    const start = Date.now();
    if (real) {
      program('opencode', `exec '${real}' "$@"`);
      void chat.look();
    } else {
      check('no agent is here', chat.setup.found.agent === null);
      button(window, press)?.emit('clicked');
      await pause(2000);
      await shoot(window, 'fetching');
    }
    for (let i = 0; i < 1000 && !chat.chat; i += 1) await pause(100);
    if (chat.setup.needsProvider('opencode')) {
      check('while it asks for the providers, it says so', has(_('Starting the assistant…')));
      await shoot(window, 'waiting');
    }
    check(`the chat is there after ${Math.round((Date.now() - start) / 1000)} s`, chat.chat !== null);
    const model = chat.setup.cache.read('opencode')?.find(({ category }) => category === 'model');
    print(`     it takes ${String(model?.currentValue)}`);
    print(`     of ${JSON.stringify(model && 'options' in model ? model.options : null)}`);
    await pause(500);
    check('no free model is promised', !has(_('Use free hosted models')) && !has(_(FREE_MODEL_WARNING)));
    if (chat.setup.needsProvider('opencode')) {
      for (let i = 0; i < 150 && !button(window, _('Not Now')); i += 1) await pause(100);
      check('it asks for a provider first', button(window, _('Not Now')) !== undefined);
      check('and once', !has(_(FREE_MODELS_NOT_USED)));
      await shoot(window, 'fetched');
      button(window, _('Not Now'))?.emit('clicked');
      await pause(300);
      check('without one the chat says why it cannot send', has(_(FREE_MODELS_NOT_USED)));
    } else {
      // A model server on this computer, say Ollama: opencode finds it by itself.
      check('it starts on one of the other models', !has(_(MODEL_DENIED_REASON)));
    }
    await shoot(window, 'fetched-chat');
  } else {
    check('while it looks, it says so', looking);
    check('the first page has its one button', button(window, press)?.get_mapped() === true);
    check('and says from where', has('registry.npmjs.org'));
    check('there is no chat yet', chat.chat === null);
    check(
      'no free model is promised',
      has(_('After that you connect a provider of your own. This app does not use the free models.')),
    );
    await shoot(window, 'first');

    // The other faces of that page, without a download.
    const face = new Adw.Window({ defaultWidth: window.defaultWidth, defaultHeight: 740 });
    const { found } = chat.setup;
    const view = (state: FirstRunState) =>
      firstRunView(found, state, modelPolicyUnder(chat.setup.limits, undefined))!;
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
    // No login server in the stand-in, so what is connected is not known.
    const asked = join(root, 'login-asked');
    const opencode = (free: string) =>
      program(
        'opencode',
        `[ "$1" = --version ] && echo 99.0.0 && exit\n[ "$1" = serve ] && : > ${asked} && exit 1\n` +
          `LOTSMAN_STANDIN_SESSION_ID=ses_${free} LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_CONFIG_FREE=${free} exec ${node} ${standIn}`,
      );
    opencode('only');
    await chat.look();
    await pause(500);
    check('the chat is there', chat.chat !== null);
    // Its login server says nothing, but what it offers says enough.
    check('it asks for a provider first', button(window, _('Not Now')) !== undefined);
    check('and nothing else does', !has(_(FREE_MODELS_NOT_USED)));
    check('and has no free models on it', !has(_('Use free hosted models')));
    await shoot(window, 'connect');
    button(window, _('Not Now'))?.emit('clicked');
    await pause(300);
    check('it says that a provider is needed', has(_(FREE_MODELS_NOT_USED)));
    check('and offers no free model to try', !has(_(FREE_MODEL_WARNING)));
    check('with the other way beside it', button(window, _('Connect a Provider…')) !== undefined);
    check('and no folder, which means nothing here', !has(_('Folder')));
    check('the card says what is not available', has(_('Not Available in This App')));
    check('nothing was written down yet', chat.sessions.heads().length === 0);
    await shoot(window, 'chat');

    // The entry does not send it. An app that does, for a button of its own, is told in the chat.
    chat.chat?.send('Hello');
    for (let i = 0; i < 100 && !has(_('Not delivered')); i += 1) await pause(50);
    check('no message goes to a free model', has(_('Not delivered')));
    check('and nothing asks for another model', chat.get_root() === window && !has(_('Close')));
    chat.chat?.newChat();

    // What a login changes: the agent offers other models. It is asked again.
    opencode('0');
    await chat.setup.probe();
    await chat.chat?.restartAgent();
    await pause(300);
    check('with a provider the notice is gone', !has(_(FREE_MODELS_NOT_USED)));
    chat.chat?.send('Hello');
    for (let i = 0; i < 200 && chat.sessions.heads().length < 2; i += 1) await pause(50);
    await pause(1500);
    check('and the message is answered', !has(_('Not delivered')));
    check('the conversations are in the folder of the app', chat.sessions.heads().length === 2);
    check('begun under limits', chat.sessions.heads()[0]?.hostOnly === true);
    await shoot(window, 'answer');
    check('the last choice is remembered', chat.setup.memory.read().agent?.id === 'opencode');

    opencode('1');
    const local = new EmbeddedChat({ dir: join(root, 'local'), accounts: () => undefined });
    window.set_content(local);
    await local.ready;
    await pause(300);
    check('a free model beside others: nothing is refused', !has(_(MODEL_DENIED_REASON)));
    check('and no page asks for a provider', button(window, _('Not Now')) === undefined);
    await shoot(window, 'local');
    local.chat?.send('Hello');
    for (let i = 0; i < 200 && local.sessions.heads().length < 1; i += 1) await pause(50);
    await pause(1000);
    check('the first message is delivered', local.sessions.heads().length === 1 && !has(_('Not delivered')));
    await local.shutdown();

    const free = new AgentSetup({
      paths: { dataDir: root } as never,
      limits: 'none',
      accounts: () => undefined,
    });
    check(
      'without limits the old Pi is offered',
      (await free.look()).agents.some(({ id }) => id === 'pi'),
    );

    // opencode without a login, picked by hand beside another agent: the button is for the login of opencode.
    opencode('only');
    program(
      'claude-agent-acp',
      `[ "$1" = --version ] && echo 99.0.0 && exit\nLOTSMAN_STANDIN_SESSION_ID=ses_other exec ${node} ${standIn}`,
    );
    const both = new EmbeddedChat({
      dir: join(root, 'both'),
      accounts: () => undefined,
      setting: () => ({ id: 'claude', source: 'host' }),
    });
    window.set_content(both);
    await both.ready;
    const ids = both.setup.found.agents.map(({ id }) => id);
    check(`two agents can be picked: ${ids.join()}`, ids.join() === 'claude,opencode');
    for (let i = 0; i < 200 && !both.setup.needsProvider('opencode'); i += 1) await pause(50);
    const connect = _('Connect a Provider…');
    check('Claude Code needs no provider', button(window, connect) === undefined);
    await shoot(window, 'both');
    both.chat?.proposeNewChat(
      { agent: { id: 'opencode', source: 'host' }, mode: 'manual', cwd: root },
      '',
      false,
    );
    await pause(300);
    check('opencode does, and there is a button', button(window, connect) !== undefined);
    await shoot(window, 'picked');
    rmSync(asked, { force: true });
    button(window, connect)?.emit('clicked');
    for (let i = 0; i < 100 && !existsSync(asked); i += 1) await pause(50);
    check('which asks opencode for its login', existsSync(asked));
    await both.shutdown();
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
