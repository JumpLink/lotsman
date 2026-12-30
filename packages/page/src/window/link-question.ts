/**
 * Our question before a link of a page is opened: a window of ours, with the whole address.
 *
 * **It stands over the page's window.** That one stands over the chat, so a dialog in the chat would lie hidden behind
 * the page. The page cannot draw into it, and cannot press in it either: "Open" wakes up a moment later than the
 * window, so that a click meant for the page does not land on it.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _ } from '@lotsman/core';

import { setParentHandle } from '../foreign.ts';

/** Longer than a double click, shorter than reading the address. */
const WAKE_MS = 600;

export interface LinkQuestion {
  /** Take it away without an answer. */
  close(): void;
}

export function askAboutLink(options: {
  readonly address: string;
  /** The page's window, as `xdg-foreign` names it. */
  readonly over: string | null;
  /** Ours, where the page's has no name. */
  readonly fallback: Gtk.Window;
  /** Called once. A window that is closed is a no. */
  readonly answered: (isYes: boolean) => void;
}): LinkQuestion {
  const { address, over, fallback, answered } = options;
  const asks = _('Open this address in your browser?');
  const heading = new Gtk.Label({
    label: asks,
    wrap: true,
    justify: Gtk.Justification.CENTER,
    cssClasses: ['title-2'],
  });
  const about = new Gtk.Label({
    label: _('The page asks for this. Look where it leads.'),
    wrap: true,
    justify: Gtk.Justification.CENTER,
  });
  // Whole and as it will be opened: selectable, broken anywhere, never shortened, and without the hyphen Pango puts
  // where it breaks a word.
  const attributes = new Pango.AttrList();
  attributes.insert(Pango.attr_insert_hyphens_new(false));
  const shown = new Gtk.Label({
    label: address,
    useMarkup: false,
    attributes,
    selectable: true,
    wrap: true,
    wrapMode: Pango.WrapMode.CHAR,
    xalign: 0,
    marginTop: 12,
    marginBottom: 12,
    marginStart: 12,
    marginEnd: 12,
    cssClasses: ['monospace'],
  });
  const scroller = new Gtk.ScrolledWindow({
    child: shown,
    hscrollbarPolicy: Gtk.PolicyType.NEVER,
    propagateNaturalHeight: true,
    maxContentHeight: 200,
    cssClasses: ['card'],
  });
  const cancel = new Gtk.Button({ label: _('Cancel'), cssClasses: ['pill'] });
  const open = new Gtk.Button({ label: _('Open'), cssClasses: ['pill'], sensitive: false });
  open.update_property([Gtk.AccessibleProperty.DESCRIPTION], [address]);
  const buttons = new Gtk.Box({ spacing: 12, homogeneous: true });
  buttons.append(cancel);
  buttons.append(open);
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 18,
    marginBottom: 24,
    marginStart: 18,
    marginEnd: 18,
  });
  for (const child of [heading, about, scroller, buttons]) box.append(child);
  const content = new Adw.ToolbarView({ content: box });
  content.add_top_bar(new Adw.HeaderBar({ showTitle: false }));
  const window = new Adw.Window({
    title: asks,
    content,
    defaultWidth: 360,
    widthRequest: 300,
    resizable: false,
    modal: true,
    // Cancel, for Enter and for the focus.
    defaultWidget: cancel,
    focusWidget: cancel,
  });
  if (over) setParentHandle(window, over);
  else window.set_transient_for(fallback);

  let wake: number | null = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WAKE_MS, () => {
    wake = null;
    open.sensitive = true;
    return GLib.SOURCE_REMOVE;
  });
  let isAnswered = false;
  const answer = (isYes: boolean): void => {
    if (isAnswered) return;
    isAnswered = true;
    if (wake !== null) GLib.source_remove(wake);
    wake = null;
    answered(isYes);
    window.destroy();
  };
  const keys = new Gtk.ShortcutController();
  keys.add_shortcut(
    new Gtk.Shortcut({
      trigger: Gtk.ShortcutTrigger.parse_string('Escape'),
      action: Gtk.CallbackAction.new(() => {
        answer(false);
        return true;
      }),
    }),
  );
  window.add_controller(keys);
  cancel.connect('clicked', () => answer(false));
  open.connect('clicked', () => answer(true));
  window.connect('close-request', () => {
    answer(false);
    return true;
  });
  window.present();
  return { close: () => answer(false) };
}
