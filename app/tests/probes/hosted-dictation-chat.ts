/**
 * Dictating through a service (ADR 0069), in the real `LotsmanChat`: the question at the first hold, the mark while it
 * records and while the service writes, and what the person sees when the service fails, with and without a speech
 * model here. The service is a function, the recording silence made here: nothing is recorded, nobody is asked.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/hosted-dictation-chat.ts --app gjs --outfile /tmp/dictation.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/dictation.gjs.mjs
 * ```
 *
 * `PROBE_WIDTH` and `LANGUAGE` as elsewhere; `LOTSMAN_PROBE_SHOT=<prefix>` writes pictures.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  hearingProtocol,
  hostedConversationEngine,
  hostedTranscriber,
  standInCommand,
  type HearingVendor,
} from '@lotsman/core';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { noConversation, syntheticAudio } from '../../src/frontends/gui/dictation-hook.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

initI18n();
Adw.init();
installWidgetCss();
GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '40', true);
const WIDTH = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const loop = new GLib.MainLoop(null, false);
let failed = false;
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE));
  });

/** Labels, placeholders and what stands in the entry. */
function texts(root: Gtk.Widget, into: string[] = []): string[] {
  if (root.get_mapped()) {
    if (root instanceof Gtk.Label) into.push(root.label);
    else if (root instanceof Gtk.Text) into.push(root.placeholderText ?? '', root.text);
    else if (root instanceof Gtk.TextView) into.push(root.buffer.text ?? '');
  }
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) texts(child, into);
  return into.filter((text) => text !== '');
}

function button(root: Gtk.Widget, label: RegExp): Gtk.Button | null {
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    // A dialog's button holds a label of its own.
    if (child instanceof Gtk.Button && texts(child).some((text) => label.test(text))) return child;
    const found = button(child, label);
    if (found) return found;
  }
  return null;
}

async function scene(name: string, options: { agreed?: boolean; model?: boolean; talkView?: boolean }) {
  const service = { works: true, asked: 0, ms: 900 };
  const device = { wrote: 0, touched: 0 };
  let agreed = options.agreed === true;
  const chosen = (): HearingVendor => 'elbic';
  const protocol = (vendor: HearingVendor) => hearingProtocol(vendor, 'http://127.0.0.1:1');
  const access = async () => ({ headers: {} });
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd: mkdtempSync(join(tmpdir(), 'lotsman-dictation-')), home: null },
    dictationAutoSend: false,
    dictation: {
      recorder: { start: async () => undefined, stop: async () => syntheticAudio(2), cancel() {} },
      transcriber: hostedTranscriber<HearingVendor>(
        {
          availability: async () =>
            options.model
              ? { kind: 'ready', local: true }
              : { kind: 'needs-model', model: 'parakeet', bytes: 6.4e8 },
          prepare: async () => void device.touched++,
          install: async () => void device.touched++,
          transcribe: async () => (
            device.wrote++,
            { text: 'Hier geschrieben.', language: 'de', engine: 'x' }
          ),
        },
        {
          chosen,
          agreed: () => agreed,
          agree: () => void (agreed = true),
          protocol,
          access,
          send: async () => {
            service.asked++;
            await sleep(service.ms);
            if (!service.works) throw new Error('gone');
            return { status: 200, body: '{"text":"Welche Sitzungen warten auf mich?"}' };
          },
        },
      ),
    },
    ...(options.talkView
      ? {
          talkView: {},
          conversation: {
            engine: hostedConversationEngine(noConversation(), {
              protocol,
              access,
              chosen,
              open: () => ({ send() {}, close() {} }),
            }),
          },
        }
      : {}),
  });
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 740, content: chat });
  window.present();
  chat.newChat();
  await sleep(400);
  const expect = async (what: string, holds: () => boolean): Promise<void> => {
    for (let i = 0; i < 300 && !holds(); i++) await sleep(10);
    const ok = holds();
    if (!ok) failed = true;
    print(
      `${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}${ok ? '' : ` — ${JSON.stringify(texts(window).slice(-8))}`}`,
    );
  };
  const shoot = async (shot: string): Promise<void> => {
    await sleep(350);
    if (window.get_width() !== WIDTH) {
      failed = true;
      print(`FAIL ${name}: ${shot} is ${window.get_width()} px wide`);
    }
    const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
    if (!prefix) return;
    const snapshot = new Gtk.Snapshot();
    new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
    const node = snapshot.to_node();
    if (node) window.get_renderer()?.render_texture(node, null).save_to_png(`${prefix}-${name}-${shot}.png`);
  };
  const shows = (text: RegExp) => () => texts(window).some((one) => text.test(one));
  const press = async (label: RegExp): Promise<void> => {
    const found = button(window, label);
    if (!found) {
      failed = true;
      print(`FAIL ${name}: there is no button ${label}`);
    }
    found?.emit('clicked');
    await sleep(300);
  };
  return { service, device, chat, window, expect, shoot, shows, press };
}

const WRITES = /^elbic (writes it down…|schreibt es auf …)$/;
const RECORDS = /^☁ .*(release|loslassen)/;

void (async () => {
  const first = await scene('first', {});
  const hold = (): Promise<void> => first.chat.holdPress(() => true);
  await hold();
  await first.expect(
    'asks before the first time',
    first.shows(/^(Dictate with elbic\?|Mit elbic diktieren\?)$/),
  );
  first.chat.holdRelease();
  await first.shoot('question');
  await first.press(/^(Cancel|Abbrechen)$/);
  await first.expect('a no sends nothing', () => first.service.asked === 0);
  await hold();
  await sleep(600);
  first.chat.holdRelease();
  await first.press(/^(Allow|Erlauben)$/);
  await first.expect('nor does the hold that asked', () => first.service.asked === 0);
  await hold();
  await first.expect('the recording carries the mark', first.shows(RECORDS));
  await first.shoot('recording');
  first.chat.holdRelease();
  await first.expect('it says who writes', first.shows(WRITES));
  await first.shoot('writing');
  await first.expect('the words stand in the entry', first.shows(/^Welche Sitzungen warten auf mich\?$/));
  await first.expect('the model here was left alone', () => first.device.touched === 0);

  first.service.works = false;
  await hold();
  await sleep(600);
  first.chat.holdRelease();
  await first.expect(
    'without a model here it asks what to do with the recording',
    first.shows(/^(Your recording is not written down yet|Deine Aufnahme ist noch nicht aufgeschrieben)$/),
  );
  await first.shoot('stuck');
  first.service.works = true;
  const before = first.service.asked;
  await first.press(/^(Try Again|Erneut versuchen)$/);
  await first.expect('and sends it again', () => first.service.asked === before + 1);
  await first.expect(
    'the words are there after all',
    first.shows(/Welche Sitzungen warten auf mich\?.*Welche Sitzungen warten auf mich\?/s),
  );
  await first.expect('still nothing downloaded', () => first.device.touched === 0);
  first.window.destroy();

  const local = await scene('local', { agreed: true, model: true });
  local.service.works = false;
  await local.chat.holdPress(() => true);
  await sleep(600);
  local.chat.holdRelease();
  await local.expect(
    'this device writes it and says why',
    local.shows(/^(This device writes|Dieses Gerät schreibt)/),
  );
  await local.expect('the words stand in the entry', local.shows(/^Hier geschrieben\.$/));
  await local.shoot('notice');
  local.window.destroy();

  const talk = await scene('talk', { agreed: true, talkView: true });
  await talk.expect('at rest there is no mark', () => !talk.shows(/☁/)());
  await talk.chat.holdPress(() => true);
  await talk.expect('the talk view has the mark too', talk.shows(/^(☁|elbic)/));
  await talk.shoot('recording');
  talk.chat.holdCancel();
  await talk.expect('given up, nothing was sent', () => talk.service.asked === 0);
  talk.window.destroy();
  loop.quit();
})().catch((error: unknown) => {
  print(`FAIL ${String(error)}`);
  failed = true;
  loop.quit();
});
// Not `run()`: the bundle's top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
