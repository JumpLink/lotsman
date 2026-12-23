/**
 * "Memory Use" (ADR 0053): what holds the device's memory, by session and by program, and the last times it ran
 * low. It opens a session and ends the agent of one that does nothing; it ends no other program.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { mainCause, memoryText, type MemorySnapshot, type ProgramMemory } from '@lotsman/core';

import type { MemoryIncident, MemoryReport } from '../../core/memory-cause.ts';
import { causeText, type TitleOf } from '../../core/memory-notice.ts';
import { _, _n, fmt } from '../../i18n.ts';

export interface MemoryUseHost {
  /** `ids`: the window's sessions, for the staged page only. */
  report(ids: readonly string[]): Promise<MemoryReport>;
  /** End the agent of a session that does nothing; its conversation stays. Whether it did. */
  endIdle(id: string): Promise<boolean>;
}

export interface MemoryUseOptions {
  readonly host: { report(): Promise<MemoryReport> } & Pick<MemoryUseHost, 'endIdle'>;
  readonly titleOf: TitleOf;
  readonly open: (id: string) => void;
}

const timeText = (at: string): string =>
  GLib.DateTime.new_from_iso8601(at, null)?.to_local()?.format('%x %H:%M') ?? at;

const sizeLabel = (bytes: number): Gtk.Label =>
  new Gtk.Label({ label: bytes > 0 ? memoryText(bytes) : '0 MB', cssClasses: ['dim-label', 'numeric'] });

function plainRow(title: string, subtitle: string, bytes: number): Adw.ActionRow {
  const row = new Adw.ActionRow({ title, subtitle, useMarkup: false });
  row.add_suffix(sizeLabel(bytes));
  return row;
}

function programText({ count, fromAgents, loose }: ProgramMemory): string {
  const processes = fmt(_n('{count} process', '{count} processes', count), { count: String(count) });
  if (loose)
    return fmt(_('{processes} · {loose} from ended agents or another Lotsman'), {
      processes,
      loose: String(loose),
    });
  return fromAgents > 0 ? fmt(_('{processes} · started by agents'), { processes }) : processes;
}

const programRows = ({ programs }: MemorySnapshot): Adw.ActionRow[] =>
  programs.map((program) => plainRow(program.name, programText(program), program.bytes));

export function showMemoryUse(parent: Gtk.Widget, options: MemoryUseOptions): Adw.Dialog {
  const dialog = new Adw.Dialog({ title: _('Memory Use'), contentWidth: 520, contentHeight: 600 });
  const toasts = new Adw.ToastOverlay();
  const view = new Adw.ToolbarView();
  const header = new Adw.HeaderBar();
  const again = new Gtk.Button({ iconName: 'view-refresh-symbolic', tooltipText: _('Measure Again') });
  again.update_property([Gtk.AccessibleProperty.LABEL], [_('Measure Again')]);
  header.pack_start(again);
  view.add_top_bar(header);
  toasts.set_child(view);
  dialog.set_child(toasts);
  let closed = false;
  dialog.connect('closed', () => (closed = true));

  const sessionRow = (
    { session, agent, bytes, idle }: MemorySnapshot['sessions'][number],
    live: boolean,
  ): Adw.ActionRow => {
    const title = session === null ? null : options.titleOf(session);
    const row = plainRow(
      title ?? _('Session without a title'),
      idle ? fmt(_('{agent} · idle'), { agent }) : agent,
      bytes,
    );
    row.titleLines = 2;
    if (session === null || title === null) return row;
    if (live && idle) {
      const end = new Gtk.Button({
        iconName: 'process-stop-symbolic',
        tooltipText: _('End idle agent; the conversation stays'),
        valign: Gtk.Align.CENTER,
        cssClasses: ['flat'],
      });
      end.update_property([Gtk.AccessibleProperty.LABEL], [_('End idle agent; the conversation stays')]);
      end.connect('clicked', () => {
        end.sensitive = false;
        options.host
          .endIdle(session)
          .catch(() => false)
          .then((ended) => {
            if (closed) return;
            toasts.add_toast(
              new Adw.Toast({
                title: ended ? _('Agent ended') : _('The agent was not ended'),
              }),
            );
            load();
          });
      });
      row.add_suffix(end);
    }
    row.activatable = true;
    row.connect('activated', () => {
      dialog.close();
      options.open(session);
    });
    row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    return row;
  };

  const incidentRow = ({ at, until, idleEnded, snapshot }: MemoryIncident): Adw.ExpanderRow => {
    const cause = snapshot && mainCause(snapshot);
    const parts = [
      cause ? causeText(cause, options.titleOf) : _('No single cause was found.'),
      ...(idleEnded > 0
        ? [
            fmt(_n('{count} idle agent was ended.', '{count} idle agents were ended.', idleEnded), {
              count: String(idleEnded),
            }),
          ]
        : []),
    ];
    const row = new Adw.ExpanderRow({
      title: until ? fmt(_('{from} to {to}'), { from: timeText(at), to: timeText(until) }) : timeText(at),
      subtitle: parts.join(' '),
      useMarkup: false,
      enableExpansion: snapshot !== null,
    });
    if (snapshot) {
      for (const session of snapshot.sessions) row.add_row(sessionRow(session, false));
      for (const program of programRows(snapshot)) row.add_row(program);
    }
    return row;
  };

  const draw = ({ now, incidents }: MemoryReport): void => {
    const page = new Adw.PreferencesPage();
    const group = (title: string, rows: readonly Gtk.Widget[], description = ''): void => {
      if (rows.length === 0) return;
      // A description is markup, and a session's title can stand in it.
      const made = new Adw.PreferencesGroup({
        title,
        description: GLib.markup_escape_text(description, -1),
      });
      for (const row of rows) made.add(row);
      page.add(made);
    };
    if (now) {
      const cause = mainCause(now);
      const free = fmt(_('{available} of {total} are free.'), {
        available: memoryText(now.available),
        total: memoryText(now.total),
      });
      const inSessions = now.sessions.reduce((sum, { bytes }) => sum + bytes, 0);
      group(
        _('Now'),
        [
          plainRow(_('Lotsman’s sessions'), '', inSessions),
          plainRow(_('Outside Lotsman'), _('Other programs and the system'), now.outside),
          plainRow(_('Files kept in memory'), _('Shared memory, and /tmp on many devices'), now.shared),
          plainRow(
            _('Swap in use'),
            fmt(_('of {total}'), { total: memoryText(now.swapTotal) }),
            now.swapUsed,
          ),
        ],
        cause ? `${free} ${causeText(cause, options.titleOf)}` : free,
      );
      group(
        _('Sessions'),
        now.sessions.map((session) => sessionRow(session, true)),
      );
      group(
        _('Programs'),
        [
          ...programRows(now),
          ...(now.otherPrograms > 0 ? [plainRow(_('All others'), '', now.otherPrograms)] : []),
        ],
        _('Everything on this device, the programs in the sessions above included.'),
      );
    } else {
      group(_('Now'), [
        new Adw.ActionRow({
          title: _('Not measured'),
          subtitle: _('Memory is too short for a look right now. Try again in a moment.'),
        }),
      ]);
    }
    group(_('When Memory Ran Low'), incidents.map(incidentRow));
    view.set_content(page);
  };

  const load = (): void => {
    again.sensitive = false;
    options.host
      .report()
      .then((report) => {
        if (!closed) draw(report);
      })
      .catch((error: unknown) => {
        if (closed) return;
        view.set_content(
          new Adw.StatusPage({
            iconName: 'dialog-warning-symbolic',
            title: _('Memory Use Cannot Be Read'),
            description: GLib.markup_escape_text(error instanceof Error ? error.message : String(error), -1),
          }),
        );
      })
      .finally(() => {
        if (!closed) again.sensitive = true;
      });
  };
  again.connect('clicked', load);
  view.set_content(
    new Adw.Spinner({
      halign: Gtk.Align.CENTER,
      valign: Gtk.Align.CENTER,
      widthRequest: 32,
      heightRequest: 32,
    }),
  );
  load();
  dialog.present(parent);
  return dialog;
}
