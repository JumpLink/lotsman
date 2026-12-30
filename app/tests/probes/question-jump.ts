/**
 * The jump from the question list to a card (ADR 0034), on the real `TranscriptView`, `AskCards` and
 * `RemoteQuestionStrip`. Synthetic sessions and questions only.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/question-jump.ts --app gjs --outfile /tmp/question-jump.gjs.mjs
 * LOTSMAN_PROBE_SHOT=/tmp/jump <werkstatt>/scripts/headless-run --size 360x720 -- ./node_modules/.bin/gjsify run /tmp/question-jump.gjs.mjs
 * ```
 *
 * A local `lotsman_ask_person` question waits at the end of a long transcript the reader scrolled away
 * from. Checks that the strip shows it as a row with *Show* and no answer buttons, that *Show* scrolls the
 * card into the viewport and gives the focus to the card itself (not a button), and that a row whose card
 * is on screen is not repeated. `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-before.png` and
 * `<prefix>-after.png`; the layout follows the window width (stacked below 600 px). Exits 1 on a failure.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { parsePersonAsk, type Question, type QuestionTarget } from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';
import { AskCards } from '@lotsman/widget';

// Reached past the barrel on purpose, as in card-scroll.ts: the view is the chat's own.
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';
import { RemoteQuestionStrip } from '../../src/frontends/gui/remote-questions.ts';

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

function text(kind: 'user' | 'agent', index: number): TranscriptEntry {
  return {
    kind,
    text: `${kind === 'user' ? 'Synthetic prompt' : 'Synthetic answer'} ${index}. `.repeat(10),
    at: new Date(2026, 0, 1, 0, 0, index).toISOString(),
  };
}

const SESSION = 'ses_probe_jump';
const now = new Date();
const question: Question = {
  id: 'W1',
  user: 'window',
  task: 'window',
  kind: 'reply',
  sessionId: SESSION,
  action: null,
  text: 'Which branch should the release go to?',
  createdAt: new Date(now.getTime() - 5_000).toISOString(),
  expiresAt: new Date(now.getTime() + 3_600_000).toISOString(),
  status: 'open',
  answer: null,
  answeredAt: null,
  resolution: null,
};

function shoot(window: Gtk.Window, file: string): void {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget: window }).snapshot(snapshot, window.get_width(), window.get_height());
  const node = snapshot.to_node();
  const renderer = window.get_renderer();
  if (node && renderer) renderer.render_texture(node, null).save_to_png(file);
  print(`shot: ${file}`);
}

async function main(): Promise<void> {
  const view = new TranscriptView();
  view.setEntries(Array.from({ length: 16 }, (_unused, i) => text(i % 2 === 0 ? 'user' : 'agent', i)));
  const cards = new AskCards({ addCard: (card) => view.addCard(card) });
  const shown = cards.show(
    parsePersonAsk({
      question: question.text,
      choices: ['main', 'next'],
      context: 'Both branches build green.',
    }),
  );
  let cardOnScreen = false;
  const jumps: QuestionTarget[] = [];

  const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.ProbeJump' });
  const window = new Adw.ApplicationWindow({ defaultWidth: 360, defaultHeight: 720 });
  const strip = new RemoteQuestionStrip({
    host: { read: () => [question], answer: () => {} },
    window,
    application: () => null,
    here: 'Synthetic desk',
    jump: (target) => {
      jumps.push(target);
      view.revealCard(shown.card);
    },
    shown: () => cardOnScreen,
  });
  const narrow = (GLib.getenv('LOTSMAN_PROBE_WIDTH') ?? '360') === '360';
  const layout = new Gtk.Box({
    orientation: narrow ? Gtk.Orientation.VERTICAL : Gtk.Orientation.HORIZONTAL,
  });
  strip.widget.widthRequest = narrow ? -1 : 300;
  layout.append(strip.widget);
  view.widget.vexpand = true;
  view.widget.hexpand = true;
  layout.append(view.widget);
  window.content = layout;
  if (!narrow) window.set_default_size(1100, 720);

  app.connect('activate', () => {
    window.set_application(app);
    window.present();
    void (async () => {
      await pause(700);
      const adjustment = (view.scroller as Gtk.ScrolledWindow).get_vadjustment();
      adjustment.set_value(0);
      await pause(300);
      const show = findButton(strip.widget, 'Show');
      check('a local question is a row with Show', show !== null);
      check('the row has no answer buttons', findButton(strip.widget, 'Yes') === null);
      const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
      if (prefix) shoot(window, `${prefix}-before.png`);
      show?.emit('clicked');
      await pause(700);
      check(
        'Show jumps with the local target',
        jumps.length === 1 && jumps[0]!.device === null && jumps[0]!.question === 'W1',
        JSON.stringify(jumps),
      );
      const [ok, rect] = shown.card.compute_bounds(view.widget);
      const height = view.widget.get_height();
      check(
        'the card is inside the viewport',
        ok && rect.get_y() >= 0 && rect.get_y() < height,
        `card y ${ok ? rect.get_y() : '?'}, viewport ${height}`,
      );
      const focus = window.get_focus();
      check(
        'the card itself has the focus',
        focus === shown.card,
        focus ? focus.constructor.name : 'nothing',
      );
      if (prefix) shoot(window, `${prefix}-after.png`);
      cardOnScreen = true;
      strip.refresh();
      await pause(100);
      check('a row whose card is on screen is not repeated', !strip.widget.visible);
      cards.close('probe ends');
      app.quit();
    })();
  });
  // Not `run()`: the bundle has a top-level await, and `run()` would block the promise queue it runs in.
  await app.runAsync([]);
}

await main();
if (failures > 0) imports.system.exit(1);
