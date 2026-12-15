/**
 * Online state per device with a short grace: `@gjsify/peer` swaps a device's channel when a better
 * path wins, and the old channel closes a moment before (or after) the new one opens. Without a grace
 * the Devices page shows the device offline for that moment. A device counts as online while a
 * channel is open, and for `graceMs` after its last one closed.
 */
export class PresenceGrace {
  readonly #graceMs: number;
  readonly #now: () => number;
  /** Device id → when its last channel closed; absent while open or never seen. */
  readonly #lostAt = new Map<string, number>();
  readonly #open = new Set<string>();

  constructor(graceMs: number, now: () => number) {
    this.#graceMs = graceMs;
    this.#now = now;
  }

  /** A channel opened. True when this is a change of state (the device was offline), not a swap. */
  opened(deviceId: string): boolean {
    const wasOnline = this.online(deviceId);
    this.#open.add(deviceId);
    this.#lostAt.delete(deviceId);
    return !wasOnline;
  }

  /** The device's last channel closed (call only when no other channel to it is open). */
  closed(deviceId: string): void {
    if (!this.#open.delete(deviceId)) return;
    this.#lostAt.set(deviceId, this.#now());
  }

  online(deviceId: string): boolean {
    if (this.#open.has(deviceId)) return true;
    const lost = this.#lostAt.get(deviceId);
    if (lost === undefined) return false;
    if (this.#now() - lost < this.#graceMs) return true;
    this.#lostAt.delete(deviceId);
    return false;
  }
}
