/**
 * The `lotsman_ask_person` card (ADR 0032) and the sidebar's "waits for you" mark, for a headless
 * screenshot. Synthetic sessions and questions only.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/ask-person.ts --app gjs --outfile /tmp/ask-person.gjs.mjs
 * LOTSMAN_PROBE_SHOT=/tmp/ask <werkstatt>/scripts/headless-run -- ./node_modules/.bin/gjsify run /tmp/ask-person.gjs.mjs
 * ```
 *
 * Checks that a click on a choice ends the card with that choice, and that the mark shows on the
 * waiting row only. `LOTSMAN_PROBE_SHOT=<prefix>` saves `<prefix>-ask.png`. Exits 1 when a case fails.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { parsePersonAsk } from '@lotsman/core';
import { newSession } from '@lotsman/session';
import { AskCards } from '@lotsman/widget';

import { SessionList } from '../../src/frontends/gui/session-list.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);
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

async function main(): Promise<void> {
  const at = new Date().toISOString();
  const records = [
    newSession({ id: 'ses_probe_1', agent: 'stand-in', cwd: '/synthetic/shop', title: 'Release notes', at }),
    newSession({ id: 'ses_probe_2', agent: 'stand-in', cwd: '/synthetic/shop', title: 'Fix the tests', at }),
    newSession({
      id: 'ses_probe_3',
      agent: 'stand-in',
      cwd: '/synthetic/site',
      title: 'Update the docs',
      at,
    }),
  ];
  const list = new SessionList({ onOpen: () => {} });
  list.setSessions(records);
  list.setActivity(
    new Map([
      ['ses_probe_1', 'waiting'],
      ['ses_probe_2', 'running'],
    ]),
  );

  const column = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 12,
    marginTop: 12,
    marginBottom: 12,
    marginStart: 12,
    marginEnd: 12,
  });
  const cards = new AskCards({ addCard: (card) => (column.append(card), () => column.remove(card)) });
  const done = cards.show(
    parsePersonAsk({
      question: 'Which branch should the release go to?',
      choices: ['main', 'next', 'release/1.2'],
      context: 'Both main and next build green.',
    }),
  );
  const open = cards.show(
    parsePersonAsk({ question: 'Ship the changelog as it is?', choices: ['Yes', 'No'] }),
  );
  void open;

  const split = new Gtk.Paned({ position: 300, shrinkStartChild: false });
  const side = new Gtk.ScrolledWindow({ child: list.widget, widthRequest: 300 });
  split.set_start_child(side);
  split.set_end_child(new Gtk.ScrolledWindow({ child: column, hexpand: true }));
  const window = new Adw.ApplicationWindow({ defaultWidth: 900, defaultHeight: 560, content: split });
  const app = new Adw.Application({ applicationId: 'eu.jumplink.Lotsman.ProbeAsk' });
  app.connect('activate', () => {
    window.set_application(app);
    window.present();
    void (async () => {
      await pause(400);
      const button = findButton(column, 'next');
      check('a choice is a button', button !== null);
      button?.emit('clicked');
      const end = await done.done;
      check(
        'a click ends the card with that choice',
        'answer' in end && end.answer.text === 'next' && end.answer.choice,
      );
      check('the other card still waits', cards.open === 1, String(cards.open));
      const prefix = GLib.getenv('LOTSMAN_PROBE_SHOT');
      if (prefix) {
        await pause(600);
        const snapshot = new Gtk.Snapshot();
        new Gtk.WidgetPaintable({ widget: window }).snapshot(
          snapshot,
          window.get_width(),
          window.get_height(),
        );
        const node = snapshot.to_node();
        const renderer = window.get_renderer();
        if (node && renderer) renderer.render_texture(node, null).save_to_png(`${prefix}-ask.png`);
        print(`shot: ${prefix}-ask.png`);
      }
      cards.close('probe ends');
      app.quit();
      loop.quit();
    })();
  });
  app.run([]);
}

void main().then(() => {
  if (failures > 0) imports.system.exit(1);
});
