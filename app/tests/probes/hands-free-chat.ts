/**
 * A conversation from the tap to the answer, through the real `LotsmanChat` and on **both** bars —
 * Priel's native one and the gjsify fallback: the wiring `mic-widget.ts` rebuilds by hand and so
 * cannot vouch for. The agent is the stand-in (a real ACP peer); the microphone and the recogniser
 * are scripted, so nothing is recorded and nothing is played.
 *
 * - a tap on the action button with an empty entry: "Listening…", the words as they are heard, the
 *   utterance sent as a message, the agent's turn, and listening again;
 * - speech, a pause for thought, speech: the bar says it waits, nothing is sent meanwhile, and the
 *   two halves arrive as ONE message;
 * - text in the entry while it listens leaves the conversation on; a second tap ends it;
 * - a second conversation in the same chat hears as well, and so does one after the session was
 *   started over;
 * - "Send dictation automatically" off changes nothing about a conversation;
 * - the line does not go on saying "Listening" over a microphone that delivers nothing: after
 *   `DEAF_MS` it says there is no sound while the microphone is opened again, and why the
 *   conversation ended when that did not help;
 * - a recogniser that cannot load, or a host without a microphone, ends the conversation with its
 *   reason on the bar.
 *
 * Run under a private compositor, never the real desktop, from the repository root:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/hands-free-chat.ts --app gjs --outfile /tmp/hands-free-chat.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/hands-free-chat.gjs.mjs
 * ```
 *
 * Exits 1 on any failure. Without libpriel, or with one that has no press-and-hold, the Priel half
 * is skipped and says so; with one outside the system paths, prefix `GI_TYPELIB_PATH=<prefix>/girepository-1.0
 * LD_LIBRARY_PATH=<prefix>` as `priel-keyboard-inset.ts` does.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  DEAF_MS,
  standInCommand,
  type ConversationEngine,
  type RecognitionAvailability,
  type StreamingRecognizer,
} from '@lotsman/core';

import { FakeRecorder, FakeTranscriber } from '../../src/frontends/gui/dictation-hook.ts';
import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { loadPriel, prielHolds, usePriel } from '../../../packages/widget/src/message-bar.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

const LISTENING = 'Listening…';
const REOPENING = 'No sound. Opening again…';
const NO_SOUND = 'Conversation failed: The microphone delivers no sound.';
const NO_RECOGNISER = 'The speech recogniser could not be loaded.';
const NO_MICROPHONE = 'No microphone could be opened.';
/** One scripted chunk is 0.1 s of audio, delivered this often: a word stays on the bar long enough to see. */
const CHUNK_MS = 30;

let failed = false;
let where = '';
const fail = (message: string) => {
  console.log(`FAIL (${where}): ${message}`);
  failed = true;
};

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

function find<T extends Gtk.Widget>(root: Gtk.Widget, match: (widget: Gtk.Widget) => widget is T): T | null {
  if (match(root)) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
}

/** A mapped label, or an entry's placeholder, shows exactly this text. */
function shows(root: Gtk.Widget, text: string): boolean {
  if (root.get_mapped()) {
    if (root instanceof Gtk.Label && root.label === text) return true;
    if (root instanceof Gtk.Text && root.placeholderText === text) return true;
    if (root instanceof Gtk.TextView && 'placeholderText' in root && root.placeholderText === text)
      return true;
  }
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    if (shows(child, text)) return true;
  }
  return false;
}

/** Every text on screen, for the line a failure prints: what stood there instead. */
function texts(root: Gtk.Widget, into: string[] = []): string[] {
  if (root.get_mapped()) {
    if (root instanceof Gtk.Label && root.label !== '') into.push(root.label);
    else if (root instanceof Gtk.Text && root.placeholderText) into.push(root.placeholderText);
  }
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) texts(child, into);
  return into;
}

let stageNow: Gtk.Widget | null = null;

async function soon(what: string, holds: () => boolean, withinMs = 4000): Promise<boolean> {
  for (let waited = 0; waited < withinMs; waited += 10) {
    if (holds()) return true;
    await sleep(10);
  }
  fail(
    `${what} — on screen: ${
      stageNow
        ? JSON.stringify(
            texts(stageNow)
              .slice(-4)
              .map((text) => text.slice(0, 60)),
          )
        : 'nothing'
    }`,
  );
  return false;
}

interface Emitter {
  emit(signal: string, ...args: unknown[]): void;
}

/** A quick press and release of the action button: Priel's signals, or the fallback's own gesture. */
function tapOn(root: Gtk.Widget, native: boolean): (() => Promise<void>) | null {
  if (native) {
    const bar = find(root, (widget): widget is Gtk.Widget => widget.get_css_name() === 'composer-bar');
    if (!bar) return null;
    return async () => {
      (bar as unknown as Emitter).emit('action-pressed');
      await sleep(60);
      (bar as unknown as Emitter).emit('action-released', 60);
    };
  }
  let gesture: Gtk.GestureClick | null = null;
  find(root, (widget): widget is Gtk.Button => {
    if (!(widget instanceof Gtk.Button)) return false;
    const clicks: Gtk.GestureClick[] = [];
    const controllers = widget.observe_controllers();
    for (let i = 0; i < controllers.get_n_items(); i++) {
      const item = controllers.get_item(i);
      if (item instanceof Gtk.GestureClick) clicks.push(item);
    }
    // The one button with two click gestures; GTK lists the controller added last first.
    if (clicks.length < 2) return false;
    gesture = clicks[0] ?? null;
    return true;
  });
  const hold = gesture as Gtk.GestureClick | null;
  if (!hold) return null;
  return async () => {
    hold.emit('pressed', 1, 0, 0);
    await sleep(60);
    hold.emit('released', 1, 0, 0);
  };
}

/** A microphone and a recogniser the probe scripts: what is said next, and which captures are deaf. */
function scriptedEngine() {
  const script = {
    /** Utterances waiting to be heard, in order. */
    say: [] as string[],
    /** How many of the next captures deliver nothing, as the echo-cancelled one on the phone did. */
    deafOpens: 0,
    /** The model does not load: what a broken or half-downloaded one does at the tap. */
    recogniserFails: false,
    /** No capture device: what the microphone API reports on a host without one. */
    microphoneFails: false,
    opens: 0,
    openNow: 0,
  };
  const engine: ConversationEngine = {
    sampleRate: 16000,
    engine: 'probe-stream',
    availability: async (): Promise<RecognitionAvailability> => ({ kind: 'ready', local: true }),
    openSource() {
      const deaf = script.deafOpens > 0;
      if (deaf) script.deafOpens--;
      script.opens++;
      script.openNow++;
      let stopped = false;
      let release: (() => void) | null = null;
      return {
        start() {
          if (!script.microphoneFails) return;
          stopped = true;
          script.openNow--;
          throw new Error(NO_MICROPHONE);
        },
        async read() {
          if (deaf) await new Promise<void>((resolve) => (release = resolve));
          else await sleep(CHUNK_MS);
          return stopped ? null : new Float32Array(1600);
        },
        stop() {
          if (stopped) return;
          stopped = true;
          script.openNow--;
          release?.();
        },
      };
    },
    async openRecognizer(): Promise<StreamingRecognizer> {
      if (script.recogniserFails) throw new Error(NO_RECOGNISER);
      let saying: string | null = null;
      let chunks = 0;
      return {
        accept() {
          if (saying === null) {
            saying = script.say.shift() ?? null;
            chunks = 0;
          }
          if (saying === null) return { text: '', endpoint: false };
          chunks++;
          // The first word for half a second of audio, then all of it, then the detector's endpoint.
          if (chunks === 1) return { text: '', endpoint: false, speechStart: true };
          if (chunks <= 5) return { text: saying.split(' ')[0] ?? saying, endpoint: false };
          if (chunks <= 10) return { text: saying, endpoint: false };
          return { text: saying, endpoint: true, endpointSource: 'vad' };
        },
        finish: () => ({ text: '' }),
        reset() {
          saying = null;
        },
        close() {},
      };
    },
  };
  return { engine, script };
}

interface Stage {
  readonly chat: LotsmanChat;
  readonly window: Adw.ApplicationWindow | Gtk.Window;
  readonly script: ReturnType<typeof scriptedEngine>['script'];
  readonly sent: string[];
  readonly tap: () => Promise<void>;
}

async function stage(native: boolean, autoSend: boolean): Promise<Stage | null> {
  const { engine, script } = scriptedEngine();
  const sent: string[] = [];
  const cwd = mkdtempSync(join(tmpdir(), 'lotsman-hands-free-chat-'));
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd, home: null },
    appendTurns: (_id, entries) => void sent.push(JSON.stringify(entries)),
    // Push to talk beside it, as in the app: the tap opens a recording first and throws it away.
    dictation: { transcriber: new FakeTranscriber(), recorder: new FakeRecorder() },
    dictationAutoSend: autoSend,
    conversation: { engine, silenceSeconds: 0 },
  });
  const window = new Gtk.Window({ defaultWidth: 360, defaultHeight: 740 });
  window.set_child(chat);
  window.present();
  stageNow = chat;
  chat.newChat();
  await sleep(400);
  if (!chat.handsFreeOffered) {
    fail('the chat does not offer a conversation');
    window.destroy();
    return null;
  }
  const tap = tapOn(chat, native);
  if (!tap) {
    fail('no action button to tap');
    window.destroy();
    return null;
  }
  return { chat, window, script, sent, tap };
}

/** Tap, "Listening…", one utterance heard word by word, sent, answered, and listening again. */
async function converse({ chat, script, sent, tap }: Stage, text: string): Promise<void> {
  const opensBefore = script.opens;
  await tap();
  if (!(await soon(`a tap: no "${LISTENING}"`, () => shows(chat, LISTENING)))) return;
  if (!chat.listening) fail('a tap: the chat does not hold the microphone');
  if (script.opens <= opensBefore) fail('a tap: no capture was opened');
  script.say.push(text);
  const firstWord = text.split(' ')[0] ?? text;
  await soon(`speech: the first word "${firstWord}" is not on the bar`, () => shows(chat, firstWord), 3000);
  await soon(
    `speech: "${text}" was not sent as a message`,
    () => sent.some((entries) => entries.includes(text)) || chat.turnRunning,
    6000,
  );
  await soon(
    'speech: the turn did not end',
    () => !chat.turnRunning && sent.some((e) => e.includes(text)),
    20_000,
  );
  await soon('after the answer: not listening again', () => chat.listening && shows(chat, LISTENING));
}

/**
 * "Der Freihandmodus ist … an": the first half ends on a word no sentence ends on, so it waits; the
 * second half, said two seconds of audio later, joins it. One message, not two.
 */
async function pauseForThought({ chat, script, sent }: Stage): Promise<void> {
  const first = 'der freihandmodus ist';
  const whole = `${first} an`;
  const before = sent.length;
  script.say.push(first);
  if (!(await soon(`a pause: no "Waiting… ${first}"`, () => shows(chat, `Waiting… ${first}`), 4000))) return;
  // 2 s of audio into a wait of 3.5 s.
  await sleep(20 * CHUNK_MS);
  if (sent.length !== before || chat.turnRunning) fail('a pause: the first half was sent on its own');
  if (!shows(chat, `Waiting… ${first}`)) fail('a pause: the bar no longer says it waits');
  script.say.push('an');
  await soon(
    `a pause: "${whole}" is not on the bar`,
    () => shows(chat, whole) || shows(chat, `Waiting… ${whole}`),
    3000,
  );
  await soon(
    `a pause: "${whole}" was not sent as one message`,
    () => !chat.turnRunning && sent.some((entries) => entries.includes(whole)),
    20_000,
  );
  if (sent.slice(before).some((entries) => entries.includes(`${first}"`)))
    fail('a pause: the first half went out as a message of its own');
  if (sent.slice(before).some((entries) => entries.includes('"an"')))
    fail('a pause: the second half went out as a message of its own');
  await soon('a pause: not listening again', () => chat.listening && shows(chat, LISTENING));
}

async function endByTap({ chat, script, tap }: Stage): Promise<void> {
  await tap();
  await soon('a second tap: the conversation is still on', () => !chat.listening);
  await soon('a second tap: the bar still says it listens', () => !shows(chat, LISTENING));
  await soon('a second tap: a capture is still open', () => script.openNow === 0);
}

async function check(native: boolean): Promise<void> {
  where = native ? 'priel' : 'fallback';
  const first = await stage(native, true);
  if (!first) return;
  const { chat, script, tap } = first;

  await converse(first, 'hallo lotsman');
  await pauseForThought(first);

  // Typed text and a conversation live side by side: the entry is the person's, the microphone stays.
  chat.restoreDraft('getippt');
  await sleep(300);
  if (!chat.listening) fail('typing: the conversation ended');
  if (chat.unsent !== 'getippt') fail(`typing: unsent is "${chat.unsent.slice(0, 60)}"`);
  chat.clearDraft();
  await sleep(200);
  if (!chat.listening) fail('an emptied entry: the conversation ended');
  await endByTap(first);

  // The second conversation of a running chat: the one that showed "Listening…" and heard nothing.
  await converse(first, 'noch einmal');
  await endByTap(first);

  where = `${native ? 'priel' : 'fallback'}, a silent microphone`;
  script.deafOpens = 1;
  await tap();
  await soon(`no "${REOPENING}"`, () => shows(chat, REOPENING), DEAF_MS + 3000);
  if (shows(chat, LISTENING)) fail('"Listening…" over a microphone that delivers nothing');
  await soon('the reopened microphone: not listening', () => shows(chat, LISTENING));
  await endByTap(first);

  script.deafOpens = 2;
  await tap();
  await soon(`no "${NO_SOUND}"`, () => shows(chat, NO_SOUND), 2 * DEAF_MS + 3000);
  if (chat.listening) fail('two silent captures: the conversation is still on');
  if (script.openNow !== 0) fail('two silent captures: a capture is still open');

  where = `${native ? 'priel' : 'fallback'}, no recogniser`;
  // The failed conversation is left by starting the next: one tap, and the reason of this one.
  script.recogniserFails = true;
  await tap();
  await soon(
    'the reason is not on the bar',
    () => shows(chat, `Conversation failed: ${NO_RECOGNISER}`),
    3000,
  );
  if (shows(chat, LISTENING)) fail('"Listening…" without a recogniser');
  if (chat.listening) fail('no recogniser: the conversation is still on');
  if (script.openNow !== 0) fail('no recogniser: a capture is still open');
  script.recogniserFails = false;

  where = `${native ? 'priel' : 'fallback'}, no microphone`;
  script.microphoneFails = true;
  await tap();
  await soon(
    'the reason is not on the bar',
    () => shows(chat, `Conversation failed: ${NO_MICROPHONE}`),
    3000,
  );
  if (shows(chat, LISTENING)) fail('"Listening…" without a microphone');
  if (chat.listening) fail('no microphone: the conversation is still on');
  if (script.openNow !== 0) fail('no microphone: a capture is still open');
  script.microphoneFails = false;

  where = `${native ? 'priel' : 'fallback'}, started over`;
  if (
    !chat.startOver({
      agent: { id: 'stand-in', source: 'host' },
      mode: chat.permissionMode,
      cwd: GLib.get_tmp_dir(),
    })
  ) {
    console.log(`skip (${where}): the chat does not start over here`);
  } else {
    await sleep(400);
    const again = tapOn(chat, native);
    if (!again) fail('no action button after Start Over');
    else await converse({ ...first, tap: again }, 'nach dem neustart');
    if (again) await endByTap({ ...first, tap: again });
  }
  first.window.destroy();

  where = `${native ? 'priel' : 'fallback'}, dictation not sent automatically`;
  const manual = await stage(native, false);
  if (!manual) return;
  await converse(manual, 'ohne automatik');
  await endByTap(manual);
  manual.window.destroy();
}

async function main(): Promise<void> {
  installWidgetCss();
  // The stand-in's turn in a fraction of a second: the probe waits for words, not for an agent.
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '40', true);
  usePriel(null);
  await check(false);
  const loaded = await loadPriel();
  if (!loaded.namespace) console.log(`skip: Priel bar (${loaded.note})`);
  else if (!prielHolds(loaded.namespace))
    console.log('skip: Priel bar (this libpriel has no press-and-hold)');
  else {
    usePriel(loaded.namespace);
    try {
      await check(true);
    } finally {
      usePriel(null);
    }
  }
}

main()
  .catch((error) => {
    where = 'probe';
    fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
  })
  .finally(() => {
    console.log(
      failed
        ? 'FAILED'
        : 'OK: tap, listening, words, message, answer, listening again, a pause kept in one message — in the real chat',
    );
    loop.quit();
  });
loop.run();
imports.system.exit(failed ? 1 : 0);
