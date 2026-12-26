/**
 * The talk view of the real `LotsmanChat` (ADR 0061, points 7 and 8.2), on the stand-in agent with a scripted
 * microphone and a voice that only notes its sentences (`lib/silent-voice.ts`): nothing is heard and nothing sounds.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/talk-view.ts --app gjs --outfile app/dist/talk-view.gjs.mjs
 * GSETTINGS_BACKEND=memory HOME=<empty> <werkstatt>/scripts/headless-run --size 360x740 -- \
 *   ./node_modules/.bin/gjsify run app/dist/talk-view.gjs.mjs
 * ```
 *
 * Checks: without the option the chat is as it was; the control never moves and always has a name; every target has
 * 44 px; it fits 320 px, and 150 % text fits the phone; nothing is opened or downloaded before a tap; typing, holding
 * and talking send; a switch between the faces cuts nothing off; questions are answered by tap and by voice; what the
 * moving picture costs, and that nothing is drawn when nobody looks. Exits 1 on a failure.
 *
 * `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-<state>.png`. `LOTSMAN_PROBE_ONLY=checks|costs` runs one half.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { standInCommand, type ConversationEngine, type RecognitionAvailability } from '@lotsman/core';

import { LotsmanChat, type LotsmanChatOptions } from '../../../packages/widget/src/chat.ts';
import { FakeRecorder, FakeTranscriber } from '../../src/frontends/gui/dictation-hook.ts';
import { windowPngBase64 } from '../../src/frontends/gui/self-control-host.ts';
import { initI18n } from '../../src/i18n-gettext.ts';
import { notingVoice, scriptedEar } from './lib/silent-voice.ts';

const PHONE_PX = 360;
/** The least a known host gives its assistant's side panel. */
const NARROW_PANEL_PX = 320;
const TARGET_PX = 44;
/** What a phone of 740 px has left above its on-screen keyboard. */
const ABOVE_KEYBOARD_PX = 440;
const PHASE_MS = Number(GLib.getenv('LOTSMAN_PROBE_PHASE_MS') ?? '4000');
/** An answer counts only when it cannot belong to a sound under Lotsman's voice. */
const ANSWER_AFTER_MS = 2500;

// headless-run switches accessibility off; the test backend keeps names in the process, on no bus.
GLib.setenv('GTK_A11Y', 'test', true);
initI18n();
Adw.init();
// `Gtk.Accessible.announce` crashes on GTK 4.24's test backend: kept, not spoken.
const announced: string[] = [];
(Gtk.Button.prototype as unknown as { announce: (text: string) => void }).announce = (text) =>
  void announced.push(text);

const settings = Gtk.Settings.get_for_display(Gdk.Display.get_default()!);
const loop = new GLib.MainLoop(null, false);
let failures = 0;
function check(what: string, ok: boolean, detail: unknown = ''): void {
  if (!ok) failures++;
  const more = detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`;
  console.log(`${ok ? 'ok     ' : 'FAILED '} ${what}${more}`);
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
async function until(what: string, holds: () => boolean, ms = 8000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 20) {
    if (holds()) return;
    await pause(20);
  }
  throw new Error(`waited in vain: ${what}`);
}

function* walk(widget: Gtk.Widget): Generator<Gtk.Widget> {
  yield widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) yield* walk(child);
}
const buttons = (root: Gtk.Widget): Gtk.Button[] =>
  [...walk(root)].filter((one): one is Gtk.Button => one instanceof Gtk.Button && one.get_mapped());
const labelled = (root: Gtk.Widget, label: string): Gtk.Button | undefined =>
  buttons(root).find((one) => one.label === label || one.tooltipText === label);

/** Counts what a talk view must not do unasked. */
interface Ear {
  readonly engine: ConversationEngine;
  readonly say: string[];
  opened: number;
  open: number;
  installed: number;
  availability: RecognitionAvailability;
}
function ear(availability: RecognitionAvailability): Ear {
  const say: string[] = [];
  const inner = scriptedEar(say);
  const it: Ear = {
    say,
    opened: 0,
    open: 0,
    installed: 0,
    availability,
    engine: {
      ...inner,
      availability: async () => it.availability,
      install: async () => {
        it.installed++;
        it.availability = { kind: 'ready', local: true };
      },
      openSource() {
        const source = inner.openSource();
        it.opened++;
        it.open++;
        let stopped = false;
        return {
          start: () => source.start(),
          read: () => source.read(),
          stop() {
            if (!stopped) it.open--;
            stopped = true;
            source.stop();
          },
        };
      },
    },
  };
  return it;
}

function sessionsBelow(): Gtk.Widget {
  const list = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
  for (const title of ['Tests', 'Kalender'])
    list.append(new Adw.ActionRow({ title, subtitle: 'arbeitet', activatable: true }));
  return list;
}

interface Stage {
  readonly chat: LotsmanChat;
  readonly window: Adw.Window;
  readonly ear: Ear;
  readonly said: string[];
  readonly sent: string[];
  readonly parts: NonNullable<LotsmanChat['talkParts']>;
}

async function stage(
  env: Record<string, string> = {},
  availability: RecognitionAvailability = { kind: 'ready', local: true },
  more: Partial<LotsmanChatOptions> = {},
): Promise<Stage> {
  const hearing = ear(availability);
  const said: string[] = [];
  const sent: string[] = [];
  const stand = standInCommand(join(GLib.get_current_dir(), 'scripts', 'stand-in-agent.mjs'));
  const chat = new LotsmanChat({
    agent: { ...stand, env: { LOTSMAN_STANDIN_DELAY_MS: '20', ...env } },
    agentSource: 'host',
    newChat: { cwd: mkdtempSync(join(tmpdir(), 'greeting-')), home: null },
    appendTurns: (_id, entries) =>
      void sent.push(...entries.filter((one) => one.prompt === true).map((one) => one.text)),
    dictation: { transcriber: new FakeTranscriber(), recorder: new FakeRecorder() },
    speech: notingVoice(said),
    conversation: { engine: hearing.engine, silenceSeconds: 0, questions: () => 'answer' },
    talkView: { below: sessionsBelow() },
    ...more,
  });
  const window = new Adw.Window({ defaultWidth: PHONE_PX, defaultHeight: 740, content: chat });
  window.maximize();
  window.present();
  chat.newChat();
  await pause(500);
  return { chat, window, ear: hearing, said, sent, parts: chat.talkParts! };
}

function boundsOf(widget: Gtk.Widget, window: Gtk.Window): string {
  const [, rect] = widget.compute_bounds(window);
  return [rect.get_x(), rect.get_y(), rect.get_width(), rect.get_height()].map(Math.round).join(' ');
}

async function shoot(name: string, { window }: Stage): Promise<void> {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  await pause(200);
  GLib.file_set_contents(`${prefix}-${name}.png`, GLib.base64_decode(await windowPngBase64(window)));
}

let place = '';
/** What holds in every state. */
async function sound(name: string, one: Stage): Promise<void> {
  await pause(300);
  const { chat, window, parts } = one;
  const [least] = chat.measure(Gtk.Orientation.HORIZONTAL, -1);
  check(`${name}: fits ${NARROW_PANEL_PX} px`, least <= NARROW_PANEL_PX, least);
  const now = boundsOf(parts.talk, window);
  place ||= now;
  check(`${name}: the control stays`, now === place, now === place ? '' : `${place} -> ${now}`);
  for (const button of buttons(chat)) {
    const [, box] = button.compute_bounds(window);
    if (Math.min(box.get_width(), box.get_height()) < TARGET_PX)
      check(
        `${name}: target`,
        false,
        `${button.label ?? button.iconName} ${box.get_width()}x${box.get_height()}`,
      );
    if (!Gtk.test_accessible_has_property(button, Gtk.AccessibleProperty.LABEL) && !button.label)
      check(`${name}: has a name`, false, button.iconName ?? '?');
  }
  const focus = window.get_focus();
  check(`${name}: no answer has the focus`, !(focus && focus.is_ancestor(parts.card)));
  console.log(`         "${parts.state.label}" / "${parts.tap.label}"`);
  await shoot(name, one);
}

async function done({ chat, window }: Stage): Promise<void> {
  await chat.shutdown();
  window.destroy();
}

async function without(): Promise<void> {
  const one = await stage({}, undefined, { talkView: undefined });
  check('without the option: no other face', one.chat.face === null && one.chat.talkParts === null);
  const content = (one.chat.child as Adw.ToolbarView).content;
  check(
    'without the option: the tree is as it was',
    content instanceof Gtk.Stack && content === one.chat._stack,
  );
  check(
    'without the option: nothing leads anywhere',
    !buttons(one.chat).some((b) => b.has_css_class('lotsman-talk-switch')),
  );
  await done(one);
  const silent = await stage({}, undefined, { conversation: undefined });
  check('without a conversation it is not offered', silent.chat.face === null);
  await done(silent);
}

async function missing(): Promise<void> {
  const setup = await stage({}, { kind: 'needs-model', model: 'a model', bytes: 68_000_000 });
  await sound('setup', setup);
  check('setup: the tap names the size', setup.parts.tap.label.includes('68 MB'), setup.parts.tap.label);
  check('setup: nothing fetched or opened unasked', setup.ear.installed === 0 && setup.ear.opened === 0);
  setup.parts.talk.emit('clicked');
  await until('the model is fetched after a tap', () => setup.ear.installed === 1);
  await until('and the conversation starts', () => setup.chat.listening);
  await done(setup);

  const deaf = await stage({}, { kind: 'unavailable', reason: 'No microphone was found.' });
  await sound('no-microphone', deaf);
  check(
    'no microphone: says why',
    deaf.parts.note.label === 'No microphone was found.',
    deaf.parts.note.label,
  );
  deaf.parts.talk.emit('clicked');
  await pause(200);
  check('no microphone: a tap leads to writing', deaf.parts.entry.get_mapped());
  deaf.ear.availability = { kind: 'ready', local: true };
  deaf.parts.talk.emit('clicked');
  await until('one plugged in since is found', () => deaf.parts.note.label === '');
  await done(deaf);
}

async function talks(): Promise<void> {
  const one = await stage();
  const { chat, parts, ear: hearing, said, sent, window } = one;
  check('opens on the talk view', chat.face === 'talk');
  check('nothing is opened unasked', hearing.opened === 0);
  await sound('rest', one);

  // Written, with a draft of the text's own beside it.
  chat.showFace('text');
  chat.restoreDraft('A draft');
  await pause(100);
  await shoot('text', one);
  labelled(chat, parts.talk.tooltipText ?? '');
  const back = buttons(chat).find((b) => b.has_css_class('lotsman-talk-switch'));
  check('the text has a way back', back !== undefined);
  back?.emit('clicked');
  await pause(150);
  check('one tap back', chat.face === 'talk');
  parts.entry.text = 'What is on today?';
  parts.entry.emit('activate');
  await until('what is written is sent', () => sent.includes('What is on today?'));
  await until('and answered', () => !chat.turnRunning && parts.small.label === 'What is on today?');
  check('the answer stands large', parts.large.label.length > 20 && parts.large.get_mapped());
  check('the draft of the text is still there', chat.unsent === 'A draft', chat.unsent);
  chat.clearDraft();
  await sound('answered', one);
  check(
    'it is told to a screen reader',
    announced.some((line) => line === parts.large.label),
    announced.length,
  );

  // Held: dictated like with the composer's button.
  const hold = [...listOf(parts.talk.observe_controllers())].filter(
    (c): c is Gtk.GestureClick =>
      c instanceof Gtk.GestureClick && c.get_propagation_phase() !== Gtk.PropagationPhase.NONE,
  );
  const before = sent.length;
  hold.at(-1)?.emit('pressed', 1, 0, 0);
  await pause(700);
  await sound('held', one);
  hold.at(-1)?.emit('released', 1, 0, 0);
  await until('a hold is dictated and sent', () => sent.length > before && !chat.turnRunning, 12_000);
  check('no conversation for it', hearing.opened === 0);

  // A conversation, and a switch in the middle of it.
  const quietFrom = announced.length;
  parts.talk.emit('clicked');
  await until('it listens', () => chat.listening && hearing.open === 1);
  await sound('listening', one);
  chat.showFace('text');
  await pause(300);
  check('it goes on in the text', chat.listening && hearing.open === 1 && hearing.opened === 1);
  hearing.say.push('Start the tests please');
  await until('heard in the text', () => sent.includes('Start the tests please'));
  chat.showFace('talk');
  await until('spoken', () => said.length > 0);
  await until('listening again', () => !chat.turnRunning && !chat.speaking && hearing.open === 1);
  check('the exchange stands there', parts.small.label === 'Start the tests please', parts.small.label);
  check(
    'a screen reader is silent while it listens',
    announced.length === quietFrom,
    announced.slice(quietFrom),
  );
  parts.talk.emit('clicked');
  await until('a tap ends it', () => !chat.listening && hearing.open === 0);

  if (window.get_width() <= PHONE_PX) {
    chat.showFace('talk');
    parts.entry.text = '';
    [...buttons(chat)].find((b) => b.iconName === 'input-keyboard-symbolic')?.emit('clicked');
    await pause(200);
    check('the entry has the focus', window.get_focus()?.is_ancestor(parts.entry) === true);
    const [tall] = chat.measure(Gtk.Orientation.VERTICAL, PHONE_PX);
    check('typing fits above a phone keyboard', tall <= ABOVE_KEYBOARD_PX, `${tall} of ${ABOVE_KEYBOARD_PX}`);
    check(
      'the keyboard moves this view',
      chat.keyboardTargets.bottom.is_ancestor(chat) && chat.keyboardTargets.bottom.get_mapped(),
    );
    await shoot('typing', one);
  }
  await done(one);
}

function* listOf(model: { get_n_items(): number; get_item(n: number): unknown }): Generator<unknown> {
  for (let n = 0; n < model.get_n_items(); n++) yield model.get_item(n);
}

async function questions(): Promise<void> {
  const one = await stage({ LOTSMAN_STANDIN_PERMISSION: '1' });
  const { chat, parts, ear: hearing, said, sent } = one;
  // By tap, without a conversation.
  chat.send('Change the greeting.');
  await until('a question stands there', () => parts.card.get_mapped());
  await sound('question', one);
  const answers = buttons(parts.card);
  const [first, second] = answers;
  check(
    'both answers look alike',
    first?.cssClasses.join() === second?.cssClasses.join() && first?.get_width() === second?.get_width(),
    answers.map((b) => b.label),
  );
  second?.emit('clicked');
  await until('a tap allows it', () => !chat.awaitingPerson);
  await until('its card goes', () => !parts.card.visible);
  await until('the turn ends', () => !chat.turnRunning);

  // By voice, in a conversation that goes on.
  parts.talk.emit('clicked');
  await until('it listens', () => chat.listening);
  hearing.say.push('Change it again please');
  await until('it asks', () => chat.awaitingPerson && parts.card.get_mapped());
  await until('aloud', () => said.some((line) => line.endsWith('?')));
  await sound('question-aloud', one);
  await pause(ANSWER_AFTER_MS);
  hearing.say.push('ja');
  await until('"ja" allows it', () => !chat.awaitingPerson, 12_000);
  await until('the conversation is still on', () => chat.listening && !chat.turnRunning);
  const opened = hearing.opened;

  // What only a tap answers, in the same conversation.
  const asked = chat.askPerson({ question: 'Which day?', context: null, choices: ['Monday', 'Tuesday'] });
  await until('the choice stands there', () => labelled(parts.card, 'Tuesday') !== undefined);
  await sound('choice', one);
  await pause(ANSWER_AFTER_MS);
  hearing.say.push('ja');
  await pause(1500);
  check('"ja" answers no choice', chat.awaitingPerson);
  labelled(parts.card, 'Tuesday')?.emit('clicked');
  const answer = await asked;
  check('a tap does', answer.kind === 'answered' && answer.answer.text === 'Tuesday', answer);
  await until('and its card goes', () => !parts.card.visible);
  check('nothing ended the conversation', chat.listening && hearing.opened >= opened);
  check('no "ja" was sent as a message', !sent.includes('ja'), sent);
  await done(one);
}

async function large(): Promise<void> {
  const one = await stage({ LOTSMAN_STANDIN_PERMISSION: '1' });
  if (one.window.get_width() > PHONE_PX) return done(one);
  const dpi = settings.gtkXftDpi;
  settings.gtkXftDpi = Math.round(dpi * 1.5);
  place = '';
  await sound('large-text-rest', one);
  one.chat.send('Change the greeting.');
  await until('a question stands there', () => one.parts.card.get_mapped());
  await sound('large-text-question', one);
  const [tall] = one.chat.measure(Gtk.Orientation.VERTICAL, PHONE_PX);
  check('150 % text fits the phone', tall <= 740, tall);
  settings.gtkXftDpi = dpi;
  place = '';
  await done(one);
}

/** utime + stime of every thread, in clock ticks (100 a second on Linux). */
function cpuTicks(): number {
  const [, bytes] = GLib.file_get_contents('/proc/self/stat');
  const stat = new TextDecoder().decode(bytes);
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return Number(fields[11]) + Number(fields[12]);
}

async function cost({ window, parts }: Stage, name: string, limit: number): Promise<void> {
  await pause(600);
  const clock = window.get_frame_clock()!;
  let frames = 0;
  let from = 0;
  let paintUs = 0;
  const ids = [
    clock.connect('before-paint', () => (from = GLib.get_monotonic_time())),
    clock.connect('after-paint', () => {
      frames++;
      paintUs += GLib.get_monotonic_time() - from;
    }),
  ];
  const ticks = cpuTicks();
  const start = GLib.get_monotonic_time();
  await pause(PHASE_MS);
  const seconds = (GLib.get_monotonic_time() - start) / 1e6;
  for (const id of ids) clock.disconnect(id);
  const fps = frames / seconds;
  const cpu = (cpuTicks() - ticks) / seconds;
  check(
    `cost ${name}`,
    fps <= limit,
    `${fps.toFixed(1)} frames/s, cpu ${cpu.toFixed(1)} % of a core, ` +
      `${frames ? (paintUs / frames / 1000).toFixed(2) : '0'} ms/frame${parts.disc.moving ? '' : ', still'}`,
  );
}

async function costs(): Promise<void> {
  const one = await stage({ LOTSMAN_STANDIN_HANG: '1' });
  const { chat, parts } = one;
  await pause(1500);
  await cost(one, 'rest', 0.5);
  parts.talk.emit('clicked');
  await until('it listens', () => chat.listening);
  await cost(one, 'listening', 10);
  chat.setSeen(false);
  check('still when not seen', !parts.disc.moving);
  const label = parts.state.label;
  chat.stop();
  await cost(one, 'listening, not seen', 0.5);
  check('and nothing is written', parts.state.label === label);
  chat.setSeen(true);
  check('moves again when seen', parts.disc.moving);
  one.ear.say.push('Look at the calendar');
  await until('it works', () => chat.turnRunning);
  await until('and moves for the wait', () => parts.disc.moving && !chat.speaking);
  await cost(one, 'waiting for the agent', 2);
  parts.disc.setMotion('speak');
  await cost(one, 'speaking', 10);
  settings.gtkEnableAnimations = false;
  await cost(one, 'speaking, animations off', 0.5);
  settings.gtkEnableAnimations = true;
  await done(one);
}

async function main(): Promise<void> {
  const only = GLib.getenv('LOTSMAN_PROBE_ONLY');
  if (only !== 'costs') {
    await without();
    await talks();
    await missing();
    await questions();
    await large();
  }
  if (only !== 'checks') await costs();
  console.log(failures ? `${failures} FAILED` : 'OK');
}

main()
  .catch((error: unknown) => {
    failures++;
    console.log(`probe failed: ${error instanceof Error ? error.stack : String(error)}`);
  })
  .finally(() => loop.quit());
// Not `run()`: the bundle is a promise job itself, and a loop nested in one never settles another.
await loop.runAsync();
imports.system.exit(failures === 0 ? 0 : 1);
