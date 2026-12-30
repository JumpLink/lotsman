/**
 * A page drawn with libadwaita: a JavaScript module of the agent's, run as it is. Nothing in GJS can hold such
 * code back, it has all of GIO. So it may ONLY run in a process that is shut in from outside.
 */
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';

export async function build(request, say) {
  const folder = GLib.Dir.make_tmp('page-XXXXXX'); // the private /tmp inside the box
  const file = Gio.File.new_for_path(`${folder}/page.js`);
  file.replace_contents(new TextEncoder().encode(request.source), null, false, 0, null);
  const { build: buildPage } = await import(file.get_uri());
  let receive = () => {};
  const send = (data) => say('message', { data });
  const widget = await buildPage({ Adw, Gtk, send, onMessage: (listener) => (receive = listener) });
  widget.add_tick_callback(() => {
    send({ method: 'page/painted' });
    return GLib.SOURCE_REMOVE;
  });
  return { widget, receive: (message) => receive(message) };
}
