/** Whether the device runs on a battery that is getting low, from `/sys/class/power_supply`. */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Below this, work nobody asked for waits for the charger. */
export const LOW_BATTERY_PERCENT = 30;

function read(directory: string, name: string): string {
  try {
    return readFileSync(join(directory, name), 'utf8').trim();
  } catch {
    return '';
  }
}

/** `false` where there is no battery, or none that can be read. A mouse's battery is not the device's. */
export function batteryLow(root = '/sys/class/power_supply'): boolean {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    return false;
  }
  return names.some((name) => {
    const directory = join(root, name);
    if (read(directory, 'type') !== 'Battery' || read(directory, 'scope') === 'Device') return false;
    const percent = Number.parseInt(read(directory, 'capacity'), 10);
    return read(directory, 'status') === 'Discharging' && percent < LOW_BATTERY_PERCENT;
  });
}
