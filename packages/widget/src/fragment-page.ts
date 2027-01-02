/**
 * The page of a fragment on its card (ADR 0066): what became of it, a button that opens it and one that saves it.
 *
 * **Nothing starts before the person presses.** The card itself knows no more than that there is a page. While it is
 * open the button says so and opens no second one; it keeps the focus, like an answer that was given
 * (`fragment-buttons.ts`). Where no page can be opened, the reason stands there instead of the button.
 *
 * **A page of another device is fetched first.** Then the pressed button says that it loads, and a press on it does nothing.
 *
 * **A saved page is the person's file.** They can open it in a browser, where nothing of our box holds; that is why it
 * is saved where they say, and never opened from here.
 */

import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { _, fmt, pageFileName, type CardPage, type ChatPages } from '@lotsman/core';

import { CSS } from './css.ts';
import { answerNote } from './fragment-buttons.ts';

/** `page`: what the card has, `null` when it could not be kept. `desk`: absent where this chat has none. */
export class FragmentPage {
  readonly widget = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 8,
    accessibleRole: Gtk.AccessibleRole.GROUP,
    cssClasses: [CSS.fragmentInset],
  });
  readonly #page: CardPage | null;
  readonly #desk: ChatPages | undefined;
  readonly #open: Gtk.Button;
  readonly #openWords = new Gtk.Label({ useMarkup: false });
  readonly #save: Gtk.Button;
  readonly #saveWords = new Gtk.Label({ useMarkup: false });
  #isFetching = false;
  readonly #note = answerNote();
  readonly #row: Gtk.Widget;
  /** What came of saving; it stands until the page itself has something to say. */
  #saved = '';

  constructor(title: string, page: CardPage | null, desk: ChatPages | undefined) {
    this.#page = page;
    this.#desk = desk;
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [title]);
    this.#open = new Gtk.Button({ child: this.#openWords, cssClasses: [CSS.fragmentButton] });
    this.#open.connect('clicked', () => {
      this.#saved = '';
      if (page && desk) desk.open(page, _('The page is not on this device.'));
    });
    this.#save = new Gtk.Button({ child: this.#saveWords, cssClasses: ['flat', CSS.fragmentButton] });
    this.#save.update_property([Gtk.AccessibleProperty.DESCRIPTION], [title]);
    this.#save.connect('clicked', () => void this.#saveAs());
    const row = new Adw.WrapBox({ childSpacing: 8, lineSpacing: 8 });
    row.append(this.#open);
    row.append(this.#save);
    this.widget.append(row);
    this.widget.append(this.#note);
    this.#row = row;
    // A row without a button would still take its place.
    row.visible = page !== null && desk !== undefined;
    this.update();
  }

  /** Show what the desk says about it now. */
  update(): void {
    if (!this.#page) return this.#say(_('The page could not be kept.'));
    if (!this.#desk) return this.#say(_('The page can only be opened on the device this chat runs on.'));
    const state = this.#desk.state(this.#page);
    const isOpen = state.kind === 'open';
    const isLoading = state.kind === 'loading';
    const cannot = state.kind === 'none';
    this.#open.visible = !cannot;
    // Alone it is the way to the page, and the reason why it is the only one is read first.
    if (cannot) this.#save.remove_css_class('flat');
    else this.#save.add_css_class('flat');
    this.widget.reorder_child_after(cannot ? this.#row : this.#note, cannot ? this.#note : this.#row);
    this.#openWords.label = isOpen ? _('Page Is Open') : isLoading ? _('Loading…') : _('Open Page');
    this.#saveWords.label = this.#isFetching ? _('Loading…') : _('Save as File…');
    // Not insensitive: that would take the focus from whoever pressed it with the keyboard.
    this.#open.update_state(
      [Gtk.AccessibleState.DISABLED, Gtk.AccessibleState.BUSY],
      [isOpen || isLoading, isLoading],
    );
    this.#save.update_state(
      [Gtk.AccessibleState.DISABLED, Gtk.AccessibleState.BUSY],
      [this.#isFetching, this.#isFetching],
    );
    this.#open.update_property([Gtk.AccessibleProperty.DESCRIPTION], [this.#page.title]);
    const told = cannot ? state.why : state.kind === 'closed' ? state.note : null;
    this.#say([told ?? '', this.#saved].filter((line) => line !== '').join('\n'));
  }

  #say(text: string): void {
    this.#note.label = text;
    this.#note.visible = text !== '';
  }

  #tellSaved(text: string): void {
    this.#saved = text;
    this.update();
  }

  async #saveAs(): Promise<void> {
    if (!this.#page || !this.#desk || this.#isFetching) return;
    let html = this.#desk.read(this.#page);
    if (html instanceof Promise) {
      this.#isFetching = true;
      this.#tellSaved('');
      try {
        html = await html;
      } catch (error) {
        this.#isFetching = false;
        return this.#tellSaved(error instanceof Error ? error.message : String(error));
      }
      this.#isFetching = false;
      this.update();
      // The person went elsewhere meanwhile: no dialog over what they do now.
      if (!this.widget.get_mapped()) return;
    }
    if (html === null) return this.#tellSaved(_('The page is not on this device.'));
    this.#ask(html);
  }

  #ask(html: string): void {
    const dialog = new Gtk.FileDialog({
      title: _('Save Page'),
      initialName: pageFileName(this.#page!.title),
    });
    const root = this.widget.get_root();
    dialog.save(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
      let file: Gio.File | null = null;
      try {
        file = dialog.save_finish(result);
      } catch {
        // Dismissed.
        return;
      }
      if (file) this.#write(file, html);
    });
  }

  #write(file: Gio.File, html: string): void {
    const bytes = GLib.Bytes.new(new TextEncoder().encode(html));
    const flags = Gio.FileCreateFlags.REPLACE_DESTINATION;
    file.replace_contents_bytes_async(bytes, null, false, flags, null, (_source, result) => {
      try {
        file.replace_contents_finish(result);
        this.#tellSaved(fmt(_('Saved as {name}.'), { name: file.get_basename() ?? '' }));
      } catch (error) {
        const reason = error instanceof GLib.Error ? error.message : String(error);
        this.#tellSaved(fmt(_('The page could not be saved: {reason}'), { reason }));
      }
    });
  }
}
