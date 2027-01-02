/**
 * The viewer: a program that shows one page in one window and ends with it (ADR 0066).
 *
 * It takes no argument and reads no file but Flatpak's note on where it is. The page comes as a line on stdin, what happens goes out as lines on stdout
 * (`protocol.ts`), and the end of stdin is its end. `box.ts` is the wall around it: this file has no part in that, and
 * nothing in here is a reason to start it without one.
 *
 * No Node module in here, so that the bundle stays small: it is read anew for every page.
 */

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GioUnix from '@girs/giounix-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import WebKit from 'gi://WebKit?version=6.0&optional';

import { instanceFrom } from '../flatpak-info.ts';
import { exportHandle, setParentHandle } from '../foreign.ts';
import { barText } from '../limits.ts';
import { parseToViewer, type FromViewer, type OpenRequest, type Theme } from '../protocol.ts';
import { htmlView, type HtmlView } from './html-view.ts';

const stdout = new GioUnix.OutputStream({ fd: 1, closeFd: false });
const stdin = new Gio.DataInputStream({ baseStream: new GioUnix.InputStream({ fd: 0, closeFd: false }) });
const loop = new GLib.MainLoop(null, false);
let view: HtmlView | null = null;

function say(event: FromViewer): void {
  try {
    stdout.write_all(new TextEncoder().encode(`${JSON.stringify(event)}\n`), null);
  } catch {
    // Nobody is there any more.
    loop.quit();
  }
}

function setTheme(theme: Theme): void {
  const { FORCE_DARK, FORCE_LIGHT } = Adw.ColorScheme;
  Adw.StyleManager.get_default().colorScheme = theme === 'dark' ? FORCE_DARK : FORCE_LIGHT;
}

/** 44 px both ways: a finger is no pointer. */
const BACK_PX = 44;

function backButton(word: string): Gtk.Widget {
  const button = new Gtk.Button({
    iconName: 'go-previous-symbolic',
    tooltipText: word,
    actionName: 'window.close',
    widthRequest: BACK_PX,
    heightRequest: BACK_PX,
  });
  button.update_property([Gtk.AccessibleProperty.LABEL], [word]);
  return button;
}

/** The back key a phone's shell may send. */
function backKey(back: () => void): Gtk.EventController {
  const keys = new Gtk.ShortcutController({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
  keys.add_shortcut(
    new Gtk.Shortcut({
      trigger: Gtk.ShortcutTrigger.parse_string('Back'),
      action: Gtk.CallbackAction.new(() => {
        back();
        return true;
      }),
    }),
  );
  return keys;
}

function open(request: OpenRequest): void {
  if (!WebKit || view) return;
  if (request.appId) GLib.set_prgname(request.appId);
  Adw.init();
  setTheme(request.theme);
  view = htmlView(WebKit, request.html, say);
  const title = barText(request.title);
  // Ours, outside the page and always there: what is below it can look like anything.
  const bar = new Adw.HeaderBar({
    titleWidget: new Adw.WindowTitle({ title, subtitle: barText(request.madeBy) }),
  });
  if (request.back) {
    bar.showStartTitleButtons = false;
    bar.showEndTitleButtons = false;
    bar.pack_start(backButton(barText(request.back)));
  }
  const content = new Adw.ToolbarView({ content: view.widget, topBarStyle: Adw.ToolbarStyle.RAISED });
  content.add_top_bar(bar);
  const window = new Adw.Window({
    title,
    content,
    defaultWidth: 720,
    defaultHeight: 640,
    widthRequest: 300,
    heightRequest: 200,
  });
  if (request.back) {
    window.maximize();
    window.add_controller(backKey(() => window.close()));
  }
  window.connect('close-request', () => {
    say({ event: 'closed' });
    loop.quit();
    return false;
  });
  const { parent } = request;
  if (parent) setParentHandle(window, parent);
  // Its name first: from `shown` on the page may ask, and our question has to know what it stands over.
  window.connect('map', () => {
    void exportHandle(window).then((handle) => {
      if (handle !== null) say({ event: 'window', handle });
      say({ event: 'shown' });
    });
  });
  window.present();
}

function hear(line: string): void {
  const said = parseToViewer(line);
  if (!said) return;
  if ('open' in said) open(said.open);
  else if ('theme' in said) setTheme(said.theme);
  else if ('message' in said) view?.receive(said.message);
  else if (said.ping === 'page') view?.ping();
  else say({ event: 'pong', who: 'viewer' });
}

function readNext(): void {
  stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, (_stream, result) => {
    let line: string | null = null;
    try {
      [line] = stdin.read_line_finish_utf8(result);
    } catch {
      // Not UTF-8, or a broken pipe: either way there is nobody to talk to.
    }
    if (line === null) {
      loop.quit();
      return;
    }
    hear(line);
    readNext();
  });
}

/** Which instance of a Flatpak this is, for the limit on its memory. */
function instance(): string | null {
  try {
    return instanceFrom(new TextDecoder().decode(GLib.file_get_contents('/.flatpak-info')[1]));
  } catch {
    return null;
  }
}

if (WebKit) {
  const here = instance();
  say({ event: 'ready', ...(here === null ? {} : { instance: here }) });
  readNext();
  // Not `run()`: behind an optional import this is inside a promise, and no other one would ever go on.
  await loop.runAsync();
} else say({ event: 'unavailable', what: 'webkit' });
