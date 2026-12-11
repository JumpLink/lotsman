/** The context on the real phone: the default buses, the default settings, `wpctl` from the PATH. */

import type { DeviceContext } from './bus.ts';
import { createExec, createGioBus, createGioFilesystem, createGioSettings } from './gio-bus.gjs.ts';

export function systemContext(): DeviceContext {
  return {
    bus: createGioBus(),
    settings: createGioSettings(),
    exec: createExec(),
    ledsDir: '/sys/class/leds',
    udevDir: '/run/udev/data',
    wpctl: 'wpctl',
    now: () => new Date(),
    homeFilesystem: createGioFilesystem(),
  };
}
