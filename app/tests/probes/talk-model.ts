/**
 * The offer of a faster model for talking (ADR 0069 point 9), in the real `LotsmanChat` with an agent of its own
 * that has three models: the question, yes, no and "not now", what the agent is told, and the way back after the
 * conversation. Nothing is recorded or played, nobody is asked. Exits 1 when something is not as said.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/talk-model.ts --app gjs --outfile app/dist/talk-model.gjs.mjs
 * GSK_RENDERER=cairo <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run app/dist/talk-model.gjs.mjs
 * ```
 *
 * In `app/dist`, where the translations are (`dev/i18n.sh compile`). `PROBE_WIDTH` and `LANGUAGE` as elsewhere; `LOTSMAN_PROBE_SHOT=<prefix>` writes pictures.
 */
import '../support/run-folder.ts';

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SessionConfigOption } from '@lotsman/acp/types';
import type { ConversationEngine } from '@lotsman/core';

import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { initI18n } from '../../src/i18n-gettext.ts';

initI18n();
Adw.init();
installWidgetCss();
const WIDTH = Number(GLib.getenv('PROBE_WIDTH') ?? '360');
const dir = mkdtempSync(join(tmpdir(), 'lotsman-talk-model-'));
const LOG = join(dir, 'agent.jsonl');
GLib.setenv('TIMED_AGENT_LOG', LOG, true);
const MODELS = [
  ['opus', 'Opus 5.5', 'Most capable for complex work'],
  ['sonnet', 'Sonnet 5', 'Best for everyday tasks'],
  ['haiku', 'Haiku 5.5', 'Fastest for quick answers'],
];
GLib.setenv('TIMED_AGENT_MODELS', JSON.stringify(MODELS), true);
GLib.setenv('TIMED_AGENT_USED', '20000', true);
GLib.setenv('TIMED_AGENT_ANSWERS', JSON.stringify([['Ja, ich höre dich.']]), true);

let failed = false;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** What the agent was asked to do, in order. */
const agentSaw = (): string[] =>
  existsSync(LOG)
    ? readFileSync(LOG, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { what: string; text: string })
        .filter(({ what }) => what === 'set' || what === 'prompt')
        .map(({ what, text }) => (what === 'set' ? text : 'prompt'))
    : [];

function find<T extends Gtk.Widget>(root: Gtk.Widget, holds: (one: Gtk.Widget) => one is T): T | null {
  if (!root.get_mapped()) return null;
  if (holds(root)) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, holds);
    if (found) return found;
  }
  return null;
}
const button = (root: Gtk.Widget, text: RegExp) =>
  find(root, (one): one is Gtk.Button => one instanceof Gtk.Button && text.test(one.label ?? ''));
const label = (root: Gtk.Widget, text: RegExp) =>
  find(root, (one): one is Gtk.Label => one instanceof Gtk.Label && text.test(one.label));

const quiet: ConversationEngine = {
  sampleRate: 16000,
  engine: 'probe',
  availability: async () => ({ kind: 'ready', local: true }),
  openSource: () => {
    let stopped = false;
    return {
      start() {},
      read: async () => (await sleep(40), stopped ? null : new Float32Array(640)),
      stop: () => void (stopped = true),
    };
  },
  openRecognizer: async () => ({
    accept: () => ({ text: '', endpoint: false }),
    finish: () => ({ text: '' }),
    reset() {},
    close() {},
  }),
};

let cached: SessionConfigOption[] | null = null;

async function scene(name: string, run: (h: Scene) => Promise<void>): Promise<void> {
  const before = agentSaw().length;
  const host = { asks: true, refused: 0 };
  const remembered: unknown[] = [];
  const lines: string[] = [];
  const chat = new LotsmanChat({
    agent: {
      id: 'timed',
      title: 'Timed agent',
      program: 'node',
      args: [join(GLib.get_current_dir(), 'app', 'tests', 'support', 'timed-agent.mjs')],
    },
    agentSource: 'host',
    newChat: { cwd: dir, home: null },
    appendTurns: (_id, entries) => void lines.push(...entries.map(({ text }) => text)),
    // What an earlier chat left: the only way a new one knows the models before its agent runs.
    configCache: { read: () => cached, write: (_agent, options) => void (cached = [...options]) },
    onNewSessionUsed: (spec) => void remembered.push(spec),
    speech: { synthesis: { speak() {}, cancel() {}, speaking: false }, utterance: (text) => ({ text }) },
    conversation: {
      engine: quiet,
      silenceSeconds: 0,
      fastModel: { due: () => host.asks, onRefused: () => void ((host.asks = false), host.refused++) },
    },
  });
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: 740, content: chat });
  window.present();
  const expect = async (what: string, holds: () => boolean): Promise<void> => {
    for (let i = 0; i < 300 && !holds(); i++) await sleep(10);
    const ok = holds();
    if (!ok) failed = true;
    print(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${what}`);
  };
  const shoot = async (shot: string): Promise<void> => {
    await sleep(500);
    const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
    if (!prefix) return;
    const snapshot = new Gtk.Snapshot();
    new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
    const node = snapshot.to_node();
    if (node) window.get_renderer()?.render_texture(node, null).save_to_png(`${prefix}-${name}-${shot}.png`);
  };
  const saw = (): string => agentSaw().slice(before).join(' ');
  await run({ chat, window, host, lines, remembered, expect, shoot, saw });
  if (chat.listening) chat.toggleListening();
  window.destroy();
  await chat.shutdown();
}

interface Scene {
  readonly chat: LotsmanChat;
  readonly window: Gtk.Window;
  readonly host: { asks: boolean; refused: number };
  readonly lines: string[];
  readonly remembered: unknown[];
  readonly expect: (what: string, holds: () => boolean) => Promise<void>;
  readonly shoot: (shot: string) => Promise<void>;
  readonly saw: () => string;
}
const USE = /^(Use Haiku 5\.5|Haiku 5\.5 nehmen)$/;
const KEEP = /^(Keep Opus 5\.5|Opus 5\.5 behalten)$/;
const BACK = /^(Back to Opus 5\.5|Zurück zu Opus 5\.5)$/;

/** A chat with one answered message: its agent runs on Opus. */
async function started({ chat, expect }: Scene): Promise<void> {
  chat.newChat();
  await sleep(300);
  chat.send('Hallo.');
  await expect('the chat answers', () => !chat.turnRunning && chat.openSessionId !== null);
}

async function run(): Promise<void> {
  await scene('yes', async (h) => {
    const { chat, window, expect, shoot, saw } = h;
    await started(h);
    chat.toggleListening();
    await expect('the question, before anything listens', () => !!button(window, USE) && !chat.listening);
    await shoot('question');
    button(window, USE)?.emit('clicked');
    await expect('the model, then low effort, then it listens', () => {
      return chat.listening && saw() === 'prompt model=haiku effort=low';
    });
    await expect('a line says what it was', () => h.lines.some((text) => /Opus 5\.5 · High/.test(text)));
    await expect('nothing in the way while it listens', () => button(window, BACK) === null);
    await expect('a quick model answers now', () => chat.onQuickModel);
    chat.toggleListening();
    await expect('the way back after it', () => button(window, BACK) !== null);
    await shoot('back');
    button(window, BACK)?.emit('clicked');
    await expect('the old model and effort again', () => saw().endsWith('model=opus effort=high'));
    await expect('and the offer is gone', () => button(window, BACK) === null);
  });
  await scene('no', async (h) => {
    const { chat, window, host, expect, saw } = h;
    await started(h);
    chat.toggleListening();
    await expect('the question', () => button(window, KEEP) !== null);
    button(window, KEEP)?.emit('clicked');
    await expect('it listens as it is, and the host remembers', () => chat.listening && host.refused === 1);
    chat.toggleListening();
    chat.toggleListening();
    await expect('no question again', () => chat.listening && button(window, USE) === null);
    await expect('nothing was changed', () => saw() === 'prompt');
  });
  await scene('not-now', async (h) => {
    const { chat, window, host, expect } = h;
    await started(h);
    chat.toggleListening();
    await expect('the question', () => button(window, USE) !== null);
    // The key for talking, pressed a second time: as Esc.
    chat.toggleListening();
    await expect('it listens, and nothing is remembered', () => chat.listening && host.refused === 0);
    chat.toggleListening();
    chat.toggleListening();
    await expect('this chat is not asked again', () => chat.listening && button(window, USE) === null);
  });
  // The main session in the morning: its agent is started by the tap, and the yes comes while it still starts.
  await scene('rested', async (h) => {
    const { chat, window, expect, saw } = h;
    await started(h);
    await chat.restartAgent();
    GLib.setenv('TIMED_AGENT_OPEN_MS', '900', true);
    chat.toggleListening();
    await expect('the question, although no agent runs', () => button(window, USE) !== null);
    await sleep(400);
    button(window, USE)?.emit('clicked');
    await expect('it listens', () => chat.listening);
    chat.send('Hallo.');
    await expect(
      'the model is there before the message',
      () => saw() === 'prompt model=haiku effort=low prompt',
    );
    await expect('and the line', () => h.lines.some((text) => /Opus 5\.5 · High/.test(text)));
    // While an answer is spoken a tap only silences it.
    await expect('the answer is over', () => !chat.turnRunning && !chat.speaking);
    chat.toggleListening();
    await expect('the way back after it', () => button(window, BACK) !== null);
    GLib.unsetenv('TIMED_AGENT_OPEN_MS');
  });
  for (const used of ['250000', '']) {
    GLib.setenv('TIMED_AGENT_USED', used, true);
    await scene(used === '' ? 'unknown' : 'long', async (h) => {
      await started(h);
      h.chat.toggleListening();
      await h.expect('a long history, or one of unknown length, keeps its model', () => {
        return h.chat.listening && button(h.window, USE) === null;
      });
    });
  }
  GLib.setenv('TIMED_AGENT_USED', '20000', true);
  await scene('goes-on', async (h) => {
    const { chat, window, expect } = h;
    await started(h);
    chat.toggleListening(true);
    await expect('a conversation that moved here is not asked', () => {
      return chat.listening && button(window, USE) === null;
    });
    await expect('what the chat used is remembered', () => h.remembered.length === 1);
  });
  await scene('new', async (h) => {
    const { chat, window, expect, shoot, saw } = h;
    chat.newChat();
    await sleep(300);
    chat.toggleListening();
    await expect('a new chat asks too', () => button(window, USE) !== null);
    button(window, USE)?.emit('clicked');
    await expect('it listens', () => chat.listening);
    await shoot('card');
    chat.send('Hallo.');
    await expect('the first message goes to the fast one', () => {
      return !chat.turnRunning && saw() === 'model=haiku effort=low prompt';
    });
    await expect('the line comes with the session', () =>
      h.lines.some((text) => /Opus 5\.5 · High/.test(text)),
    );
    await expect('the next new chat does not start on it', () => h.remembered.length === 0);
  });
  await scene('left', async (h) => {
    const { chat, window, expect } = h;
    await started(h);
    chat.toggleListening();
    await expect('the question', () => button(window, USE) !== null);
    chat.setForeground(false);
    await sleep(300);
    await expect('leaving the chat starts nothing', () => !chat.listening && label(window, USE) === null);
  });
}

const loop = new GLib.MainLoop(null, false);
void run()
  .catch((error: unknown) => {
    print(`FAIL ${String(error)}`);
    failed = true;
  })
  .finally(() => loop.quit());
await loop.runAsync();
imports.system.exit(failed ? 1 : 0);
