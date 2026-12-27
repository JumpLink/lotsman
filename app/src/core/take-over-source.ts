/**
 * The source side of a take-over (ADR 0040): what this device does when another one takes a session
 * over. `TakeOverHost` is what the device channel serves (`s.take` … `s.confirm`); this builds it from a
 * few ports, so the rules are tested without a window or an agent.
 *
 * **What blocks a move:** a turn that runs, a card that waits for the person, a message queued behind a
 * turn, a child that still works, a session that already moved. Nothing is interrupted: the person is
 * told why and tries again.
 *
 * **What `finish` does:** the mark ("continued on …") is the commit and is written first. Ending the
 * agent comes after and can only fail as a clean-up, which the result says.
 */

import {
  stateAgentOf,
  type StateAgent,
  type StateResult,
  type TakeOverHost,
  type TakeOverPayload,
  handoffPrompt,
  subagentReadOnly,
  type SessionService,
} from '@lotsman/core';
import {
  isAgentChild,
  isMoved,
  LOCAL_PRINCIPAL,
  withMovedTo,
  type MovedTo,
  type SessionHead,
  type SessionRecord,
  type SessionStore,
  type TranscriptEntry,
} from '@lotsman/session';

import { _, fmt } from '../i18n.ts';
import { ownSessions } from './own-sessions.ts';

/** What a hosted session is doing, as far as a move cares. */
export type SourceLive = 'idle' | 'running' | 'waiting' | 'failed';

export interface TakeOverSourcePorts {
  /** A stored session, read fresh. */
  record(id: string): SessionRecord | undefined;
  /** Every stored session as it is now, without its transcript (children are found among them). */
  heads(): readonly SessionHead[];
  /** What a live session is doing; `null` when nothing here holds it. */
  live(id: string): SourceLive | null;
  /** Background work (a subagent, a task) the session started and that still runs. */
  working?(id: string): boolean;
  /** Messages waiting behind a running turn. Absent: the host holds no queue (the widget does, and only behind a turn). */
  queued?(id: string): number;
  /** One ordinary turn in the session's agent; resolves with the agent's answer once the turn ended. */
  ask(id: string, text: string): Promise<string>;
  /** Cancel what runs and shut the session's agent down. */
  end(id: string): Promise<void>;
  /** Write the record's mark; throws when it cannot be written. */
  mark(id: string, change: (record: SessionRecord) => SessionRecord): void;
  /** The agent's own session file, filtered for the road. */
  readState(
    agent: StateAgent,
    cwd: string,
    sessionId: string,
    account?: string,
  ): Promise<StateResult<{ text: string }>>;
  now(): string;
}

export function takeOverHost(ports: TakeOverSourcePorts): TakeOverHost {
  /** Why the session cannot move now, or `null`. Asked at the start and again at the commit. */
  const blockerOf = (id: string): string | null => {
    const record = ports.record(id);
    if (!record) return _('There is no such session here.');
    // It lives in its parent's agent (ADR 0051), which has no file of it to hand over.
    if (isAgentChild(record)) return subagentReadOnly();
    if (isMoved(record) && record.movedTo)
      return fmt(_('This session already continues on {device}.'), { device: record.movedTo.name });
    // Without the agent's own file the other device's agent would start without memory of it.
    if (stateAgentOf(record.agent) === null)
      return _('The agent of this session cannot hand its conversation over to another device yet.');
    const live = ports.live(id);
    if (live === 'running') return _('A turn is running. Let it finish first, or stop it.');
    if (live === 'waiting') return _('The session waits for an answer. Answer it first.');
    if (ports.working?.(id))
      return _('Background work of the session is still running. Let it finish first.');
    if ((ports.queued?.(id) ?? 0) > 0) return _('Messages are queued behind a turn. Let them run first.');
    // Children and their children: any of them still working keeps the session where it is.
    const all = ports.heads();
    const below = new Set<string>();
    for (let frontier = [id]; frontier.length > 0;) {
      const next: string[] = [];
      for (const child of all) {
        if (child.parent === undefined || !frontier.includes(child.parent)) continue;
        if (child.parentDevice !== undefined || below.has(child.id)) continue;
        below.add(child.id);
        next.push(child.id);
      }
      frontier = next;
    }
    for (const child of below) {
      const state = ports.live(child);
      if (state === 'running' || state === 'waiting' || ports.working?.(child))
        return _('Sessions it started are still working. Let them finish first.');
    }
    return null;
  };
  const need = (id: string): SessionRecord => {
    const record = ports.record(id);
    if (!record) throw new Error(fmt(_('There is no session {id} here.'), { id }));
    return record;
  };
  return {
    describe: (id) => {
      const record = ports.record(id);
      return record ? { agent: record.agent, cwd: record.cwd } : null;
    },

    blocker: (id) => blockerOf(id),

    runHandoffRound: (id, toName) => ports.ask(id, handoffPrompt(toName)),

    exportTransfer: async (id): Promise<TakeOverPayload> => {
      const record = need(id);
      const agent = stateAgentOf(record.agent);
      if (agent === null) return { record, state: null };
      const state = await ports.readState(agent, record.cwd, id, record.agentAccount);
      if (!state.ok) throw new Error(state.reason);
      return { record, state: { agent, text: state.text } };
    },

    // The conversation and the time of the last word: a message typed meanwhile changes both.
    version: (id) => {
      const record = need(id);
      return `${record.turns.length}:${record.updatedAt}`;
    },

    finish: async (id, to) => {
      // Between the transfer and now a card may have opened or a task started: the same rules, once more.
      const blocked = blockerOf(id);
      if (blocked !== null) throw new Error(blocked);
      const mark: MovedTo = { device: to.device, name: to.name, at: ports.now() };
      ports.mark(id, (record) => withMovedTo(record, mark));
      // The commit stands from here. A mark that was refused (a blank name) is no commit.
      if (!ports.record(id)?.movedTo) throw new Error(_('The session could not be marked as moved.'));
      try {
        await ports.end(id);
      } catch (error) {
        return {
          cleanup: fmt(_('The session moved, but its agent here did not stop: {reason}'), {
            reason: error instanceof Error ? error.message : String(error),
          }),
        };
      }
      return {};
    },
  };
}

/** What the agent said since entry `from`: its words in order, without thoughts and tool lines. */
export function agentAnswerSince(turns: readonly TranscriptEntry[], from: number): string {
  return turns
    .slice(from)
    .filter((entry) => entry.kind === 'agent')
    .map((entry) => entry.text)
    .join('')
    .trim();
}

/**
 * The ports for a process that runs the sessions itself: the stored records, and the hosted sessions of
 * its `SessionService`. A session no host holds has no agent running, so there is nothing it keeps
 * unsaved: the round answers nothing for it, and ending it is a no-op.
 */
export function hostedPorts(deps: {
  readonly store: SessionStore;
  readonly service: SessionService;
  /** Write pending transcript lines to the store first (the window batches them). */
  readonly flush?: () => void;
  readonly readState: TakeOverSourcePorts['readState'];
  readonly now: () => string;
}): TakeOverSourcePorts {
  const flush = () => deps.flush?.();
  return {
    // Only this device's own sessions, as `s.list` shows them: a record another principal filed is not
    // ours to describe, export or mark (the same rule as the tunnel's `resume`).
    record: (id) => {
      flush();
      const record = deps.store.get(id);
      return record && record.principal === LOCAL_PRINCIPAL ? record : undefined;
    },
    heads: () => ownSessions(deps.store, flush).heads(),
    live: (id) => deps.service.status(id),
    working: (id) => deps.service.find(id)?.controller.tasksRunning ?? false,
    ask: async (id, text) => {
      const hosted = deps.service.find(id);
      if (!hosted) return '';
      flush();
      const before = deps.store.get(id)?.turns.length ?? 0;
      await hosted.controller.prompt(text);
      flush();
      return agentAnswerSince(deps.store.get(id)?.turns ?? [], before);
    },
    end: async (id) => {
      await deps.service.end(id);
    },
    mark: (id, change) => {
      flush();
      deps.store.update(id, change);
    },
    readState: deps.readState,
    now: deps.now,
  };
}

/**
 * A host that is looked up when asked: the window builds its node before the store and the session host
 * exist, and the host may be `lotsman listen`'s, in which case this process hands nothing over.
 */
export function lazyTakeOverHost(get: () => TakeOverHost | null, why: () => string): TakeOverHost {
  const host = (): TakeOverHost => {
    const found = get();
    if (!found) throw new Error(why());
    return found;
  };
  return {
    describe: (id) => host().describe(id),
    blocker: (id) => host().blocker(id),
    runHandoffRound: (id, toName) => host().runHandoffRound(id, toName),
    exportTransfer: (id) => host().exportTransfer(id),
    version: (id) => host().version(id),
    finish: (id, to) => host().finish(id, to),
  };
}
