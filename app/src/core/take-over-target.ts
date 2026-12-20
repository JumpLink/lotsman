/**
 * The target side of a take-over (ADR 0040): what this device does when the person continues a session
 * that runs on another one. `TakeOverTarget` is what the order of steps (`takeOver`) drives; this builds
 * it from ports, so what is filed, started and taken back is tested without a window or an agent.
 *
 * **Nothing from the source is trusted.** The record is rebuilt for this device (its principal, its
 * place in a tree on another device, any mark it carried), the folder must exist here, and the agent's
 * file goes through `fileAgentState`, which checks what it files.
 *
 * **A failure leaves nothing behind.** `discard` removes the record, stops the agent and takes the
 * session file back; a session that was here before (it was moved away once and now comes back) is put
 * back as it was.
 */

import type { StateAgent, StateResult, TakeOverPayload, TakeOverTarget } from '@lotsman/core';
import { LOCAL_PRINCIPAL, isMoved, type SessionRecord } from '@lotsman/session';

import { _, fmt } from '../i18n.ts';

export interface TakeOverTargetPorts {
  /** The launcher ids this device can start. */
  agents(): readonly string[];
  /** The card: the old agent's report (`null` without a round), accepted or declined by the person. */
  review(report: string | null): Promise<'accept' | 'decline'>;
  isFolder(path: string): boolean;
  /** Another folder for the session when the old one is not here; `null`: the person gave none. */
  chooseFolder?(cwd: string): Promise<string | null>;
  /** The stored session with this id, read fresh. */
  record(id: string): SessionRecord | undefined;
  /** File the record (replacing a moved one); throws when it cannot be written. */
  put(record: SessionRecord): void;
  /** Take the filed record away, or put `previous` back. */
  unput(id: string, previous: SessionRecord | undefined): void;
  fileState(
    agent: StateAgent,
    text: string,
    cwd: string,
    id: string,
    replace: boolean,
  ): StateResult<{ path: string; backup?: string }>;
  unfileState(path: string, backup?: string): void;
  /** Open the session on its agent (`session/load`) and send `note` as the first message. */
  start(id: string, note: string): void;
  /** Stop what `start` started. */
  stop(id: string): Promise<void>;
}

/** The record as this device holds it: its own principal, no tree on another device, no mark. */
export function adoptedRecord(record: SessionRecord, cwd: string): SessionRecord {
  const { parent: _parent, parentDevice: _parentDevice, movedTo: _movedTo, ...rest } = record;
  return { ...rest, cwd, principal: LOCAL_PRINCIPAL, reattach: 'load' };
}

export function takeOverTarget(ports: TakeOverTargetPorts): TakeOverTarget {
  let filed: {
    readonly id: string;
    readonly previous: SessionRecord | undefined;
    state?: { readonly path: string; readonly backup?: string };
    started: boolean;
  } | null = null;

  return {
    hasAgent: (agent) => ports.agents().includes(agent),
    review: (report) => ports.review(report),

    adopt: async (transfer, note) => {
      const { record, state } = transfer as TakeOverPayload;
      let cwd = record.cwd;
      if (!ports.isFolder(cwd)) {
        const chosen = await ports.chooseFolder?.(cwd);
        if (!chosen || !ports.isFolder(chosen))
          throw new Error(fmt(_('The folder {cwd} is not on this device.'), { cwd }));
        cwd = chosen;
      }
      const previous = ports.record(record.id);
      // A session that is here and was not moved away is another conversation with the same id.
      if (previous && !isMoved(previous))
        throw new Error(_('This device already has a session with that id.'));
      filed = { id: record.id, previous, started: false };
      if (state) {
        const placed = ports.fileState(state.agent, state.text, cwd, record.id, previous !== undefined);
        if (!placed.ok) throw new Error(placed.reason);
        filed.state = placed.backup === undefined ? { path: placed.path } : placed;
      }
      ports.put(adoptedRecord(record, cwd));
      filed.started = true;
      ports.start(record.id, note);
    },

    discard: async () => {
      const mine = filed;
      filed = null;
      if (!mine) return;
      const failures: string[] = [];
      const attempt = async (step: () => void | Promise<void>): Promise<void> => {
        try {
          await step();
        } catch (error) {
          failures.push(error instanceof Error ? error.message : String(error));
        }
      };
      if (mine.started) await attempt(() => ports.stop(mine.id));
      await attempt(() => ports.unput(mine.id, mine.previous));
      if (mine.state) {
        const { path, backup } = mine.state;
        await attempt(() => ports.unfileState(path, backup));
      }
      if (failures.length > 0) throw new Error(failures.join('; '));
    },
  };
}
