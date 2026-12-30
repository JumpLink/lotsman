/**
 * The box of a page when the app itself is a Flatpak: Flatpak's own, made by its portal, with a memory limit that a
 * helper on the host sets. Pure: the command lines, and what comes back.
 *
 * bubblewrap cannot be used in there: a Flatpak may not make namespaces. `flatpak-spawn --sandbox` asks the portal for a
 * second, empty instance of the app instead, which every app may do. The portal puts it in a scope of its own, and the
 * limit is set on that from the host, which needs `--talk-name=org.freedesktop.Flatpak`. An app without it has no pages.
 *
 * **There is no weaker form of it**, as in `box.ts`: no limit read back, no page.
 */

import { FLATPAK_SPAWN } from '@lotsman/core';

import { insideVariables } from './box.ts';

/**
 * The portal hands on its own environment, which is the person's session with whatever keys are in it. `env -i` clears
 * it, and only the names of the display are taken over. Not `--clear-env`: on Flatpak 1.18 it leaves the portal's in,
 * and on 1.16 it takes from Flatpak itself what it needs to find the app (both measured).
 */
const CLEAN =
  'exec /usr/bin/env -i XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" WAYLAND_DISPLAY="$WAYLAND_DISPLAY" "$@"';

/**
 * `inside` in an instance without network, files, bus or environment. `/app` and `/usr` are there to read.
 *
 * `--watch-bus` ends it with this command, also when that is killed.
 */
export function flatpakBoxArgv(
  inside: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): string[] {
  const set = Object.entries(insideVariables(env)).map(([name, value]) => `${name}=${value}`);
  return [
    FLATPAK_SPAWN,
    '--sandbox',
    '--no-network',
    '--directory=/',
    '--watch-bus',
    '--sandbox-flag=share-display',
    '/bin/sh',
    '-c',
    CLEAN,
    'sh',
    ...set,
    ...inside,
  ];
}

/** Where a viewer has to be, so that the second instance has it as well. */
export const isInFlatpak = (viewer: string): boolean => viewer.startsWith('/app/');

/**
 * Stays while the page is there, in a scope of its own that wants the page's: systemd forgets a scope of Flatpak's at
 * once when it ends, and with it that the memory ran out (measured), but not one that somebody wants. Its stdin ends with
 * the app, however that ends. Then the page is killed before anything is said: nobody may be there to hear it. With Flatpak 1.16
 * a scope that failed stays listed until it is reset.
 */
const WATCH = `
cd "/sys/fs/cgroup$1" || exit 3
printf 'limit %s %s %s %s\\n' "$(cat memory.max)" "$(cat memory.swap.max)" "$(cat pids.max)" "$2"
cd /
read -r _
systemctl --user kill --signal=KILL "$2" >/dev/null 2>&1
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  case $(systemctl --user show --property=ActiveState --value "$2") in inactive | failed) break ;; esac
  sleep 0.05
done
result=$(systemctl --user show --property=Result --value "$2")
systemctl --user reset-failed "$2" >/dev/null 2>&1
printf 'end %s\\n' "$result"
`;

/** Finds the scope of an instance and limits it. systemd unescapes the name in a dependency once. */
const GUARD = `
pid=$(cat "\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/.flatpak/$1/pid") || exit 3
group=$(sed -n 's/^0:://p' "/proc/$pid/cgroup")
unit=\${group##*/}
case $unit in app-flatpak-*.scope) ;; *) exit 3 ;; esac
systemctl --user set-property --runtime "$unit" "MemoryMax=$2" MemorySwapMax=0 "TasksMax=$3" >/dev/null || exit 3
wanted=$(printf %s "$unit" | sed 's/\\\\/\\\\\\\\/g')
exec systemd-run --user --scope --quiet --collect --expand-environment=no "--unit=$4" "--property=Wants=$wanted" \\
  --description='Lotsman page, its limit' -- /bin/sh -c "$5" sh "$group" "$unit"
`;

export interface FlatpakLimit {
  readonly memoryMax: number;
  readonly tasksMax: number;
}

/** The helper on the host: limits `instance`, says what the kernel has, and waits for the end of its stdin. */
export function guardArgv(instance: string, limit: FlatpakLimit, unit: string): string[] {
  const args = [instance, String(limit.memoryMax), String(limit.tasksMax), unit, WATCH];
  // `flatpak-spawn` starts in our own folder, and one in `/app` is not there on the host.
  return [FLATPAK_SPAWN, '--host', '--directory=/', '/bin/sh', '-c', GUARD, 'sh', ...args];
}

export type GuardLine =
  | { readonly limit: FlatpakLimit & { readonly swapMax: number }; readonly unit: string }
  /** The page is gone. `result` is systemd's word for how. */
  | { readonly result: string };

/** What the helper said, or `null` for anything else. A limit that is `max` is none. */
export function parseGuardLine(line: string): GuardLine | null {
  const limit = /^limit (\d+) (\d+) (\d+) (app-flatpak-\S+\.scope)$/.exec(line);
  if (limit) {
    const [memoryMax, swapMax, tasksMax] = limit.slice(1, 4).map(Number) as [number, number, number];
    return { limit: { memoryMax, swapMax, tasksMax }, unit: limit[4]! };
  }
  const result = /^end ([a-z-]+)$/.exec(line)?.[1];
  return result === undefined ? null : { result };
}

/** What `flatpak-spawn` needs: the bus, on which the portal is. */
export function flatpakEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of ['PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  return kept;
}
