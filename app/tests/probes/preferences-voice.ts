/**
 * Preferences → Voice (ADR 0022, ADR 0069) in the real dialog over made-up actions: choosing ElevenLabs shows its
 * key and its voice and hides the rest, a voice is chosen by name from a made-up account and listened to, a list
 * that cannot be read says why. Nothing is asked of a service, nothing sounds, no keyring is read. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves one picture per step, `PROBE_WIDTH` is the window's width (360).
 *
 *   gjsify build app/tests/probes/preferences-voice.ts --app gjs --outfile app/dist/preferences-voice.gjs.mjs
 *   <werkstatt>/scripts/headless-run --size 360x740 -- gjsify run app/dist/preferences-voice.gjs.mjs
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { SpeechProviderSettings, SpeechVoice } from '@lotsman/core';

import { PreferencesDialog, type PreferencesActions } from '../../src/frontends/gui/preferences.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

const WIDTH = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const pause = (ms: number) =>
  new Promise<void>((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
let failed = false;
function check(what: string, got: unknown, want: unknown): void {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed = true;
  print(
    `${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(got)}, wanted ${JSON.stringify(want)}`}`,
  );
}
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

let speech: SpeechProviderSettings = { provider: 'local' };
let account: SpeechVoice[] | string = 'ElevenLabs does not accept the API key';
const heard: string[] = [];
const keys = new Map<string, string>();
const voice = (id: string, name: string, about: string, own = false, fits = true): SpeechVoice => ({
  id,
  name,
  about,
  own,
  fits,
});
const nothing = () => ({ backup: null });
const actions: PreferencesActions = {
  load: () =>
    ({ rows: [], readOnly: false, note: null }) as unknown as ReturnType<PreferencesActions['load']>,
  detect: null,
  save: nothing,
  loadMode: () => 'notification',
  saveMode: nothing,
  loadContextLimit: () => null,
  saveContextLimit: nothing,
  loadPatience: () => 'normal',
  savePatience: nothing,
  loadSpeech: () => speech,
  saveSpeech: (next) => ((speech = next), { backup: null }),
  speechKeys: {
    lookup: async (provider) => keys.get(provider) ?? null,
    store: async (provider, key) => void keys.set(provider, key),
    clear: async (provider) => void keys.delete(provider),
  },
  speechVoices: {
    list: async () => {
      await pause(50);
      if (typeof account === 'string') throw new Error(account);
      return account;
    },
    listen: async (id, _text, signal) => {
      heard.push(id);
      for (let i = 0; i < 20 && !signal.aborted; i++) await pause(50);
    },
  },
};

const loop = new GLib.MainLoop(null, false);
const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 740, content: new Adw.Bin() });
window.present();
const dialog = new PreferencesDialog(actions);

async function shoot(name: string): Promise<void> {
  await pause(400);
  check(`${name}: the window kept its width`, window.get_width(), WIDTH);
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}
const rows = (): Adw.PreferencesRow[] => all(window, Adw.PreferencesRow);
const row = (title: RegExp): Adw.PreferencesRow | undefined => rows().find((one) => title.test(one.title));
const shows = (title: RegExp): boolean => row(title) !== undefined;
/** What a tap on a radio row does. */
const pick = (title: RegExp): void => {
  const found = row(title);
  if (found) all(found, Gtk.CheckButton)[0]?.set_active(true);
  else check(`there is a row ${title}`, false, true);
};
async function scrollTo(title: RegExp): Promise<void> {
  const target = row(title);
  const view = all(window, Gtk.ScrolledWindow).find((one) => target?.is_ancestor(one));
  const [ok, bounds] = target && view ? target.compute_bounds(view.get_child()!) : [false, null];
  if (ok && bounds && view) view.vadjustment.value += bounds.origin.y - 90;
  await pause(300);
}

void (async () => {
  await pause(300);
  dialog.show(window);
  await pause(500);
  check('on this device there is no key', shows(/API/), false);
  pick(/^ElevenLabs/);
  await pause(300);
  check('ElevenLabs is stored without a voice, and hears', speech, { provider: 'elevenlabs', hears: true });
  check(
    'its key and voice show, the others do not',
    [shows(/^ElevenLabs.*API|ElevenLabs-API/), shows(/^Mistral.*(API|key)/), shows(/Pocket.*http/)],
    [true, false, false],
  );
  const pauses = () => (row(/^(Normal pause|Normale Pause)$/) as Adw.ActionRow | undefined)?.subtitle ?? '';
  check('the pause is told for who hears', /2 s/.test(pauses()), true);
  await scrollTo(/^(On this device|Auf diesem Gerät)$/);
  await shoot('chosen');
  (row(/^(Voice|Stimme)$/) as Adw.ActionRow | undefined)?.emit('activated');
  await pause(700);
  await shoot('refused');
  account = [
    voice('v1', 'My own voice', 'female, calm', true),
    voice('v2', 'Hanna', 'female, young, standard, conversational'),
    voice('v3', 'Jonas – friendly narrator with a long name', 'male, middle aged, standard, narration'),
    voice('v4', 'Rose & Thorn', '', false, false),
    voice('v5', 'William', 'male, old, british', false, false),
  ];
  all(window, Gtk.Button)
    .find((one) => /^(Try Again|Erneut versuchen)$/.test(one.label ?? ''))
    ?.emit('clicked');
  await pause(700);
  const listen = all(row(/^Hanna$/) ?? window, Gtk.Button)[0];
  listen?.emit('clicked');
  await pause(200);
  check('it is listened to', heard, ['v2']);
  await shoot('list');
  listen?.emit('clicked');
  pick(/^Hanna$/);
  await pause(300);
  check('the voice is stored with its name', speech, {
    provider: 'elevenlabs',
    hears: true,
    voice: 'v2',
    voiceName: 'Hanna',
  });
  all(window, Adw.PreferencesDialog)[0]?.pop_subpage();
  await pause(700);
  await scrollTo(/^ElevenLabs.*API|ElevenLabs-API/);
  await shoot('named');
  check('the row says it', (row(/^(Voice|Stimme)$/) as Adw.ActionRow | undefined)?.subtitle, 'Hanna');
  const hears = row(/^(Listen through|Über ElevenLabs zuhören)/) as Adw.SwitchRow | undefined;
  hears?.set_active(false);
  await pause(300);
  check('only the voice', speech, { provider: 'elevenlabs', voice: 'v2', voiceName: 'Hanna' });
  check('the pauses are this device again', /2[.,]5 s/.test(pauses()), true);
  pick(/^(On this device|Auf diesem Gerät)$/);
  await pause(300);
  check('back on this device', speech, { provider: 'local' });
  check('with the voices to choose from', [shows(/API/), shows(/^Mistral/)], [false, true]);
  pick(/^Mistral/);
  await pause(300);
  check('another service starts without that voice', speech, { provider: 'mistral' });
  await scrollTo(/^Mistral/);
  await shoot('mistral');
  loop.quit();
})().catch((error: unknown) => {
  print(`FAIL ${String(error)}`);
  failed = true;
  loop.quit();
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
