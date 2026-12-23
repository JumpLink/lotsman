/**
 * What the window says about a device that is short of memory (ADR 0050): one line, what holds the memory
 * (ADR 0053), and what was done about it. A stopped session says so itself, in its chat.
 */

import { memoryText, STAGE, type LeftOver, type MemoryCause, type MemoryWatchState } from '@lotsman/core';

import { _, fmt, _n } from '../i18n.ts';
import type { MemoryReport } from './memory-cause.ts';

/** A session's title by its id, or `null` when it is not known here. */
export type TitleOf = (session: string) => string | null;

const TITLE_LENGTH = 30;

/** The main cause in one plain sentence. */
export function causeText(cause: MemoryCause, titleOf: TitleOf = () => null): string {
  const size = memoryText(cause.bytes);
  if (cause.kind === 'shared') return fmt(_('Files kept in memory use {size}.'), { size });
  if (cause.kind === 'program')
    return fmt(_n('{name} uses {size}.', '{count} copies of {name} use {size}.', cause.count), {
      count: String(cause.count),
      name: cause.name,
      size,
    });
  const title = cause.session === null ? null : titleOf(cause.session);
  if (title === null) return fmt(_('One session uses {size}.'), { size });
  const short = title.length > TITLE_LENGTH ? `${title.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : title;
  return fmt(_('The session “{title}” uses {size}.'), { title: short, size });
}

/** The banner's text, or `null` for none. Three lines at 360 px at most: `Adw.Banner` cuts what is longer. */
export function memoryNotice(state: MemoryWatchState, titleOf?: TitleOf): string | null {
  if (state.stage === STAGE.fine) return null;
  const count = { count: String(state.idleEnded) };
  if (state.cause) {
    const cause = causeText(state.cause, titleOf);
    if (state.elsewhere || state.idleEnded === 0) return fmt(_('Memory is low. {cause}'), { cause });
    return fmt(
      _n(
        'Memory is low. {cause} {count} idle agent was ended.',
        'Memory is low. {cause} {count} idle agents were ended.',
        state.idleEnded,
      ),
      { cause, ...count },
    );
  }
  if (state.elsewhere) return _('Memory is low, but Lotsman uses little of it. Close another program.');
  if (state.idleEnded > 0)
    return fmt(
      _n(
        'Memory is low. {count} idle agent was ended; your next message starts it again.',
        'Memory is low. {count} idle agents were ended; your next message starts them again.',
        state.idleEnded,
      ),
      count,
    );
  return _('Memory is low. Agents start no new sessions for now.');
}

const GIB = 1024 ** 3;

/** The states `LOTSMAN_APP_MEMORY` shows, for a look at the banner on a device that has enough; else `null`. */
export function stagedMemory(name: string | undefined): MemoryWatchState | null {
  if (name === 'tight') return { stage: STAGE.tight, idleEnded: 0, elsewhere: false };
  if (name === 'idle') return { stage: STAGE.veryTight, idleEnded: 2, elsewhere: false };
  if (name === 'elsewhere') return { stage: STAGE.veryTight, idleEnded: 0, elsewhere: true };
  if (name === 'cause')
    return {
      stage: STAGE.veryTight,
      idleEnded: 12,
      elsewhere: false,
      cause: { kind: 'program', name: 'example-launcher', count: 181, bytes: 21 * GIB },
    };
  return null;
}

/** The page behind `LOTSMAN_APP_MEMORY=cause`: invented numbers, with the sessions `ids` of the window. */
export function stagedReport(name: string | undefined, ids: readonly string[]): MemoryReport | null {
  if (name !== 'cause') return null;
  const now = {
    at: '2026-01-02T09:00:00.000Z',
    total: 62 * GIB,
    available: 2 * GIB,
    swapUsed: 15 * GIB,
    swapTotal: 16 * GIB,
    shared: 3 * GIB,
    outside: 49 * GIB,
    sessions: [...ids.slice(0, 2), null].map((session, at) => ({
      session,
      agent: 'example-agent',
      bytes: (5 - at) * GIB,
      idle: at === 1,
    })),
    programs: [
      { name: 'example-launcher', count: 181, bytes: 21 * GIB, fromAgents: 181, loose: 169 },
      { name: 'example-browser', count: 24, bytes: 8 * GIB, fromAgents: 0, loose: 0 },
      { name: 'example-agent', count: 1, bytes: 5 * GIB, fromAgents: 1, loose: 0 },
    ],
    otherPrograms: 4 * GIB,
  };
  const before = { ...now, at: '2026-01-01T17:30:00.000Z' };
  return {
    now,
    incidents: [
      {
        at: before.at,
        until: '2026-01-01T17:42:00.000Z',
        stage: STAGE.veryTight,
        idleEnded: 12,
        snapshot: before,
      },
    ],
  };
}

/** The left-over processes behind the same hook. Nothing real, so nothing there can be ended. */
export function stagedLeftOvers(name: string | undefined): readonly LeftOver[] | null {
  if (name !== 'cause') return null;
  return Array.from({ length: 169 }, (_one, at) => ({
    pid: '0',
    start: String(at),
    group: '',
    name: at < 160 ? 'example-launcher' : 'example-server',
    bytes: 120 * 1024 ** 2,
  }));
}

/** How many of each program, the largest first. */
export function leftOverPrograms(
  leftOvers: readonly LeftOver[],
): readonly { readonly name: string; readonly count: number; readonly bytes: number }[] {
  const programs = new Map<string, { name: string; count: number; bytes: number }>();
  for (const { name, bytes } of leftOvers) {
    const one = programs.get(name) ?? { name, count: 0, bytes: 0 };
    programs.set(name, { name, count: one.count + 1, bytes: one.bytes + bytes });
  }
  return [...programs.values()].sort((a, b) => b.bytes - a.bytes);
}

/** The report for an agent, in English: its reader is a model. */
export function reportText(report: MemoryReport): string {
  const snapshot = (one: NonNullable<MemoryReport['now']>): string[] => [
    `${memoryText(one.available)} of ${memoryText(one.total)} available, ` +
      `${memoryText(one.swapUsed)} of ${memoryText(one.swapTotal)} swap used, ` +
      `${memoryText(one.shared)} shared memory and files in memory, ` +
      `${memoryText(one.outside)} in use outside Lotsman's sessions.`,
    ...one.sessions.map(({ agent, bytes }) => `- a session of agent ${agent}: ${memoryText(bytes)}`),
    ...one.programs.map(
      ({ name, count, bytes, fromAgents, loose }) =>
        `- program ${name}: ${count} process(es), ${memoryText(bytes)}` +
        (fromAgents > 0 ? `, ${fromAgents} started by agents` : '') +
        (loose
          ? `, ${loose} of them by none that runs in this Lotsman (left over, or another Lotsman's)`
          : ''),
    ),
    ...(one.otherPrograms > 0 ? [`- all other programs: ${memoryText(one.otherPrograms)}`] : []),
  ];
  const lines = report.now
    ? ['Now:', ...snapshot(report.now)]
    : ['Now: not measured, memory is too short for a look or cannot be read.'];
  if (report.incidents.length === 0) return [...lines, '', 'Memory has not run low lately.'].join('\n');
  for (const { at, until, idleEnded, snapshot: then } of report.incidents)
    lines.push(
      '',
      `Memory ran low at ${at}${until ? `, until ${until}` : ''}; ${idleEnded} idle agent(s) were ended.`,
      ...(then ? [`Measured at ${then.at}:`, ...snapshot(then)] : ['Not measured.']),
    );
  return lines.join('\n');
}
