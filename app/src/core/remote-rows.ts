/**
 * Sessions of other devices as rows of the one session list (ADR 0034 amendment §8, plan 4.12).
 *
 * A remote session becomes a `SessionRecord` keyed `remote:<device>:<id>`, so a local id never meets a
 * remote one, and its `parent` is rewritten to the key of the parent row: a parent on the same remote
 * device, on this device (`parentDevice` is this device's id) or on a third device. The list then sorts,
 * groups, nests and collapses every row alike; `RemoteRows.of` tells a row's origin for the chip.
 *
 * Pure, no `gi://`: the window hands in what `RemoteSessions` holds.
 */

import { PARENT_ON_READER } from '@lotsman/core';
import { newSession, type SessionRecord } from '@lotsman/session';

/** One remote session as the list needs it (a `WireSession` with its device). */
export interface RemoteRowSession {
  readonly id: string;
  readonly agent: string;
  readonly folder: string;
  readonly label: string;
  readonly updatedAt: string;
  readonly parent?: string;
  /** The device the parent runs on, when it is not the session's own. */
  readonly parentDevice?: string;
  readonly activity?: 'running' | 'waiting';
  /** The avatar's symbol the naming agent picked, as the serving device sent it. */
  readonly icon?: string;
}

export interface RemoteRowDevice {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly sessions: readonly RemoteRowSession[];
}

/** Where a remote row comes from. */
export interface RemoteOrigin {
  readonly device: string;
  readonly name: string;
  readonly online: boolean;
  readonly sessionId: string;
  readonly activity?: 'running' | 'waiting';
}

const PREFIX = 'remote:';

/** The list key of a remote session. */
export function remoteKey(device: string, id: string): string {
  return `${PREFIX}${device}:${id}`;
}

export function isRemoteKey(key: string): boolean {
  return key.startsWith(PREFIX);
}

export class RemoteRows {
  readonly records: readonly SessionRecord[];
  readonly #origins: ReadonlyMap<string, RemoteOrigin>;

  private constructor(records: SessionRecord[], origins: Map<string, RemoteOrigin>) {
    this.records = records;
    this.#origins = origins;
  }

  static readonly empty = new RemoteRows([], new Map());

  /**
   * The rows of `devices`. `here` is this device's id as other devices know it (for a parent here),
   * or `null` when no node runs.
   */
  static from(devices: readonly RemoteRowDevice[], here: string | null): RemoteRows {
    const records: SessionRecord[] = [];
    const origins = new Map<string, RemoteOrigin>();
    for (const device of devices) {
      for (const session of device.sessions) {
        const key = remoteKey(device.id, session.id);
        const parentDevice = session.parentDevice ?? device.id;
        const parent =
          session.parent === undefined
            ? undefined
            : parentDevice === PARENT_ON_READER || parentDevice === here
              ? session.parent
              : remoteKey(parentDevice, session.parent);
        records.push({
          ...newSession({
            id: key,
            agent: session.agent,
            cwd: session.folder,
            title: session.label,
            at: session.updatedAt,
          }),
          ...(parent !== undefined ? { parent } : {}),
          ...(session.icon !== undefined ? { avatarIcon: session.icon } : {}),
        });
        origins.set(key, {
          device: device.id,
          name: device.name,
          online: device.online,
          sessionId: session.id,
          ...(session.activity ? { activity: session.activity } : {}),
        });
      }
    }
    return new RemoteRows(records, origins);
  }

  /** The origin of a row, or `undefined` for a local one. */
  of(key: string): RemoteOrigin | undefined {
    return this.#origins.get(key);
  }

  /** Which remote rows run or wait, by key, for the list's activity marks. */
  activity(): Map<string, 'running' | 'waiting'> {
    const out = new Map<string, 'running' | 'waiting'>();
    for (const [key, origin] of this.#origins) if (origin.activity) out.set(key, origin.activity);
    return out;
  }
}

/** Local and remote rows together; with `onlyHere` the remote ones are left out. */
export function mergeRows(
  local: readonly SessionRecord[],
  remote: RemoteRows,
  onlyHere: boolean,
): SessionRecord[] {
  // A local child of another device's session nests under that session's row.
  const own = local.map((record) =>
    record.parent !== undefined && record.parentDevice !== undefined && !onlyHere
      ? { ...record, parent: remoteKey(record.parentDevice, record.parent) }
      : record,
  );
  return onlyHere ? own : [...own, ...remote.records];
}
