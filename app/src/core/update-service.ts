/**
 * One process's agent updates, put together (ADR 0054): the updater every button and command uses, with the
 * lock all Lotsmans share, and the loop that updates by itself.
 */

import {
  gatherPrograms,
  programUpdater,
  type AgentUpdateMode,
  type BundledAgent,
  type ProgramState,
  type ProgramUpdater,
  type UpdateRecord,
} from '@lotsman/core';

import { AutoUpdates } from './auto-updates.ts';
import { roomForSession } from './memory-watch.ts';
import { adapterVersionsFile, optionsProbeDir } from './paths.ts';
import { batteryLow } from './power.ts';
import { agentInUse, sharedUpdatesDir, UpdateLock, writeTry } from './update-lock.ts';

/** The updater with the shared lock and the note of what was tried. */
export function sharedUpdater(dir: string = sharedUpdatesDir()): ProgramUpdater {
  const lock = new UpdateLock({ dir });
  return programUpdater({
    cwd: optionsProbeDir(),
    lock: (agentId, signal) => lock.wait(agentId, signal),
    began: ({ known: { key } }, { from, to: version }) => {
      const at = Date.now();
      // Before anything runs: a version whose installation takes Lotsman down is not tried on every start.
      writeTry(dir, key, { version, at, from });
      return () => writeTry(dir, key, { version, at });
    },
  });
}

export interface AutoUpdateHost {
  readonly mode: () => AgentUpdateMode;
  readonly bundled: readonly BundledAgent[];
  readonly updater: ProgramUpdater;
  /** Online and not paid for by the byte. */
  readonly freeConnection: () => boolean;
  readonly done: (state: Pick<ProgramState, 'known'>, record: UpdateRecord) => void | Promise<void>;
  readonly log: (line: string) => void;
}

export function autoUpdates(host: AutoUpdateHost, dir: string = sharedUpdatesDir()): AutoUpdates {
  return new AutoUpdates({
    mode: host.mode,
    updater: host.updater,
    gather: (force) =>
      gatherPrograms({
        cacheFile: adapterVersionsFile(),
        bundled: host.bundled,
        ages: true,
        ...(force ? { force: true } : {}),
      }),
    lock: new UpdateLock({ dir }),
    dir,
    hold: () =>
      !host.freeConnection()
        ? 'no connection, or a metered one'
        : batteryLow()
          ? 'the battery is low'
          : !roomForSession().enough
            ? 'memory is short'
            : null,
    inUse: (agentId) => agentInUse(agentId, { dir }),
    done: host.done,
    log: host.log,
  });
}
