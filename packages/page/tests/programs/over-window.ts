/**
 * A host with a window that opens a page over it, and a person who answers. Prints one JSON object per case.
 * Arguments: the viewer, and one of `yes`, `no`, `again`, `unseen`, `closed`, `look`.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { openPageOver } from '@lotsman/page/window';

const [viewer, how] = process.argv.slice(2);
const ADDRESS = `https://example.org/a?b=c&long=${'word'.repeat(20)}`;
const html = `<!doctype html><p>Asks by itself</p><script>
  const send = (data) => parent.postMessage(data, '*');
  const link = () => send({ method: 'ui/open-link', params: { url: '${ADDRESS}' } });
  link(); setInterval(link, 200);
  send({ method: 'ui/message', params: { role: 'user', content: [{ type: 'text', text: 'Go on' }] } });
</script>`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const all = (widget: Gtk.Widget): Gtk.Widget[] => {
  const found = [widget];
  for (let child = widget.get_first_child(); child; child = child.get_next_sibling())
    found.push(...all(child));
  return found;
};

async function run(): Promise<void> {
  Adw.init();
  const window = new Adw.Window({ title: 'A host', defaultWidth: 360, defaultHeight: 400 });
  window.present();
  await sleep(200);
  const said: string[] = [];
  const opened: string[] = [];
  const page = openPageOver(window, {
    viewer: viewer!,
    page: { html, title: 'A test page', madeBy: 'Made by a test' },
    onSay: (text) => said.push(text),
    mayAsk: () => how !== 'unseen',
    openAddress: (address) => opened.push(address),
  });
  let end: unknown = null;
  void page.ended.then((one) => (end = one));

  const question = (): Gtk.Window | null => {
    const tops = Gtk.Window.get_toplevels();
    for (let i = 0; i < tops.get_n_items(); i++) {
      const top = tops.get_item(i) as Gtk.Window;
      if (top !== window && top.visible) return top;
    }
    return null;
  };
  const appears = async (withinMs: number): Promise<Gtk.Window | null> => {
    for (const until = Date.now() + withinMs; Date.now() < until && end === null; await sleep(20))
      if (question()) return question();
    return null;
  };
  const buttons = (top: Gtk.Window): Gtk.Button[] =>
    all(top).filter((one): one is Gtk.Button => one instanceof Gtk.Button && one.label !== null);
  const answer = async (word: string): Promise<Record<string, unknown> | null> => {
    const top = await appears(20_000);
    if (!top) return null;
    const press = buttons(top).find((one) => one.label === word)!;
    const wasAwake = buttons(top).find((one) => one.label === 'Open')!.sensitive;
    const words = all(top).flatMap((one) => (one instanceof Gtk.Label ? [one.label] : []));
    await sleep(800);
    const width = top.get_width();
    // Pango may not add a character of its own: what is shown is what is opened.
    const shown = all(top).find((one) => one instanceof Gtk.Label && one.label === ADDRESS) as Gtk.Label;
    const lines = shown.get_layout().get_line_count();
    const hyphens = !/insert-hyphens (false|0)/.test(shown.attributes?.to_string() ?? '');
    press.emit('clicked');
    return { wasAwake, words, width, lines, hyphens, focus: top.focusWidget === buttons(top)[0] };
  };

  const seen: unknown[] = [];
  if (how === 'yes') seen.push(await answer('Open'));
  else if (how === 'no') seen.push(await answer('Cancel'));
  else if (how === 'again') {
    for (let i = 0; i < 3; i++) seen.push(await answer('Cancel'));
    seen.push(await appears(1500));
  } else if (how === 'unseen') {
    for (const until = Date.now() + 20_000; said.length === 0 && Date.now() < until;) await sleep(20);
    seen.push(await appears(1500));
  } else {
    await appears(20_000);
    // For a picture. Whoever takes it ends this.
    if (how === 'look') await sleep(40_000);
  }
  const isAsked = question() !== null;
  page.close();
  await page.ended;
  await sleep(50);
  console.log(JSON.stringify({ seen, said, opened, isAsked, isLeft: question() !== null, end }));
}

const loop = GLib.MainLoop.new(null, false);
void run()
  .catch((error: unknown) => console.log(JSON.stringify({ error: String(error) })))
  .finally(() => loop.quit());
await loop.runAsync();
process.exit(0);
