/**
 * The build profile (`gjsify build --profile development`) as app-core needs it: which app id and
 * which directory name this build owns. Pure and free of `gi://`, so Node tests it.
 *
 * **A mirror of `@gjsify/adwaita-app`'s `profile.ts` on purpose.** Its barrel imports `gi://`, so
 * `core/` cannot take `profileAppId`/`appDirName` from it (the same reason `i18n-gettext.ts` does not use
 * its `initLocale`); the GUI entry uses the real helpers for the window. Both read the same CLI define.
 */

declare const __GJSIFY_PROFILE__: string | undefined;
declare const __GJSIFY_APP_VERSION__: string | undefined;

export type BuildProfile = 'default' | 'development';

/** The id the default profile ships under. The gettext domain stays this literal (`i18n.ts`). */
export const BASE_APP_ID = 'eu.jumplink.Lotsman';

/** The directory name the default profile owns under XDG config, data, state and cache. */
const BASE_DIR_NAME = 'lotsman';

/** The profile this build was made for. A plain `tsc` or test run has no define: `default`. */
export const buildProfile: BuildProfile =
  typeof __GJSIFY_PROFILE__ !== 'undefined' && __GJSIFY_PROFILE__ === 'development'
    ? 'development'
    : 'default';

/** The version the CLI derived (git describe under development), if this is a CLI build. */
export const builtVersion: string | undefined =
  typeof __GJSIFY_APP_VERSION__ === 'undefined' ? undefined : __GJSIFY_APP_VERSION__;

/** `<id>.Devel` under development, `id` itself otherwise. */
export function appIdFor(profile: BuildProfile, id: string = BASE_APP_ID): string {
  return profile === 'development' && !id.endsWith('.Devel') ? `${id}.Devel` : id;
}

/** `lotsman-devel` under development, `lotsman` otherwise — what a dev build never shares. */
export function dirNameFor(profile: BuildProfile): string {
  return profile === 'development' ? `${BASE_DIR_NAME}-devel` : BASE_DIR_NAME;
}

/**
 * The profile a CLI run works on (ADR 0030, amendment): `--profile <name>` wins over `LOTSMAN_PROFILE`,
 * else the profile this bundle was built for. Only `development` and `default` exist; anything else is
 * an error, never a silent fallback to the wrong directory.
 */
export function profileForRun(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  built: BuildProfile = buildProfile,
): BuildProfile {
  let asked: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--profile') asked = argv[i + 1];
    else if (arg.startsWith('--profile=')) asked = arg.slice('--profile='.length);
  }
  asked ??= env['LOTSMAN_PROFILE']?.trim() || undefined;
  if (asked === undefined) return built;
  if (asked === 'development' || asked === 'default') return asked;
  throw new Error(`unknown profile "${asked}": use "default" or "development"`);
}

/** This build's app id. */
export const APP_ID_NOW = appIdFor(buildProfile);

let current: BuildProfile = buildProfile;

/** The profile this process works on: the build's, unless the CLI picked another (`useRunProfile`). */
export function runProfile(): BuildProfile {
  return current;
}

/** The directory name of `runProfile()`: every path function's default. */
export function runDirName(): string {
  return dirNameFor(current);
}

/**
 * The CLI entry calls this once with `profileForRun`'s answer. Without it a default bundle run for the
 * development profile reads some files from the default directories and writes others to the devel ones.
 */
export function useRunProfile(profile: BuildProfile): void {
  current = profile;
}
