/**
 * Where lotsman keeps things — this app's answer, resolved from the environment.
 *
 * The one promise: **nothing is ever written inside the repository.** A session file holds the text
 * of a person's conversations with an agent, and this repository is public — a stray session file
 * would be a permanent leak. `.gitignore` is the second line of defence; not writing there is the
 * first, and it lives here.
 *
 * Every function takes the environment as an argument, so a test says "with `XDG_DATA_HOME` set to
 * this" instead of mutating the world to find out where the code writes.
 *
 * The `LotsmanPaths` shape itself, and `lotsmanPathsUnder(root)` for a host that hands lotsman a
 * directory, are in `@lotsman/core`: core takes the paths and never resolves them, and XDG plus the
 * `LOTSMAN_*` overrides are a decision only an app gets to make.
 *
 * **The directory name is the build profile's** (`lotsman`, or `lotsman-devel` for `--profile development`,
 * `build-profile.ts`); every function takes it as a last argument so a test can say which build it is.
 *
 * Every override is read with `envKnob`, so the `LOTSMAN_*` name a machine was set up with before
 * the rename still works and the `LOTSMAN_*` one wins.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import { currentSandboxFacts, envKnob, isSandboxed, type LotsmanPaths } from '@lotsman/core';

import { runDirName } from './build-profile.ts';

/** `$XDG_DATA_HOME`, or the XDG default. An explicit value must be absolute, per the spec. */
export function xdgDataHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['XDG_DATA_HOME']?.trim();
  return explicit && explicit.startsWith('/') ? explicit : join(homedir(), '.local', 'share');
}

/** The per-user data directory. `LOTSMAN_DATA_DIR` overrides it — for a test, or a second install. */
export function dataDir(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): string {
  return envKnob(env, 'DATA_DIR') || join(xdgDataHome(env), name);
}

/**
 * The session file. Mode `0600`, in a `0700` directory — set explicitly by the store, not
 * inherited from an umask that belongs to whoever started the process.
 */
export function sessionsFile(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): string {
  return envKnob(env, 'SESSIONS_FILE') || join(dataDir(env, name), 'sessions.json');
}

/** `$XDG_CONFIG_HOME`, or the XDG default. An explicit value must be absolute, per the spec. */
export function xdgConfigHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['XDG_CONFIG_HOME']?.trim();
  return explicit && explicit.startsWith('/') ? explicit : join(homedir(), '.config');
}

/** The per-user config directory. Named here rather than inlined, because the migration moves it. */
export function configDir(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): string {
  return join(xdgConfigHome(env), name);
}

/**
 * The settings file: a preference, so config rather than data. Mode `0600` in a `0700` directory, like
 * the session file, though it holds no credential and no conversation (`core/settings.ts`).
 */
export function settingsFile(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): string {
  return envKnob(env, 'SETTINGS_FILE') || join(configDir(env, name), 'settings.json');
}

/** `$XDG_CACHE_HOME`, or the XDG default. An explicit value must be absolute, per the spec. */
export function xdgCacheHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['XDG_CACHE_HOME']?.trim();
  return explicit && explicit.startsWith('/') ? explicit : join(homedir(), '.cache');
}

/**
 * The agents' last-offered options: a cache, so regenerable and under `$XDG_CACHE_HOME`.
 * `LOTSMAN_CONFIG_CACHE_FILE` overrides it.
 */
export function configCacheFile(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): string {
  return envKnob(env, 'CONFIG_CACHE_FILE') || join(xdgCacheHome(env), name, 'agent-options.json');
}

/** The `session/new` folder of the options probe: inside the cache, so no project gets its empty session. */
export function optionsProbeDir(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): string {
  return join(xdgCacheHome(env), name, 'options-probe');
}

/**
 * Where the sessions' temporary folders are (ADR 0057 point 18). `LOTSMAN_SESSION_TMP` names another place.
 * In a Flatpak it is not `$XDG_CACHE_HOME`: that one is 80 bytes long, too much for a socket below it, while the
 * folder in the home is the same one for the sandbox and for the agents on the host.
 */
export function sessionTmpRoot(
  env: NodeJS.ProcessEnv = process.env,
  name: string = runDirName(),
  sandboxed: boolean = isSandboxed(currentSandboxFacts()),
): string {
  const cache = sandboxed ? join(homedir(), '.cache') : xdgCacheHome(env);
  const other = envKnob(env, 'SESSION_TMP');
  return other?.startsWith('/') ? other : join(cache, name, 'tmp');
}

/**
 * Where the worktrees Lotsman makes for chats are (ADR 0060), and beside it `worktrees.d` with a note for each. In
 * a Flatpak not the app's own data directory: the agents and git run on the host, and the path stays the same one.
 */
export function ownFoldersRoot(
  env: NodeJS.ProcessEnv = process.env,
  name: string = runDirName(),
  sandboxed: boolean = isSandboxed(currentSandboxFacts()),
): string {
  const here = sandboxed && !envKnob(env, 'DATA_DIR');
  return join(here ? join(homedir(), '.local', 'share', name) : dataDir(env, name), 'worktrees');
}

/**
 * The registry's latest adapter versions, checked at most once a day (issue #433): a cache, under
 * `$XDG_CACHE_HOME`. `LOTSMAN_ADAPTER_VERSIONS_FILE` overrides it.
 */
export function adapterVersionsFile(
  env: NodeJS.ProcessEnv = process.env,
  name: string = runDirName(),
): string {
  return envKnob(env, 'ADAPTER_VERSIONS_FILE') || join(xdgCacheHome(env), name, 'adapter-versions.json');
}

/**
 * The dismissed-notices file: ids only, in the data directory. `LOTSMAN_NOTICES_FILE` overrides it.
 */
export function noticesFile(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): string {
  return envKnob(env, 'NOTICES_FILE') || join(dataDir(env, name), 'notices.json');
}

/** `$XDG_STATE_HOME`, or the XDG default. An explicit value must be absolute, per the spec. */
export function xdgStateHome(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env['XDG_STATE_HOME']?.trim();
  return explicit && explicit.startsWith('/') ? explicit : join(homedir(), '.local', 'state');
}

/** Where `lotsman listen` keeps its question store, run state, action log and locks (ADR 0003 §7). */
export interface ListenPaths {
  readonly stateDir: string;
  /** The people `listen` works for: private, outside the repository, read once at start. */
  readonly usersFile: string;
  /** The profiles every host shares (ADR 0007), read once at start. */
  readonly profilesFile: string;
  /** The legacy file users, profiles and tasks used to share. Only the one-shot migration reads it. */
  readonly tasksFile: string;
  /** One directory per task, each with a SKILL.md (ADR 0007 §6). */
  readonly tasksDir: string;
}

/** `LOTSMAN_STATE_DIR`, `LOTSMAN_USERS_FILE`, `LOTSMAN_PROFILES_FILE`, `LOTSMAN_TASKS_DIR` and `LOTSMAN_TASKS_FILE` (the legacy file) override the XDG defaults. */
export function listenPaths(env: NodeJS.ProcessEnv = process.env, name: string = runDirName()): ListenPaths {
  return {
    stateDir: envKnob(env, 'STATE_DIR') || join(xdgStateHome(env), name),
    usersFile: envKnob(env, 'USERS_FILE') || join(configDir(env, name), 'users.json'),
    profilesFile: envKnob(env, 'PROFILES_FILE') || join(configDir(env, name), 'profiles.json'),
    tasksDir: envKnob(env, 'TASKS_DIR') || join(configDir(env, name), 'tasks'),
    tasksFile: envKnob(env, 'TASKS_FILE') || join(configDir(env, name), 'tasks.json'),
  };
}

/** The app's defaults: XDG, with the `LOTSMAN_*` overrides, exactly as the functions above resolve them. */
export function lotsmanPaths(
  env: NodeJS.ProcessEnv = process.env,
  name: string = runDirName(),
): LotsmanPaths {
  return {
    dataDir: dataDir(env, name),
    configDir: configDir(env, name),
    sessionsFile: sessionsFile(env, name),
    settingsFile: settingsFile(env, name),
    noticesFile: noticesFile(env, name),
  };
}
