/**
 * How an agent's program (`claude`, `opencode`, `pi`) or its ACP adapter got onto this machine, and so who
 * updates it (ADR 0054). Pure over the facts `program-probe.ts` gathers.
 *
 * **The way of installing decides where "the latest version" is asked and which command updates.** npm's
 * `latest` says nothing about a program npm did not install: the npm package `opencode-ai` stood at 1.19.6
 * while OpenCode's own installer had put 2.6.1 on the machine, and offering npm's version would have been a
 * downgrade.
 *
 * Paths measured in throwaway homes on 2026-12-23: Claude Code 2.1.352, OpenCode 2.6.1, Pi 1.9.0, pi-acp
 * through npm 11, pnpm 12.30 and Volta 2.0.2.
 */

import { BUNDLED_PREFIX } from './catalog.ts';
import { agentLabel } from './new-chat.ts';

/** One program Lotsman knows how to look at: an agent itself, or the adapter its chats run through. */
export interface KnownProgram {
  /** `claude`, `claude:adapter`: unique, and what `lotsman agents --update` takes. */
  readonly key: string;
  readonly agentId: string;
  readonly part: 'agent' | 'adapter';
  readonly program: string;
  /** Its npm package names, today's first; OpenCode changed its name with version 2. */
  readonly packages: readonly string[];
  /**
   * Chats start this program, so an update reaches them. False for `claude`: a Lotsman chat runs the copy
   * of Claude Code inside the adapter's SDK, and the one on PATH only serves the terminal.
   */
  readonly inChats: boolean;
}

export const KNOWN_PROGRAMS: readonly KnownProgram[] = [
  {
    key: 'opencode',
    agentId: 'opencode',
    part: 'agent',
    program: 'opencode',
    packages: ['@opencode/cli', '@opencode-ai/cli', 'opencode-ai'],
    inChats: true,
  },
  {
    key: 'claude',
    agentId: 'claude',
    part: 'agent',
    program: 'claude',
    packages: ['@anthropic-ai/claude-code'],
    inChats: false,
  },
  {
    key: 'claude:adapter',
    agentId: 'claude',
    part: 'adapter',
    program: 'claude-agent-acp',
    packages: ['@agentclientprotocol/claude-agent-acp'],
    inChats: true,
  },
  {
    key: 'pi',
    agentId: 'pi',
    part: 'agent',
    program: 'pi',
    packages: ['@earendil-works/pi-coding-agent'],
    inChats: true,
  },
  {
    key: 'pi:adapter',
    agentId: 'pi',
    part: 'adapter',
    program: 'pi-acp',
    packages: ['pi-acp'],
    inChats: true,
  },
];

/** The name a person reads: "Claude Code", or "Claude Code adapter". English, for the CLI and logs. */
export function knownProgramName(known: KnownProgram): string {
  return known.part === 'agent' ? agentLabel(known.agentId) : `${agentLabel(known.agentId)} adapter`;
}

/**
 * `own`: the agent's own installer. `system`: installed for the whole machine, by a distribution package or
 * an administrator. `other`: a manager Lotsman can name and does not run. `unknown`: nothing fits, so
 * nothing is offered.
 */
export type InstallOwner = 'own' | 'npm' | 'pnpm' | 'volta' | 'bundled' | 'system' | 'other' | 'unknown';

/** What the machine says about one program that was found. */
export interface ProgramFacts {
  /** Where PATH finds it. */
  readonly path: string;
  /** The same with symlinks resolved; `null` when unreadable (a host path seen from a Flatpak). */
  readonly real: string | null;
  /** The npm package behind it, or `null`. `manifest` is the path of its `package.json`. */
  readonly package: { readonly name: string; readonly version: string; readonly manifest: string } | null;
  /** The version of Pi's own installer's current release, when that is what `path` starts. */
  readonly managedPi?: string | null;
  /** Whether this person may replace the installed files. */
  readonly writable: boolean;
  /** Lotsman's own copy (ADR 0006). */
  readonly bundled?: boolean;
}

export interface ProgramInstall {
  readonly owner: InstallOwner;
  /** The manager's name, for `other`. */
  readonly manager: string | null;
  /** npm's prefix the package lives in: the npm on PATH may belong to another Node. */
  readonly prefix: string | null;
}

const MANAGERS: readonly (readonly [name: string, path: RegExp])[] = [
  ['Homebrew', /\/(?:Cellar|Caskroom)\//],
  ['Nix', /^\/nix\/|\/\.nix-profile\//],
  ['Snap', /^\/snap\//],
  ['Flatpak', /\/flatpak\/(?:exports|app)\//],
  ['mise', /\/installs\/npm-[^/]+\/|\/mise\/shims\/|\/mise$/],
  ['Bun', /\/install\/global\/node_modules\/|\/\.bun\/bin\//],
  ['Yarn', /\/\.?yarn\/(?:global|berry)\//],
];

/** `/usr` without `/usr/local`, and `/opt`: where a distribution puts programs. */
const SYSTEM = /^\/(?:usr\/(?!local\/)|opt\/|bin\/|sbin\/)/;

const NPM_ROOT = /^(.*)\/lib\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/;

function ownInstall(known: KnownProgram, facts: ProgramFacts, paths: readonly string[]): boolean {
  switch (known.key) {
    case 'claude':
      return paths.some((path) => /\/claude\/versions\/[^/]+$/.test(path));
    case 'opencode':
      return paths.some((path) => path.endsWith('/.opencode/bin/opencode'));
    case 'pi':
      return facts.managedPi != null;
    default:
      return false;
  }
}

export function classifyInstall(known: KnownProgram, facts: ProgramFacts): ProgramInstall {
  const of = (owner: InstallOwner, more: Partial<ProgramInstall> = {}): ProgramInstall => ({
    owner,
    manager: null,
    prefix: null,
    ...more,
  });
  const manifest = facts.package?.manifest ?? null;
  const paths = [facts.real, facts.path, manifest].filter((path): path is string => path !== null);
  if (facts.bundled || paths.some((path) => path.startsWith(`${BUNDLED_PREFIX}/`))) return of('bundled');
  if (paths.some((path) => /\/volta-shim$|\/tools\/image\/packages\//.test(path))) return of('volta');
  if (ownInstall(known, facts, paths)) return of(facts.writable ? 'own' : 'system');
  for (const [manager, pattern] of MANAGERS) {
    if (paths.some((path) => pattern.test(path))) return of('other', { manager });
  }
  if (facts.package !== null && paths.some((path) => /\/\.?pnpm\//.test(path))) return of('pnpm');
  const prefix = manifest === null ? undefined : NPM_ROOT.exec(manifest)?.[1];
  // A prefix this person cannot write is an administrator's, whoever ran npm there.
  if (prefix !== undefined)
    return facts.writable && !SYSTEM.test(manifest!) ? of('npm', { prefix }) : of('system');
  if (paths.some((path) => SYSTEM.test(path))) return of('system');
  return of('unknown');
}
