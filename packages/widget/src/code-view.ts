/**
 * Code in a card: its language, a copy button, and the text in the colours of `highlightMarkup`.
 *
 * The colours are part of the label's text, so a label made for a light window is wrong in a dark one. Each
 * watches `Adw.StyleManager` only while it is on screen: a handler that outlived its row would keep it alive.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { _, escapeMarkup, fmt, highlightMarkup } from '@lotsman/core';

import { CSS } from './css.ts';

/** How long a copy button says that it copied. */
const COPIED_MS = 1500;

/** Longer code that still grows gets its colours in pauses: all of it again with each chunk costs a frame. */
const GROWS_COLOURED_CHARS = 2_000;
const PAUSE_MS = 300;

export interface CodeSpec {
  readonly text: string;
  /** What the agent called the language; `''` when it said none. */
  readonly language: string;
  /** Break long lines (a command, which is read once) instead of scrolling sideways (code). */
  readonly wrap?: boolean;
}

export interface CodeCard {
  readonly widget: Gtk.Widget;
  readonly label: Gtk.Label;
  setText(text: string): void;
}

export function buildCodeCard(spec: CodeSpec): CodeCard {
  const { language, wrap = false } = spec;
  let { text } = spec;
  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    accessibleRole: Gtk.AccessibleRole.GROUP,
    overflow: Gtk.Overflow.HIDDEN,
    cssClasses: ['card', CSS.mdCard],
  });
  const name = language === '' ? _('Code') : fmt(_('Code: {language}'), { language });
  card.update_property([Gtk.AccessibleProperty.LABEL], [name]);

  const head = new Gtk.Box({ cssClasses: [CSS.mdCodeHead] });
  head.append(
    new Gtk.Label({
      label: language === '' ? _('Code') : language,
      useMarkup: false,
      xalign: 0,
      hexpand: true,
      ellipsize: Pango.EllipsizeMode.END,
      cssClasses: ['caption', CSS.dim],
    }),
  );
  head.append(copyButton(_('Copy code'), () => text));
  card.append(head);

  // Markup only from `highlightMarkup`, which escaped every byte of the agent's.
  const label = new Gtk.Label({
    useMarkup: true,
    selectable: true,
    xalign: 0,
    yalign: 0,
    wrap,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    cssClasses: [CSS.mono, CSS.mdCode],
  });
  const style = Adw.StyleManager.get_default();
  let drawn = { text, dark: style.dark, markup: '' };
  let pause = 0;
  const endPause = (): void => {
    if (pause !== 0) GLib.source_remove(pause);
    pause = 0;
  };
  const draw = (): void => {
    endPause();
    drawn = { text, dark: style.dark, markup: highlightMarkup(text, language, style.dark) };
    label.label = drawn.markup;
  };
  draw();
  let watching = 0;
  label.connect('map', () => {
    if (style.dark !== drawn.dark || text !== drawn.text) draw();
    if (watching === 0) watching = style.connect('notify::dark', draw);
  });
  label.connect('unmap', () => {
    endPause();
    if (watching !== 0) style.disconnect(watching);
    watching = 0;
  });

  card.append(
    wrap
      ? label
      : new Gtk.ScrolledWindow({
          child: label,
          hscrollbarPolicy: Gtk.PolicyType.AUTOMATIC,
          vscrollbarPolicy: Gtk.PolicyType.NEVER,
          propagateNaturalHeight: true,
        }),
  );
  return {
    widget: card,
    label,
    setText(next) {
      if (next === text) return;
      text = next;
      if (text.length <= GROWS_COLOURED_CHARS || !text.startsWith(drawn.text)) return draw();
      label.label = drawn.markup + escapeMarkup(text.slice(drawn.text.length));
      endPause();
      pause = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, PAUSE_MS, () => {
        pause = 0;
        draw();
        return GLib.SOURCE_REMOVE;
      });
    },
  };
}

/** A flat icon button that puts `text()` on the clipboard and says so, by icon and to a screen reader. */
export function copyButton(label: string, text: () => string): Gtk.Button {
  const button = new Gtk.Button({
    iconName: 'edit-copy-symbolic',
    tooltipText: label,
    valign: Gtk.Align.CENTER,
    cssClasses: ['flat', CSS.dim, CSS.mdCopy],
  });
  button.update_property([Gtk.AccessibleProperty.LABEL], [label]);
  let timer = 0;
  button.connect('clicked', () => {
    button.get_clipboard().set(text());
    button.iconName = 'object-select-symbolic';
    button.announce(_('Copied'), Gtk.AccessibleAnnouncementPriority.MEDIUM);
    if (timer) GLib.source_remove(timer);
    timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, COPIED_MS, () => {
      timer = 0;
      button.iconName = 'edit-copy-symbolic';
      return GLib.SOURCE_REMOVE;
    });
  });
  return button;
}
