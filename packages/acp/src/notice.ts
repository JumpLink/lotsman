/**
 * A session notice: something the agent tells the person beside the conversation (ADR 0043).
 *
 * `session/update` with `sessionUpdate: 'notice'`, stable in ACP v1 but newer than the pinned schema
 * (`refs/acp/schema.v1.json`), so it arrives on the wire channel like the AIR updates and is narrowed here
 * by its top-level fields. An agent sends one only to a client that advertised `session.notices`; to any
 * other client it writes the same words into its answer.
 */
import type { SessionId } from './types.ts';

export interface Notice {
  /** `info`, `warning`, `error`, or an agent's own word, which a surface treats as `info`. */
  readonly severity: string;
  readonly title: string;
  readonly description: string | null;
}

export interface NoticeNotification {
  readonly sessionId: SessionId;
  readonly notice: Notice;
}

/** A wire `session/update` params object narrowed to a notice, or `null` for anything else. */
export function narrowNoticeNotification(params: unknown): NoticeNotification | null {
  if (typeof params !== 'object' || params === null) return null;
  const { sessionId, update } = params as { sessionId?: unknown; update?: unknown };
  if (typeof sessionId !== 'string' || typeof update !== 'object' || update === null) return null;
  const { sessionUpdate, severity, title, description } = update as Record<string, unknown>;
  if (sessionUpdate !== 'notice' || typeof title !== 'string' || title.trim() === '') return null;
  return {
    sessionId,
    notice: {
      severity: typeof severity === 'string' ? severity : 'info',
      title: title.trim(),
      description: typeof description === 'string' && description.trim() !== '' ? description.trim() : null,
    },
  };
}
