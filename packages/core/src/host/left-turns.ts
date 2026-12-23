/**
 * Turns a session host found cut off when it started, and how a window takes them over (ADR 0045). The
 * window can ask the person about them; a host without a surface cannot. No `gi://`.
 */

/** One turn that a restart of the host cut off, or a session at rest whose background work it ended. */
export interface LeftTurn {
  readonly id: string;
  /** Epoch ms. */
  readonly at: number;
  /** It ran in Auto. An observation that makes a window ask, never a grant (guardrail 1). */
  readonly ranAuto?: true;
  /** The turn had ended; what the restart cut off is background work the session waited for. */
  readonly tasksOnly?: true;
  /** It was a continuation already. */
  readonly continued?: true;
  /** What it had asked the person, unanswered (`questionLine`). For their eyes and the agent's, never an answer. */
  readonly asked?: string;
}

/** The host's side of the handover. A turn is with the host or with one window, never with both. */
export interface TurnOffer {
  /** Everything not started yet; the host starts none of them until `taken` or `back`. */
  offer(): readonly LeftTurn[];
  /** The window has them on its own record. */
  taken(): void;
  /** The window went away before that. */
  back(): void;
}

/** Turns as they came off a link or a file: what does not have the shape is dropped. */
export function parseLeftTurns(value: unknown): LeftTurn[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): LeftTurn[] => {
    if (typeof item !== 'object' || item === null) return [];
    const { id, at, ranAuto, tasksOnly, continued, asked } = item as Record<string, unknown>;
    if (typeof id !== 'string' || id === '' || typeof at !== 'number') return [];
    return [
      {
        id,
        at,
        ...(ranAuto === true ? { ranAuto: true as const } : {}),
        ...(tasksOnly === true ? { tasksOnly: true as const } : {}),
        ...(continued === true ? { continued: true as const } : {}),
        ...(typeof asked === 'string' && asked !== '' ? { asked } : {}),
      },
    ];
  });
}
