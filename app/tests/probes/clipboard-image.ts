/**
 * A picture from the clipboard into a message, in a real GTK tree and on both bars
 * ([ADR 0028](../../../docs/adr/0028-images-in-a-prompt.md)): a PNG is put on the clipboard of the
 * private compositor, pasted through the entry's menu and through Ctrl+V, shown as a chip, removed,
 * sent to a fixture agent as an `image` content block and drawn in the transcript as a thumbnail.
 *
 * **What this cannot show: the finger.** The virtual seat of a headless mutter has a pointer and a
 * keyboard and no touch device, so the touch-only long press that opens the menu never fires here.
 * The probe opens the menu with the real Menu key, then the way that gesture does (`openEntryMenu`),
 * and takes it from there with the real pointer. It also holds the pointer down on the entry and
 * expects **no** menu: the gesture is the finger's, a held mouse button selects text. The press
 * itself is checked on a phone, by hand.
 *
 * **And not a second keyboard layout.** The private compositor has one keymap. What is checked is
 * that the paste arrives through the text view's own `paste-clipboard` signal, which is where GTK
 * delivers Ctrl+V and Shift+Insert on any layout, by the real chords and by the signal itself.
 *
 * **The catalogue is bound, as in the app.** This probe imports the composer past the barrel, so
 * nothing registered a translator and every row of ours was English beside GTK's translated ones:
 * what looked like an untranslated "Paste image" in the first German screenshots was the probe.
 * Run it with `LANGUAGE=de GJSIFY_LOCALE_DIR=$PWD/app/dist/locale` after `i18n:compile` and it
 * fails when the row is not in German.
 *
 * Run under a private compositor, never the real desktop:
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/clipboard-image.ts --app gjs --outfile /tmp/clipboard-image.gjs.mjs
 * LOTSMAN_PROBE_SHOTS=/tmp/shots LOTSMAN_PROBE_INPUT=<werkstatt>/scripts/lib/headless-input.js \
 *   <werkstatt>/scripts/headless-run --size 360x740 -- ./node_modules/.bin/gjsify run /tmp/clipboard-image.gjs.mjs
 * ```
 *
 * Every fixture is synthetic: the pictures are generated here. Exits 1 when an expectation fails.
 */
// First: binds both gettext domains and registers the library's translator, before any label is built.
import '../../src/i18n-gettext.ts';

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import GdkPixbuf from '@girs/gdkpixbuf-2.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { AcpClient } from '@lotsman/acp/client';
import {
  AgentSession,
  agentStatus,
  _,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_EDGE,
  IMAGES_HELD_MAX_BYTES,
  IMAGES_REFUSED_PREFIX,
  OPENCODE_COMMAND,
  PASTE_HOLD_MS,
  PREVIEW_MAX_EDGE,
  type PromptImage,
} from '@lotsman/core';
import type { TranscriptEntry } from '@lotsman/session';

// Reached past the barrel on purpose: the composer is the widget's own, and a host never constructs one.
import { Composer } from '../../../packages/widget/src/composer.ts';
import { ConfigRow } from '../../../packages/widget/src/config-row.ts';
import { installWidgetCss } from '../../../packages/widget/src/css.ts';
import { readClipboardImage } from '../../../packages/widget/src/image-attachment.ts';
import { loadPriel, usePriel } from '../../../packages/widget/src/message-bar.ts';
import { TranscriptView } from '../../../packages/widget/src/transcript-view.ts';
import { FixtureAgent } from '../support/fixture-agent.ts';
import { calibratePointer, centreOf, paintWindow, pointerDo, pointerInput } from './lib/pointer.ts';

Adw.init();
const loop = new GLib.MainLoop(null, false);

let failed = false;
let where = 'start';
function fail(message: string): void {
  failed = true;
  console.log(`FAIL [${where}]: ${message}`);
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });

async function waitFor(done: () => boolean, ms: number): Promise<boolean> {
  for (let i = 0; i < ms / 20 && !done(); i++) await sleep(20);
  return done();
}

function find<T extends Gtk.Widget>(root: Gtk.Widget, match: (widget: Gtk.Widget) => widget is T): T | null {
  if (match(root)) return root;
  for (let child = root.get_first_child(); child; child = child.get_next_sibling()) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
}

function findAll<T extends Gtk.Widget>(root: Gtk.Widget, match: (widget: Gtk.Widget) => widget is T): T[] {
  const out: T[] = match(root) ? [root] : [];
  for (let child = root.get_first_child(); child; child = child.get_next_sibling())
    out.push(...findAll(child, match));
  return out;
}

const SHOTS = GLib.getenv('LOTSMAN_PROBE_SHOTS');
const SEND = 'go-up-symbolic';
const CTRL_L = '0xffe3';
const KEY_V = '0x76';
const SHIFT_L = '0xffe1';
const KEY_INSERT = '0xff63';
const KEY_MENU = '0xff67';
const PASTE_IMAGE = _('Paste image');
const GERMAN = (GLib.getenv('LANGUAGE') ?? GLib.getenv('LANG') ?? '').startsWith('de');
const SESSION = { id: 'ses_fixture_0001', cwd: '/fixture' };

function shot(window: Gtk.Window, name: string): void {
  if (SHOTS && !paintWindow(window, `${SHOTS}/${name}.png`)) fail(`no picture for ${name}`);
}

/** A popover is its own surface and is not in the window's picture: painted on its own. */
function shotOf(widget: Gtk.Widget, name: string): void {
  if (!SHOTS) return;
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget }).snapshot(snapshot, widget.get_width(), widget.get_height());
  const node = snapshot.to_node();
  const renderer = widget.get_native()?.get_renderer();
  if (!node || !renderer) return fail(`no picture for ${name}`);
  renderer.render_texture(node, null).save_to_png(`${SHOTS}/${name}.png`);
}

// ── Synthetic pictures ──────────────────────────────────────────────────────────────────────────

/** A drawing of flat bands: compresses like a screenshot of text. */
function bands(width: number, height: number): GdkPixbuf.Pixbuf {
  const pixbuf = GdkPixbuf.Pixbuf.new(GdkPixbuf.Colorspace.RGB, true, 8, width, height);
  pixbuf.fill(0x3584e4ff);
  const colours = [0xf6d32dff, 0x33d17aff, 0xe01b24ff, 0xffffff00];
  colours.forEach((colour, i) => {
    const band = pixbuf.new_subpixbuf(0, Math.floor((height * (i + 1)) / 6), width, Math.floor(height / 8));
    band.fill(colour);
  });
  return pixbuf;
}

/** Noise: what a PNG cannot compress, so it stands in for a screenshot of a photo. */
function noise(width: number, height: number): GdkPixbuf.Pixbuf {
  const data = new Uint8Array(width * height * 3);
  let seed = 0x2f6e2b1;
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  return GdkPixbuf.Pixbuf.new_from_bytes(
    new GLib.Bytes(data),
    GdkPixbuf.Colorspace.RGB,
    false,
    8,
    width,
    height,
    width * 3,
  );
}

function pngOf(pixbuf: GdkPixbuf.Pixbuf): GLib.Bytes {
  const [ok, bytes] = pixbuf.save_to_bufferv('png', [], []);
  if (!ok) throw new Error('the synthetic picture could not be encoded');
  return new GLib.Bytes(bytes);
}

/** `image/png` on the clipboard, which is what a screenshot tool leaves there. */
function copyPicture(clipboard: Gdk.Clipboard, pixbuf: GdkPixbuf.Pixbuf): void {
  clipboard.set_content(Gdk.ContentProvider.new_for_bytes('image/png', pngOf(pixbuf)));
}

function copyText(clipboard: Gdk.Clipboard, text: string): void {
  clipboard.set_content(
    Gdk.ContentProvider.new_for_bytes(
      'text/plain;charset=utf-8',
      new GLib.Bytes(new TextEncoder().encode(text)),
    ),
  );
}

// ── One bar ─────────────────────────────────────────────────────────────────────────────────────

function sendButton(composer: Composer, native: boolean): Gtk.Button | null {
  if (native) {
    const bar = find(composer.widget, (w): w is Gtk.Widget => w.get_css_name() === 'composer-bar');
    const buttons = bar
      ? findAll(bar, (w): w is Gtk.Button => w instanceof Gtk.Button && w.has_css_class('image-button'))
      : [];
    return buttons.at(-1) ?? null;
  }
  return find(
    composer.widget,
    (w): w is Gtk.Button => w instanceof Gtk.Button && w.get_mapped() && w.iconName === SEND,
  );
}

const pictures = (root: Gtk.Widget, cssClass: string): Gtk.Picture[] =>
  findAll(
    root,
    (w): w is Gtk.Picture => w instanceof Gtk.Picture && w.has_css_class(cssClass) && w.get_mapped(),
  );

async function check(native: boolean): Promise<void> {
  const bar = native ? 'priel' : 'fallback';
  where = bar;

  const agent = new FixtureAgent();
  const entries: TranscriptEntry[] = [];
  const notices: string[] = [];
  const transcript = new TranscriptView();
  const session = new AgentSession({
    command: OPENCODE_COMMAND,
    events: {
      onSnapshot: () => {},
      onEntries: (batch) => {
        entries.push(...batch);
        transcript.appendEntries(batch);
      },
      onNotice: () => {},
    },
    create: () => {},
    open: async (options) => {
      const client = new AcpClient({ transport: agent.transport, gate: options.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
    },
  });
  session.bind(SESSION);

  const composer: Composer = new Composer({
    onSend: (text, images) => {
      composer.clearDraft();
      void session.prompt(text, [...images]);
    },
    onStop: () => {},
    acceptsImages: () => session.acceptsImages,
    onNotice: (text) => void notices.push(text),
    input: {
      state: 'idle',
      agent: agentStatus({ status: 'attached', name: 'Probe' }),
      sessionId: SESSION.id,
    },
    config: new ConfigRow({ onSelect: () => {} }),
  });
  const page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  transcript.widget.set_vexpand(true);
  page.append(transcript.widget);
  page.append(composer.widget);
  const window = new Adw.Window({ content: page, defaultWidth: 360, defaultHeight: 640 });
  window.present();
  await sleep(400);

  // First, and before anything is copied: a compositor takes a selection only from the window that
  // has the focus, and a headless GNOME Shell starts in its overview. A picture copied before this
  // was on the clipboard for one main loop turn and then gone (measured 2026-12-11).
  const usePointer = pointerInput !== null && (await calibratePointer(window));
  if (!usePointer)
    console.log(`skip [${bar}]: the real pointer and keyboard (LOTSMAN_PROBE_INPUT is not set)`);

  const clipboard = window.get_clipboard();
  const entry = composer.entryView;
  if (!entry) return fail('the bar has no text view to paste into');

  // Nothing attached, text on the clipboard: no strip, no offer, and GTK's own paste is untouched.
  copyText(clipboard, 'plain words');
  await sleep(200);
  const emptyHeight = composer.widget.get_height();
  if (composer.clipboardHasImage) fail('text on the clipboard counted as a picture');
  if (composer.imageStrip.get_mapped()) fail('the strip shows with nothing attached');
  if (await composer.pasteImage()) fail('a paste attached a picture from a clipboard that has none');
  shot(window, `${bar}-1-empty`);

  // A picture on the clipboard: the entry's menu offers it.
  copyPicture(clipboard, bands(720, 1480));
  await sleep(300);
  if (!(await waitFor(() => composer.clipboardHasImage, 2000)))
    return fail('a PNG on the clipboard was not seen as a picture');

  const item = (): Gtk.Widget | null =>
    find(entry, (w): w is Gtk.Widget => {
      if (!w.get_mapped() || w.get_css_name() !== 'modelbutton') return false;
      return (w as unknown as { text?: string }).text === PASTE_IMAGE;
    });
  const closeMenu = async (): Promise<void> => {
    const open = item()?.get_ancestor(Gtk.Popover.$gtype);
    if (open instanceof Gtk.Popover) open.popdown();
    await waitFor(() => item() === null, 1000);
  };
  // A German run reads the row in German: an English one here is a row that was never translated.
  if (GERMAN && PASTE_IMAGE === 'Paste image')
    fail('the catalogue is not bound: "Paste image" is English in a German run');

  if (usePointer) {
    // A held mouse button is not the long press: that gesture is the finger's, and a mouse selects.
    await pointerDo('hold', ...centreOf(entry, window), 900);
    await sleep(300);
    if (item() !== null) {
      fail('holding the mouse button opened the entry menu');
      await closeMenu();
    }
    // The Menu key opens the same menu a long press does, with a real key.
    await pointerDo('key', KEY_MENU);
    if (!(await waitFor(() => item() !== null, 2000))) fail('the Menu key showed no "Paste image"');
    await closeMenu();
  }

  composer.openEntryMenu();
  if (!(await waitFor(() => item() !== null, 2000))) {
    const seen = findAll(
      entry,
      (w): w is Gtk.Widget => w.get_css_name() === 'modelbutton' || w instanceof Gtk.Popover,
    )
      .map((w) => `${w.get_css_name()}:${w.get_mapped()}:${(w as unknown as { text?: string }).text ?? ''}`)
      .join(' | ');
    fail(`the entry menu has no "${PASTE_IMAGE}" with a picture on the clipboard (${seen})`);
  } else {
    const popover = item()?.get_ancestor(Gtk.Popover.$gtype) ?? null;
    await sleep(300);
    if (popover) shotOf(popover, `${bar}-2-menu`);
    const paste = item();
    if (usePointer && paste) {
      await pointerDo('click', ...centreOf(paste, window));
      if (!(await waitFor(() => composer.images.length === 1, 1500))) {
        // A popover is its own surface; where the compositor put it is not always where the widget
        // tree says. The row's action is what the click runs.
        console.log(`note [${bar}]: the click missed the menu row, activating its action instead`);
        entry.activate_action('composer.paste-image', null);
      }
    } else entry.activate_action('composer.paste-image', null);
    if (popover instanceof Gtk.Popover) popover.popdown();
  }
  if (!(await waitFor(() => composer.images.length === 1, 3000)))
    return fail('"Paste image" attached nothing');

  const first = composer.images[0] as PromptImage;
  if (first.mimeType !== 'image/png') fail(`a small flat picture was sent as ${first.mimeType}, not PNG`);
  if (first.width !== 720 || first.height !== 1480)
    fail(`a 720×1480 picture became ${first.width}×${first.height}`);
  if (Math.max(first.preview.width, first.preview.height) > PREVIEW_MAX_EDGE)
    fail(`the preview is ${first.preview.width}×${first.preview.height}`);
  await sleep(300);
  if (!composer.imageStrip.get_mapped()) fail('no strip above the bar after a paste');
  if (pictures(composer.widget, 'lotsman-image-chip').length !== 1) fail('the strip does not show one chip');
  if (composer.widget.get_height() <= emptyHeight) fail('the chip took no room');
  if (composer.widget.get_height() > emptyHeight + 80)
    fail(`one chip made the bar ${composer.widget.get_height() - emptyHeight} px taller`);
  // The preview is the picture, in colour: its first pixel is the blue the bands were drawn on.
  const preview = GdkPixbuf.Pixbuf.new_from_stream(
    Gio.MemoryInputStream.new_from_bytes(new GLib.Bytes(GLib.base64_decode(first.preview.data))),
    null,
  );
  const [red = 0, , blue = 0] = preview?.get_pixels() ?? [];
  if (blue < red + 80) fail(`the preview lost its colour (red ${red}, blue ${blue})`);
  if (sendButton(composer, native) === null) fail('a picture alone did not offer Send');
  shot(window, `${bar}-3-chip`);

  // The chip's own button takes it out again, and the bar is as low as before.
  const remove = find(
    composer.imageStrip,
    (w): w is Gtk.Button => w instanceof Gtk.Button && w.has_css_class('lotsman-image-chip-remove'),
  );
  if (!remove) fail('the chip has no remove button');
  else if (usePointer) await pointerDo('click', ...centreOf(remove, window));
  else remove.emit('clicked');
  if (!(await waitFor(() => composer.images.length === 0, 1500))) fail('the remove button removed nothing');
  await sleep(200);
  if (composer.imageStrip.get_mapped()) fail('the strip stayed after its last chip went');
  if (composer.widget.get_height() !== emptyHeight)
    fail(`the empty bar is ${composer.widget.get_height()} px, it was ${emptyHeight} px`);

  // Ctrl+V with a picture and no text on the clipboard.
  if (usePointer) {
    await pointerDo('click', ...centreOf(entry, window));
    await pointerDo('chord', CTRL_L, KEY_V);
    if (!(await waitFor(() => composer.images.length === 1, 2000))) fail('Ctrl+V attached nothing');
    composer.clearDraft();
    await pointerDo('chord', SHIFT_L, KEY_INSERT);
    if (!(await waitFor(() => composer.images.length === 1, 2000))) fail('Shift+Insert attached nothing');
    composer.clearDraft();
  }
  // The signal GTK delivers every paste shortcut through, whatever the keyboard layout made of the key.
  entry.emit('paste-clipboard');
  if (!(await waitFor(() => composer.images.length === 1, 2000)))
    fail('the paste-clipboard signal attached nothing');
  if (composer.text() !== '') fail(`a pasted picture left "${composer.text()}" in the entry`);
  composer.clearDraft();
  // With text on the clipboard the same signal is GTK's own paste, and no picture.
  copyText(clipboard, 'plain words');
  await waitFor(() => !composer.clipboardHasImage, 2000);
  entry.emit('paste-clipboard');
  if (!(await waitFor(() => composer.text() === 'plain words', 2000)))
    fail(`a text paste left "${composer.text()}" in the entry`);
  if (composer.images.length !== 0) fail('a text paste attached a picture');
  composer.clearDraft();
  copyPicture(clipboard, bands(720, 1480));
  if (!(await waitFor(() => composer.clipboardHasImage, 2000))) return fail('the picture did not come back');
  if (composer.images.length === 0 && !(await composer.pasteImage()))
    return fail('pasteImage attached nothing');

  // Sent: the agent gets an image block, the transcript a thumbnail, the bar is empty again.
  if (usePointer) await pointerDo('type', 'what is this');
  else composer.insertAtCursor('what is this');
  const send = sendButton(composer, native);
  if (!send) return fail('no Send button');
  if (usePointer) await pointerDo('click', ...centreOf(send, window));
  else send.emit('clicked');
  if (!(await waitFor(() => agent.prompts.length === 1, 3000))) return fail('nothing reached the agent');
  const blocks = agent.prompts[0] ?? [];
  const image = blocks[0];
  if (image?.type !== 'image') fail(`the first block is ${image?.type}, not an image`);
  else {
    if (image.mimeType !== 'image/png') fail(`the block is ${image.mimeType}`);
    if (image.data !== (first.data as string)) fail('the block does not carry the pasted picture');
  }
  const words = blocks[1];
  if (words?.type !== 'text' || words.text !== 'what is this') fail('the text block is not what was typed');
  if (!(await waitFor(() => pictures(transcript.widget, 'lotsman-message-image').length === 1, 3000)))
    fail('the transcript shows no thumbnail');
  if (composer.images.length !== 0 || composer.imageStrip.get_mapped()) fail('the picture stayed in the bar');
  const stored = entries.find((entry_) => entry_.kind === 'user')?.images ?? [];
  if (stored.length !== 1) fail('the user entry keeps no preview');
  else if (Math.max(stored[0]?.width ?? 0, stored[0]?.height ?? 0) > PREVIEW_MAX_EDGE)
    fail('the transcript keeps more than the preview');
  if (JSON.stringify(entries).includes(first.data.slice(0, 200)))
    fail('the sent picture is in the transcript');
  await sleep(400);
  shot(window, `${bar}-4-sent`);

  // A Send while the picture is still being read waits for it: the picture goes with THAT message.
  const slowly =
    (ms: number): typeof readClipboardImage =>
    async (from) => {
      await sleep(ms);
      return readClipboardImage(from);
    };
  const press = async (): Promise<void> => {
    const button = sendButton(composer, native);
    if (!button) return fail('no Send button');
    if (usePointer) await pointerDo('click', ...centreOf(button, window));
    else button.emit('clicked');
  };
  copyPicture(clipboard, bands(300, 200));
  await waitFor(() => composer.clipboardHasImage, 2000);
  composer.insertAtCursor('held words');
  let reading = composer.pasteImage(slowly(1500));
  if (!composer.readingImage) fail('a paste under way is not known as one');
  await press();
  await sleep(300);
  if (agent.prompts.length !== 1) fail('a Send did not wait for the picture being read');
  if (!(await reading)) fail('the slowly read picture was not attached');
  if (!(await waitFor(() => agent.prompts.length === 2, 3000))) return fail('the held message never went');
  const held = agent.prompts[1] ?? [];
  if (held[0]?.type !== 'image') fail('the held message went without its picture');
  if (held.at(-1)?.type !== 'text' || (held.at(-1) as { text?: string }).text !== 'held words')
    fail('the held message is not what was typed');
  if (composer.images.length !== 0 || composer.text() !== '') fail('the held message stayed in the bar');

  // A read that takes too long: the message goes without it, says so, and the picture is dropped
  // rather than attached to whatever is written next.
  composer.insertAtCursor('impatient words');
  notices.length = 0;
  reading = composer.pasteImage(slowly(PASTE_HOLD_MS + 1200));
  await press();
  if (!(await waitFor(() => agent.prompts.length === 3, PASTE_HOLD_MS + 800)))
    return fail('the wait for a slow picture did not end');
  const impatient = agent.prompts[2] ?? [];
  if (impatient.length !== 1 || impatient[0]?.type !== 'text') fail('the late picture went with the message');
  if (notices.length !== 1 || notices[0] !== _('The image was not ready in time and was left out.'))
    fail(`a message sent without its picture said ${JSON.stringify(notices)}`);
  composer.insertAtCursor('the next message');
  if (await reading) fail('the late picture was attached');
  await sleep(200);
  if (composer.images.length !== 0) fail('the late picture landed on the next message');
  if (composer.readingImage) fail('the late read still counts as under way');
  composer.clearDraft();

  // Too many bytes waiting in the queue: refused before decoding, in one sentence.
  const full = _('Too many images are waiting to be sent; send or remove some first.');
  const previewBytes = Math.floor((first.preview.data.length * 3) / 4);
  const fat = (bytes: number): PromptImage => ({
    ...first,
    data: 'A'.repeat(Math.ceil(((bytes - previewBytes) * 4) / 3)),
  });
  composer.setQueue([{ id: 1, text: 'queued', images: [fat(IMAGES_HELD_MAX_BYTES)] }]);
  notices.length = 0;
  if (await composer.pasteImage()) fail('a picture was attached over the byte limit');
  if (notices.length !== 1 || notices[0] !== full) fail(`a full line said ${JSON.stringify(notices)}`);
  // Nearly full: only the decoded picture shows it does not fit, and the answer is the same sentence.
  // Noise, so the picture is certainly larger than the room that is left.
  copyPicture(clipboard, noise(300, 300));
  await sleep(300);
  composer.setQueue([{ id: 1, text: 'queued', images: [fat(IMAGES_HELD_MAX_BYTES - 4096)] }]);
  notices.length = 0;
  if (composer.heldImageBytes >= IMAGES_HELD_MAX_BYTES) fail('the nearly full line is already full');
  const tooBig = composer.pasteImage();
  if (!composer.readingImage) fail('a nearly full line refused before the picture was read');
  if (await tooBig) fail('a picture was attached that did not fit the byte limit');
  if (notices.length !== 1 || notices[0] !== full) fail(`a nearly full line said ${JSON.stringify(notices)}`);
  if (composer.images.length !== 0) fail('a refused picture is in the bar');
  await sleep(200);
  shot(window, `${bar}-6-held-full`);
  composer.setQueue([]);
  if (composer.heldImageBytes !== 0) fail('an empty line still holds bytes');

  // A large flat picture is scaled; one a PNG cannot compress goes as JPEG.
  copyPicture(clipboard, bands(2400, 1200));
  await sleep(200);
  if (!(await composer.pasteImage())) fail('the large picture was not attached');
  const large = composer.images[0];
  if (large?.width !== IMAGE_MAX_EDGE || large.height !== IMAGE_MAX_EDGE / 2)
    fail(`a 2400×1200 picture was sent as ${large?.width}×${large?.height}`);
  copyPicture(clipboard, noise(900, 900));
  await sleep(200);
  if (!(await composer.pasteImage())) fail('the noisy picture was not attached');
  const noisy = composer.images[1];
  if (noisy?.mimeType !== 'image/jpeg') fail(`a picture over the PNG limit went as ${noisy?.mimeType}`);

  // A message is full at IMAGE_MAX_COUNT, and says so.
  copyPicture(clipboard, bands(200, 120));
  await sleep(200);
  while (composer.images.length < IMAGE_MAX_COUNT) if (!(await composer.pasteImage())) break;
  if (composer.images.length !== IMAGE_MAX_COUNT) fail(`the bar holds ${composer.images.length} pictures`);
  notices.length = 0;
  if (await composer.pasteImage()) fail('one picture too many was attached');
  if (notices.length !== 1) fail('a full message said nothing');
  await sleep(300);
  if (window.get_width() !== 360) fail(`a full strip made the window ${window.get_width()} px wide`);
  shot(window, `${bar}-5-full`);
  composer.clearDraft();
  window.destroy();
  await session.shutdown();

  // An agent that takes no images: asked before anything is decoded, said in a sentence, nothing sent.
  where = `${bar}, refusing agent`;
  const deaf = new FixtureAgent({
    capabilities: { promptCapabilities: { image: false, audio: false, embeddedContext: true } },
  });
  const refused: TranscriptEntry[] = [];
  const deafSession = new AgentSession({
    command: OPENCODE_COMMAND,
    events: { onSnapshot: () => {}, onEntries: (batch) => refused.push(...batch), onNotice: () => {} },
    create: () => {},
    open: async (options) => {
      const client = new AcpClient({ transport: deaf.transport, gate: options.gate });
      await client.initialize();
      return { client, logLines: [], agentInfo: 'FixtureAgent 0.1.0', close: () => client.close() };
    },
  });
  deafSession.bind(SESSION);
  // Before the first turn nobody knows: the picture is attached, and the session refuses it.
  await deafSession.prompt('what is this', [first]);
  if (deaf.prompts.length !== 0) fail('a picture went to an agent that takes none');
  if (!refused.some((entry_) => entry_.text.startsWith(IMAGES_REFUSED_PREFIX)))
    fail('the refusal is not in the transcript');
  if (deafSession.acceptsImages !== false) fail('the session does not know the agent takes no images');
  const said: string[] = [];
  const closed: Composer = new Composer({
    onSend: () => {},
    acceptsImages: () => deafSession.acceptsImages,
    onNotice: (text) => void said.push(text),
    input: {
      state: 'idle',
      agent: agentStatus({ status: 'attached', name: 'Probe' }),
      sessionId: SESSION.id,
    },
    config: new ConfigRow({ onSelect: () => {} }),
  });
  const second = new Adw.Window({ content: closed.widget, defaultWidth: 360, defaultHeight: 200 });
  second.present();
  await sleep(300);
  copyPicture(second.get_clipboard(), bands(200, 120));
  await waitFor(() => closed.clipboardHasImage, 2000);
  if (await closed.pasteImage()) fail('a picture was attached for an agent that takes none');
  if (said.length !== 1) fail('the refusal said nothing');
  second.destroy();
  await deafSession.shutdown();
}

async function main(): Promise<void> {
  installWidgetCss();
  usePriel(null);
  await check(false);
  const loaded = await loadPriel();
  if (!loaded.namespace) console.log(`skip: Priel bar (${loaded.note})`);
  else {
    usePriel(loaded.namespace);
    try {
      await check(true);
    } finally {
      usePriel(null);
    }
  }
}

main()
  .catch((error) => {
    where = 'probe';
    fail(error instanceof Error ? (error.stack ?? error.message) : String(error));
  })
  .finally(() => {
    console.log(
      failed
        ? 'FAILED'
        : 'OK: a clipboard picture is offered, attached as a chip, removable, sent as an image block, drawn in the transcript',
    );
    loop.quit();
  });
loop.run();
imports.system.exit(failed ? 1 : 0);
