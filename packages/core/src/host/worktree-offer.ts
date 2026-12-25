/**
 * A worktree of its own for a new chat that a paired device starts here (ADR 0060, point 20). This host looks and
 * decides; the device hears what the switch says, in values, so that it says it in its own language.
 *
 * **What the setup command is stays here**, and so do the folders the repository leads to: the device only hears that
 * a command runs first.
 */

import type { OwnFolderProblem } from '../disk/own-folder.ts';

export interface RemoteFolderOffer {
  /** What the new branch starts from, as a person reads it. */
  readonly from: string;
  readonly fetchedAt: number | null;
  /** A command of that device's person runs in it before the first message. */
  readonly setsUp: boolean;
  /** Its Lotsman saves and removes the folder after the chat is archived. */
  readonly goes: boolean;
  /** The last new chat in this repository had one. */
  readonly on: boolean;
}

/** The host's own answer. `common` never crosses the link: it pins what was looked at until the folder is made. */
export type HostFolderOffer = RemoteFolderOffer & { readonly common: string };

const PLAIN = ['no-repository', 'space', 'unable'] as const;

/** Only what is named here goes out. */
export function folderAnswer(found: HostFolderOffer | OwnFolderProblem): Record<string, unknown> {
  if ('why' in found) {
    const { why } = found;
    if (why === 'taken' || why === 'name') return { problem: { why, branch: found.branch } };
    return { problem: { why: PLAIN.find((one) => one === why) ?? 'unable' } };
  }
  const { from, fetchedAt, setsUp, goes, on } = found;
  return { offer: { from, fetchedAt, setsUp, goes, on } };
}

/** As it came off the link; `null` for anything this version does not know. */
export function parseFolderAnswer(value: unknown): RemoteFolderOffer | OwnFolderProblem | null {
  const { offer, problem } = (value ?? {}) as Record<string, unknown>;
  if (typeof problem === 'object' && problem !== null) {
    const { why, branch } = problem as Record<string, unknown>;
    if ((why === 'taken' || why === 'name') && typeof branch === 'string') return { why, branch };
    const plain = PLAIN.find((one) => one === why);
    return plain ? { why: plain } : null;
  }
  const { from, fetchedAt, setsUp, goes, on } = (offer ?? {}) as Record<string, unknown>;
  if (typeof from !== 'string' || from === '') return null;
  if (fetchedAt !== null && typeof fetchedAt !== 'number') return null;
  if (typeof setsUp !== 'boolean' || typeof goes !== 'boolean' || typeof on !== 'boolean') return null;
  return { from, fetchedAt, setsUp, goes, on };
}

/** The branch a device names, `null` for none. Throws for anything else. */
export function wantedBranch(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > 200) throw new Error('the branch is not a name');
  return value;
}
