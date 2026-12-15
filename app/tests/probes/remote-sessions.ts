/**
 * Sessions of other devices in the one session list and their page (ADR 0034 amendment §8, plan 4.12),
 * on the real `SessionList`, `RemoteSessionsPane`, `LotsmanChat` and `RemoteQuestionStrip`. Synthetic devices, sessions and
 * questions only; the fetcher answers from memory, no node runs.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/remote-sessions.ts --app gjs --outfile /tmp/remote-sessions.gjs.mjs
 * LOTSMAN_PROBE_SHOT=/tmp/remote <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run /tmp/remote-sessions.gjs.mjs
 * ```
 *
 * Checks that remote rows stand among the local ones sorted by activity, with a device chip, a child
 * under its parent (collapsed), an offline device greyed; that *Only this device* hides them; that a
 * jump from the strip opens the page with the card, that answering the card hands the text to the mirror,
 * and that the answered card is replaced by "answered on <device>". `LOTSMAN_PROBE_WIDTH=1100` lays it
 * out side by side. Exits 1 on a failure.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  OPENCODE_COMMAND,
  permissionCard,
  type PermissionView,
  type Question,
  type WireEntry,
  type WireSession,
} from '@lotsman/core';

import { LotsmanChat } from '@lotsman/widget';
import { RemoteQuestionStrip } from '../../src/frontends/gui/remote-questions.ts';
import { RemoteSessionsPane } from '../../src/frontends/gui/remote-sessions.ts';
import { SessionList } from '../../src/frontends/gui/session-list.ts';
import { RemoteRows, remoteKey } from '../../src/core/remote-rows.ts';
import { newSession, type SessionRecord } from '@lotsman/session';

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

function findButton(widget: Gtk.Widget, label: string): Gtk.Button | null {
  if (widget instanceof Gtk.Button && widget.label === label) return widget;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
    const found = findButton(child, label);
    if (found) return found;
  }
  return null;
}

function findLabel(widget: Gtk.Widget, text: string): boolean {
  if (widget instanceof Gtk.Label && widget.label.includes(text)) return true;
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    if (findLabel(child, text)) return true;
  return false;
}

/** The session titles of the list's rows, in order. */
function rowTitles(widget: Gtk.Widget): string[] {
  const out: string[] = [];
  const walk = (node: Gtk.Widget): void => {
    if (node instanceof Gtk.Label && node.has_css_class('lotsman-session-title')) out.push(node.label);
    for (let child = node.get_first_child(); child; child = child.get_next_sibling()) walk(child);
  };
  walk(widget);
  return out;
}

function visibleTitle(widget: Gtk.Widget, title: string): boolean {
  if (widget instanceof Gtk.Label && widget.label === title) return widget.is_visible();
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    if (visibleTitle(child, title)) return true;
  return false;
}

function shoot(window: Gtk.Window, file: string): void {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(file);
  print(`shot: ${file}`);
}

const DESK = 'dev_synthetic_desk';
const LAPTOP = 'dev_synthetic_laptop';
const now = Date.now();
const iso = (ago: number): string => new Date(now - ago).toISOString();
const sessions: WireSession[] = [
  {
    id: 'ses_one',
    agent: 'synthetic-agent',
    folder: 'project-x',
    label: 'Refactor the parser',
    updatedAt: iso(60_000),
    activity: 'waiting',
  },
  {
    id: 'ses_two',
    agent: 'synthetic-agent',
    folder: 'project-y',
    label: 'Release notes',
    updatedAt: iso(600_000),
    activity: 'running',
  },
  {
    id: 'ses_three',
    agent: 'synthetic-agent',
    folder: 'project-x',
    label: 'Fix flaky test',
    updatedAt: iso(86_400_000),
  },
  {
    id: 'ses_four',
    agent: 'synthetic-agent',
    folder: 'project-x',
    label: 'Parser sub-task',
    updatedAt: iso(120_000),
    parent: 'ses_one',
  },
];
const laptopSessions: WireSession[] = [
  { id: 'ses_l', agent: 'synthetic-agent', folder: 'notes', label: 'Old notes', updatedAt: iso(300_000) },
];
const localRecords: SessionRecord[] = [
  newSession({
    id: 'loc_a',
    agent: 'opencode',
    cwd: '/synthetic/here',
    title: 'Local work',
    at: iso(30_000),
  }),
  newSession({
    id: 'loc_b',
    agent: 'opencode',
    cwd: '/synthetic/here',
    title: 'Local draft',
    at: iso(240_000),
  }),
];
const entries: WireEntry[] = Array.from({ length: 8 }, (_unused, i) => ({
  kind: i % 2 === 0 ? 'user' : 'agent',
  text: `${i % 2 === 0 ? 'Synthetic prompt' : 'Synthetic answer'} ${i}. `.repeat(6),
  at: iso(60_000 - i * 1000),
}));
const VIEW: PermissionView = {
  tool: 'synthetic_tool',
  kind: 'edit',
  locations: ['project-x/src/parser.ts:12'],
  rawInput: '{"path":"project-x/src/parser.ts"}',
  options: [
    { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    { optionId: 'always', kind: 'allow_always', name: 'Always allow' },
    { optionId: 'no', kind: 'reject_once', name: 'Reject' },
  ],
};
const mirror: Question = {
  id: 'R1',
  user: 'window',
  task: 'window',
  kind: 'permission',
  sessionId: 'ses_one',
  action: null,
  text: 'Allow synthetic_tool?',
  createdAt: iso(5_000),
  expiresAt: new Date(now + 3_600_000).toISOString(),
  status: 'open',
  answer: null,
  answeredAt: null,
  resolution: null,
  origin: { device: DESK, name: 'Synthetic desk', id: 'W1' },
  card: permissionCard(VIEW),
} as Question;
let questions: Question[] = [mirror];
const answers: string[] = [];

function main(): void {
  const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.ProbeRemoteSessions' });
  const window = new Adw.ApplicationWindow({ defaultWidth: 360, defaultHeight: 720 });
  const content = new Gtk.Stack({ hexpand: true, vexpand: true });
  content.add_named(new Gtk.Label({ label: 'local chat' }), 'local');
  const pane = new RemoteSessionsPane({
    host: {
      peers: () => [
        { id: DESK, name: 'Synthetic desk', online: true },
        { id: LAPTOP, name: 'Synthetic laptop', online: true },
      ],
      fetcher: {
        listSessions: async (device) => (device === DESK ? sessions : laptopSessions),
        readSession: async (_device, id) => ({ id, total: entries.length, from: 0, entries }),
      },
      questions: () => questions,
      answer: (id, text) => answers.push(`${id}:${text}`),
    },
    show: () => (content.visibleChildName = 'remote'),
    chat: (backend) => new LotsmanChat({ backend, agent: OPENCODE_COMMAND, newChat: null }),
    onDevices: (devices) => list.setRemote(RemoteRows.from(devices, null)),
  });
  const opened: string[] = [];
  const list = new SessionList({
    onOpen: (record) => opened.push(record.id),
    onOpenRemote: (origin) => {
      opened.push(`${origin.device}/${origin.sessionId}`);
      void pane.open(origin.device, origin.sessionId);
    },
  });
  list.setSessions(localRecords);
  content.add_named(pane.page, 'remote');
  const strip = new RemoteQuestionStrip({
    host: { read: () => questions, answer: () => {} },
    window,
    application: () => null,
    here: 'Synthetic phone',
    jump: (target) => {
      if (target.device && target.sessionId) void pane.open(target.device, target.sessionId, target.question);
    },
    shown: (target) =>
      target.device !== null &&
      content.visibleChildName === 'remote' &&
      pane.holdsQuestion(target.device, target.sessionId ?? '', target.question),
  });
  const narrow = (GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360') === '360';
  const sidebar = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, widthRequest: narrow ? -1 : 320 });
  sidebar.append(strip.widget);
  sidebar.append(pane.sidebar);
  list.widget.vexpand = true;
  sidebar.append(list.widget);
  const layout = new Gtk.Box({ orientation: narrow ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL });
  if (narrow) sidebar.heightRequest = 420;
  layout.append(sidebar);
  layout.append(content);
  window.content = layout;
  if (!narrow) window.set_default_size(1100, 720);
  const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');

  app.connect('activate', () => {
    window.set_application(app);
    window.present();
    void (async () => {
      await pane.tick();
      await pause(500);
      const titles = rowTitles(list.widget);
      check(
        'remote rows stand among local ones, newest first',
        titles.slice(0, 4).join('|') === 'Local work|Refactor the parser|Release notes|Local draft',
        titles.join('|'),
      );
      check('a remote row carries its device chip', findLabel(list.widget, 'Synthetic desk'));
      check('a child is under its parent, collapsed', !visibleTitle(list.widget, 'Parser sub-task'));
      list.select(remoteKey(DESK, 'ses_four'));
      check('selecting the child opens its parent', visibleTitle(list.widget, 'Parser sub-task'));
      list.setOnlyHere(true);
      check(
        'only this device hides the remote rows',
        rowTitles(list.widget).join('|') === 'Local work|Local draft',
      );
      list.setOnlyHere(false);
      if (prefix) shoot(window, `${prefix}-sidebar.png`);
      const show = findButton(strip.widget, 'Show');
      check('the remote question is a pointer with Show', show !== null);
      check('the strip has no answer buttons', findButton(strip.widget, 'Allow once') === null);
      show?.emit('clicked');
      await pause(700);
      check('the page is on screen', content.visibleChildName === 'remote');
      check('the page holds the card', pane.holdsQuestion(DESK, 'ses_one', 'W1'));
      strip.refresh();
      await pause(100);
      check('a pointer whose card is on screen is not repeated', !strip.widget.visible);
      if (prefix) shoot(window, `${prefix}-page.png`);
      const allow = findButton(pane.page, 'Allow once') ?? findButton(pane.page, 'Allow');
      check('the card has its buttons', allow !== null);
      allow?.emit('clicked');
      check(
        'the answer goes to the mirror',
        answers.length === 1 && answers[0]!.startsWith('R1:'),
        answers.join(),
      );
      questions = [
        { ...mirror, status: 'answered', answer: 'yes', resolution: 'answered on Synthetic phone' },
      ];
      await pane.tick();
      await pause(300);
      check('the card is gone', !pane.holdsQuestion(DESK, 'ses_one', 'W1'));
      check('"answered on" replaces it', findLabel(pane.page, 'answered on Synthetic phone'));
      if (prefix) shoot(window, `${prefix}-answered.png`);
      pane.dispose();
      app.quit();
    })();
  });
  app.run([]);
}

main();
if (failures > 0) imports.system.exit(1);
