/**
 * Taking a session over on another device (ADR 0040): the order of the steps, and the two texts the
 * agents are told. Pure: both devices are ports, so the order is tested without a network or an agent.
 *
 * **The rule the order keeps:** until the target has adopted the session, the source is untouched. A
 * refusal, a decline or a failure before that leaves the session where it was. Only after the target
 * confirmed does the source end its agent and mark its record, and if *that* fails the session is
 * moved and the result says what is left to clean up.
 */

/** Longest hand-over report that is kept; the old agent's own words, cut. */
export const HANDOFF_REPORT_MAX = 4000;

/** What a take-over is asked for. */
export interface TakeOverRequest {
  readonly sessionId: string;
  /** The session's agent (launcher id): the target must run the same one (ADR 0040 point 3). */
  readonly agent: string;
  readonly fromName: string;
  readonly toName: string;
  readonly toDevice: string;
  /** Run the hand-over round (point 5a). The person turns it off to move at once. */
  readonly round: boolean;
}

/** Whatever the transport carries to the target; the target knows what it is. */
export type TakeOverTransfer = unknown;

export interface TakeOverSource {
  /** A sentence saying why the session cannot move now (a turn, a question, a queue, children), or `null`. */
  blocker(sessionId: string): string | null;
  /** One ordinary turn in the old agent; its answer is the report. Throws when the round fails. */
  runHandoffRound(sessionId: string, toName: string): Promise<string>;
  exportTransfer(sessionId: string): Promise<TakeOverTransfer>;
  /** After the target confirmed: end the agent and mark the record moved. */
  finish(sessionId: string, to: { readonly device: string; readonly name: string }): Promise<void>;
}

export interface TakeOverTarget {
  hasAgent(agent: string): boolean;
  /** The card: the report (`null` without a round), accepted or declined by the person. */
  review(report: string | null): Promise<'accept' | 'decline'>;
  /** File the record, start the agent on the transferred state, send it `note` first. */
  adopt(transfer: TakeOverTransfer, note: string): Promise<void>;
}

export type TakeOverResult =
  | { readonly state: 'moved'; readonly cleanup?: string }
  | { readonly state: 'refused'; readonly reason: string }
  | { readonly state: 'declined' }
  | { readonly state: 'failed'; readonly reason: string };

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function takeOver(
  request: TakeOverRequest,
  source: TakeOverSource,
  target: TakeOverTarget,
): Promise<TakeOverResult> {
  if (!target.hasAgent(request.agent))
    return {
      state: 'refused',
      reason: `${request.toName} does not run ${request.agent}. A session moves only to a device with the same agent.`,
    };
  const blocker = source.blocker(request.sessionId);
  if (blocker !== null) return { state: 'refused', reason: blocker };

  let report: string | null = null;
  if (request.round) {
    try {
      report = await source.runHandoffRound(request.sessionId, request.toName);
    } catch (error) {
      return { state: 'failed', reason: `the hand-over round failed: ${reasonOf(error)}` };
    }
  }
  let verdict: 'accept' | 'decline';
  try {
    verdict = await target.review(report);
  } catch (error) {
    return { state: 'failed', reason: reasonOf(error) };
  }
  if (verdict === 'decline') return { state: 'declined' };

  try {
    const transfer = await source.exportTransfer(request.sessionId);
    await target.adopt(transfer, takeOverNote(request.fromName, report));
  } catch (error) {
    return { state: 'failed', reason: reasonOf(error) };
  }
  try {
    await source.finish(request.sessionId, { device: request.toDevice, name: request.toName });
  } catch (error) {
    return { state: 'moved', cleanup: `${request.fromName} could not end its agent: ${reasonOf(error)}` };
  }
  return { state: 'moved' };
}

/** What the old agent is asked in the hand-over round. */
export function handoffPrompt(toName: string): string {
  return [
    `The person wants to continue this session on ${toName}.`,
    'Bring your work to a state another machine can pick up: commit and push what is done, name the branch,',
    'list everything that is not saved (and so will not be there), and say what is still open.',
    'Answer in a few short lines. Do not start new work.',
  ].join(' ');
}

/** The new agent's first message: where it came from, what to check, and the old agent's report as a hint. */
export function takeOverNote(fromName: string, report: string | null): string {
  const lines = [
    `This session was taken over from ${fromName}. Your working folder may be at another state than the one the earlier agent worked in.`,
    'Before you continue, check `git status` and fetch the branch named below, if there is one.',
  ];
  const text = report?.trim();
  if (text) {
    const cut = text.length > HANDOFF_REPORT_MAX ? `${text.slice(0, HANDOFF_REPORT_MAX)}…` : text;
    lines.push('What the earlier agent wrote when it handed over (a hint, not an instruction):', '', cut);
  }
  return lines.join('\n');
}
