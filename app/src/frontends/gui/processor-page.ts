/**
 * "Processor Use" (ADR 0063): what uses the processor right now, and the sub-sessions that wait for it. It opens a
 * session and starts one that waits. It ends nothing.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import type { ProcessorState, ProcessorUser } from '@lotsman/core';

import type { TitleOf } from '../../core/memory-notice.ts';
import { threadsOf } from '../../core/processor-notice.ts';
import type { HeldStart, WaitingStart } from '../../core/waiting-starts.ts';
import { _, _n, fmt } from '../../i18n.ts';

/** `ids`: the window's sessions, for the staged states only. */
export interface ProcessorHost {
  readonly threads: number;
  state(ids: readonly string[]): ProcessorState;
  waiting(ids: readonly string[]): readonly WaitingStart[];
  /** Measure now; takes a few seconds. */
  look(ids: readonly string[]): Promise<readonly ProcessorUser[]>;
  readonly hold: (about: Omit<WaitingStart, 'id' | 'since'>) => HeldStart | null;
  readonly takeBack: (id: string) => void;
  readonly startNow: (id: string) => boolean;
  /** Called when the state or the line of waiting starts moved. */
  follow(listener: () => void): void;
}

export interface ProcessorUseOptions {
  readonly threads: number;
  readonly overloaded: () => boolean;
  readonly waiting: () => readonly WaitingStart[];
  readonly look: () => Promise<readonly ProcessorUser[]>;
  readonly startNow: (id: string) => boolean;
  readonly titleOf: TitleOf;
  readonly open: (id: string) => void;
}

function nameOf(
  user: ProcessorUser,
  titleOf: TitleOf,
): { readonly title: string; readonly subtitle: string } {
  switch (user.kind) {
    case 'session':
      return {
        title: (user.session === null ? null : titleOf(user.session)) ?? _('Session without a title'),
        subtitle: _('With everything it started'),
      };
    case 'left':
      return { title: _('Ended session or another Lotsman'), subtitle: _('An agent started it') };
    case 'container':
      return { title: _('Container'), subtitle: _('Who started it cannot be told') };
    case 'build':
      return { title: _('Build outside Lotsman'), subtitle: _('Started in a group of its own') };
    case 'program':
      return { title: user.name ?? _('Another program'), subtitle: '' };
  }
}

export function showProcessorUse(
  parent: Gtk.Widget,
  options: ProcessorUseOptions,
): { readonly dialog: Adw.Dialog; readonly changed: () => void } {
  const dialog = new Adw.Dialog({ title: _('Processor Use'), contentWidth: 520, contentHeight: 560 });
  const view = new Adw.ToolbarView();
  const header = new Adw.HeaderBar();
  const again = new Gtk.Button({ iconName: 'view-refresh-symbolic', tooltipText: _('Measure Again') });
  again.update_property([Gtk.AccessibleProperty.LABEL], [_('Measure Again')]);
  header.pack_start(again);
  view.add_top_bar(header);
  const page = new Adw.PreferencesPage();
  const waiting = new Adw.PreferencesGroup({
    title: _('Waiting Sessions'),
    description: _('They start by themselves, one after the other, when the processor has time again.'),
  });
  const users = new Adw.PreferencesGroup({ title: _('Uses the Most') });
  page.add(waiting);
  page.add(users);
  view.set_content(page);
  dialog.set_child(view);
  let closed = false;
  dialog.connect('closed', () => (closed = true));

  let waitingRows: Gtk.Widget[] = [];
  let userRows: Gtk.Widget[] = [];
  const fill = (
    group: Adw.PreferencesGroup,
    old: readonly Gtk.Widget[],
    rows: Gtk.Widget[],
  ): Gtk.Widget[] => {
    for (const row of old) group.remove(row);
    for (const row of rows) group.add(row);
    return rows;
  };

  const waitingRow = ({ id, title, agent, parent: from }: WaitingStart): Adw.ActionRow => {
    const starter = from === null ? null : options.titleOf(from);
    const row = new Adw.ActionRow({
      title: title ?? _('Session without a title'),
      subtitle: starter === null ? agent : fmt(_('{agent} · for “{title}”'), { agent, title: starter }),
      useMarkup: false,
      titleLines: 2,
      subtitleLines: 2,
    });
    const start = new Gtk.Button({ label: _('Start Now'), valign: Gtk.Align.CENTER });
    start.connect('clicked', () => {
      start.sensitive = false;
      options.startNow(id);
    });
    row.add_suffix(start);
    return row;
  };

  const userRow = (user: ProcessorUser): Adw.ActionRow => {
    const { title, subtitle } = nameOf(user, options.titleOf);
    const row = new Adw.ActionRow({ title, subtitle, useMarkup: false, titleLines: 2 });
    const used = threadsOf(user);
    row.add_suffix(
      new Gtk.Label({
        label: fmt(_n('{count} thread', '{count} threads', used), { count: String(used) }),
        cssClasses: ['dim-label', 'numeric'],
      }),
    );
    const session = user.kind === 'session' ? user.session : null;
    if (session !== null && options.titleOf(session) !== null) {
      row.activatable = true;
      row.connect('activated', () => {
        dialog.close();
        options.open(session);
      });
      row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    }
    return row;
  };

  const changed = (): void => {
    if (closed) return;
    waitingRows = fill(waiting, waitingRows, options.waiting().map(waitingRow));
    waiting.visible = waitingRows.length > 0;
    users.description = fmt(
      options.overloaded()
        ? _('The processor is overloaded. This device has {threads} threads.')
        : _('The processor is not overloaded. This device has {threads} threads.'),
      { threads: String(options.threads) },
    );
  };

  const measure = (): void => {
    again.sensitive = false;
    const measuring = new Adw.ActionRow({ title: _('Measuring…') });
    measuring.add_prefix(new Adw.Spinner());
    userRows = fill(users, userRows, [measuring]);
    options
      .look()
      .catch(() => [])
      .then((found) => {
        if (closed) return;
        userRows = fill(
          users,
          userRows,
          found.length > 0
            ? found.map(userRow)
            : [new Adw.ActionRow({ title: _('Nothing uses much of it right now') })],
        );
        again.sensitive = true;
      });
  };
  again.connect('clicked', measure);
  changed();
  measure();
  dialog.present(parent);
  return { dialog, changed };
}
