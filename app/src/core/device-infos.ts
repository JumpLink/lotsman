import type { HostInfo } from '@lotsman/core';

/** After a try without an answer the next one waits this long, then twice as long each time, up to the last. */
export const INFO_RETRY_MS = 5_000;
export const INFO_RETRY_MAX_MS = 60_000;

interface Known {
  /** `null`: online, and it has not answered yet. */
  info: HostInfo | null;
  /** The call that is open, for everybody who asks meanwhile. */
  asking: Promise<HostInfo | null> | null;
  misses: number;
  /** Not asked again on its own before this. */
  next: number;
}

/**
 * What each online device's host said about itself (`info`): its system and the agents it offers. A device
 * is often online before its host is up, so a call that fails is made again until one is answered: without
 * its agents nothing can be started there (#580).
 */
export class DeviceInfos {
  readonly #known = new Map<string, Known>();
  readonly #call: (device: string) => Promise<HostInfo | null>;

  /** `call` asks the device; it rejects or gives `null` when there is no answer. */
  constructor(call: (device: string) => Promise<HostInfo | null>) {
    this.#call = call;
  }

  /** `undefined`: offline or never asked. */
  get(device: string): HostInfo | null | undefined {
    return this.#known.get(device)?.info;
  }

  /** The device went offline: what it said no longer counts. */
  drop(device: string): void {
    this.#known.delete(device);
  }

  /** Whether it is time to ask an online device that has not answered. */
  due(device: string, now: number): boolean {
    const known = this.#known.get(device);
    return !known || (known.info === null && known.asking === null && now >= known.next);
  }

  /** Ask now, also a device that answered before. Joins a call that is open; rejects as `call` does. */
  ask(device: string, now: () => number = Date.now): Promise<HostInfo | null> {
    const known = this.#known.get(device) ?? { info: null, asking: null, misses: 0, next: 0 };
    this.#known.set(device, known);
    if (known.asking) return known.asking;
    const missed = (): void => {
      known.next = now() + Math.min(INFO_RETRY_MS * 2 ** known.misses, INFO_RETRY_MAX_MS);
      known.misses += 1;
    };
    known.asking = (async () => {
      try {
        const info = await this.#call(device);
        if (info) {
          known.info = info;
          known.misses = 0;
        } else missed();
        return info;
      } catch (error) {
        missed();
        throw error;
      } finally {
        known.asking = null;
      }
    })();
    return known.asking;
  }
}
