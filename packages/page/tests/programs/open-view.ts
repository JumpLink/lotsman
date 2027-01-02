/**
 * The control: a page in a plain web view, without a policy, a frame, a guard or a switch turned off. It shows that the
 * witnesses notice a page that gets out. The page comes as one JSON string on stdin; what it says goes to stdout.
 *
 * WebGL and hardware acceleration are off here too: that is about the computer the test runs on, not about the page.
 */

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GioUnix from '@girs/giounix-2.0';
import GLib from '@girs/glib-2.0';
import WebKit from '@girs/webkit-6.0';

const stdout = new GioUnix.OutputStream({ fd: 1, closeFd: false });
const stdin = new Gio.DataInputStream({ baseStream: new GioUnix.InputStream({ fd: 0, closeFd: false }) });
const loop = new GLib.MainLoop(null, false);
Adw.init();

const settings = new WebKit.Settings({ enableWebgl: false });
settings.set_hardware_acceleration_policy(WebKit.HardwareAccelerationPolicy.NEVER);
const content = new WebKit.UserContentManager();
content.connect('script-message-received::page', (_content, value) =>
  stdout.write_all(new TextEncoder().encode(`${value.to_string()}\n`), null),
);
content.register_script_message_handler('page', null);
const view = new WebKit.WebView({
  userContentManager: content,
  settings,
  networkSession: WebKit.NetworkSession.new_ephemeral(),
});
const window = new Adw.Window({ content: view, defaultWidth: 600, defaultHeight: 400 });
window.present();

const [line] = stdin.read_line_utf8(null);
view.load_html(JSON.parse(line ?? '""') as string, 'http://page.invalid/');
stdin.read_line_async(GLib.PRIORITY_DEFAULT, null, () => loop.quit());
loop.run();
