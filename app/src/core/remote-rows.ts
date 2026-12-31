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

import { PARENT_ON_READER, type DeviceLook } from '@lotsman/core';
import { isMoved, newSession, type SessionRecord } from '@lotsman/session';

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
  /** The agent of `parent` runs it by itself (ADR 0051). */
  readonly agentChild?: true;
  readonly activity?: 'running' | 'waiting';
  /** Its agent runs, and its device lets this one restart it (#433). */
  readonly mayRestart?: true;
  /** Put away on its device (ADR 0055), and whether that device lets this one change it. */
  readonly archived?: true;
  readonly mayArchive?: true;
  /** A favourite on its device (ADR 0067), and whether that device lets this one change it. */
  readonly favourite?: true;
  readonly mayFavourite?: true;
  /** The avatar's symbol the naming agent picked, as the serving device sent it. */
  readonly icon?: string;
  /** Where the session went, when another device took it over (`here`: the device that reads). */
  readonly movedTo?: { readonly device: string; readonly name: string; readonly at: string };
}

export interface RemoteRowDevice {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  readonly look?: DeviceLook;
  readonly sessions: readonly RemoteRowSession[];
}

/** Where a remote row comes from. */
export interface RemoteOrigin {
  readonly device: string;
  readonly name: string;
  readonly online: boolean;
  /** What kind of machine it is, for its picture. */
  readonly look?: DeviceLook;
  readonly sessionId: string;
  readonly activity?: 'running' | 'waiting';
  readonly mayRestart?: true;
  readonly archived?: true;
  readonly mayArchive?: true;
  readonly favourite?: true;
  readonly mayFavourite?: true;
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
          ...(parent !== undefined && session.agentChild ? { agentChild: true as const } : {}),
          ...(session.icon !== undefined ? { avatarIcon: session.icon } : {}),
          ...(session.movedTo !== undefined
            ? {
                movedTo: {
                  ...session.movedTo,
                  device:
                    session.movedTo.device === PARENT_ON_READER
                      ? (here ?? PARENT_ON_READER)
                      : session.movedTo.device,
                },
              }
            : {}),
        });
        origins.set(key, {
          device: device.id,
          name: device.name,
          online: device.online,
          ...(device.look ? { look: device.look } : {}),
          sessionId: session.id,
          ...(session.activity ? { activity: session.activity } : {}),
          ...(session.mayRestart ? { mayRestart: true as const } : {}),
          ...(session.archived ? { archived: true as const } : {}),
          ...(session.mayArchive ? { mayArchive: true as const } : {}),
          ...(session.favourite ? { favourite: true as const } : {}),
          ...(session.mayFavourite ? { mayFavourite: true as const } : {}),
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

/** `local` with the parents another device runs named by their rows. */
export function underRemote(local: readonly SessionRecord[]): SessionRecord[] {
  return local.map((record) =>
    record.parent !== undefined && record.parentDevice !== undefined
      ? { ...record, parent: remoteKey(record.parentDevice, record.parent) }
      : record,
  );
}

/** Local and remote rows together; with `onlyHere` the remote ones are left out. */
export function mergeRows(
  local: readonly SessionRecord[],
  remote: RemoteRows,
  onlyHere: boolean,
): SessionRecord[] {
  if (onlyHere) return [...local];
  // A local child of another device's session nests under that session's row.
  const rows = [...underRemote(local), ...remote.records];
  // A session that moved (ADR 0040) is listed by both devices. The copy without the mark is the live one;
  // the moved copy is hidden behind it, and stays when the live one is not listed, so nothing vanishes.
  const idOf = (row: SessionRecord): string => remote.of(row.id)?.sessionId ?? row.id;
  const live = new Set(rows.filter((row) => !isMoved(row)).map(idOf));
  return rows.filter((row) => !isMoved(row) || !live.has(idOf(row)));
}
