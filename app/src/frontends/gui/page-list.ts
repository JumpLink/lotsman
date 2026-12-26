/**
 * The sessions under the talk view on the main session's page (ADR 0061, point 7): avatar, title and state as in the
 * list, and the way to all chats where the list is not on screen anyway. Which ones: `core/page-sessions.ts`.
 *
 * Drawn only when something in it changed: the window asks on every activity tick, and an answer that streams is many.
 */
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { labelOf, type SessionRecord } from '@lotsman/session';

import { timeLabelOf } from '../../core/session-groups.ts';
import { _ } from '../../i18n.ts';
import { activityLabel, activityMark, showActivity } from './activity-mark.ts';
import type { RowActivity } from './chat-pool.ts';
import { CSS } from './css.ts';
import { avatarOfRow } from './session-avatar.ts';

export interface PageRow {
  readonly record: SessionRecord;
  readonly mark: RowActivity | null;
}

export interface PageListHandlers {
  readonly onOpen: (id: string) => void;
  readonly onAllChats: () => void;
}

export class PageList {
  readonly widget = new Gtk.ListBox({
    selectionMode: Gtk.SelectionMode.NONE,
    cssClasses: ['boxed-list', CSS.pageList],
  });
  readonly #handlers: PageListHandlers;
  readonly #targets = new Map<Gtk.ListBoxRow, () => void>();
  #drawn: string | null = null;

  constructor(handlers: PageListHandlers) {
    this.#handlers = handlers;
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [_('Sessions')]);
    this.widget.connect('row-activated', (_list: Gtk.ListBox, row: Gtk.ListBoxRow) =>
      this.#targets.get(row)?.(),
    );
  }

  /** `allChats`: the list of all sessions is not beside the page. */
  show(rows: readonly PageRow[], allChats: boolean, now: Date = new Date()): void {
    const lines = rows.map(({ record, mark }) => ({
      record,
      mark,
      title: labelOf(record),
      when: timeLabelOf(record.updatedAt, now),
    }));
    // While a session works its record moves with every line it writes; its row says the state, not the time.
    const drawn = JSON.stringify([
      allChats,
      ...lines.map(({ record, mark, title, when }) => [record.id, title, record.avatarIcon, mark ?? when]),
    ]);
    if (drawn === this.#drawn) return;
    this.#drawn = drawn;
    // A redraw must not throw the keyboard's focus out of the list.
    const focus = this.widget.get_focus_child();
    const at = focus instanceof Gtk.ListBoxRow ? focus.get_index() : -1;
    this.widget.remove_all();
    this.#targets.clear();
    for (const { record, mark, title, when } of lines)
      this.#add(sessionLine(record, mark, title, when), () => this.#handlers.onOpen(record.id), [
        title,
        mark === null ? when : activityLabel(mark),
      ]);
    if (allChats) this.#add(allChatsLine(), this.#handlers.onAllChats, [_('All chats')]);
    this.widget.visible = this.#targets.size > 0;
    if (at >= 0) this.widget.get_row_at_index(Math.min(at, this.#targets.size - 1))?.grab_focus();
  }

  /** One sentence for a screen reader, not the parts one by one. */
  #add(child: Gtk.Widget, open: () => void, said: readonly string[]): void {
    const row = new Gtk.ListBoxRow({ child, heightRequest: 48 });
    row.update_property([Gtk.AccessibleProperty.LABEL], [said.join(', ')]);
    this.#targets.set(row, open);
    this.widget.append(row);
  }
}

function line(picture: Gtk.Widget, title: Gtk.Widget, end: Gtk.Widget): Gtk.Box {
  const box = new Gtk.Box({ spacing: 12, marginStart: 12, marginEnd: 12, marginTop: 5, marginBottom: 5 });
  box.append(picture);
  box.append(title);
  box.append(end);
  return box;
}

const titleLabel = (label: string, cssClasses: string[]): Gtk.Label =>
  new Gtk.Label({ label, xalign: 0, hexpand: true, ellipsize: Pango.EllipsizeMode.END, cssClasses });

function sessionLine(
  record: SessionRecord,
  mark: RowActivity | null,
  title: string,
  when: string,
): Gtk.Widget {
  const look = avatarOfRow(record.id, undefined, record.avatarIcon);
  const avatar = new Gtk.Image({ iconName: look.icon, pixelSize: 20, cssClasses: [CSS.avatar, look.color] });
  const picture = new Gtk.Overlay({ child: avatar, valign: Gtk.Align.CENTER });
  const { badge, word } = activityMark();
  showActivity({ badge, word }, mark, true);
  picture.add_overlay(badge);
  if (mark === null) {
    word.label = when;
    word.cssClasses = ['caption', CSS.dim];
    word.visible = true;
  }
  return line(picture, titleLabel(title, [CSS.sessionTitle]), word);
}

function allChatsLine(): Gtk.Widget {
  return line(
    new Gtk.Image({ iconName: 'view-list-symbolic', widthRequest: 36 }),
    titleLabel(_('All chats'), []),
    new Gtk.Image({ iconName: 'go-next-symbolic', cssClasses: [CSS.dim] }),
  );
}
