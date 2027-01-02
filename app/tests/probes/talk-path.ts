/**
 * What Lotsman itself adds to a spoken turn (ADR 0069): from the service's end of turn until the agent has the
 * message, and from the end of the first sentence until the voice is asked for. The real `LotsmanChat` on a session
 * host behind the real link, as in the app; an agent, a recogniser and a voice that take a set time. Nothing is
 * recorded or played, nobody is asked. Measures and decides nothing: it exits 1 only when it could not measure.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/talk-path.ts --app gjs --outfile /tmp/talk-path.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/talk-path.gjs.mjs
 * ```
 *
 * The agent needs 0.8 s to start and 1.1 s to open a session: measured with Claude on 2027-01-02.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  connectLink,
  hearingProtocol,
  hostedConversationEngine,
  LinkCaller,
  listenLink,
  remoteBackends,
  serveHostLink,
  SessionService,
  type ConversationEngine,
} from '@lotsman/core';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { withHostedSpeech } from '../../src/frontends/gui/speech-engine.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { FAKE_KEY, fakeElevenLabs } from '../support/fake-elevenlabs.ts';
import { fakeSockets, hearingScript } from '../support/fake-hearing.ts';

initI18n();
Adw.init();
installWidgetCss();
const dir = mkdtempSync(join(tmpdir(), 'lotsman-talk-path-'));
const LOG = join(dir, 'agent.jsonl');
/** What the agent writes: pieces, and pauses in milliseconds. */
const words = (text: string): (string | number)[] => text.split(/(?<= )/).flatMap((word) => [word, 35]);
const ANSWERS = {
  'first message of a new chat': [300, 'Ja, ', 'ich ', 'höre ', 'dich.', 40],
  'the next one': [300, 'Donnerstag ', 'ist ', 'das.', 40],
  'after a rest': [300, 'Ja, ', 'noch ', 'da.', 40],
  'three sentences': [300, ...words('Zwei Sitzungen laufen. Die Tests sind grün. Eine wartet auf dich.'), 40],
  'one sentence, then work': [
    300,
    'Ich ',
    'prüfe ',
    'das ',
    'kurz.',
    3000,
    '\n\nAlles ',
    'ist ',
    'grün.',
    40,
  ],
};
GLib.setenv('TIMED_AGENT_LOG', LOG, true);
GLib.setenv('TIMED_AGENT_START_MS', '800', true);
GLib.setenv('TIMED_AGENT_OPEN_MS', '1100', true);

interface Noted {
  readonly what: 'started' | 'opened' | 'prompt' | 'said' | 'ended';
  readonly text: string;
  readonly at: number;
}
const noted = (): Noted[] =>
  existsSync(LOG)
    ? readFileSync(LOG, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Noted)
    : [];
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
async function until(what: string, holds: () => boolean, ms = 12_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) if (holds()) return;
  throw new Error(`nothing came of: ${what}`);
}

async function run(): Promise<void> {
  const service = new SessionService();
  const server = await listenLink((link) =>
    serveHostLink(link, {
      service,
      optionsFor: (spec) => ({ ...spec, append: () => undefined, create: () => undefined }),
    }),
  );
  const caller = new LinkCaller(await connectLink(server.address));
  const script = hearingScript([], 'elbic');
  const sockets = fakeSockets(script);
  const room = { loud: false };
  const ear: ConversationEngine = {
    sampleRate: 16000,
    engine: 'probe',
    availability: async () => ({ kind: 'unavailable', reason: 'none' }),
    openSource: () => {
      let stopped = false;
      return {
        start() {},
        read: async () => (await sleep(20), stopped ? null : new Float32Array(320).fill(room.loud ? 0.2 : 0)),
        stop: () => void (stopped = true),
      };
    },
    openRecognizer: () => Promise.reject(new Error('not on this device')),
  };
  /** When the service last said something: its last word is the end of the turn. */
  let heardAt = 0;
  const mouth = await fakeElevenLabs();
  mouth.speech.firstMs = () => 300;
  const silent = { speak() {}, cancel() {}, speaking: false };
  const { engine: speech } = withHostedSpeech(
    { engine: { synthesis: silent, utterance: (text) => ({ text }) } },
    {
      settings: () => ({ provider: 'elevenlabs', voice: 'synthetic-voice' }),
      access: async () => ({ headers: { 'xi-api-key': FAKE_KEY } }),
      fetch: (url, init) => fetch(url.replace('https://api.elevenlabs.io', mouth.url), init),
      openPlayer: () => ({ write: async () => undefined, end: async () => undefined, kill() {} }),
    },
  );
  const chat = new LotsmanChat({
    agent: {
      id: 'timed',
      title: 'Timed agent',
      program: 'node',
      args: [join(GLib.get_current_dir(), 'app', 'tests', 'support', 'timed-agent.mjs')],
    },
    agentSource: 'host',
    backend: remoteBackends(caller),
    newChat: { cwd: dir, home: null },
    speech: speech!,
    conversation: {
      engine: hostedConversationEngine(ear, {
        protocol: (vendor) => hearingProtocol(vendor, 'http://127.0.0.1:1'),
        access: async () => ({ headers: {} }),
        open: (request, on) =>
          sockets.connect(request, { ...on, message: (text) => ((heardAt = Date.now()), on.message(text)) }),
        chosen: () => 'elbic',
      }),
      silenceSeconds: 0,
    },
  });
  const window = new Gtk.Window({ defaultWidth: 360, defaultHeight: 740, child: chat });
  window.present();
  chat.newChat();
  await sleep(400);

  /** The person says two words; the agent answers as `what` says. */
  const turn = async (what: keyof typeof ANSWERS): Promise<void> => {
    const before = noted().length;
    const spoken = mouth.said.length;
    script.says.push('Hallo du.');
    room.loud = true;
    await sleep(260);
    room.loud = false;
    const now = (): Noted[] => noted().slice(before);
    await until(`${what}: the message`, () => now().some((one) => one.what === 'prompt'));
    const asked = heardAt;
    await until(`${what}: the end of the answer`, () => now().some((one) => one.what === 'ended'));
    const first = /^[^.]*\./.exec(ANSWERS[what].filter((one) => typeof one === 'string').join(''))![0];
    // Not the first thing said: a waiting phrase may have filled the silence before it.
    const spokenFirst = () =>
      mouth.said
        .slice(spoken)
        .find(({ body }) => JSON.stringify(body).includes(JSON.stringify(first).slice(1, -1)));
    await until(`${what}: the voice`, () => spokenFirst() !== undefined);
    const sentence = now().find((one) => one.what === 'said' && /[.?!]\s*$/.test(one.text));
    const at = (kind: Noted['what']): number => now().find((one) => one.what === kind)?.at ?? NaN;
    console.log(
      `${what}: end of turn to the message ${at('prompt') - asked} ms, ` +
        `end of the first sentence to the voice ${spokenFirst()!.at - sentence!.at} ms`,
    );
    // The voice falls silent, and the microphone opens again.
    await until(`${what}: listening again`, () => !chat.turnRunning && !chat.speaking);
    await sleep(700);
  };

  chat.toggleListening();
  await sleep(3000);
  await turn('first message of a new chat');
  await turn('the next one');
  chat.toggleListening();
  // A new process takes its answers from the start: from the third here.
  GLib.setenv('TIMED_AGENT_ANSWERS', JSON.stringify(Object.values(ANSWERS).slice(2)), true);
  await chat.restartAgent();
  await sleep(300);
  chat.toggleListening();
  await sleep(3000);
  await turn('after a rest');
  await turn('three sentences');
  await turn('one sentence, then work');
  chat.toggleListening();
  window.destroy();
  await chat.shutdown();
  await service.close(0);
  await mouth.close();
  await server.close();
}

const loop = new GLib.MainLoop(null, false);
let code = 0;
// The agent takes one answer after the other.
GLib.setenv('TIMED_AGENT_ANSWERS', JSON.stringify(Object.values(ANSWERS)), true);
void run()
  .catch((error: unknown) => {
    console.log(`FAIL ${String(error)}`);
    code = 1;
  })
  .finally(() => loop.quit());
await loop.runAsync();
imports.system.exit(code);
