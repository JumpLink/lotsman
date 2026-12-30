/**
 * The page of a session on another device when its tunnel ends (ADR 0059 §13): two real device nodes on loopback,
 * the real `RemoteSessionsPane` and `LotsmanChat`, a stand-in session host. Synthetic devices and sessions only.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/remote-break.ts --app gjs --outfile app/dist/remote-break.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run app/dist/remote-break.gjs.mjs
 * ```
 *
 * The channel ends twice as `overloaded`. First Lotsman still has what the phone misses, and the chat goes on. Then
 * it is more than Lotsman keeps: checks that the chat opens anew by itself, shows every line once, takes the unsent
 * draft and a conversation along and is live again. After that the device is there and does not take the chat: no session host answers,
 * it refuses, the session is gone, the rights are gone. The page has to stay as it is, say why, and ask seldom. `LOTSMAN_PROBE_SHOT=<prefix>` saves
 * `<prefix>-before.png` and `-after.png`. Exits 1 on a failure.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  Channel,
  DeviceList,
  PairingSession,
  PeerEndpoint,
  generateIdentity,
  parsePairingUri,
} from '@gjsify/peer';
import {
  AgentSession,
  CHAT_BACKEND_GETTERS,
  DEVICES_APP_ID,
  DeviceNode,
  LinkCaller,
  OPENCODE_COMMAND,
  allowRights,
  type ConversationEngine,
  type Frame,
  type FrameLink,
  type PromptImage,
  type WireEntry,
  type WireSession,
} from '@lotsman/core';
import { LotsmanChat } from '@lotsman/widget';

import { REMOTE_ASIDE_MS, REMOTE_SEEN_MS } from '../../src/core/remote-pace.ts';
import { RemoteSessionsPane } from '../../src/frontends/gui/remote-sessions.ts';

Adw.init();
let failures = 0;
function check(name: string, ok: boolean, detail = ''): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
async function until(done: () => boolean, ms = 15_000): Promise<boolean> {
  for (const end = Date.now() + ms; !done() && Date.now() < end;) await pause(20);
  return done();
}

function labels(widget: Gtk.Widget, text: string): number {
  let count = widget instanceof Gtk.Label && widget.label.includes(text) ? 1 : 0;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    count += labels(child, text);
  return count;
}

/** What the page tells the window's header bar. */
const heading = new Adw.WindowTitle();

/** The line over the chat, there only while the chat does not go on. */
const lostLine = (page: Gtk.Widget): string => {
  const head = page.get_first_child();
  return head?.visible ? ((head.get_first_child() as Gtk.Label | null)?.label ?? '') : '';
};

const isLive = (page: Gtk.Widget): boolean =>
  heading.subtitle === 'Session on Synthetic desk' && lostLine(page) === '';

const picture = (): PromptImage => ({
  mimeType: 'image/png',
  data: PIXEL,
  width: 1,
  height: 1,
  preview: { mimeType: 'image/png', data: PIXEL, width: 1, height: 1 },
});

function shoot(window: Gtk.Window, name: string): void {
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
  if (!prefix) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  if (node) window.get_renderer()?.render_texture(node, null).save_to_png(`${prefix}-${name}.png`);
}

const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const SESSION = 'ses_synthetic';
const SESSIONS: WireSession[] = [
  {
    id: SESSION,
    agent: 'synthetic-agent',
    folder: 'project-x',
    label: 'Refactor the parser',
    updatedAt: new Date().toISOString(),
  },
];
const ENTRIES: WireEntry[] = ['one', 'two', 'three', 'four'].map((word, i) => ({
  kind: i % 2 === 0 ? 'user' : 'agent',
  text: `Synthetic line ${word}.`,
  at: new Date(Date.now() - 60_000 + i * 1000).toISOString(),
}));

/** What a session host says to a viewer of an idle session. */
function hostState(): Record<string, unknown> {
  const blank = new AgentSession({
    command: OPENCODE_COMMAND,
    events: { onSnapshot: () => undefined, onEntries: () => undefined },
  });
  const state = Object.fromEntries(
    CHAT_BACKEND_GETTERS.map((key) => [key, (blank as unknown as Record<string, unknown>)[key] ?? null]),
  );
  return structuredClone({ ...state, snapshot: { ...blank.snapshot, sessionId: SESSION } });
}

/** Microphones open now, over every chat of the page. */
let microphones = 0;

/** A quiet room: a microphone that delivers silence and a recogniser that never hears a word. */
const quietRoom: ConversationEngine = {
  sampleRate: 16_000,
  engine: 'synthetic',
  availability: async () => ({ kind: 'ready', local: true }),
  openSource() {
    let open = false;
    return {
      start: () => {
        open = true;
        microphones += 1;
      },
      read: async () => {
        await pause(100);
        return open ? new Float32Array(1600).fill(0.001) : null;
      },
      stop: () => {
        if (open) microphones -= 1;
        open = false;
      },
    };
  },
  openRecognizer: async () => ({
    accept: () => ({ text: '', endpoint: false }),
    finish: () => ({ text: '' }),
    close: () => undefined,
  }),
};

async function twoNodes(serve: (link: FrameLink) => void) {
  const a = { identity: generateIdentity(), devices: new DeviceList() };
  const b = { identity: generateIdentity(), devices: new DeviceList() };
  let session: PairingSession | undefined;
  const app = DEVICES_APP_ID;
  const shower = new PeerEndpoint({ ...a, app, name: 'Synthetic desk', pairing: () => session });
  const { deviceId, fingerprint } = a.identity;
  const addresses = [`127.0.0.1:${await shower.listen(0, '127.0.0.1')}`];
  session = new PairingSession({ app, deviceId, fingerprint, name: 'Synthetic desk', addresses });
  const scanner = new PeerEndpoint({ ...b, app, name: 'Synthetic phone' });
  await scanner.pair(parsePairingUri(session.uri));
  await scanner.close();
  await shower.close();
  const [phoneId, deskId] = [a.devices.list()[0]!.id, b.devices.list()[0]!.id];
  allowRights(a.devices, phoneId, ['view']);
  const base = {
    questions: { read: () => [], write: () => undefined },
    answer: () => Promise.reject(new Error('nobody asks here')),
    host: '127.0.0.1',
    beacon: false as const,
    log: (line: string) => print(line),
  };
  const desk = new DeviceNode({ ...base, ...a, name: 'Synthetic desk', tunnels: (_id, link) => serve(link) });
  const phone = new DeviceNode({ ...base, ...b, name: 'Synthetic phone' });
  b.devices.addAddress(deskId, `127.0.0.1:${await desk.start()}`);
  await phone.start();
  return { desk, phone, deskId };
}

async function run(window: Adw.ApplicationWindow): Promise<void> {
  /** The tunnels of the chats. The page has others, to ask what the device is. */
  const served: FrameLink[] = [];
  let answer: 'yes' | 'nobody' | 'no' = 'yes';
  let list: () => WireSession[] = () => SESSIONS;
  let tunnels = 0;
  const nodes = await twoNodes((link) => {
    // As a node without a session host behind it.
    if (answer === 'nobody') return link.close();
    link.onFrame((frame: Frame) => {
      if (frame['op'] === 'resume' && answer === 'no')
        link.send({ id: frame['id'], ok: false, error: 'synthetic reason' });
      else if (frame['op'] === 'resume') {
        served.push(link);
        link.send({ id: frame['id'], ok: true, value: { sub: 1, state: hostState() } });
      } else link.send({ id: frame['id'], ok: true, value: null });
    });
  });
  await until(() => nodes.phone.connected(nodes.deskId));
  const chats: LotsmanChat[] = [];
  const pane = new RemoteSessionsPane({
    host: {
      peers: () => [
        { id: nodes.deskId, name: 'Synthetic desk', online: nodes.phone.connected(nodes.deskId) },
      ],
      fetcher: {
        listSessions: async () => list(),
        readSession: async (_device, id) => ({ id, total: ENTRIES.length, from: 0, entries: ENTRIES }),
      },
      questions: () => [],
      answer: () => undefined,
      tunnel: async (device) => {
        tunnels += 1;
        return new LinkCaller(nodes.phone.openTunnel(device));
      },
    },
    show: () => undefined,
    onHeading: (title, subtitle) => {
      heading.title = title;
      heading.subtitle = subtitle;
    },
    chat: (backend) => {
      const chat = new LotsmanChat({
        backend,
        agent: OPENCODE_COMMAND,
        newChat: null,
        conversation: { engine: quietRoom, silenceSeconds: 600 },
      });
      chats.push(chat);
      return chat;
    },
    log: (line) => print(line),
  });
  const view = new Adw.ToolbarView({ content: pane.page });
  view.add_top_bar(new Adw.HeaderBar({ titleWidget: heading }));
  window.content = view;
  await pane.tick();
  await pane.open(nodes.deskId, SESSION);
  check('the chat is live', await until(() => isLive(pane.page)));
  chats[0]!.restoreDraft('Not sent yet', [picture()]);
  await pause(600);
  shoot(window, 'before');
  // As often as the window asks while the page is on screen.
  const ticks = setInterval(() => void pane.tick(), REMOTE_SEEN_MS);
  const ends: string[] = [];
  const { emit } = Channel.prototype;
  Channel.prototype.emit = function (this: Channel, name: string | symbol, ...rest: unknown[]) {
    if (name === 'close') ends.push(String(rest[0]));
    return emit.call(this, name, ...rest);
  };
  const flood = (frames: number): void => {
    for (let i = 0; i < frames; i++)
      served[0]!.send({ sub: 1, event: 'synthetic', text: 'x'.repeat(900_000) });
  };
  flood(40);
  check('the channel ends', await until(() => ends.length === 2), ends.join());
  await until(() => nodes.phone.connected(nodes.deskId));
  await pause(3000);
  check('with all that is missing still there the chat goes on', chats.length === 1 && !served[0]!.closed);
  chats[0]!.toggleListening();
  check('a conversation is on', (await until(() => microphones === 1)) && chats[0]!.listening);
  const broken = Date.now();
  flood(80);
  check('the chat opens anew by itself', await until(() => chats.length === 2 && served.length === 2));
  check('it is live again', await until(() => isLive(pane.page)));
  print(`${Date.now() - broken} ms from the break to the live chat`);
  await pause(800);
  shoot(window, 'after');
  const shown = ENTRIES.map(({ text }) => labels(pane.page, text));
  check(
    'every line is there once',
    shown.every((n) => n === 1),
    shown.join(' '),
  );
  check('what was not sent is in the entry', chats.at(-1)!.unsent === 'Not sent yet', chats.at(-1)!.unsent);
  check('and the picture', chats.at(-1)!.unsentImageCount === 1);
  check('nothing opens a third time', chats.length === 2);
  check(
    'the conversation goes on in the new chat',
    await until(() => chats[1]!.listening && !chats[0]!.listening),
  );
  check('with one microphone', microphones === 1, String(microphones));
  chats[1]!.toggleListening();
  check('and ends there', await until(() => microphones === 0), String(microphones));

  /** End the chat's tunnel and watch for `ms` what the page does. */
  const lose = async (name: string, says: string, most: number, ms: number): Promise<void> => {
    const [chat, count, before] = [chats.at(-1)!, chats.length, tunnels];
    served.at(-1)!.close();
    await pause(500);
    chat.restoreDraft('!');
    // Shortly after the last time it was opened anew the page waits before it tries.
    await until(() => labels(pane.page, says) === 1, REMOTE_ASIDE_MS + 3000);
    await pause(ms);
    check(
      `${name}: the page stays, with what is typed meanwhile`,
      chats.length === count && chat.unsent.includes('!'),
    );
    check(`${name}: at most ${most} tries`, tunnels - before <= most, String(tunnels - before));
    check(`${name}: it says why`, labels(pane.page, says) === 1, lostLine(pane.page));
    shoot(window, name.replaceAll(' ', '-'));
  };
  const back = async (name: string): Promise<void> => {
    const count = chats.length;
    const isBack = await until(() => isLive(pane.page) && chats.length > count);
    check(`${name}: then it goes on`, isBack && chats.length === count + 1, lostLine(pane.page));
    await pause(500);
  };
  answer = 'nobody';
  await lose('no host', 'not taking this chat', 3, 12_000);
  answer = 'yes';
  await back('no host');
  answer = 'no';
  await lose('refused', 'synthetic reason', 1, 4500);
  answer = 'yes';
  void pane.open(nodes.deskId, SESSION);
  await back('opened by hand');
  list = () => [];
  answer = 'no';
  await lose('deleted', 'no longer there', 1, 4500);
  list = () => {
    throw Object.assign(new Error('forbidden'), { code: 'forbidden' });
  };
  await pane.tick();
  check('no rights: it says so', labels(pane.page, 'no longer shows') === 1, lostLine(pane.page));
  clearInterval(ticks);
  pane.dispose();
  await nodes.phone.stop();
  await nodes.desk.stop();
}

const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.ProbeRemoteBreak' });
app.connect('activate', () => {
  const window = new Adw.ApplicationWindow({ application: app, defaultWidth: 360, defaultHeight: 720 });
  window.present();
  void run(window)
    .catch((error: unknown) => check('the probe ran', false, String(error)))
    .finally(() => app.quit());
});
// Not `run`: under it the dynamic imports of the device node never finish.
await app.runAsync([]);
// The timers of the page and the nodes would keep the process alive.
process.exit(failures > 0 ? 1 : 0);
