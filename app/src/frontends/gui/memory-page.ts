/**
 * "Memory Use" (ADR 0053): what holds the device's memory, by session and by program, and the last times it ran
 * low. It opens a session, ends the agent of one that does nothing, and ends processes that ended agents left
 * behind. It ends no other program.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  mainCause,
  memoryText,
  type LeftOver,
  type MemoryCause,
  type MemorySnapshot,
  type ProgramMemory,
} from '@lotsman/core';

import type { MemoryIncident, MemoryReport } from '../../core/memory-cause.ts';
import { causeText, leftOverPrograms, type TitleOf } from '../../core/memory-notice.ts';
import { _, _n, fmt } from '../../i18n.ts';

export interface MemoryUseHost {
  /** `ids`: the window's sessions, for the staged page only. */
  report(ids: readonly string[]): Promise<MemoryReport>;
  /** End the agent of a session that does nothing; its conversation stays. Whether it did. */
  endIdle(id: string): Promise<boolean>;
  /** What ended agents left behind, and the end of those a person said yes to. How many ended. */
  leftOvers(): Promise<readonly LeftOver[]>;
  endLeftOvers(chosen: readonly LeftOver[]): Promise<number>;
}

/** The agent that looks for the cause. */
export interface MemorySearchHost {
  readonly offered: boolean;
  sessionFor(incident: string): string | null;
  /** The session's id, or `null` when it did not start. Rejects with what to tell the person. */
  find(incident: string | null, cause: MemoryCause): Promise<string | null>;
}

export interface MemoryUseOptions {
  readonly host: { report(): Promise<MemoryReport> } & Omit<MemoryUseHost, 'report'>;
  readonly search: MemorySearchHost | null;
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

const pillButton = (label: string, style: string): Gtk.Button =>
  new Gtk.Button({ label, halign: Gtk.Align.CENTER, marginTop: 12, cssClasses: ['pill', style] });

const processCount = (count: number): string =>
  fmt(_n('{count} process', '{count} processes', count), { count: String(count) });

/** Names and numbers first: what is ended is what is written here. */
function confirmEnd(parent: Gtk.Widget, leftOvers: readonly LeftOver[]): Promise<boolean> {
  const programs = leftOverPrograms(leftOvers).map(({ name, count }) => `${name}: ${processCount(count)}`);
  const dialog = new Adw.AlertDialog({
    heading: _('End left-over processes?'),
    body: [
      _('Agents that have ended started them. Save your work first if you still use one of them.'),
      '',
      ...programs,
    ].join('\n'),
  });
  dialog.add_response('cancel', _('Cancel'));
  dialog.add_response('end', _('End Processes'));
  dialog.set_response_appearance('end', Adw.ResponseAppearance.DESTRUCTIVE);
  dialog.set_default_response('cancel');
  dialog.set_close_response('cancel');
  return new Promise((resolve) => {
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) => resolve(response === 'end'));
    dialog.present(parent);
  });
}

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

  const openSession = (id: string): void => {
    dialog.close();
    options.open(id);
  };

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
    row.connect('activated', () => openSession(session));
    row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    return row;
  };

  const find = (button: Gtk.Widget, incident: string | null, cause: MemoryCause): void => {
    button.sensitive = false;
    options.search
      ?.find(incident, cause)
      .then(
        (id) => {
          if (closed) return;
          if (id !== null) openSession(id);
          else toasts.add_toast(new Adw.Toast({ title: _('The agent did not start') }));
        },
        (error: unknown) => {
          if (closed) return;
          const title = error instanceof Error ? error.message : String(error);
          toasts.add_toast(new Adw.Toast({ title, useMarkup: false }));
        },
      )
      .finally(() => {
        if (!closed) button.sensitive = true;
      });
  };

  const searchRow = (incident: string, cause: MemoryCause): Adw.ActionRow | null => {
    const session = options.search?.sessionFor(incident) ?? null;
    const known = session !== null && options.titleOf(session) !== null;
    if (!known && !options.search?.offered) return null;
    const row = new Adw.ActionRow({
      title: known ? _('Open What an Agent Found') : _('Find the Cause'),
      activatable: true,
    });
    row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    row.connect('activated', () => (known ? openSession(session) : find(row, incident, cause)));
    return row;
  };

  const endLeftOvers = async (button: Gtk.Button, leftOvers: readonly LeftOver[]): Promise<void> => {
    if (!(await confirmEnd(dialog, leftOvers))) return;
    button.sensitive = false;
    const count = await options.host.endLeftOvers(leftOvers).catch(() => 0);
    if (closed) return;
    const title =
      count > 0
        ? fmt(_n('{count} process ended', '{count} processes ended', count), { count: String(count) })
        : _('No process was ended');
    toasts.add_toast(new Adw.Toast({ title }));
    load();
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
      const search = cause && searchRow(at, cause);
      if (search) row.add_row(search);
      for (const session of snapshot.sessions) row.add_row(sessionRow(session, false));
      for (const program of programRows(snapshot)) row.add_row(program);
    }
    return row;
  };

  const searchButton = (cause: MemoryCause): Gtk.Button => {
    const button = pillButton(_('Find the Cause'), 'suggested-action');
    button.connect('clicked', () => find(button, null, cause));
    return button;
  };

  const draw = ({ now, incidents }: MemoryReport, leftOvers: readonly LeftOver[]): void => {
    const page = new Adw.PreferencesPage();
    const group = (
      title: string,
      rows: readonly Gtk.Widget[],
      description = '',
      button: Gtk.Button | null = null,
    ): void => {
      if (rows.length === 0) return;
      // A description is markup, and a session's title can stand in it.
      const made = new Adw.PreferencesGroup({
        title,
        description: GLib.markup_escape_text(description, -1),
      });
      for (const row of rows) made.add(row);
      if (button) made.add(button);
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
        cause && options.search?.offered ? searchButton(cause) : null,
      );
      if (leftOvers.length > 0) {
        const end = pillButton(_('End Left-Over Processes…'), 'destructive-action');
        end.connect('clicked', () => void endLeftOvers(end, leftOvers));
        group(
          _('Left Over'),
          leftOverPrograms(leftOvers).map(({ name, count, bytes }) =>
            plainRow(name, processCount(count), bytes),
          ),
          _('Agents that have ended started these processes, and they still run.'),
          end,
        );
      }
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
    Promise.all([options.host.report(), options.host.leftOvers().catch(() => [])])
      .then(([report, leftOvers]) => {
        if (!closed) draw(report, leftOvers);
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
