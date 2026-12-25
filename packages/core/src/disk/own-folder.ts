/**
 * A git worktree Lotsman makes for one chat (ADR 0060): what it is called, where it starts, what is written down
 * about it, and what proves later that it is still the same one. Pure: the app runs git and hands its output over.
 */

import { confirmationAge } from '../confirmation.ts';
import { displayCwd } from '../cwd.ts';
import { _, fmt } from '../i18n.ts';
import type { CopiedFile } from './folder-ready.ts';
import { isSavedState, type SavedState } from './saved-folder.ts';
import { isInside, repositoryName } from './worktrees.ts';

/** What the person chose in New Chat, or an agent asks for a session it starts. */
export interface OwnFolderWish {
  /** The name they gave the branch; `null`: Lotsman names it. */
  readonly branch: string | null;
  /** A branch, a tag, a commit, or `HEAD` of the chosen folder. Absent: the default branch as last fetched. */
  readonly from?: string;
  /**
   * The repository (`OwnFolderOffer.common`) an agent's start was judged for: another one that is at the folder by
   * the time the worktree is made gets none.
   */
  readonly common?: string;
}

/** What a repository offers a new worktree, as far as was last fetched. */
export interface OwnFolderOffer {
  readonly repository: string;
  /** The repository's git folder: the same for all its worktrees, so a choice is remembered under it. */
  readonly common: string;
  /** The checkout the person chose, without the subfolder. */
  readonly checkout: string;
  /** The chosen subfolder of it, `''` for the checkout itself. */
  readonly subfolder: string;
  /** The commit it starts from, and the branch that one is the end of. */
  readonly start: string;
  readonly from: string;
  /** When `from` was last fetched, in milliseconds; `null`: it is a local branch, or nobody can say. */
  readonly fetchedAt: number | null;
  /** Where `from` comes from, when it is a remote's branch: that one is fetched before the worktree is made. */
  readonly remote: { readonly name: string; readonly branch: string } | null;
}

/** The reason in git's lock, for people and tools that meet it. */
export const OWN_FOLDER_LOCK = 'made by Lotsman';

/** Said by `look`, one word and its value per line, and `end` as the last. Anything missing: no offer. */
export function ownFolderOfferFrom(output: string): OwnFolderOffer | null {
  const values = new Map<string, string>();
  const times: number[] = [];
  for (const line of output.split('\n')) {
    const space = line.indexOf(' ');
    const [word, value] = space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
    if (word === 'fetched') times.push(Number(value));
    else if (!values.has(word)) values.set(word, value);
  }
  const of = (word: string): string => values.get(word) ?? '';
  const [common, checkout, main, start, from] = ['common', 'top', 'main', 'start', 'from'].map(of) as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!values.has('end') || !/^[0-9a-f]{40,64}$/.test(start) || from === '') return null;
  if (![common, checkout, main].every((path) => path.startsWith('/'))) return null;
  const known = times.filter((time) => time > 0);
  return {
    repository: repositoryName(main),
    common,
    checkout,
    subfolder: of('prefix').replace(/\/$/, ''),
    start,
    from: from.replace(/^refs\/(heads|remotes\/[^/]+)\//, ''),
    remote: of('remote') !== '' && of('branch') !== '' ? { name: of('remote'), branch: of('branch') } : null,
    fetchedAt: from.startsWith('refs/remotes/') && known.length > 0 ? Math.max(...known) * 1000 : null,
  };
}

/** What git takes as a branch's name (`git check-ref-format`). Said while it is typed; git has the last word. */
export function isBranchName(name: string): boolean {
  return (
    name !== '' &&
    name !== '@' &&
    name !== 'HEAD' &&
    !name.startsWith('-') &&
    // eslint-disable-next-line no-control-regex
    !/[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\/|^\/|\/$|\.$/.test(name) &&
    name.split('/').every((part) => !part.startsWith('.') && !part.endsWith('.lock'))
  );
}

/** What `from` may be: a plain name, never one of git's expressions (`HEAD@{1}`, `:/text`, `a..b`). */
export const isStartPoint = (name: string): boolean => name === 'HEAD' || isBranchName(name);

/**
 * The folders a start in `offer` reaches beside the chosen one: the whole checkout, and the repository itself. A
 * folder can be a small part of a checkout, and its `.git` can lead to a repository anywhere.
 */
export const ownFolderReach = ({ checkout, common }: OwnFolderOffer): readonly string[] => [checkout, common];

/** Lotsman's own name for a branch says nothing of the chat: branch names get pushed. */
export const ownBranchName = (id: string): string => `lotsman/${id}`;

export const isOwnFolderId = (text: string): boolean => /^[a-z0-9]{6}$/.test(text);

/** The repository's name as the last part of a path; many tools show or use it. */
export function ownFolderName(repository: string): string {
  const name = repository.replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+/, '');
  return name === '' ? 'repository' : name;
}

/**
 * - `making`: cut off in between, half of it may be there. No session has had it.
 * - `made`: it is there.
 * - `removing`: its state is in a checked bundle, and the folder is whole, here or as `<six>.old`.
 * - `deleting`: the same, and nothing had changed. The folder may be there in part.
 * - `saved`: only the bundle is there.
 * - `restoring`: the bundle, and half of a folder as `<six>.new`.
 */
export type OwnFolderPhase = 'making' | 'made' | 'removing' | 'deleting' | 'saved' | 'restoring';
const PHASES: ReadonlySet<unknown> = new Set<OwnFolderPhase>([
  'making',
  'made',
  'removing',
  'deleting',
  'saved',
  'restoring',
]);
/** Without what was saved, these say nothing. */
const NEEDS_SAVED: ReadonlySet<unknown> = new Set<OwnFolderPhase>([
  'removing',
  'deleting',
  'saved',
  'restoring',
]);

/** What is written down about one, before the folder is made and as long as it or its saved state is there. */
export interface OwnFolderNote {
  readonly state: OwnFolderPhase;
  readonly repository: string;
  readonly common: string;
  readonly path: string;
  readonly branch: string;
  readonly start: string;
  /** Also in git's folder for the worktree; the same number there says it is the same worktree. */
  readonly mark: string;
  readonly madeAt: number;
  /** Those it belongs to. None: the chat never came about. */
  readonly sessions: readonly string[];
  /** The ignored files that came along (`.worktreeinclude`). */
  readonly copied?: readonly CopiedFile[];
  /** The checkout it was made from, where those came from. Absent in older notes. */
  readonly checkout?: string;
  /** What is in its bundle, also after it came back. */
  readonly saved?: SavedState;
  /** Of its sessions, those that whoever started them ended for good, and when. A message takes it back. */
  readonly ended?: Readonly<Record<string, number>>;
  /** Of its sessions, those that were started over (ADR 0029): another one has their place. */
  readonly replaced?: readonly string[];
  /**
   * The last session that had it was deleted. `agreed`: the person was told that this goes with it, and `commits` and
   * `files` how much of it was nowhere else. Without that it stays until they remove it.
   */
  readonly deleted?: DeletedChat;
}

export interface DeletedChat {
  readonly at: number;
  readonly agreed: boolean;
  readonly commits: number;
  readonly files: number;
}

const isDeletedChat = (value: unknown): boolean => {
  const { at, agreed, commits, files } = (value ?? {}) as Record<string, unknown>;
  return typeof agreed === 'boolean' && [at, commits, files].every((one) => typeof one === 'number');
};
const isTimes = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((one) => typeof one === 'number');

const isCopiedFile = (value: unknown): boolean => {
  const { path, hash } = (value ?? {}) as Record<string, unknown>;
  return typeof path === 'string' && typeof hash === 'string' && !/[\n\r]/.test(path + hash);
};

/** `null`: not one, or a part is missing. Then nothing may be removed on its word. */
export function ownFolderNoteFrom(value: unknown): OwnFolderNote | null {
  if (typeof value !== 'object' || value === null) return null;
  const one = value as Record<string, unknown>;
  const { state, repository, common, path, branch, start, mark, madeAt, sessions, copied, checkout, saved } =
    one;
  const { ended, replaced, deleted } = one;
  if (!PHASES.has(state) || (NEEDS_SAVED.has(state) && saved === undefined)) return null;
  const texts = [repository, common, path, branch, start, mark];
  if (!texts.every((text) => typeof text === 'string' && text !== '' && !text.includes('\n'))) return null;
  if (!(common as string).startsWith('/') || !(path as string).startsWith('/')) return null;
  if (typeof madeAt !== 'number' || !Array.isArray(sessions)) return null;
  if (!sessions.every((id) => typeof id === 'string')) return null;
  if (copied !== undefined && !(Array.isArray(copied) && copied.every(isCopiedFile))) return null;
  if (checkout !== undefined && !(typeof checkout === 'string' && /^\/[^\n]*$/.test(checkout))) return null;
  if (saved !== undefined && !isSavedState(saved)) return null;
  if (ended !== undefined && !isTimes(ended)) return null;
  if (replaced !== undefined && !(Array.isArray(replaced) && replaced.every((id) => typeof id === 'string')))
    return null;
  if (deleted !== undefined && !isDeletedChat(deleted)) return null;
  return one as unknown as OwnFolderNote;
}

/** Making one takes less; what is older and has no session is left from a start that failed or was cut off. */
export const UNUSED_MS = 10 * 60 * 1000;

/** No chat has it, and none ever had. One whose chat was deleted can hold work. */
export const hasNoChat = (note: OwnFolderNote): boolean =>
  note.sessions.length === 0 && note.deleted === undefined;

/** Whether `note` is of a worktree no chat ever got. */
export const neverUsed = (note: OwnFolderNote, now: number): boolean =>
  hasNoChat(note) && now - note.madeAt > UNUSED_MS;

/** Why one could not be made. */
export type OwnFolderProblem =
  | { readonly why: 'taken' | 'name'; readonly branch: string }
  | { readonly why: 'from'; readonly from: string }
  | { readonly why: 'no-repository' | 'space' | 'unable' }
  | { readonly why: 'git' | 'other'; readonly said: string };

export function ownFolderProblemText(problem: OwnFolderProblem): string {
  switch (problem.why) {
    case 'taken':
      return fmt(
        _('There already is a branch {branch}, or one that stands in its way. Choose another name.'),
        {
          branch: problem.branch,
        },
      );
    case 'name':
      return fmt(_('Git does not take {branch} as the name of a branch. Choose another name.'), {
        branch: problem.branch,
      });
    case 'from':
      return fmt(_('There is no branch, tag or commit {from} here to start from.'), { from: problem.from });
    case 'no-repository':
      return _(
        'This chat cannot have a working folder of its own: git finds no repository with a commit here.',
      );
    case 'space':
      return _('There is not enough disk space for a working folder of its own.');
    case 'unable':
      return _('This chat cannot have a working folder of its own here.');
    case 'git':
    case 'other':
      return problem.said === ''
        ? _('The working folder for this chat could not be made.')
        : fmt(_('The working folder for this chat could not be made: {reason}'), { reason: problem.said });
  }
}

/** What `make` printed: `made`, or `why` and what git said. */
export function ownFolderMade(output: string, branch: string): OwnFolderProblem | null {
  const lines = output.split('\n');
  if (lines.includes('made')) return null;
  const said = (lines.find((line) => line.startsWith('said ')) ?? '')
    .slice('said '.length)
    .replace(/^(fatal|error): /, '')
    .trim();
  if (/no space left|disk quota/i.test(said)) return { why: 'space' };
  const why = lines.find((line) => line.startsWith('why '))?.slice('why '.length);
  if (why === 'taken' || why === 'name') return { why, branch };
  return { why: 'git', said };
}

/** The line under the switch. */
export function ownFolderLine(
  { from, fetchedAt }: Pick<OwnFolderOffer, 'from' | 'fetchedAt'>,
  now: Date,
): string {
  const branch = { branch: from };
  if (fetchedAt === null)
    return fmt(
      _('A git worktree on a new branch from {branch}. Changes that are not committed do not come along.'),
      branch,
    );
  return fmt(
    _(
      'A git worktree on a new branch from {branch}, last fetched {age}. Changes that are not committed do not come along.',
    ),
    { ...branch, age: confirmationAge(new Date(fetchedAt).toISOString(), now) },
  );
}

/** Behind it, where that is so. */
export const ownFolderGoesLine = (): string =>
  _('An hour after you archive the chat, Lotsman saves the folder and removes it.');

/**
 * For a start an agent asks for: where the repository is when the folder does not show it. A `.git` can lead
 * anywhere, and the person says yes to what is there. `null`: it is in the folder.
 */
export const ownFolderElsewhere = ({ checkout, common }: OwnFolderOffer): string | null =>
  isInside(common, checkout) ? null : fmt(_('The repository of this folder is {path}.'), { path: common });

/**
 * A chat's folder for its header. The path of one Lotsman made is long and starts alike for all of them; the
 * repository and the six characters of its branch say which it is.
 */
export function folderTitle(cwd: string, home: string | null, ownRoot: string | null): string {
  if (ownRoot === null || !cwd.startsWith(`${ownRoot}/`)) return displayCwd(cwd, home);
  const [id = '', ...rest] = cwd.slice(ownRoot.length + 1).split('/');
  return isOwnFolderId(id) && rest.length > 0 ? `${rest.join('/')} · ${id}` : displayCwd(cwd, home);
}
