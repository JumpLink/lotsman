/**
 * The viewer's page view in a window that gets shorter, as over an on-screen keyboard. Prints one line of JSON: where the
 * focused thing is, and how high the page is. No box and no scope: this is about the view alone.
 *
 * Its argument is the number of the case; without a case of that number it prints nothing. One case per process, like a
 * viewer: with `GDK_DEBUG=no-portals`, as in the box, a second view in one process has no size (WebKitGTK 2.54.5).
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';
import WebKit from 'gi://WebKit?version=6.0&optional';

import { htmlView } from '../../src/viewer/html-view.ts';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const lines = (n: number): string =>
  Array.from({ length: n }, (_, i) => `<p style="margin:8px 0">Line ${i}</p>`).join('');
const head = '<!doctype html><meta charset="utf-8"><style>body{margin:16px;font:16px/1.5 sans-serif}</style>';
const FIELD = '<input id="it" style="display:block;height:44px">';

/** What is in the page, and what has the focus in it. */
const CASES: Record<string, string> = {
  'a field at the end of a long page': `${head}${lines(40)}${FIELD}`,
  'a field low on the screen': `${head}${lines(14)}${FIELD}${lines(40)}`,
  'a field in a box that scrolls': `${head}<div style="height:calc(100vh - 40px);overflow:auto">${lines(30)}${FIELD}</div>`,
  'text to write in': `${head}${lines(14)}<div id="it" contenteditable style="min-height:44px">Hello</div>${lines(40)}`,
  'a field at the top': `${head}<input id="it" style="height:44px">${lines(40)}`,
  'a field the person scrolled away from': `${head}${lines(40)}${FIELD}${lines(40)}`,
  'nothing with the focus': `${head}${lines(14)}<p id="it" style="height:44px">Not a field</p>${lines(40)}`,
};
const ASK = `<script>
  addEventListener('message', ({ data }) => {
    const it = document.getElementById('it');
    if (data.focus && it.id !== '' && it.tagName !== 'P') { it.scrollIntoView({ block: 'end' }); it.focus(); }
    if (data.focus && it.tagName === 'P') it.scrollIntoView({ block: 'end' });
    if (data.top) scrollTo(0, 0);
    const { top, bottom } = it.getBoundingClientRect();
    parent.postMessage({ top: Math.round(top), bottom: Math.round(bottom), height: innerHeight, y: Math.round(scrollY) }, '*');
  });
</script>`;

interface Where {
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly y: number;
}

async function measure(name: string, html: string): Promise<void> {
  let where: Where | null = null;
  let isLoaded = false;
  const view = htmlView(WebKit!, html + ASK, (event) => {
    if (event.event === 'loaded') isLoaded = true;
    if (event.event === 'message') where = event.data as Where;
  });
  const window = new Adw.Window({
    content: view.widget as Gtk.Widget,
    defaultWidth: 360,
    defaultHeight: 684,
  });
  window.present();
  const ask = async (message: object): Promise<Where | null> => {
    where = null;
    view.receive(message);
    for (const end = Date.now() + 5000; where === null && Date.now() < end;) await sleep(10);
    return where;
  };
  for (const end = Date.now() + 15_000; !isLoaded && Date.now() < end;) await sleep(10);
  await ask({ focus: true });
  const before = await ask({ top: name.includes('scrolled away') });
  // As a keyboard comes: in one step, or in several.
  for (const height of [600, 500, 420, 384]) {
    window.set_default_size(360, height);
    await sleep(40);
  }
  await sleep(400);
  const after = await ask({});
  window.set_default_size(360, 684);
  await sleep(400);
  const back = await ask({});
  console.log(JSON.stringify({ name, before, after, back }));
  window.destroy();
}

const loop = GLib.MainLoop.new(null, false);
Adw.init();
void (async () => {
  if (!WebKit) throw new Error('no WebKitGTK');
  const one = Object.entries(CASES)[Number(process.argv[2])];
  if (one) await measure(...one);
})()
  .catch((error: unknown) => console.log(JSON.stringify({ error: String(error) })))
  .finally(() => loop.quit());
await loop.runAsync();
process.exit(0);
