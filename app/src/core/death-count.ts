/**
 * Which session is to blame when Lotsman dies again and again (ADR 0045). A turn that takes the process down
 * would do so on every start, so it must end up standing still. The others that ran beside it must not.
 *
 * **Only deaths count.** A restart somebody asked for and a quit say nothing about a turn. A session that was
 * at work when the process died has one death more; its turn ending, or `CLEAR_MS` at work, starts it from zero.
 *
 * **Who is to blame** cannot be read off one death: twenty sessions that went on together all look alike. So after
 * the second death in a row they go on one at a time (`oneByOne`), each only when the one before has ended its
 * turn or got through `TRIAL_MS`. Whoever is alone on trial when the process dies again is the one.
 *
 * Pure and without imports: `interrupted.ts` runs under plain Node as well.
 */

/**
 * How long a session that was just continued is on trial. What a turn does to the process it does early: its
 * history is loaded, its first answer drawn, the command it was cut off in runs again. The death this rule was
 * written after came four minutes after the start. Longer, and the last of twenty waits for hours.
 */
export const TRIAL_MS = 5 * 60_000;

/**
 * At work for this long since it was continued, a session has run well: whatever ends the process now, its
 * earlier deaths are no evidence any more. Well above `TRIAL_MS`, so a turn that kills only after ten or twenty
 * minutes is still counted, up to `MAX_DEATHS`.
 */
export const CLEAR_MS = 30 * 60_000;

/** From this many deaths in a row on, a session is a suspect. */
export const SUSPECT_DEATHS = 2;

/** So many in a row, and it stands still whoever was on trial: the end of every loop. */
export const MAX_DEATHS = 5;

export interface Deaths {
  /** How many times in a row the process died while this session worked. */
  readonly deaths?: number;
  /** It had been continued less than `TRIAL_MS` before. */
  readonly trial?: true;
}

/** `entry` was at work when the process died. */
export function countDeath<T extends Deaths>(entry: T): T {
  return { ...entry, deaths: (entry.deaths ?? 0) + 1 };
}

/** `entry` was at work when the process ended on purpose. */
export function withoutTrial<T extends Deaths>(entry: T): T {
  const { trial: _trial, ...rest } = entry;
  return rest as T;
}

/** What is left on record of an earlier count, `ms` after the session was continued. */
export function deathsAfter(deaths: number, ms: number): Deaths {
  return {
    ...(deaths > 0 && ms < CLEAR_MS ? { deaths } : {}),
    ...(ms < TRIAL_MS ? { trial: true as const } : {}),
  };
}

type Counted = Deaths & { readonly id: string };

const suspect = ({ deaths = 0 }: Counted): boolean => deaths >= SUSPECT_DEATHS;

/** Those that do not go on by themselves. `cut`: everything the last death cut off, already counted. */
export function blamed(cut: readonly Counted[]): ReadonlySet<string> {
  const onTrial = cut.filter((entry) => entry.trial && suspect(entry));
  return new Set(
    [...(onTrial.length === 1 ? onTrial : []), ...cut.filter(({ deaths = 0 }) => deaths >= MAX_DEATHS)].map(
      ({ id }) => id,
    ),
  );
}

/** Those of `cut` that go on one at a time. Once somebody is blamed the death is explained, and nobody has to. */
export function oneByOne(cut: readonly Counted[]): ReadonlySet<string> {
  return new Set(blamed(cut).size > 0 ? [] : cut.filter(suspect).map(({ id }) => id));
}
