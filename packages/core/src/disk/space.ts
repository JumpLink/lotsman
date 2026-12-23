/**
 * How short of space the file systems are that Lotsman's sessions work on (ADR 0057). Pure: the caller runs
 * `df`, a test names the numbers and the clock.
 *
 * **Absolute and relative together.** A tenth of a large disk is plenty, and ten gigabytes are more than a
 * small one has. So a mark is a share of the disk, and never more than a fixed amount.
 */

const MB = 1000 ** 2;
const GB = 1000 ** 3;

/** What a person knows a file system by. */
export type DiskRole = 'home' | 'system' | 'temporary' | 'folder';

export interface DiskPlace {
  readonly role: DiskRole;
  readonly path: string;
}

export interface FileSystem {
  readonly mount: string;
  /** All of `DiskRole` that live on it, each once. */
  readonly roles: readonly DiskRole[];
  readonly total: number;
  /** What a person's programs can still write, without what is kept for root. */
  readonly free: number;
}

/** Below this a file system is not a disk: the image an immutable system starts from, for example. */
const SMALLEST = GB;

const unescaped = (path: string): string =>
  path.replace(/\\([0-7]{3})/g, (_all, code: string) => String.fromCharCode(parseInt(code, 8)));

/** Mount points nobody can write to, from `/proc/self/mounts`. The last line of a mount point is the one on top. */
function readOnlyMounts(mounts: string): ReadonlySet<string> {
  const found = new Set<string>();
  for (const line of mounts.split('\n')) {
    const [, point, , options] = line.split(' ');
    if (point === undefined || options === undefined) continue;
    if (options.split(',').includes('ro')) found.add(unescaped(point));
    else found.delete(unescaped(point));
  }
  return found;
}

/**
 * The file systems of `places` from what `df -Pk` printed for each of them, in that order: `outputs[n]` is of
 * `places[n]`, `''` where there is no such folder. One that holds several places is there once.
 */
export function fileSystemsFrom(
  places: readonly DiskPlace[],
  outputs: readonly string[],
  mounts: string,
): readonly FileSystem[] {
  const readOnly = readOnlyMounts(mounts);
  const found = new Map<string, FileSystem>();
  places.forEach(({ role }, at) => {
    const line = (outputs[at] ?? '').trim().split('\n').at(-1) ?? '';
    const match = /^(.+?)\s+(\d+)\s+(\d+)\s+(\d+)\s+(?:\d+%|-)\s+(\/.*)$/.exec(line);
    if (!match) return;
    const [, device, blocks, , available, mount] = match as unknown as [string, ...string[]];
    const total = Number(blocks) * 1024;
    if (total < SMALLEST || readOnly.has(mount!)) return;
    // Two subvolumes are one disk with one free space; two `tmpfs` only share a name.
    const key = device!.startsWith('/') ? device! : mount!;
    const known = found.get(key);
    if (!known) found.set(key, { mount: mount!, roles: [role], total, free: Number(available) * 1024 });
    else if (!known.roles.includes(role)) found.set(key, { ...known, roles: [...known.roles, role] });
  });
  return [...found.values()];
}

/** Worse is greater, so stages compare as numbers. */
export const DISK_STAGE = { fine: 0, low: 1, veryLow: 2 } as const;
export type DiskStage = (typeof DISK_STAGE)[keyof typeof DISK_STAGE];

export interface DiskMarks {
  /** Below this many free bytes the stage begins. */
  readonly low: number;
  readonly veryLow: number;
}

export const diskMarks = (total: number): DiskMarks => ({
  low: Math.min(total * 0.1, 10 * GB),
  veryLow: Math.min(total * 0.03, 3 * GB),
});

/** The stage of one look, without memory of the ones before. */
export function diskStageOf({ total, free }: Pick<FileSystem, 'total' | 'free'>, factor = 1): DiskStage {
  const marks = diskMarks(total);
  if (free < marks.veryLow * factor) return DISK_STAGE.veryLow;
  return free < marks.low * factor ? DISK_STAGE.low : DISK_STAGE.fine;
}

/** A stage is left only when this much more than its mark is free. */
const LEAVE_FACTOR = 1.5;

export interface LowDisk extends FileSystem {
  readonly stage: Exclude<DiskStage, 0>;
}

/**
 * The stages over time. A disk counts as low after two looks in a row, because a build's temporary files are
 * gone by then; as very low at once, because the next write may fail.
 */
export class DiskStages {
  readonly #held = new Map<string, DiskStage>();
  #suspected: ReadonlySet<string> = new Set();

  /** Whether the next look should come soon, to confirm this one. */
  get unsure(): boolean {
    return this.#suspected.size > 0;
  }

  /** Those that are short of space now, the worst first. */
  look(systems: readonly FileSystem[]): readonly LowDisk[] {
    const suspected = new Set<string>();
    const low: LowDisk[] = [];
    for (const system of systems) {
      const { mount } = system;
      const held = this.#held.get(mount) ?? DISK_STAGE.fine;
      const seen = diskStageOf(system);
      let next = Math.max(seen, Math.min(held, diskStageOf(system, LEAVE_FACTOR))) as DiskStage;
      if (held === DISK_STAGE.fine && next === DISK_STAGE.low && !this.#suspected.has(mount)) {
        suspected.add(mount);
        next = DISK_STAGE.fine;
      }
      this.#held.set(mount, next);
      if (next !== DISK_STAGE.fine) low.push({ ...system, stage: next });
    }
    this.#suspected = suspected;
    return low.sort((a, b) => b.stage - a.stage || a.free - b.free);
  }
}

/** Which stage of which file system a person was already told of, by mount point. */
export type ToldDisks = Readonly<Record<string, DiskStage>>;

/** The one to tell of: low, and not told of at this stage yet. */
export const diskToTell = (low: readonly LowDisk[], told: ToldDisks): LowDisk | null =>
  low.find(({ mount, stage }) => stage > (told[mount] ?? DISK_STAGE.fine)) ?? null;

export const withTold = (told: ToldDisks, low: readonly LowDisk[]): ToldDisks => ({
  ...told,
  ...Object.fromEntries(
    low.map(({ mount, stage }) => [mount, Math.max(stage, told[mount] ?? DISK_STAGE.fine) as DiskStage]),
  ),
});

/**
 * What is still worth remembering: a file system with room again starts a new time the next time. One that is
 * not in this look (a disk that is not plugged in) keeps its entry.
 */
export function stillTold(told: ToldDisks, systems: readonly FileSystem[]): ToldDisks {
  const fine = new Set(
    systems.filter((one) => diskStageOf(one, LEAVE_FACTOR) === DISK_STAGE.fine).map(({ mount }) => mount),
  );
  return Object.fromEntries(Object.entries(told).filter(([mount]) => !fine.has(mount)));
}

export function parseTold(value: unknown): ToldDisks {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, DiskStage] => entry[1] === DISK_STAGE.low || entry[1] === DISK_STAGE.veryLow,
    ),
  );
}

/** "300 MB", "8.4 GB" or "2 TB", in thousands as disks are sold and GNOME counts them. */
export function diskText(bytes: number): string {
  if (bytes < GB) return `${bytes > 0 ? Math.max(1, Math.round(bytes / MB)) : 0} MB`;
  const [size, unit] = bytes < 1000 * GB ? [bytes / GB, 'GB'] : [bytes / GB / 1000, 'TB'];
  return `${size < 100 ? size.toFixed(1).replace(/\.0$/, '') : Math.round(size)} ${unit}`;
}
