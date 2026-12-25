/**
 * What becomes of an archived chat's own working folder (ADR 0060, point 13): one line under the banner, and for
 * files that git ignores the question, with its two answers. No dialog, because nothing waits for an answer.
 */

import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  archivedFolderText,
  ignoredText,
  keepFolderLabel,
  removeAnywayLabel,
  type ArchivedFolderView,
} from '@lotsman/core';

import { CSS } from './css.ts';

/** The page is narrow and names can be long; *Disk Use* has them all. */
const FILES_SHOWN = 4;

export class ArchivedFolderLine {
  readonly widget: Gtk.Revealer;
  readonly #text = new Gtk.Label({ wrap: true, justify: Gtk.Justification.CENTER, useMarkup: false });
  readonly #files = new Gtk.Label({
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    justify: Gtk.Justification.CENTER,
    useMarkup: false,
    cssClasses: ['monospace', 'caption'],
  });
  /** One below the other: side by side they are wider than a phone in some languages. */
  readonly #buttons = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    halign: Gtk.Align.CENTER,
    marginTop: 6,
  });
  /** What the person sees, and so what they answer. */
  #key: string | null = null;

  /** `answer`: to exactly the files that are shown. */
  constructor(answer: (key: string, remove: boolean) => void) {
    const box = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 6,
      marginTop: 8,
      marginBottom: 10,
      marginStart: 18,
      marginEnd: 18,
    });
    this.#text.add_css_class(CSS.dim);
    const button = (label: string, remove: boolean): Gtk.Button => {
      const one = new Gtk.Button({ label });
      one.connect('clicked', () => {
        if (this.#key === null) return;
        this.#buttons.sensitive = false;
        answer(this.#key, remove);
      });
      this.#buttons.append(one);
      return one;
    };
    button(keepFolderLabel(), false);
    button(removeAnywayLabel(), true).add_css_class('destructive-action');
    for (const child of [this.#text, this.#files, this.#buttons]) box.append(child);
    this.widget = new Gtk.Revealer({ child: box, revealChild: false, visible: false });
  }

  show(view: ArchivedFolderView | null): void {
    this.widget.visible = view !== null;
    this.widget.revealChild = view !== null;
    if (view === null) return;
    const ignored = view.what === 'asks' ? view.ignored : null;
    this.#text.label = archivedFolderText(view);
    this.#files.label = ignored ? ignoredText(ignored, FILES_SHOWN) : '';
    this.#files.visible = ignored !== null;
    this.#buttons.visible = ignored !== null;
    this.#buttons.sensitive = true;
    this.#key = ignored?.key ?? null;
  }
}
