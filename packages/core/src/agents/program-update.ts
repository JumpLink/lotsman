/**
 * What is installed, what is newer, and the exact commands that go there and back (ADR 0054). Pure.
 *
 * **The agent's own updater runs where it exists** (`claude update`, `opencode upgrade`, `pi update`): it
 * knows its own quirks, such as the install scripts npm 12 no longer runs by itself. pnpm, Volta and the
 * adapters get their package manager's command, pinned to the version that was shown.
 *
 * **Never a downgrade:** an offer exists only for a version that is semver-later than the installed one,
 * read from the source that belongs to the way the program was installed.
 */

import { isNewerVersion, type Release } from './adapter-update.ts';
import type { KnownProgram, ProgramInstall } from './program-install.ts';

/** A command to run, and the same as a person would type it. */
export interface UpdateCommand {
  readonly argv: readonly string[];
  readonly display: string;
}

export interface UpdatePlan {
  readonly from: string;
  readonly to: string;
  readonly command: UpdateCommand;
  /** Brings `from` back, or `null` where the installer cannot. */
  readonly back: UpdateCommand | null;
}

/** One known program on this machine. */
export interface ProgramState {
  readonly known: KnownProgram;
  /** Where PATH finds it. */
  readonly path: string;
  readonly version: string | null;
  readonly install: ProgramInstall;
  /** The newest version its source offers; `null` when nobody could be asked or nobody was. */
  readonly latest: string | null;
  /** The Claude Code version inside the adapter's SDK, which is what a Lotsman chat runs. */
  readonly carries: string | null;
  /** It updates itself in the background, so Lotsman runs no second updater beside it. */
  readonly updatesItself: boolean;
  /** `null` when nothing is newer or Lotsman may not update it. */
  readonly plan: UpdatePlan | null;
  /** The npm package behind it, where there is one. */
  readonly packageName?: string | null;
  /** Releases whose age is known, newest last. Only looked up for updates "by itself". */
  readonly releases?: readonly Release[];
}

/**
 * Where the newest version of a program is asked. `package` is an npm registry question; the others are
 * the addresses the agents' own updaters ask.
 */
export type VersionSource =
  | { readonly kind: 'package'; readonly name: string }
  | { readonly kind: 'claude' | 'opencode' | 'pi' };

/** `null` where Lotsman does not update, so nothing needs to be asked. */
export function versionSource(
  known: KnownProgram,
  install: ProgramInstall,
  packageName: string | null,
): VersionSource | null {
  if (install.owner === 'own') return { kind: known.agentId as 'claude' | 'opencode' | 'pi' };
  if (install.owner !== 'npm' && install.owner !== 'pnpm' && install.owner !== 'volta') return null;
  return packageName === null ? null : { kind: 'package', name: packageName };
}

/**
 * Claude Code updates itself while it runs, for its native and its npm install. Lotsman cannot see from
 * outside whether the person turned that off, and does not read their settings for it; either way it is
 * theirs to decide. OpenCode and Pi only say that a version is there.
 */
export function updatesItself(known: KnownProgram, install: ProgramInstall): boolean {
  return known.key === 'claude' && (install.owner === 'own' || install.owner === 'npm');
}

/** Packages whose install script fetches or links the program; npm 12 and pnpm 10 ask for a yes per package. */
const NEEDS_SCRIPT = new Set([
  '@anthropic-ai/claude-code',
  '@opencode/cli',
  '@opencode-ai/cli',
  'opencode-ai',
]);

function packageCommand(
  known: KnownProgram,
  install: ProgramInstall,
  packageName: string,
  version: string,
): readonly string[] | null {
  const spec = `${packageName}@${version}`;
  const script = NEEDS_SCRIPT.has(packageName);
  if (install.owner === 'volta') return ['volta', 'install', spec];
  if (install.owner === 'pnpm')
    return ['pnpm', 'add', '--global', ...(script ? [`--allow-build=${packageName}`] : []), spec];
  if (install.owner !== 'npm') return null;
  return [
    'npm',
    'install',
    '--global',
    ...(install.prefix === null ? [] : ['--prefix', install.prefix]),
    ...(script ? [`--allow-scripts=${packageName}`] : []),
    ...(known.key === 'pi' ? ['--ignore-scripts'] : []),
    spec,
  ];
}

/** The agent's own updater, for an install it recognises as its own. */
function ownCommand(known: KnownProgram, install: ProgramInstall, version: string): readonly string[] | null {
  if (install.owner !== 'own' && install.owner !== 'npm') return null;
  if (known.key === 'claude') return ['claude', 'update'];
  if (known.key === 'opencode') return ['opencode', 'upgrade', version];
  if (known.key === 'pi') return ['pi', 'update', '--self'];
  return null;
}

/** The way back with the agent's own tools; `claude install` would turn an npm install into a native one. */
function ownBack(known: KnownProgram, install: ProgramInstall, version: string): readonly string[] | null {
  if (known.key === 'opencode') return ownCommand(known, install, version);
  if (known.key === 'claude' && install.owner === 'own') return ['claude', 'install', version];
  return null;
}

/** Quoted only where a shell would split or expand it; a home path is shortened, which a shell expands. */
function shown(argv: readonly string[], home: string | null): string {
  return argv
    .map((word) => {
      const short = home && word.startsWith(`${home}/`) ? `~${word.slice(home.length)}` : word;
      return /^[\w@%+=:,./~^-]+$/.test(short) ? short : `'${word.replaceAll("'", `'\\''`)}'`;
    })
    .join(' ');
}

export interface PlanFacts {
  readonly known: KnownProgram;
  readonly path: string;
  readonly version: string | null;
  readonly install: ProgramInstall;
  readonly packageName: string | null;
  readonly latest: string | null;
  readonly home: string | null;
}

/** The commands that put one exact version in place, for a program as it is installed. */
function commandsOf(facts: Omit<PlanFacts, 'version' | 'latest'>) {
  const { known, install, packageName } = facts;
  const command = (argv: readonly string[] | null): UpdateCommand | null =>
    argv === null
      ? null
      : {
          // The very program that was looked at, not whichever the shell would find; it reads the same.
          argv: argv[0] === known.program ? [facts.path, ...argv.slice(1)] : argv,
          display: shown(argv, facts.home),
        };
  const pinned = (version: string) =>
    packageName === null ? null : packageCommand(known, install, packageName, version);
  return {
    update: (version: string) => command(ownCommand(known, install, version) ?? pinned(version)),
    // Only OpenCode's updater takes the version it should install; the others go to the newest one.
    exactly: (version: string) =>
      command(
        known.key === 'opencode' ? (ownCommand(known, install, version) ?? pinned(version)) : pinned(version),
      ),
    back: (version: string) => command(ownBack(known, install, version) ?? pinned(version)),
  };
}

export function updatePlan(facts: PlanFacts): UpdatePlan | null {
  const { version: from, latest: to } = facts;
  if (from === null || to === null || !isNewerVersion(to, from)) return null;
  const commands = commandsOf(facts);
  const forward = commands.update(to);
  return forward === null ? null : { from, to, command: forward, back: commands.back(from) };
}

const factsOf = (state: ProgramState) => ({
  known: state.known,
  path: state.path,
  install: state.install,
  packageName: state.packageName ?? null,
  home: null,
});

/**
 * The plan for an update nobody watches: it installs exactly `to`, and there is a way back. `null` where
 * either is missing (Pi's own installer has neither) and for Claude Code, which updates itself.
 */
export function unattendedPlan(state: ProgramState, to: string): UpdatePlan | null {
  const { version: from } = state;
  if (state.known.key === 'claude' || from === null || !isNewerVersion(to, from)) return null;
  const commands = commandsOf(factsOf(state));
  const command = commands.exactly(to);
  const back = commands.back(from);
  return command === null || back === null ? null : { from, to, command, back };
}

/** The way back to `version` for an update that was cut off, whatever is installed now. */
export function wayBack(state: ProgramState, version: string, cutOff: string): UpdatePlan | null {
  const back = commandsOf(factsOf(state)).back(version);
  return back === null ? null : { from: version, to: cutOff, command: back, back };
}

/** Worth telling a person outside the page: an update that a chat would notice. */
export function chatUpdates(states: readonly ProgramState[]): ProgramState[] {
  return states.filter((state) => state.plan !== null && state.known.inChats);
}

/** A key, or an agent id for all of its programs. */
export function selectPrograms(states: readonly ProgramState[], selector: string): ProgramState[] {
  const exact = states.filter((state) => state.known.key === selector && selector.includes(':'));
  return exact.length > 0 ? exact : states.filter((state) => state.known.agentId === selector);
}

/** `x.y.z[-pre]` anywhere in what `--version` printed ("2.1.355 (Claude Code)", "opencode v2.6.1"). */
export function versionIn(text: string): string | null {
  return /(?:^|[\sv])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(text)?.[1] ?? null;
}
