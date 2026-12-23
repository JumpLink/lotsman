/**
 * "Tidy Up" (ADR 0055): the sessions nobody touched for a while, all ticked, to archive in one go. The
 * person unticks what should stay. Nothing is deleted here.
 */

import { _, _n, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';
import { basename } from 'node:path';

import { labelOf } from '@lotsman/session';

import type { Untouched } from '../../core/session-archive.ts';
import { timeLabelOf } from '../../core/session-groups.ts';

const DAY_MS = 86_400_000;
/** Every row is a widget: more than anybody reads through at once. */
const SHOWN = 100;

/** The ages to choose from, in days; two weeks to begin with. */
const AGES = [7, 14, 30, 90] as const;
const ageLabels = (): string[] => [_('1 week'), _('2 weeks'), _('1 month'), _('3 months')];

export interface TidyDialogOptions {
  /** What nobody touched since then, the longest untouched last. */
  readonly untouched: (before: Date) => readonly Untouched[];
  readonly onArchive: (ids: readonly string[]) => void;
  readonly now?: () => Date;
}

export function showTidyDialog(parent: Gtk.Widget, options: TidyDialogOptions): Adw.Dialog {
  const now = options.now?.() ?? new Date();
  const dialog = new Adw.Dialog({ title: _('Tidy Up'), contentWidth: 480, contentHeight: 600 });
  const header = new Adw.HeaderBar({ showEndTitleButtons: false, showStartTitleButtons: false });
  const cancel = new Gtk.Button({ label: _('Cancel') });
  cancel.connect('clicked', () => dialog.close());
  const archive = new Gtk.Button({ cssClasses: ['suggested-action'] });
  header.pack_start(cancel);
  header.pack_end(archive);

  const age = new Adw.ComboRow({
    title: _('Not touched for'),
    model: Gtk.StringList.new(ageLabels()),
    selected: 1,
  });
  const choice = new Adw.PreferencesGroup({
    description: _('Archived sessions leave the list. You find them in the archive and with the search.'),
  });
  choice.add(age);
  const page = new Adw.PreferencesPage();
  page.add(choice);
  let sessions: Adw.PreferencesGroup | null = null;
  let picks: { readonly id: string; readonly check: Gtk.CheckButton }[] = [];

  const picked = (): string[] => picks.flatMap(({ id, check }) => (check.active ? [id] : []));
  const count = (): void => {
    const { length } = picked();
    archive.label = length === 0 ? _('Archive') : fmt(_('Archive {count}'), { count: length });
    archive.sensitive = length > 0;
  };

  const rowOf = ({ record, below, updatedAt }: Untouched): Adw.ActionRow => {
    const check = new Gtk.CheckButton({ active: true, valign: Gtk.Align.CENTER });
    check.connect('toggled', count);
    picks.push({ id: record.id, check });
    const row = new Adw.ActionRow({
      useMarkup: false,
      title: labelOf(record),
      titleLines: 1,
      subtitleLines: 1,
      subtitle: [
        timeLabelOf(updatedAt, now),
        basename(record.cwd),
        below > 0 ? fmt(_n('{count} sub-session', '{count} sub-sessions', below), { count: below }) : '',
      ]
        .filter((part) => part !== '')
        .join(' · '),
      activatableWidget: check,
    });
    row.add_prefix(check);
    return row;
  };

  const draw = (): void => {
    if (sessions) page.remove(sessions);
    picks = [];
    const days = AGES[age.selected] ?? AGES[1];
    const found = options.untouched(new Date(now.getTime() - days * DAY_MS));
    // The oldest first: they are what this is about.
    const shown = [...found].reverse().slice(0, SHOWN);
    sessions = new Adw.PreferencesGroup({
      title:
        found.length === 0
          ? _('Nothing to tidy up')
          : fmt(_n('{count} session', '{count} sessions', found.length), { count: found.length }),
      description:
        found.length > SHOWN
          ? fmt(_('These are the oldest {count}. Tidy up again for the rest.'), { count: SHOWN })
          : null,
    });
    for (const one of shown) sessions.add(rowOf(one));
    page.add(sessions);
    count();
  };

  age.connect('notify::selected', draw);
  archive.connect('clicked', () => {
    const ids = picked();
    dialog.close();
    options.onArchive(ids);
  });
  draw();
  const view = new Adw.ToolbarView({ content: page });
  view.add_top_bar(header);
  dialog.child = view;
  dialog.defaultWidget = archive;
  dialog.present(parent);
  return dialog;
}
