/**
 * The free space of the file systems Lotsman's sessions work on, looked at seldom (ADR 0057): one `df` in a
 * process of its own, never a walk through folders.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  DISK_STAGE,
  diskStageOf,
  DiskStages,
  diskToTell,
  envKnob,
  fileSystemsFrom,
  parseTold,
  stillTold,
  withTold,
  type DiskPlace,
  type FileSystem,
  type LowDisk,
  type ToldDisks,
} from '@lotsman/core';

import { runQuietly } from './disk-script.ts';
import { writePrivateFile } from './private-file.ts';

/** `/var` beside `/`: an immutable system starts from an image and keeps everything it writes there. */
export function diskPlaces(folder?: string): readonly DiskPlace[] {
  return [
    { role: 'home', path: homedir() },
    { role: 'system', path: '/' },
    { role: 'system', path: '/var' },
    { role: 'temporary', path: '/tmp' },
    { role: 'temporary', path: '/var/tmp' },
    { role: 'temporary', path: tmpdir() },
    ...(folder === undefined ? [] : [{ role: 'folder', path: folder } as const]),
  ];
}

const SPACE_SCRIPT = `
while IFS= read -r place; do df -Pk "$place" 2>/dev/null </dev/null | tail -n 1; echo --; done
cat /proc/self/mounts`;

const LIMIT_MS = 10_000;

/** Each file system once; none where `df` does not say. */
export async function readFileSystems(
  places: readonly DiskPlace[] = diskPlaces(),
): Promise<readonly FileSystem[]> {
  const { stdout } = await runQuietly(['sh', '-c', SPACE_SCRIPT], {
    input: `${places.map(({ path }) => path).join('\n')}\n`,
    limitMs: LIMIT_MS,
  });
  const parts = stdout.split(/^--\n/m);
  return fileSystemsFrom(places, parts.slice(0, places.length), parts[places.length] ?? '');
}

/** Whether `folder` is, or would be, on a file system that is nearly full. */
export async function nearlyFull(folder: string): Promise<boolean> {
  while (!existsSync(folder) && folder !== dirname(folder)) folder = dirname(folder);
  const systems = await readFileSystems([{ role: 'folder', path: folder }]);
  return systems.some((one) => diskStageOf(one) === DISK_STAGE.veryLow);
}

const FIRST_MS = 20_000;
const LOOK_MS = 5 * 60_000;
/** A first look that found too little is checked soon, so that a build's peak is no alarm. */
const AGAIN_MS = 45_000;

export const toldFile = (stateDir: string): string => join(stateDir, 'disk-told.json');

function readTold(file: string): ToldDisks {
  try {
    return parseTold(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return {};
  }
}

export interface DiskWatchOptions {
  readonly stateDir: string;
  readonly log: (line: string) => void;
  /** What to tell the person now, or `null`; called when that may have changed. */
  readonly onNotice: (low: LowDisk | null) => void;
  readonly read?: () => Promise<readonly FileSystem[]>;
}

export class DiskWatch {
  readonly #options: DiskWatchOptions;
  readonly #stages = new DiskStages();
  readonly #file: string;
  #told: ToldDisks;
  #low: readonly LowDisk[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #closed = false;

  constructor(options: DiskWatchOptions) {
    this.#options = options;
    this.#file = toldFile(options.stateDir);
    this.#told = readTold(this.#file);
  }

  /** What to tell the person now, or `null`. */
  get notice(): LowDisk | null {
    return diskToTell(this.#low, this.#told);
  }

  start(): this {
    this.#next(FIRST_MS);
    return this;
  }

  async look(): Promise<readonly FileSystem[]> {
    const systems = await (this.#options.read ?? readFileSystems)();
    if (this.#closed) return systems;
    this.#low = this.#stages.look(systems);
    this.#keep(stillTold(this.#told, systems));
    this.#options.onNotice(this.notice);
    return systems;
  }

  /** The person has read it: not again until there was room in between, or it got worse. */
  told(): void {
    if (this.#low.length === 0) return;
    this.#keep(withTold(this.#told, this.#low));
    this.#options.onNotice(this.notice);
  }

  close(): void {
    this.#closed = true;
    if (this.#timer) clearTimeout(this.#timer);
  }

  #next(ms: number): void {
    if (this.#closed) return;
    this.#timer = setTimeout(() => {
      this.look()
        .catch((error: unknown) => this.#options.log(`disk: not read: ${String(error)}`))
        .finally(() => this.#next(this.#stages.unsure ? AGAIN_MS : LOOK_MS));
    }, ms);
  }

  /** On a full disk the note may be lost, and then the person is told again after a restart. */
  #keep(next: ToldDisks): void {
    if (JSON.stringify(next) === JSON.stringify(this.#told)) return;
    this.#told = next;
    try {
      writePrivateFile(this.#file, `${JSON.stringify(next)}\n`, 'disk');
    } catch (error) {
      this.#options.log(`disk: not kept: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

/** `null` where there is nothing to read, or `LOTSMAN_DISK_WATCH=0` turned it off. */
export function startDiskWatch(
  options: DiskWatchOptions,
  env: NodeJS.ProcessEnv = process.env,
): DiskWatch | null {
  const knob = envKnob(env, 'DISK_WATCH')?.toLowerCase();
  if (knob === '0' || knob === 'false' || process.platform !== 'linux') return null;
  return new DiskWatch(options).start();
}
