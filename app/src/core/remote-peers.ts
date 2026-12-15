/**
 * The paired devices a node can show sessions of (ADR 0034): not revoked, known to the node, and
 * whether it reaches them now. One reading for the window's own node and for `listen`'s, which a window
 * asks over the local link when `listen` holds the node.
 *
 * No `gi://`.
 */

import type { DevicePresence } from '@lotsman/core';

export interface RemotePeer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

/** Pure: the device list as the manager reads it, and the node's presence. */
export function remotePeers(
  devices: readonly { readonly id: string; readonly name: string; readonly revoked?: boolean }[],
  presence: readonly DevicePresence[],
): RemotePeer[] {
  const connected = new Map(presence.map((entry) => [entry.id, entry.connected]));
  return devices
    .filter((device) => !device.revoked && connected.has(device.id))
    .map((device) => ({ id: device.id, name: device.name, online: connected.get(device.id) === true }));
}
