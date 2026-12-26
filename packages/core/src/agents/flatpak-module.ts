/**
 * The Flatpak module that bundles one catalog agent as `extra-data`.
 *
 * **Why generated.** The module is a function of the catalog entry: url, sha256 and size per arch, the
 * unpack directory and the binary's path. Written by hand in each host's manifest it is a second copy of
 * the pin that drifts on the next refresh. Lotsman's own manifest and a host's (Steuererklärung) both take
 * this output, so what a host installs is what lotsman installs.
 *
 * **No download here.** The catalog validator already refuses an entry without a 64-hex sha256 and a
 * positive size, so a missing checksum fails when the catalog is parsed — this function never fetches or
 * computes one.
 *
 * **Two forms.** `extra-data` is for a Flatpak that comes from a repository such as Flathub: the person's computer
 * fetches the agent at install time. A Flatpak in one file cannot do that and does not install at all, so
 * `builtInAgentModule` makes the agent part of the build, 90 MB larger. **It must be the last module**: its
 * `build-options` hold only while it is built, and the module after it may strip the file as one of its own.
 */

import { BUILT_IN_PREFIX, type BundledAgent, type BundledArch, type BundledDist } from './catalog.ts';

/** A flatpak-builder module (JSON form). Only the fields this generator writes. */
export interface FlatpakAgentModule {
  readonly name: string;
  readonly buildsystem: 'simple';
  readonly 'build-options'?: Readonly<Record<string, unknown>>;
  readonly 'build-commands': readonly string[];
  readonly sources: readonly Record<string, unknown>[];
}

/**
 * @param arches Restrict to these architectures; default is every arch the catalog pins.
 * @throws when `arches` names an arch the entry has no pin for, or is empty.
 */
export function flatpakAgentModule(agent: BundledAgent, arches?: readonly BundledArch[]): FlatpakAgentModule {
  const filename = `${agent.id}.tar.gz`;
  const sources: Record<string, unknown>[] = pins(agent, arches).map(({ arch, url, sha256, size }) => ({
    type: 'extra-data',
    filename,
    'only-arches': [arch],
    url,
    sha256,
    size,
  }));
  sources.push({
    type: 'script',
    'dest-filename': 'apply_extra',
    commands: [
      'set -e',
      `mkdir -p ${agent.installPath}`,
      `tar -xzf /app/extra/${filename} -C ${agent.installPath}`,
      `chmod 0755 ${agent.installPath}/${agent.binary}`,
      `rm -f /app/extra/${filename}`,
    ],
  });
  return {
    name: agent.id,
    buildsystem: 'simple',
    'build-commands': ['install -Dm755 apply_extra /app/bin/apply_extra'],
    sources,
  };
}

/** The same agent as a part of the build, for a Flatpak in one file. */
export function builtInAgentModule(agent: BundledAgent, arches?: readonly BundledArch[]): FlatpakAgentModule {
  const filename = `${agent.id}.tar.gz`;
  const into = `${BUILT_IN_PREFIX}/${agent.id}`;
  return {
    name: agent.id,
    buildsystem: 'simple',
    // opencode is a runtime with its program appended: taking debug information out of the file breaks it.
    'build-options': { 'no-debuginfo': true, strip: false },
    'build-commands': [
      `mkdir -p ${into}`,
      `tar -xzf ${filename} -C ${into}`,
      `chmod 0755 ${into}/${agent.binary}`,
    ],
    sources: pins(agent, arches).map(({ arch, url, sha256 }) => ({
      type: 'file',
      'dest-filename': filename,
      'only-arches': [arch],
      url,
      sha256,
    })),
  };
}

function pins(agent: BundledAgent, arches?: readonly BundledArch[]): BundledDist[] {
  const wanted = arches ?? agent.dist.map((dist) => dist.arch);
  if (wanted.length === 0) throw new Error(`flatpak module: no architecture requested for ${agent.id}`);
  return wanted.map((arch) => {
    const dist = agent.dist.find((entry) => entry.arch === arch);
    if (dist === undefined) throw new Error(`flatpak module: ${agent.id} has no pinned archive for ${arch}`);
    return dist;
  });
}
