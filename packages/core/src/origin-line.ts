/**
 * The line Lotsman puts in front of an agent's message to another session (ADR 0035 §2), and how a
 * transcript reads it back. The line is the record: the store keeps the message as sent, and a
 * reader learns the sender from it, so there is no second field that could disagree with the text.
 *
 * Display only, and it confers nothing: a person who types such a line fools only their own view.
 * An agent cannot forge it, because Lotsman writes its own line first on every agent message.
 */

const PATTERN = /^\[From (?:session "([^"\n]*)"|(the main session)) on ([^\]\n]+)\]\n/;

/** The line for `title` (`null`: the main session) on `device` (default: this device). */
export function originLine(title: string | null, device = 'this device'): string {
  if (title === null) return `[From the main session on ${device}]`;
  return `[From session "${title.replaceAll('"', "'").replaceAll('\n', ' ')}" on ${device}]`;
}

export interface MessageOrigin {
  /** The sending session's title, or `main session`. */
  readonly session: string;
  readonly device: string;
}

/** The sender of a message that starts with an origin line, and the message without it; else `null`. */
export function parseOrigin(text: string): { readonly from: MessageOrigin; readonly body: string } | null {
  const match = PATTERN.exec(text);
  if (!match) return null;
  return {
    from: { session: match[1] ?? 'main session', device: match[3]! },
    body: text.slice(match[0].length),
  };
}
