/**
 * Whether the person wants no disturbance now: GNOME's switch, which turns the banners off. `null` where nobody
 * can tell: a desktop without the setting, or a sandbox, whose settings are its own and always say "banners on".
 */

import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';

const SCHEMA = 'org.gnome.desktop.notifications';
const KEY = 'show-banners';

export function doNotDisturb(): boolean | null {
  if (GLib.file_test('/.flatpak-info', GLib.FileTest.EXISTS)) return null;
  // Looked up first: `Gio.Settings` ends the process over a schema that is not there.
  const schema = Gio.SettingsSchemaSource.get_default()?.lookup(SCHEMA, true);
  if (!schema?.has_key(KEY)) return null;
  return !new Gio.Settings({ settingsSchema: schema }).get_boolean(KEY);
}
