/**
 * The model a resting chat shows (ADR 0049, point 8), through the real `LotsmanChat`, a real session store
 * and the stand-in agent. The options cache says a new chat starts on another model, as in the report:
 * a chat its agent never reported on names none; one that ran shows what it ran on in a second chat over the
 * same store, which is what a restart leaves, and before anything is sent. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-{unknown,unknown-sheet,ran,back,default,default-list}.png`;
 * `PROBE_WIDTH` is the window's width (default 360).
 *
 * ```sh
 * ./node_modules/.bin/gjsify workspace lotsman-cli build   # the .mo files, for LANGUAGE=de
 * ./node_modules/.bin/gjsify build app/tests/probes/resting-model.ts --app gjs --outfile app/dist/resting-model.gjs.mjs
 * LOTSMAN_STANDIN_CONFIG=1 <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run app/dist/resting-model.gjs.mjs
 * ```
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionConfigOption } from '@lotsman/acp/types';
import { _, standInCommand } from '@lotsman/core';
import { createSessionStore, newSession, withReported, withWanted } from '@lotsman/session';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );

async function shoot(window: Gtk.Window, name: string): Promise<void> {
  await pause(500);
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

/** Every text on screen under `root`. */
function texts(root: Gtk.Widget): string[] {
  if (!root.get_mapped()) return [];
  const found = root instanceof Gtk.Label ? [root.label] : [];
  for (let c = root.get_first_child(); c; c = c.get_next_sibling()) found.push(...texts(c));
  return found;
}

let failed = false;
function check(what: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failed = true;
  print(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(detail)}`}`);
}

const MODEL = 'openrouter/vendor/model-';
const select = (
  id: string,
  category: string,
  currentValue: string,
  options: { value: string; name: string; description?: string }[],
) => ({ id, name: id === 'model' ? 'Model' : 'Effort', category, type: 'select', currentValue, options });
/** What a new chat starts with: `model-002`, where the stand-in runs a session on `model-000`. */
const newChat = [
  select(
    'model',
    'model',
    `${MODEL}002`,
    ['000', '001', '002'].map((n) => ({ value: MODEL + n, name: `model-${n}` })),
  ),
  select('effort', 'thought_level', 'medium', [
    { value: 'medium', name: 'Medium' },
    { value: 'high', name: 'High' },
    { value: 'default', name: 'Default' },
  ]),
] as unknown as SessionConfigOption[];
/** A list with a "default" entry that is described by the name of another one. */
const withDefault = [
  select('model', 'model', 'small', [
    { value: 'default', name: 'Default (recommended)', description: 'Large 2' },
    { value: 'large', name: 'Large 2', description: 'For complex work' },
    { value: 'small', name: 'Small 1', description: 'For everyday work' },
  ]),
  newChat[1],
] as unknown as SessionConfigOption[];

initI18n();
Adw.init();
installWidgetCss();
const loop = new GLib.MainLoop(null, false);
const width = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const wide = width >= 600;

void (async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-resting-model-'));
  const file = join(dir, 'sessions.json');
  const store = createSessionStore(file);
  const at = '2026-10-01T12:00:00.000Z';
  const agent = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
  const add = (id: string) => newSession({ id, agent: agent.id, cwd: dir, title: 'Fixture', at });
  store.create(withWanted(add('ses_probe_ran'), { effort: 'high' }));
  store.create(withReported(add('ses_probe_default'), { model: 'default', effort: 'default' }));

  const window = new Adw.Window({ defaultWidth: width, defaultHeight: 720 });
  window.present();
  let writes = 0;
  const open = (id: string, cached: SessionConfigOption[]): LotsmanChat => {
    const chat = new LotsmanChat({
      agent,
      agentSource: 'host',
      newChat: null,
      configCache: { read: () => cached, write: () => undefined },
      saveReported: (session, reported) => {
        writes += 1;
        store.update(session, (record) => withReported(record, reported));
      },
    });
    window.set_content(chat);
    // From the disk each time, as the next start reads it.
    chat.open(createSessionStore(file).get(id)!);
    return chat;
  };
  /** What the person reads: the row on a wide window, the settings sheet on a phone. */
  const settings = async (chat: LotsmanChat): Promise<string[]> => {
    await pause(500);
    if (wide) return texts(chat);
    chat.openComposerMenu('options');
    await pause(500);
    return texts(window);
  };
  const closeSheet = async (): Promise<void> => {
    window.visibleDialog?.force_close();
    await pause(300);
  };

  let chat = open('ses_probe_ran', newChat);
  await shoot(window, 'unknown');
  let seen = await settings(chat);
  check('never reported: no model is named', !seen.some((text) => text.startsWith('model-')), seen);
  check('and its place says so', seen.includes(wide ? 'Model' : _('Not known yet')), seen);
  await shoot(window, 'unknown-sheet');
  await closeSheet();

  chat.send('one');
  for (let i = 0; i < 300 && (writes === 0 || chat.turnRunning); i += 1) await pause(50);
  check('running it writes what it ran on, once', writes === 1, writes);
  const record = createSessionStore(file).get('ses_probe_ran')!;
  check(
    'on its record',
    record.reported?.model === `${MODEL}000` && record.reported.effort === 'high',
    record.reported,
  );
  await chat.shutdown();

  chat = open('ses_probe_ran', newChat);
  seen = await settings(chat);
  check('after the restart: the model it ran on', seen.includes('model-000'), seen);
  check('not the one of a new chat', !seen.includes('model-002'), seen);
  check('with the picked effort', seen.includes('High'), seen);
  await shoot(window, 'ran');
  await closeSheet();

  // It ran on another model before that, and nobody picked one: said in the chat, once.
  const back = () => texts(chat).filter((text) => text.includes('model-001'));
  store.update('ses_probe_ran', (r) => withReported(r, { model: `${MODEL}001`, effort: 'high' }));
  chat = open('ses_probe_ran', newChat);
  const running = async (text: string): Promise<void> => {
    chat.send(text);
    await pause(300);
    for (let i = 0; i < 300 && chat.turnRunning; i += 1) await pause(50);
  };
  await running('two');
  check('came back on another model: one line with both', back().length === 1, back());
  check('that names the one it runs on', back()[0]?.includes('model-000') === true, back());
  await shoot(window, 'back');
  await running('three');
  check('and not again', back().length === 1, back());
  await chat.shutdown();

  chat = open('ses_probe_default', withDefault);
  seen = await settings(chat);
  check(
    '"default" is named by what it stands for',
    seen.includes('Large 2') && !seen.includes('Small 1'),
    seen,
  );
  await shoot(window, 'default');
  await closeSheet();
  chat.openComposerMenu('model');
  await shoot(window, 'default-list');
  await closeSheet();
  window.destroy();
  rmSync(dir, { recursive: true, force: true });
  loop.quit();
})().catch((error: unknown) => {
  failed = true;
  print(`FAILED ${error instanceof Error ? error.stack : String(error)}`);
  loop.quit();
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
