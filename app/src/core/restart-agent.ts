/**
 * "Restart Agent" in a session row's menu (#433): what a restart would cost right now, the question that says
 * so, and the words for one that did not work. Pure: the session host restarts, the window asks.
 */
import type { LiveEntry, RestartOutcome } from '@lotsman/core';

import { _ } from '../i18n.ts';
import { stopsInBackground } from './end-agent.ts';
import type { ResetConfirmation } from './session-reset.ts';

/** What ends with the agent. Both empty: it works, and nobody can name at what. */
export interface RestartLoss {
  /** A turn runs, or a question of it waits for the person. */
  readonly answer: boolean;
  /** Its background work, by name. */
  readonly tasks: readonly string[];
}

/** What would be lost, from what the session host says about the session now; `null` for nothing. */
export function restartLoss(entry: LiveEntry | undefined): RestartLoss | null {
  const answer = entry?.status === 'running' || entry?.status === 'waiting';
  const tasks = entry?.tasks ?? [];
  return answer || tasks.length > 0 ? { answer, tasks } : null;
}

/** The host said that work would be lost, after a look that saw none: it cannot be named. */
export const UNNAMED_LOSS: RestartLoss = { answer: false, tasks: [] };

export function restartConfirmation(loss: RestartLoss): ResetConfirmation {
  const lost = [
    ...(loss.answer ? [_('The running answer is stopped.')] : []),
    ...(loss.tasks.length > 0 ? [stopsInBackground(loss.tasks)] : []),
  ];
  if (lost.length === 0) lost.push(_('What the agent is doing now is stopped.'));
  return {
    heading: _('Restart the Agent?'),
    body: [...lost, _('The conversation stays.')].join(' '),
    confirm: _('Restart Agent'),
    cancel: _('Cancel'),
  };
}

/** Why there is no restarted agent, for the person; `null` when there is one, or none ran any more. */
export function restartProblem(outcome: RestartOutcome | 'unreachable'): string | null {
  switch (outcome) {
    case 'restarted':
    case 'none':
      return null;
    case 'busy':
      return _('The agent is busy with something that cannot be stopped. Try again in a moment.');
    case 'failed':
      return _('The agent was stopped, but did not start again. Your next message tries it once more.');
    case 'unreachable':
      return _('The place where this session runs did not answer, or does not allow it.');
  }
}

/** Reads a `restart` answer off a link; anything else is no answer. */
export function restartOutcome(value: unknown): RestartOutcome | 'unreachable' {
  return value === 'restarted' || value === 'busy' || value === 'none' || value === 'failed'
    ? value
    : 'unreachable';
}

/** The calls a restart needs: of this machine's session host, or of another device's. */
export interface RestartHost {
  /** The live sessions there now. */
  live(): Promise<readonly LiveEntry[]>;
  /** `stop`: the person agreed to what is lost. Throws when it is not reachable or refuses. */
  restart(id: string, stop: boolean): Promise<unknown>;
}

/**
 * Restart the agent of session `id`: at once when nothing is lost, else after `ask`. `ask` answers `false`
 * for a no. A session that starts to work between the look and the restart is asked about as well.
 */
export async function restartAgent(
  host: RestartHost,
  id: string,
  ask: (loss: RestartLoss) => Promise<boolean>,
): Promise<RestartOutcome | 'unreachable' | 'declined'> {
  try {
    const look = async (): Promise<RestartLoss | null> =>
      restartLoss((await host.live()).find((entry) => entry.id === id));
    const loss = await look();
    if (loss === null) {
      const outcome = restartOutcome(await host.restart(id, false));
      if (outcome !== 'busy') return outcome;
    }
    if (!(await ask(loss ?? (await look()) ?? UNNAMED_LOSS))) return 'declined';
    return restartOutcome(await host.restart(id, true));
  } catch (error) {
    console.log(`lotsman: restarting an agent — ${error instanceof Error ? error.message : String(error)}`);
    return 'unreachable';
  }
}
