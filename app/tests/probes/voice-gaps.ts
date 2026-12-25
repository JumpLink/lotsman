/**
 * What does a conversation say, and what does it understand, while the agent works, asks or a child
 * session reports? (ADR 0061.) The real `LotsmanChat` on the stand-in agent, with a scripted
 * microphone and a voice that only notes its sentences: nothing sounds, nothing is recorded.
 *
 * It prints what happens today; it is a picture of where we stand, not a test of how it should be. It
 * exits 1 when a scene could not be played, or when a command word, a correction or a spoken question
 * (built) fails.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/voice-gaps.ts --app gjs --outfile /tmp/voice-gaps.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/voice-gaps.gjs.mjs
 * ```
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  standInCommand,
  type ConversationEngine,
  type SpeechEngine,
  type SpokenQuestionMode,
} from '@lotsman/core';

import { LotsmanChat, type LotsmanChatOptions } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { usePriel } from '../../../packages/widget/src/message-bar.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
let failed = false;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE));
  });
async function until(what: string, holds: () => boolean, ms = 8000): Promise<boolean> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (holds()) return true;
    await sleep(20);
  }
  console.log(`FAIL could not play the scene: ${what}`);
  failed = true;
  return false;
}

/** Says what is put into `say`, one utterance after the other, each ended by the detector. */
function scriptedEar(say: string[]): ConversationEngine {
  return {
    sampleRate: 16000,
    engine: 'probe',
    availability: async () => ({ kind: 'ready', local: true }),
    openSource() {
      let stopped = false;
      return {
        start() {},
        read: async () => (await sleep(20), stopped ? null : new Float32Array(1600)),
        stop: () => void (stopped = true),
      };
    },
    async openRecognizer() {
      let saying: string | null = null;
      let chunks = 0;
      return {
        accept() {
          if (saying === null) [saying, chunks] = [say.shift() ?? null, 0];
          if (saying === null) return { text: '', endpoint: false };
          return { text: saying, endpoint: ++chunks > 6, endpointSource: 'vad' as const };
        },
        finish: () => ({ text: saying ?? '' }),
        reset: () => void (saying = null),
        close() {},
      };
    },
  };
}

/** Each sentence "sounds" for 100 ms. */
function notingVoice(said: string[]): SpeechEngine {
  let until = 0;
  return {
    synthesis: {
      speak(utterance) {
        said.push(utterance.text);
        until = Math.max(until, Date.now()) + 100;
      },
      cancel: () => void (until = 0),
      get speaking() {
        return Date.now() < until;
      },
    },
    utterance: (text) => ({ text }),
  };
}

const KNOBS = ['LOTSMAN_STANDIN_PERMISSION', 'LOTSMAN_STANDIN_HANG', 'LOTSMAN_STANDIN_CHUNKS'];
interface Scene {
  readonly chat: LotsmanChat;
  readonly say: string[];
  readonly said: string[];
  /** The person's messages that went out, in order. */
  readonly messages: () => string[];
}

let mode: SpokenQuestionMode = 'answer';
/** The scripted ear makes no sound, so an answer counts only once its text is surely later. */
const ANSWER_AFTER_MS = 3000;

async function scene(
  name: string,
  knobs: Record<string, string>,
  play: (s: Scene) => Promise<void>,
  more: Partial<LotsmanChatOptions> = {},
) {
  for (const knob of KNOBS) GLib.unsetenv(knob);
  for (const [knob, value] of Object.entries(knobs)) GLib.setenv(knob, value, true);
  const say: string[] = [];
  const said: string[] = [];
  const messages: string[] = [];
  const chat = new LotsmanChat({
    agent: standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs')),
    agentSource: 'host',
    newChat: { cwd: mkdtempSync(join(tmpdir(), 'lotsman-voice-gaps-')), home: null },
    appendTurns: (_id, entries) => {
      for (const entry of entries) if (entry.kind === 'user') messages.push(entry.text);
    },
    conversation: { engine: scriptedEar(say), silenceSeconds: 0, questions: () => mode },
    speech: notingVoice(said),
    ...more,
  });
  const window = new Gtk.Window({ defaultWidth: 360, defaultHeight: 740, child: chat });
  window.present();
  chat.newChat();
  await sleep(300);
  console.log(`\n${name}`);
  chat.toggleListening();
  if (await until('it listens', () => chat.listening)) {
    await play({ chat, say, said, messages: () => messages });
  }
  window.destroy();
  await sleep(100);
}
/** Slice 1 of ADR 0061 is built: these must hold. */
function wrong(what: string): void {
  console.log(`  WRONG ${what}`);
  failed = true;
}
const list = (texts: readonly string[]) => (texts.length === 0 ? 'nothing' : JSON.stringify(texts));

async function main(): Promise<void> {
  installWidgetCss();
  usePriel(null);
  GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '60', true);

  await scene(
    'A turn that works without an answer',
    { LOTSMAN_STANDIN_HANG: '1', LOTSMAN_STANDIN_CHUNKS: '1' },
    async ({ chat, say, said }) => {
      say.push('starte den build');
      if (!(await until('the turn runs', () => chat.turnRunning && said.length > 0))) return;
      const before = said.length;
      await sleep(8000);
      console.log(`  said up to then: ${list(said.slice(0, before))}`);
      console.log(`  said in the next 8 s of work: ${list(said.slice(before))}`);
      say.push('stopp');
      await sleep(2000);
      console.log(
        `  the person says "stopp": the turn ${chat.turnRunning ? 'goes on' : 'ends'}, waiting in the queue: ${list(chat.queuedTexts)}`,
      );
      if (chat.turnRunning || chat.queuedTexts.length > 0) wrong('"stopp" did not end the turn');
    },
  );

  await scene(
    'A correction and an addition while it works',
    { LOTSMAN_STANDIN_HANG: '1', LOTSMAN_STANDIN_CHUNKS: '1' },
    async ({ chat, say, messages }) => {
      say.push('starte den build');
      if (!(await until('the turn runs', () => chat.turnRunning))) return;
      say.push('und danach die tests.');
      await until('it waits', () => chat.queuedTexts.length === 1);
      console.log(`  "und danach die tests." waits: ${list(chat.queuedTexts)}, sent: ${list(messages())}`);
      if (messages().length !== 1) wrong('an addition did not wait');
      say.push('nein, den anderen build.');
      await sleep(3000);
      console.log(`  "nein, den anderen build." goes ahead: sent ${list(messages())}`);
      if (messages().length < 2) wrong('a correction waited');
    },
  );

  await scene('"Warte" while the answer is on its way', {}, async ({ chat, say, said }) => {
    GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '400', true);
    say.push('hallo lotsman');
    if (!(await until('the turn runs', () => chat.turnRunning))) return;
    say.push('warte mal');
    await sleep(1200);
    const before = said.length;
    await until('the answer ends', () => !chat.turnRunning);
    await sleep(1000);
    console.log(`  said after it: ${list(said.slice(before))}, still listening: ${chat.listening}`);
    if (said.length > before || !chat.listening) wrong('"warte" did not hold the voice');
    GLib.setenv('LOTSMAN_STANDIN_DELAY_MS', '60', true);
  });

  for (const answer of ['ja', 'nein', 'immer'] as const) {
    await scene(
      `A permission request, answered "${answer}"`,
      { LOTSMAN_STANDIN_PERMISSION: '1' },
      async ({ chat, say, said, messages }) => {
        say.push('räum den ordner auf');
        if (!(await until('the agent asks', () => chat.awaitingPerson, 6000))) return;
        await until('the question is said', () => said.some((line) => line.includes('greeting.ts')));
        const before = messages().length;
        await sleep(ANSWER_AFTER_MS);
        const lines = said.length;
        say.push(answer);
        await sleep(2000);
        const open = chat.awaitingPerson;
        console.log(
          `  the question is ${open ? 'open' : 'answered'}, said to it: ${list(said.slice(lines))}`,
        );
        if (open !== (answer === 'immer')) wrong('the answer did not do what it says');
        if (messages().length > before || chat.queuedTexts.length > 0)
          wrong('the answer went out as a message');
      },
    );
  }

  mode = 'tell';
  await scene(
    'A permission request on a locked screen',
    { LOTSMAN_STANDIN_PERMISSION: '1' },
    async ({ chat, say, said }) => {
      say.push('räum den ordner auf');
      if (!(await until('it is said', () => said.some((line) => line.includes('tap')), 6000))) return;
      await sleep(ANSWER_AFTER_MS);
      say.push('ja');
      await sleep(2000);
      console.log(
        `  said: ${list(said.slice(-2))}, the question is ${chat.awaitingPerson ? 'open' : 'answered'}`,
      );
      if (!chat.awaitingPerson) wrong('"ja" allowed it although only a tap may');
    },
  );
  mode = 'answer';

  await scene('A question of the agent, for the screen', {}, async ({ chat, say, said }) => {
    void chat.askPerson({ question: 'Blau oder grün?', choices: ['Blau', 'Grün'], context: null });
    if (!(await until('it is said', () => said.some((line) => line.includes('screen'))))) return;
    await sleep(ANSWER_AFTER_MS);
    say.push('ja');
    await sleep(1500);
    console.log(`  said: ${list(said)}, the question is ${chat.awaitingPerson ? 'open' : 'answered'}`);
    if (!chat.awaitingPerson) wrong('"ja" answered a question that needs the screen');
  });

  let confirmed: (yes: boolean) => void = () => {};
  await scene(
    'A tool the host confirms itself',
    { LOTSMAN_STANDIN_PERMISSION: '1' },
    async ({ say, said }) => {
      say.push('räum den ordner auf');
      if (!(await until('it is said', () => said.some((line) => line.includes('confirm')), 6000))) return;
      await sleep(ANSWER_AFTER_MS);
      let answered = false;
      const before = said.length;
      const settle = confirmed;
      confirmed = (yes) => {
        answered = true;
        settle(yes);
      };
      say.push('ja');
      await sleep(1500);
      console.log(
        `  said to the "ja": ${list(said.slice(before))}, the host was ${answered ? '' : 'not '}answered`,
      );
      if (answered) wrong('"ja" answered for the host');
      confirmed(false);
    },
    {
      hostTools: { hostConfirmed: [{ kind: 'edit' }] },
      confirmTool: () => new Promise<boolean>((resolve) => (confirmed = resolve)),
    },
  );

  await scene('A child session reports', {}, async ({ chat, say, said }) => {
    say.push('hallo lotsman');
    await until('the answer ends', () => said.length > 1 && !chat.turnRunning);
    await sleep(600);
    let before = said.length;
    chat.send('Session “Umbau”: finished.');
    await until('the notice is answered', () => said.length > before && !chat.turnRunning);
    console.log(
      `  while the conversation is on: said ${said.length > before ? 'the agent’s answer to it' : 'nothing'}`,
    );
    await sleep(600);
    chat.toggleListening();
    await sleep(300);
    if (chat.listening) chat.toggleListening();
    before = said.length;
    chat.send('Session “Umbau”: finished.');
    await sleep(2000);
    console.log(`  after it ended: said ${list(said.slice(before))}`);
  });
}

main()
  .catch((error) => {
    console.log(`FAIL ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    failed = true;
  })
  .finally(() => loop.quit());
// Not `run()`: the bundle’s top level is a promise job, and a loop nested in one runs no other job.
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
