/**
 * A page and its question about a link on a small screen (ADR 0066), with the real box: everything has to fit, also in
 * German, with large text and with the phone on its side.
 *
 *   gjsify run i18n:compile && gjsify run build:page-viewer
 *   gjsify build tests/probes/page-small.ts --app gjs --outfile dist/page-small.gjs.mjs
 *   LANGUAGE=de LC_ALL=de_DE.UTF-8 LOTSMAN_PROBE_LOCALE=$PWD/dist/locale PROBE_TEXT=2 <werkstatt>/scripts/headless-run --size 360x740 -- gjsify run dist/page-small.gjs.mjs
 *
 * `PROBE_STAY=<ms>` leaves the question up for a picture. Exits 1 on a failed check.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Graphene from '@girs/graphene-1.0';
import Gtk from '@girs/gtk-4.0';

import { madeByText } from '@lotsman/page';
import { openPageOver, screenOf } from '@lotsman/page/window';

import { initWidgetI18n } from '../../../packages/widget/src/i18n.ts';
import { viewerFile } from '../../src/frontends/gui/pages.ts';

const ADDRESS = `https://example.org/plans?from=page&long=${'word'.repeat(60)}`;
const html = `<!doctype html><meta charset="utf-8"><style>body{font:16px/1.5 system-ui;margin:1rem;color-scheme:light dark}</style>
<h1>Two plans</h1><p>A page on a small screen.</p><script>
  const send = (method, params) => parent.postMessage({ method, params }, '*');
  setTimeout(() => {
    send('ui/message', { content: [{ type: 'text', text: innerWidth + ' ' + innerHeight }] });
    send('ui/open-link', { url: '${ADDRESS}' });
  }, 800);
</script>`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const check = (isRight: boolean, text: string): void => {
  console.log(`${isRight ? 'ok  ' : 'FAIL'} ${text}`);
  if (!isRight) failed += 1;
};
const all = (widget: Gtk.Widget): Gtk.Widget[] => {
  const found = [widget];
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    found.push(...all(child));
  return found;
};

async function run(): Promise<void> {
  const locale = process.env['LOTSMAN_PROBE_LOCALE'];
  if (locale) initWidgetI18n(locale);
  Adw.init();
  const text = Number(process.env['PROBE_TEXT'] ?? 1);
  Gtk.Settings.get_default()!.gtkXftDpi = Math.round(96 * 1024 * text);
  const window = new Adw.Window({ title: 'A host', defaultWidth: 360, defaultHeight: 400 });
  window.present();
  window.maximize();
  await sleep(400);
  const screen = screenOf(window)!;
  let size = '';
  const page = openPageOver(window, {
    viewer: viewerFile(),
    page: { html, title: 'Two plans', madeBy: madeByText('opencode'), appId: 'eu.jumplink.Lotsman.Devel' },
    onSay: (said) => (size = said),
    mayAsk: () => true,
    openAddress: () => check(false, 'an address was opened'),
  });
  const question = (): Gtk.Window | null => {
    const tops = Gtk.Window.get_toplevels();
    for (let i = 0; i < tops.get_n_items(); i++) {
      const top = tops.get_item(i) as Gtk.Window;
      if (top !== window && top.visible) return top;
    }
    return null;
  };
  for (const end = Date.now() + 20_000; !question() && Date.now() < end;) await sleep(50);
  await sleep(1000);
  const [width = 0, height = 0] = size.split(' ').map(Number);
  check(
    width === screen.width && height > screen.height - 80,
    `the page fills the screen (${width} x ${height})`,
  );
  const top = question();
  if (!top) {
    check(false, 'there is a question');
    return;
  }
  const [wide, high] = [top.get_width(), top.get_height()];
  check(wide <= screen.width && high <= screen.height, `the question fits: ${wide} x ${high}`);
  const buttons = all(top).filter(
    (one): one is Gtk.Button => one instanceof Gtk.Button && one.label !== null,
  );
  check(buttons.length === 2, 'it has two answers');
  for (const button of buttons) {
    const [, at] = button.compute_bounds(top) as [boolean, Graphene.Rect];
    const isIn =
      at.get_x() >= 0 &&
      at.get_y() >= 0 &&
      at.get_x() + at.get_width() <= wide &&
      at.get_y() + at.get_height() <= high;
    const label = all(button).find((one): one is Gtk.Label => one instanceof Gtk.Label)!;
    check(
      isIn && at.get_height() >= 44,
      `"${button.label}" is in sight, ${Math.round(at.get_width())} x ${Math.round(at.get_height())}`,
    );
    check(!label.get_layout().is_ellipsized(), 'with its whole word');
  }
  const words = all(top).filter((one): one is Gtk.Label => one instanceof Gtk.Label && one.label.length > 0);
  check(
    words.every((one) => one.get_width() <= wide),
    'no line is wider than the window',
  );
  check(
    words.some((one) => one.label === ADDRESS),
    'the whole address is in it',
  );
  await sleep(Number(process.env['PROBE_STAY'] ?? 0));
  buttons[0]!.emit('clicked');
  page.close();
  await page.ended;
}

const loop = GLib.MainLoop.new(null, false);
void run()
  .catch((error: unknown) => check(false, String(error)))
  .finally(() => loop.quit());
await loop.runAsync();
console.log(failed === 0 ? 'all cases ok' : `${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
