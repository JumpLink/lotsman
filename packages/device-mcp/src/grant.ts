/**
 * The grant: which state-changing tools the server may serve at all.
 *
 * Reading tools are always there. A tool that changes the phone is served only when the server was
 * started with the capability it needs, and checks it again on every call. A wildcard, an empty name or
 * an unknown name is an error at start: a grant that cannot be read is no grant, never "everything".
 *
 * Calls are the one read that still needs its grant: the history and the live call are personal
 * data, so `device_calls_recent` and `device_call_current` follow the changing tools' rule.
 */

export const CAPABILITIES = [
  'torch',
  'do_not_disturb',
  'airplane_mode',
  'mobile_data',
  'battery_saver',
  'volume',
  'brightness',
  'wifi',
  'bluetooth',
  'alarms',
  'calls',
] as const;

export type Capability = (typeof CAPABILITIES)[number];

/** Thrown for a grant name that is not a capability; `name` is what was written. */
export class GrantError extends Error {
  readonly name_: string;
  constructor(name: string) {
    super(`unknown capability "${name}"`);
    this.name = 'GrantError';
    this.name_ = name;
  }
}

export function isCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

/** Capabilities from `--grant a,b` style values; blank entries are skipped, anything else must be exact. */
export function parseGrants(values: readonly string[]): ReadonlySet<Capability> {
  const granted = new Set<Capability>();
  for (const value of values) {
    for (const part of value.split(',')) {
      const name = part.trim();
      if (name === '') continue;
      if (!isCapability(name)) throw new GrantError(name);
      granted.add(name);
    }
  }
  return granted;
}
