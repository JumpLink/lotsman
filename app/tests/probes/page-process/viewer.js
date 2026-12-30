/**
 * The page process: one page in one window of its own. It gets the page as the first JSON line on stdin and
 * says what happens as JSON lines on stdout. It reads no file and takes no argument.
 *
 *   in   {open: {kind: 'html'|'native', source, title, theme, parent?, embedded?, fill?, webkit?}}
 *        {prepare: 'html'|'native'}   load the libraries now, for a page that comes later
 *        {ping: true|'page'} | {theme: 'dark'|'light'} | {message: …}   the last goes to the page
 *   out  {event: 'painted'|'pong'|'message'|'web-process'|'error'|'refused', …}
 */
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

const stdout = new GioUnix.OutputStream({ fd: 1, close_fd: false });
const stdin = new Gio.DataInputStream({ base_stream: new GioUnix.InputStream({ fd: 0, close_fd: false }) });
const say = (event, more = {}) =>
  void stdout.write_all(new TextEncoder().encode(`${JSON.stringify({ event, ...more })}\n`), null);

const loop = new GLib.MainLoop(null, false);
GLib.set_prgname('eu.jumplink.Lotsman'); // the Wayland app id: the shell groups the window with Lotsman
Adw.init();

let page = null;
let window = null;

function setTheme(theme) {
  const { FORCE_DARK, FORCE_LIGHT } = Adw.ColorScheme;
  Adw.StyleManager.get_default().colorScheme = theme === 'dark' ? FORCE_DARK : FORCE_LIGHT;
}

async function open(request) {
  setTheme(request.theme);
  const { build } = await import(request.kind === 'html' ? './lib/html-page.js' : './lib/native-page.js');
  page = await build(request, say);
  window = new Adw.Window({
    title: request.title ?? 'Page',
    defaultWidth: request.width ?? 600,
    defaultHeight: request.height ?? 500,
    widthRequest: 300,
    heightRequest: 200,
  });
  if (request.embedded) {
    window.decorated = false;
    window.content = page.widget;
  } else {
    // Drawn by us, outside the page: a page cannot fake or hide who it is from, or the close button.
    const view = new Adw.ToolbarView({ content: page.widget });
    view.add_top_bar(new Adw.HeaderBar());
    window.content = view;
  }
  window.connect('close-request', () => {
    say('closed');
    loop.quit();
    return false;
  });
  if (request.parent) await belongTo(request.parent);
  let frames = 0;
  window.add_tick_callback(() => {
    frames += 1;
    return GLib.SOURCE_CONTINUE;
  });
  window.connect('map', () => say('mapped'));
  if (request.fill) window.maximize();
  // Casilda keeps a fullscreen window at the size of its widget, but drops the wish before the first frame.
  if (request.embedded)
    window.connect('map', () => GLib.timeout_add(0, 50, () => (window.fullscreen(), false)));
  window.present();
  GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
    const surface = window.get_surface();
    say('frames', {
      frames,
      maximized: window.maximized,
      scale: surface?.get_scale(),
      size: [window.get_width(), window.get_height()],
    });
    frames = 0;
    return GLib.SOURCE_CONTINUE;
  });
}

/** xdg-foreign: our window becomes a child of the window whose handle Lotsman exported. */
async function belongTo(handle) {
  await import('gi://GdkWayland?version=4.0');
  window.connect('realize', () =>
    say('parent', { done: window.get_surface().set_transient_for_exported(handle) }),
  );
}

function readNext() {
  stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
    const [line] = stream.read_line_finish_utf8(result);
    if (line === null) return loop.quit(); // Lotsman is gone, so is the page
    const request = JSON.parse(line);
    if (request.open) open(request.open).catch((error) => say('error', { text: String(error) }));
    if (request.prepare)
      import(request.prepare === 'html' ? './lib/html-page.js' : './lib/native-page.js').then(() =>
        say('ready'),
      );
    if (request.ping === 'page') page?.ping?.();
    else if (request.ping) say('pong');
    if (request.theme) {
      setTheme(request.theme);
      page?.receive({ jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: request });
    }
    if (request.message !== undefined) page?.receive(request.message);
    readNext();
  });
}
readNext();
loop.run();
