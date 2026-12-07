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
export const BASE_DIR_NAME = 'lotsman';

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

/** This build's app id and directory name. */
export const APP_ID_NOW = appIdFor(buildProfile);
export const DIR_NAME_NOW = dirNameFor(buildProfile);
