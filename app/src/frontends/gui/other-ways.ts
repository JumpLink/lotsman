/** The end of the first page: how somebody gets an agent who does not want the one behind the button. */

import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';

import { INSTALL_COMMAND } from '@lotsman/core';

import { _ } from '../../i18n.ts';

const LINKS = [
  {
    name: 'Claude Code',
    uri: 'https://claude.com/claude-code',
    what: () => _('For people with a Claude account'),
  },
  { name: 'Pi', uri: 'https://pi.dev', what: () => _('For people who like to set things up themselves') },
];

/** `open`: there is nothing to download here, so these are the only ways. */
export function otherWays(open: boolean, lookAgain: () => void): Gtk.Widget {
  const ways = new Adw.ExpanderRow({ title: _('Other Ways'), expanded: open });
  for (const { name, uri, what } of LINKS) {
    const row = new Adw.ActionRow({ title: name, subtitle: what(), activatable: true, tooltipText: uri });
    row.add_suffix(new Gtk.Image({ iconName: 'adw-external-link-symbolic' }));
    row.connect('activated', () => new Gtk.UriLauncher({ uri }).launch(row.root as Gtk.Window, null, null));
    ways.add_row(row);
  }
  // The script is for a shell that Windows does not have.
  if (process.platform !== 'win32') {
    const row = new Adw.ActionRow({
      title: _('OpenCode in a Terminal'),
      subtitle: INSTALL_COMMAND,
      useMarkup: false,
      cssClasses: ['property'],
      subtitleSelectable: true,
    });
    const copy = new Gtk.Button({
      iconName: 'edit-copy-symbolic',
      tooltipText: _('Copy'),
      valign: Gtk.Align.CENTER,
      cssClasses: ['flat'],
    });
    copy.connect('clicked', () => Gdk.Display.get_default()?.get_clipboard().set(INSTALL_COMMAND));
    row.add_suffix(copy);
    ways.add_row(row);
  }
  const again = new Adw.ActionRow({ title: _('Installed one?') });
  const look = new Gtk.Button({ label: _('Look Again'), valign: Gtk.Align.CENTER });
  look.connect('clicked', lookAgain);
  again.add_suffix(look);
  ways.add_row(again);
  const group = new Adw.PreferencesGroup();
  group.add(ways);
  return group;
}
