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

import { _, fmt, highlightMarkup } from '@lotsman/core';

import { CSS } from './css.ts';

/** How long a copy button says that it copied. */
const COPIED_MS = 1500;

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
  let drawnDark = style.dark;
  const draw = (): void => {
    drawnDark = style.dark;
    label.label = highlightMarkup(text, language, drawnDark);
  };
  draw();
  let watching = 0;
  label.connect('map', () => {
    if (style.dark !== drawnDark) draw();
    if (watching === 0) watching = style.connect('notify::dark', draw);
  });
  label.connect('unmap', () => {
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
      draw();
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
