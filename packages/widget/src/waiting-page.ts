/**
 * What stands where a chat is about to be: one quiet sentence, at once. The spinner under it comes only when the
 * wait gets noticeable, so a short one does not flicker. Its place is kept from the start, so nothing moves.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

const SPINNER_AFTER_MS = 500;

export function waitingPage(sentence: string): Adw.StatusPage {
  const spinner = new Adw.Spinner({ widthRequest: 32, heightRequest: 32, halign: Gtk.Align.CENTER });
  let timer = 0;
  const stop = () => {
    if (timer !== 0) GLib.source_remove(timer);
    timer = 0;
    spinner.opacity = 0;
  };
  stop();
  const page = new Adw.StatusPage({
    description: sentence,
    vexpand: true,
    cssClasses: ['compact'],
    child: spinner,
  });
  // Counted from when it is seen: the chat's own one is built long before, or never shown.
  page.connect('map', () => {
    stop();
    timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SPINNER_AFTER_MS, () => {
      timer = 0;
      spinner.opacity = 1;
      return GLib.SOURCE_REMOVE;
    });
  });
  page.connect('unmap', stop);
  return page;
}
