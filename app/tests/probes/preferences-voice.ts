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

import type { HearingVendor, KeyVerdict, SpeechProviderSettings, SpeechVoice } from '@lotsman/core';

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
let hearing: HearingVendor | null = null;
let account: SpeechVoice[] | string = 'ElevenLabs does not accept the API key';
const heard: string[] = [];
let verdict: KeyVerdict = 'works';
const checked: string[] = [];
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
  loadFillerWords: () => true,
  saveFillerWords: nothing,
  loadFastModelOffer: () => true,
  saveFastModelOffer: nothing,
  loadSpeech: () => speech,
  saveSpeech: (next) => ((speech = next), { backup: null }),
  loadHearing: () => hearing,
  saveHearing: (next) => ((hearing = next), { backup: null }),
  speechKeys: {
    lookup: async (provider) => keys.get(provider) ?? null,
    store: async (provider, key) => void keys.set(provider, key),
    clear: async (provider) => void keys.delete(provider),
  },
  checkSpeechKey: async (vendor, use) => {
    checked.push(`${vendor}${use.hearing ? ' hearing' : ''}${use.voice ? ' voice' : ''}`);
    const answer = verdict;
    await pause(150);
    return answer;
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
const pick = (title: RegExp, nth = 0): void => {
  const found = rows().filter((one) => title.test(one.title))[nth];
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
  const keyRows = (): string[] =>
    rows()
      .filter((one) => one instanceof Adw.PasswordEntryRow)
      .map((one) => /elbic|Mistral|ElevenLabs/.exec(one.title)?.[0] ?? one.title);
  const pauses = () => (row(/^(Normal pause|Normale Pause)$/) as Adw.ActionRow | undefined)?.subtitle ?? '';
  check('on this device there is no key', keyRows(), []);
  check('the pauses are of this device', /2[.,]5 s/.test(pauses()), true);
  check(
    'the filler words have a switch',
    shows(/^(Filler words while waiting|Füllwörter beim Warten)$/),
    true,
  );
  check(
    'a faster model can be offered again',
    shows(/^(Offer a faster model|Schnelleres Modell anbieten)$/),
    true,
  );
  await scrollTo(/^(Normal pause|Normale Pause)$/);
  await shoot('conversation');
  pick(/^elbic/);
  await pause(300);
  check('elbic hears, and the voice stays here', [hearing, speech], ['elbic', { provider: 'local' }]);
  check('its key is asked for', keyRows(), ['elbic']);
  check('the pause is told for who hears', /elbic/.test(pauses()), true);
  await scrollTo(/^(On this device|Auf diesem Gerät)$/);
  await shoot('listening');
  const type = async (key: string): Promise<void> => {
    const entry = rows().find((one) => one instanceof Adw.PasswordEntryRow) as Adw.PasswordEntryRow;
    entry.set_text(key);
    entry.emit('apply');
    await pause(50);
  };
  const needs = (service: string) =>
    (row(new RegExp(`^(Get a key from|Schlüssel bei) ${service}`)) as Adw.ActionRow | undefined)?.subtitle;
  check('the key page is offered, with what to allow', /Speech to text/.test(needs('elbic') ?? ''), true);
  await type('synthetic-key-0001');
  check('it says that it checks', shows(/^(Checking the key|Schlüssel wird geprüft)/), true);
  await pause(300);
  check(
    'the service accepts it',
    [checked, shows(/(accepts the key|Schlüssel an)\.$/)],
    [['elbic hearing'], true],
  );
  await scrollTo(/^elbic.(API|Schlüssel)/);
  await shoot('key-works');
  verdict = 'refused';
  await type('synthetic-key-0002');
  await pause(300);
  check('or not', shows(/(not accept the key|Schlüssel nicht an)\.$/), true);
  await shoot('key-refused');
  // An answer that comes after the key was taken out again is about nothing.
  verdict = 'works';
  await type('synthetic-key-0003');
  await type('');
  await pause(300);
  check(
    'a key taken out again is not spoken of',
    shows(/(the key|den Schlüssel .*an|geprüft …?)\.?$/),
    false,
  );
  check('and it is gone', [...keys.keys()], []);
  verdict = 'unreachable';
  await type('synthetic-key-0004');
  await pause(300);
  check('stored, when nobody answers', shows(/(The key is stored|ist gespeichert)\./), true);
  await shoot('key-unreachable');
  pick(/^Mistral$/);
  await pause(300);
  check('another one hears, with a key of its own', [hearing, keyRows()], ['mistral', ['Mistral']]);
  keys.set('mistral', 'synthetic-key-0001');
  pick(/^Mistral \(/);
  await pause(300);
  check('the same service for the voice asks for no second key', keyRows(), ['Mistral']);
  pick(/^(On this device|Auf diesem Gerät)$/);
  await pause(300);
  check(
    'then the key belongs to the voice',
    [hearing, speech, keyRows()],
    [null, { provider: 'mistral' }, ['Mistral']],
  );
  check(
    'and is known',
    /(stored|gespeichert|liegt)/.test(row(/^Mistral.(API|Schlüssel)/)?.title ?? ''),
    true,
  );
  pick(/^elbic/);
  pick(/^ElevenLabs \(/);
  await pause(300);
  check(
    'two services, two keys',
    [hearing, speech, keyRows()],
    ['elbic', { provider: 'elevenlabs' }, ['elbic', 'ElevenLabs']],
  );
  check(
    'ElevenLabs needs what a voice needs',
    /Text to Speech.*Voices/.test(needs('ElevenLabs') ?? ''),
    true,
  );
  await scrollTo(/^(Local voice|Lokale Stimme)$/);
  await shoot('chosen');
  await scrollTo(/^(Get a key from|Schlüssel bei) ElevenLabs/);
  await shoot('chosen-key');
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
    voice: 'v2',
    voiceName: 'Hanna',
  });
  all(window, Adw.PreferencesDialog)[0]?.pop_subpage();
  await pause(700);
  await scrollTo(/ElevenLabs.*API|API.*ElevenLabs/);
  await shoot('named');
  check('the row says it', (row(/^(Voice|Stimme)$/) as Adw.ActionRow | undefined)?.subtitle, 'Hanna');
  pick(/^Mistral \(/);
  await pause(300);
  check('another service starts without that voice', speech, { provider: 'mistral' });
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
