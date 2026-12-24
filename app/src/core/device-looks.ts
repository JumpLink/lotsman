/**
 * What each paired device last said it is (`DeviceLook`), in `devices/looks.json`: a device that is away keeps
 * its picture, also after a restart. Nothing here is a right, and a broken file is an empty one.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseDeviceLook, type DeviceLook } from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';

export class DeviceLooks {
  readonly #file: string;
  #looks: Map<string, DeviceLook> | null = null;

  constructor(devicesDir: string) {
    this.#file = join(devicesDir, 'looks.json');
  }

  get(id: string): DeviceLook | undefined {
    return this.#read().get(id);
  }

  /** Keep what `id` said. Returns whether it is news. */
  set(id: string, { os, form }: DeviceLook): boolean {
    const look = parseDeviceLook({ os, form });
    const before = this.get(id);
    if (!look || (before?.os === look.os && before.form === look.form)) return false;
    this.#read().set(id, look);
    try {
      writePrivateFile(this.#file, `${JSON.stringify(Object.fromEntries(this.#read()))}\n`, 'looks');
    } catch {
      // Known for as long as this process runs; it is asked again after that.
    }
    return true;
  }

  #read(): Map<string, DeviceLook> {
    if (this.#looks) return this.#looks;
    const looks = new Map<string, DeviceLook>();
    try {
      const file = JSON.parse(readFileSync(this.#file, 'utf8')) as unknown;
      for (const [id, value] of Object.entries(file ?? {})) {
        const look = parseDeviceLook(value);
        if (look) looks.set(id, look);
      }
    } catch {
      // Not there yet, or not ours.
    }
    return (this.#looks = looks);
  }
}
