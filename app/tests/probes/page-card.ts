/**
 * The page of a fragment (ADR 0066) on its card, on the real `TranscriptView` and a desk whose pages are pretended:
 * no process, no WebKit. What `@lotsman/page` does is `packages/page/tests`.
 *
 * - `LOTSMAN_PROBE_WIDTH` (360) and `LOTSMAN_PROBE_HEIGHT` (900): the window.
 * - `LOTSMAN_PROBE_TEXT` (1): the text size, 1.5 for large text. `PROBE_DARK=1`: the dark style.
 * - `LOTSMAN_PROBE_SHOT=<folder>`: pictures of the states.
 * - `LOTSMAN_PROBE_LOCALE=<dir>`: with the catalogues in this folder (German: `LANGUAGE=de LC_ALL=de_DE.UTF-8`).
 *
 * Cases: nothing opens by itself; one press opens one page and the button keeps the focus; how it ended stands on the
 * card; what a page says lands in the entry of its chat, behind the person's words, and is never sent; a page of another device is fetched first, and the
 * pressed button says so; without a box, without a way to the other device and without the page there is a reason and no button that does nothing; names
 * for a screen reader; 44 px to press; the window never gets wider; nothing is drawn while it rests. Exits 1 when a
 * case fails.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/page-card.ts --app gjs --outfile /tmp/pc.gjs.mjs
 * <werkstatt>/scripts/headless-run --size 900x1200 -- gjs -m /tmp/pc.gjs.mjs
 * ```
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  checkFragment,
  fragmentText,
  PageDesk,
  standInCommand,
  type CardPage,
  type ChatPages,
  type PageCalls,
} from '@lotsman/core';
import { newSession, type TranscriptEntry } from '@lotsman/session';

import { RemotePages } from '../../src/core/remote-pages.ts';

// Reached past the barrel on purpose: the probe measures the view itself.
import { LotsmanChat } from '../../../packages/widget/src/chat.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { initWidgetI18n } from '../../../packages/widget/src/i18n.ts';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';

Adw.init();
installWidgetCss();
if (GLib.getenv('PROBE_DARK') === '1')
  Adw.StyleManager.get_default().colorScheme = Adw.ColorScheme.FORCE_DARK;
Gtk.Settings.get_default()!.gtkXftDpi = Math.round(
  96 * 1024 * Number(GLib.getenv('LOTSMAN_PROBE_TEXT') ?? '1'),
);
const LOCALE = GLib.getenv('LOTSMAN_PROBE_LOCALE');
if (LOCALE) initWidgetI18n(LOCALE);
const WIDTH = Number(GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360');
const HEIGHT = Number(GLib.getenv('LOTSMAN_PROBE_HEIGHT') ?? '900');
const SHOTS = GLib.getenv('LOTSMAN_PROBE_SHOT');
const AT = '2026-12-01T10:00:00.000Z';
const loop = new GLib.MainLoop(null, false);

let failures = 0;
function check(name: string, ok: boolean, detail: unknown): void {
  print(`${ok ? 'ok     ' : 'FAILED '} ${name}: ${String(detail)}`);
  if (!ok) failures += 1;
}
const pause = (ms: number): Promise<void> =>
  new Promise((resolve) =>
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => (resolve(), GLib.SOURCE_REMOVE)),
  );
function* descendants(root: Gtk.Widget): Generator<Gtk.Widget> {
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    yield child;
    yield* descendants(child);
  }
}

const say = (text: string): TranscriptEntry => ({ kind: 'agent', text, at: AT });
const NAME = 'a'.repeat(32);
/** `kept`: the page could be kept. */
function show(id: string, title: string, blocks: object[] = [], kept = true): TranscriptEntry {
  const summary = 'The attic is the cheapest. The page compares all rooms and lets you change the nights.';
  const value = { title, summary, blocks: [...blocks, { kind: 'page', html: '<p>x' }] };
  const checked = checkFragment(value, { pages: true });
  if (!checked.ok) throw new Error(checked.problems.join('\n'));
  const { fragment } = checked;
  return {
    kind: 'agent',
    text: `\n\n${fragmentText(fragment)}\n\n`,
    at: AT,
    toolCallId: id,
    fragment: { id, data: fragment, ...(kept ? { page: NAME } : {}) },
  };
}

function desk(why: string | null = null) {
  const opened: { page: CardPage; calls: PageCalls; end: (note: string | null) => void }[] = [];
  const pages = new PageDesk({
    why: () => why,
    read: () => '<p>x',
    open: (page, _html, calls) => {
      let end: (note: string | null) => void = () => undefined;
      const ended = new Promise<string | null>((resolve) => (end = resolve));
      opened.push({ page, calls, end });
      return { ended, close: () => end(null) };
    },
  });
  return { pages, opened };
}

async function stage(entries: readonly TranscriptEntry[], pages?: ChatPages) {
  const view = new TranscriptView(pages ? { pages: { desk: pages, session: () => 'ses_fixture' } } : {});
  view.setAgentName('Agent');
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: HEIGHT, content: view.widget });
  window.present();
  view.setEntries(entries);
  await pause(600);
  const buttons = (): Gtk.Button[] =>
    [...descendants(view.widget)].filter(
      (each): each is Gtk.Button =>
        each instanceof Gtk.Button && each.has_css_class('lotsman-fragment-button') && each.get_mapped(),
    );
  const words = (each: Gtk.Button): string => each.label ?? (each.child as Gtk.Label).label;
  const says = (text: string): number =>
    [...descendants(view.widget)].filter(
      (each) => each instanceof Gtk.Label && each.get_mapped() && each.label.includes(text),
    ).length;
  return { view, window, buttons, words, says };
}

/** 1.5 s without a frame, once the scroll bar has faded out. */
async function rests(window: Gtk.Window): Promise<boolean> {
  let frames = 0;
  window.get_frame_clock()?.connect('after-paint', () => void frames++);
  for (let round = 0; round < 6; round++) {
    frames = 0;
    await pause(1500);
    if (frames === 0) return true;
  }
  return false;
}

function shoot(window: Gtk.Window, name: string): void {
  if (!SHOTS) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  if (node) window.get_renderer()?.render_texture(node, null).save_to_png(`${SHOTS}/${name}.png`);
}

async function opening(): Promise<void> {
  const { pages, opened } = desk();
  const figures = {
    kind: 'figures',
    items: [
      { label: 'Harbour view', value: '240 €' },
      { label: 'Attic', value: '195 €' },
    ],
  };
  const { view, window, buttons, words, says } = await stage(
    [
      say('I compared three rooms in the same street.'),
      show('p1', 'The rooms side by side', [figures]),
      show('p2', 'The way there, hour by hour'),
      show('p3', 'What to pack'),
    ],
    pages,
  );
  check(
    'nothing opens by itself',
    opened.length === 0 && buttons().length === 6,
    buttons().map(words).join(' · '),
  );
  check('no button takes the focus', !buttons().includes(window.focusWidget as Gtk.Button), 'none');
  const small = buttons().filter((each) => {
    const [, area] = each.compute_bounds(view.widget);
    return area.get_width() < 44 || area.get_height() < 44;
  });
  check('a button is 44 px to press', small.length === 0, small.length);
  const [, , second, , third] = buttons();
  const before = words(second!);
  second!.grab_focus();
  second!.emit('clicked');
  second!.emit('clicked');
  check('one press opens one page', opened.length === 1 && opened[0]!.page.fragment === 'p2', opened.length);
  check(
    'the button says so and keeps the focus',
    words(second!) !== before && window.focusWidget === second,
    words(second!),
  );
  third!.emit('clicked');
  opened[1]!.end('The page was closed because it used too much memory.');
  await pause(100);
  check(
    'how it ended stands on its card alone',
    says('too much memory') === 1 && words(third!) === before,
    words(third!),
  );
  shoot(window, 'states');
  check('the window keeps its width', window.get_width() === WIDTH, `${window.get_width()} px`);
  opened[0]!.end(null);
  await pause(100);
  check('one the person closed can be opened again', words(second!) === before, words(second!));
  // The rows are built again: what the desk knows is on them.
  view.setEntries([show('p3', 'What to pack')]);
  await pause(300);
  check('a reason stays when the row is built again', says('too much memory') === 1, says('too much memory'));
  check('nothing is drawn while it rests', await rests(window), 'still');
  window.destroy();
  view.release();
}

/** In a real chat, whose agent would be the stand-in: it is never started. */
async function talking(): Promise<void> {
  const { pages, opened } = desk();
  const stored: TranscriptEntry[] = [];
  const chat = new LotsmanChat({
    agent: standInCommand('/nonexistent/agent.mjs'),
    newChat: null,
    pages,
    appendTurns: (_id, entries) => void stored.push(...entries),
  });
  const window = new Adw.Window({ defaultWidth: WIDTH, defaultHeight: HEIGHT, content: chat });
  window.present();
  const session = (id: string) => ({
    ...newSession({ id, agent: 'claude', cwd: GLib.get_tmp_dir(), at: AT }),
    turns: [show('p1', 'The rooms side by side')],
  });
  chat.open(session('ses_fixture_a'));
  await pause(600);
  const button = [...descendants(chat)].find((each) => each.has_css_class('lotsman-fragment-button'));
  (button as Gtk.Button).emit('clicked');
  const { calls, page } = opened[0]!;
  check('the page belongs to the session on screen', page.session === 'ses_fixture_a', page.session);
  chat.startDraft('Please wait with the train.');
  calls.say('The attic, two nights');
  calls.say('The attic, three nights');
  const wanted = 'Please wait with the train.\n\nThe attic, three nights';
  check('its words stand behind the person’s, once', chat.unsent === wanted, JSON.stringify(chat.unsent));
  await pause(300);
  shoot(window, 'said');
  check('the window keeps its width with the hint', window.get_width() === WIDTH, `${window.get_width()} px`);
  calls.say('x'.repeat(8_001));
  await pause(100);
  check('nor does the one about too many words', window.get_width() === WIDTH, `${window.get_width()} px`);
  check('too many words change nothing', chat.unsent === wanted, chat.unsent.length);
  check('nothing was sent', stored.length === 0 && !chat.turnRunning && chat.queued === 0, stored.length);
  chat.open(session('ses_fixture_b'));
  calls.say('Nobody sees this chat');
  const asks = calls.mayAsk();
  check('another chat on screen hears nothing', chat.unsent === wanted && !asks, `asks: ${asks}`);
  check(
    'and its card is no open one',
    pages.state({ session: 'ses_fixture_b', fragment: 'p1' }).kind === 'closed',
    'closed',
  );
  chat.open(session('ses_fixture_a'));
  window.content = null;
  check('nor does one that is out of sight', !calls.mayAsk(), 'no');
  window.destroy();
  await chat.shutdown();
  check('the page outlives its chat', pages.size === 1, pages.size);
  chat.release();
  pages.close();
}

/** A chat of another device: the way to it is pretended, and answers when the case says so. */
async function elsewhere(): Promise<void> {
  const { pages, opened } = desk();
  const asked: { answer: (piece: unknown) => void; fail: (code: string) => void }[] = [];
  const remote = new RemotePages(pages, {
    readPagePiece: () =>
      new Promise((answer, reject) => {
        asked.push({ answer, fail: (code) => reject(Object.assign(new Error('no'), { code })) });
      }),
  });
  remote.update([{ id: 'd1', name: 'Test Desktop', sessions: [{ id: 'ses_fixture' }] }]);
  const there = remote.on('d1');
  there.listen({ shows: () => true, say: () => undefined });
  const { view, window, buttons, words, says } = await stage(
    [
      show('p1', 'The rooms side by side'),
      show('p2', 'The way there, hour by hour'),
      show('p3', 'What to pack'),
    ],
    there,
  );
  const [open, save, second, , third] = buttons();
  const [toOpen, toSave] = [words(open!), words(save!)];
  check('nothing is fetched before the person presses', asked.length === 0, asked.length);
  open!.grab_focus();
  open!.emit('clicked');
  open!.emit('clicked');
  save!.emit('clicked');
  save!.emit('clicked');
  await pause(200);
  check('one press fetches once, and saving once', asked.length === 2, asked.length);
  check(
    'the pressed buttons say so and the first keeps the focus',
    words(open!) !== toOpen && words(save!) !== toSave && window.focusWidget === open,
    `${words(open!)} · ${words(save!)}`,
  );
  check('loading draws nothing', await rests(window), 'still');
  second!.emit('clicked');
  third!.emit('clicked');
  asked[2]!.fail('unknown-method');
  asked[3]!.fail('closed');
  await pause(100);
  check(
    'an old version and a break each have their sentence',
    says('Test Desktop') === 2,
    says('Test Desktop'),
  );
  shoot(window, 'from-there');
  check('the window keeps its width with them', window.get_width() === WIDTH, `${window.get_width()} px`);
  const html = '<p>x';
  asked[0]!.answer({ size: 4, at: 0, data: GLib.base64_encode(new TextEncoder().encode(html)) });
  asked[1]!.fail('forbidden');
  await pause(100);
  // Not the page the card is named after: it is not opened, and the card says so.
  check('what is not that page is not opened', opened.length === 0, opened.length);
  check('both can be pressed again', words(open!) === toOpen && words(save!) === toSave, words(open!));
  check('each has its sentence', says('Test Desktop') === 3, says('Test Desktop'));
  check('the window still keeps its width', window.get_width() === WIDTH, `${window.get_width()} px`);
  shoot(window, 'from-there-refused');
  window.destroy();
  view.release();
}

async function cannot(): Promise<void> {
  const why = 'Pages cannot be opened on this system yet.';
  const box = await stage([say('Here:'), show('p1', 'The rooms side by side')], desk(why).pages);
  check(
    'without a box: the reason, and saving',
    box.says(why) === 1 && box.buttons().length === 1,
    box.buttons().map(box.words),
  );
  shoot(box.window, 'no-box');
  box.window.destroy();
  const away = await stage([say('Here:'), show('p1', 'The rooms side by side')]);
  check(
    'without a way to the other device: a reason and no button',
    away.buttons().length === 0,
    away.buttons().length,
  );
  shoot(away.window, 'other-device');
  away.window.destroy();
  const lost = await stage([say('Here:'), show('p1', 'W'.repeat(100), [], false)], desk().pages);
  check('one that was not kept: the same', lost.buttons().length === 0, lost.buttons().length);
  check(
    'the window keeps its width with long words',
    lost.window.get_width() === WIDTH,
    lost.window.get_width(),
  );
  lost.window.destroy();
}

opening()
  .then(talking)
  .then(elsewhere)
  .then(cannot)
  .catch((error: unknown) => check('the probe ran', false, error instanceof Error ? error.stack : error))
  .finally(() => loop.quit());
await loop.runAsync();
print(failures === 0 ? 'all cases ok' : `${failures} FAILED`);
imports.system.exit(failures === 0 ? 0 : 1);
