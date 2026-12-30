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
import type { Screen } from '../screen.ts';

/** Longer than a double click, shorter than reading the address. */
const WAKE_MS = 600;

const WIDTH_PX = 360;
/** On a screen with little height the buttons stand beside each other also with large text, for the address's sake. */
const FLAT_WIDTH_PX = 560;
const FLAT_HEIGHT_PX = 480;
/** Left free beside it on a small screen. */
const EDGE_PX = 12;
/** The heading, the address and what is said about it. Longer than that, or than the screen, they scroll. */
const WORDS_MAX_PX = 420;
const WORDS_MIN_PX = 120;
/** The bar above them and the buttons with large text below: two rows of them, or one where the question is wide. */
const AROUND_WORDS_PX = 230;
const AROUND_FLAT_WORDS_PX = 160;

export interface LinkQuestion {
  /** Take it away without an answer. */
  close(): void;
}

export function askAboutLink(options: {
  readonly address: string;
  /** The page's window, as `xdg-foreign` names it. */
  readonly over: string | null;
  /** Where it will be: it is never larger. */
  readonly screen: Screen | null;
  /** Ours, where the page's has no name. */
  readonly fallback: Gtk.Window;
  /** Called once. A window that is closed is a no. */
  readonly answered: (isYes: boolean) => void;
}): LinkQuestion {
  const { address, over, screen, fallback, answered } = options;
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
  const cancel = new Gtk.Button({ label: _('Cancel'), cssClasses: ['pill'] });
  const open = new Gtk.Button({ label: _('Open'), cssClasses: ['pill'], sensitive: false });
  open.update_property([Gtk.AccessibleProperty.DESCRIPTION], [address]);
  // Beside each other, and with long words or large text above each other.
  const buttons = new Adw.WrapBox({
    childSpacing: 12,
    lineSpacing: 12,
    justify: Adw.JustifyMode.FILL,
    justifyLastLine: true,
    marginTop: 12,
    marginBottom: 18,
    marginStart: 18,
    marginEnd: 18,
  });
  buttons.append(cancel);
  buttons.append(open);
  const card = new Adw.Bin({ child: shown, cssClasses: ['card'], valign: Gtk.Align.START });
  const words = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 18,
    marginStart: 18,
    marginEnd: 18,
    marginBottom: 6,
  });
  for (const child of [heading, card, about]) words.append(child);
  const isFlat = screen !== null && screen.height < FLAT_HEIGHT_PX;
  const around = isFlat ? AROUND_FLAT_WORDS_PX : AROUND_WORDS_PX;
  const most = screen ? Math.min(WORDS_MAX_PX, screen.height - around) : WORDS_MAX_PX;
  const content = new Adw.ToolbarView({
    content: new Gtk.ScrolledWindow({
      child: words,
      hscrollbarPolicy: Gtk.PolicyType.NEVER,
      propagateNaturalHeight: true,
      maxContentHeight: Math.max(WORDS_MIN_PX, most),
    }),
  });
  content.add_top_bar(new Adw.HeaderBar({ showTitle: false }));
  // Not among the words: however long the address is, both answers are there without scrolling.
  content.add_bottom_bar(buttons);
  const wish = isFlat ? FLAT_WIDTH_PX : WIDTH_PX;
  const width = screen ? Math.min(wish, screen.width - 2 * EDGE_PX) : wish;
  const window = new Adw.Window({
    title: asks,
    content,
    defaultWidth: width,
    widthRequest: Math.min(300, width),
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
