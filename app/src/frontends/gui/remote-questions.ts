/**
 * Open questions, above the session list: this window's own and those asked on other devices (ADR 0030,
 * plan 2.3; ADR 0034).
 *
 * **A pointer, not the place to answer.** A question that has a card (a chat's permission request or
 * `lotsman_ask_person`, here or on another device) is answered on that card: the row and its notification
 * jump there through the question's `QuestionTarget`, the same path for a local and a remote question.
 * Only a question without a card (a task's question on another device's `listen`) keeps its answer
 * buttons here, because there is no transcript to go to.
 *
 * **The window only shows and relays.** `lotsman listen` holds the peer node and mirrors a question into
 * the store; this strip reads the store, shows each mirror with the device it came from, and hands an
 * answer to `listen` through the answer inbox. What a row says and when it goes is
 * `RemoteQuestionTracker` (`@lotsman/core`, tested on both runtimes); this file only draws it.
 *
 * A new question also goes out as a notification with the answer buttons; a click answers through the same
 * path as the button in the strip. A reply question's notification opens the window, where its answer is
 * typed. A resolved question withdraws its notification and its row reads "answered on <device>".
 *
 * No sound, no microphone: a notification is a banner only.
 */

import { _, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  decodeTarget,
  encodeTarget,
  noticeFor,
  RemoteQuestionTracker,
  type Question,
  type QuestionTarget,
  type RemoteRow,
} from '@lotsman/core';

import { quickReplyLabel } from '../../core/question-actions.ts';
import { NO_SCREEN_LOCK, type ScreenLock } from './screen-lock.ts';

/**
 * How often the strip looks at the store. `listen` mirrors a question within two seconds of it arriving.
 * **Hidden or not**: a question's notification comes from here, and a person waits for that one most when the
 * window is out of sight. An unchanged store is not read again (`questionBook`), so a look costs a `stat`.
 */
const POLL_SECONDS = 1;

export interface RemoteQuestionHost {
  /** The question store, fresh on every call. */
  read(): Question[];
  /** Hand an answer to `listen`. Throws when it cannot be filed. */
  answer(id: string, text: string): void;
}

export interface RemoteQuestionOptions {
  readonly host: RemoteQuestionHost;
  /** The window that the strip sits in; presented when a notification is opened. */
  readonly window: Gtk.Window;
  /** The application notifications go through and whose actions the buttons activate. */
  readonly application: () => Gio.Application | null;
  readonly now?: () => Date;
  /** Whether the screen is locked; a locked screen gets a notification that says nothing of the question. */
  readonly screenLock?: ScreenLock;
  /** This device's name; with it the strip also points at this window's own questions. */
  readonly here?: string;
  /** Go to the card of a question (ADR 0034). The window routes; the strip only says where. */
  readonly jump?: (target: QuestionTarget) => void;
  /** Whether the card is on screen now: such a row is not repeated in the strip, nor notified. */
  readonly shown?: (target: QuestionTarget) => boolean;
}

export class RemoteQuestionStrip {
  readonly widget: Gtk.Box;
  readonly #options: RemoteQuestionOptions;
  readonly #tracker: RemoteQuestionTracker;
  readonly #list = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 8 });
  readonly #heading = new Gtk.Label({
    label: _('Open questions'),
    xalign: 0,
    cssClasses: ['heading'],
  });
  #rows: readonly RemoteRow[] = [];
  #signature = '';
  #source: number | null = null;
  #actionsInstalled = false;
  readonly #lock: ScreenLock;
  /** Questions whose notification went out in its locked form and is owed the full one. */
  readonly #owed = new Set<string>();

  constructor(options: RemoteQuestionOptions) {
    this.#options = options;
    this.#tracker = new RemoteQuestionTracker(options.here !== undefined ? { here: options.here } : {});
    this.#lock = options.screenLock ?? NO_SCREEN_LOCK;
    this.#lock.onChange((locked) => {
      if (locked) return;
      // Unlocked: the questions still open get their full notification, replacing the bare one.
      for (const row of this.#rows) if (this.#owed.delete(row.id) && row.state === 'open') this.#notify(row);
      this.#owed.clear();
    });
    this.widget = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 8,
      marginTop: 8,
      marginBottom: 8,
      marginStart: 8,
      marginEnd: 8,
      visible: false,
    });
    this.#heading.update_property([Gtk.AccessibleProperty.LABEL], [_('Open questions')]);
    this.widget.append(this.#heading);
    this.widget.append(this.#list);
    this.refresh();
    this.#source = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, POLL_SECONDS, () => {
      this.refresh();
      return GLib.SOURCE_CONTINUE;
    });
  }

  /** The rows on screen, for a hook that has to say what it showed. */
  get rows(): readonly RemoteRow[] {
    return this.#rows;
  }

  dispose(): void {
    if (this.#source !== null) GLib.source_remove(this.#source);
    this.#source = null;
  }

  /** Read the store and redraw if a row changed. */
  refresh(): void {
    this.#installActions();
    let questions: Question[];
    try {
      questions = this.#options.host.read();
    } catch {
      return;
    }
    const update = this.#tracker.update(questions, (this.#options.now ?? (() => new Date()))());
    for (const row of update.appeared) this.#notify(row);
    for (const row of update.resolved) {
      this.#owed.delete(row.id);
      this.#withdraw(row);
    }
    this.#rows = update.rows;
    const signature = JSON.stringify(this.#visibleRows());
    if (signature === this.#signature) return;
    this.#signature = signature;
    this.#draw();
  }

  #draw(): void {
    let child = this.#list.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      this.#list.remove(child);
      child = next;
    }
    const rows = this.#visibleRows();
    for (const row of rows) this.#list.append(this.#card(row));
    this.widget.visible = rows.length > 0;
  }

  /** Rows whose card is not already in front of the person. */
  #visibleRows(): RemoteRow[] {
    const shown = this.#options.shown;
    return this.#rows.filter((row) => !(row.state !== 'resolved' && row.target && shown?.(row.target)));
  }

  /** Go to a row's card, or open the window when it has none. */
  jumpTo(target: QuestionTarget | null): void {
    this.#options.window.present();
    if (target) this.#options.jump?.(target);
  }

  #card(row: RemoteRow): Gtk.Widget {
    const card = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 6,
      cssClasses: ['card'],
    });
    const inner = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 6,
      marginTop: 10,
      marginBottom: 10,
      marginStart: 10,
      marginEnd: 10,
    });
    inner.append(
      new Gtk.Label({
        label: row.summary,
        wrap: true,
        xalign: 0,
        selectable: false,
        maxWidthChars: 40,
        lines: 4,
        ellipsize: 3, // Pango.EllipsizeMode.END
      }),
    );
    inner.append(
      new Gtk.Label({ label: row.status, wrap: true, xalign: 0, cssClasses: ['caption', 'dim-label'] }),
    );
    const target = row.target;
    if (target && this.#options.jump && row.state !== 'resolved') {
      // The card is where it is answered; the row only leads there.
      const show = new Gtk.Button({ label: _('Show'), halign: Gtk.Align.END });
      show.update_property(
        [Gtk.AccessibleProperty.LABEL],
        [fmt(_('Show the question from {device}'), { device: row.device })],
      );
      show.connect('clicked', () => this.jumpTo(target));
      inner.append(show);
    } else if (row.state === 'open' || row.state === 'undelivered') {
      const buttons = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6, homogeneous: true });
      // The decline first: no answer that allows holds the first place (the permission dialog's rule).
      const order = [...row.replies].sort((a, b) => (a === b ? 0 : a === 'no' ? -1 : 1));
      for (const reply of order) {
        const button = new Gtk.Button({ label: quickReplyLabel(reply, row.kind) });
        button.connect('clicked', () => this.#answer(row.id, reply));
        buttons.append(button);
      }
      if (row.canType) {
        const button = new Gtk.Button({ label: _('Answer…') });
        button.connect('clicked', () => this.#ask(row.id));
        buttons.append(button);
      }
      inner.append(buttons);
    }
    card.append(inner);
    return card;
  }

  #answer(id: string, text: string): void {
    try {
      this.#options.host.answer(id, text);
    } catch (error) {
      console.error(`lotsman: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    this.#tracker.sent(id, (this.#options.now ?? (() => new Date()))());
    this.#withdrawId(id);
    this.refresh();
  }

  /** The dialog a reply question's answer is typed in. */
  #ask(id: string): void {
    const row = this.#rows.find((candidate) => candidate.id === id);
    if (!row) return;
    const entry = new Gtk.Entry({ activatesDefault: true, hexpand: true });
    entry.update_property([Gtk.AccessibleProperty.LABEL], [_('Your answer')]);
    const dialog = new Adw.AlertDialog({
      heading: fmt(_('Question from {device}'), { device: row.device }),
      body: row.text,
      extraChild: entry,
    });
    dialog.add_response('later', _('Later'));
    dialog.add_response('send', _('Send'));
    dialog.set_response_appearance('send', Adw.ResponseAppearance.SUGGESTED);
    dialog.set_default_response('send');
    dialog.set_close_response('later');
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => {
      const text = entry.text.trim();
      if (response === 'send' && text !== '') this.#answer(id, text);
    });
    dialog.present(this.#options.window);
    entry.grab_focus();
  }

  #installActions(): void {
    const app = this.#options.application();
    if (this.#actionsInstalled || !app) return;
    this.#actionsInstalled = true;
    const answer = new Gio.SimpleAction({ name: 'answer-remote', parameterType: GLib.VariantType.new('s') });
    answer.connect('activate', (_action, parameter) => {
      const [id, text] = String(parameter?.get_string()[0] ?? '').split(':');
      if (id && (text === 'yes' || text === 'no')) this.#answer(id, text);
    });
    app.add_action(answer);
    const open = new Gio.SimpleAction({ name: 'open-remote', parameterType: GLib.VariantType.new('s') });
    open.connect('activate', (_action, parameter) => {
      this.#options.window.present();
      const id = String(parameter?.get_string()[0] ?? '');
      if (this.#rows.find((row) => row.id === id)?.canType) this.#ask(id);
    });
    app.add_action(open);
    // One action for every question with a card, local or remote (ADR 0034).
    const go = new Gio.SimpleAction({ name: 'open-question', parameterType: GLib.VariantType.new('s') });
    go.connect('activate', (_action, parameter) =>
      this.jumpTo(decodeTarget(String(parameter?.get_string()[0] ?? ''))),
    );
    app.add_action(go);
  }

  #notify(row: RemoteRow): void {
    const app = this.#options.application();
    if (!app) return;
    // This window's own question while the person is looking at the window: the card is enough.
    if (row.local && this.#options.window.is_active) return;
    try {
      const locked = this.#lock.locked;
      const text = noticeFor(row, locked);
      if (locked) this.#owed.add(row.id);
      const notification = new Gio.Notification();
      notification.set_title(text.title);
      if (text.body !== null) notification.set_body(text.body);
      if (row.target) {
        // A tap leads to the card; the card is where it is answered.
        notification.set_default_action_and_target(
          'app.open-question',
          new GLib.Variant('s', encodeTarget(row.target)),
        );
        app.send_notification(`remote-${row.id}`, notification);
        return;
      }
      notification.set_default_action_and_target('app.open-remote', new GLib.Variant('s', row.id));
      if (!text.buttons) {
        app.send_notification(`remote-${row.id}`, notification);
        return;
      }
      // The same buttons as the strip, in the same order: the decline first.
      for (const reply of [...row.replies].sort((a, b) => (a === b ? 0 : a === 'no' ? -1 : 1))) {
        notification.add_button_with_target(
          quickReplyLabel(reply, row.kind),
          'app.answer-remote',
          new GLib.Variant('s', `${row.id}:${reply}`),
        );
      }
      if (row.canType)
        notification.add_button_with_target(_('Answer…'), 'app.open-remote', new GLib.Variant('s', row.id));
      app.send_notification(`remote-${row.id}`, notification);
    } catch (error) {
      console.error(
        `lotsman: notification failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  #withdraw(row: RemoteRow): void {
    this.#withdrawId(row.id);
  }

  #withdrawId(id: string): void {
    try {
      this.#options.application()?.withdraw_notification(`remote-${id}`);
    } catch {
      // A notification that is already gone is what was wanted.
    }
  }
}
