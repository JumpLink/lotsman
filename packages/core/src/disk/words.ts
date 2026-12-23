/** What a person reads about their disk space and the worktrees on it (ADR 0057). */

import { _, _n, fmt } from '../i18n.ts';
import { DISK_STAGE, diskText, type DiskRole, type FileSystem, type LowDisk } from './space.ts';
import type { KeptReason, Worktree } from './worktrees.ts';

/** The one role that says most about a file system that holds several. */
const mainRole = (roles: readonly DiskRole[]): DiskRole | 'all' => {
  if (roles.includes('home')) return roles.includes('system') ? 'all' : 'home';
  if (roles.includes('system')) return 'system';
  return roles[0] ?? 'folder';
};

export function fileSystemName({ roles }: Pick<FileSystem, 'roles'>): string {
  switch (mainRole(roles)) {
    case 'all':
      return _('System and personal files');
    case 'home':
      return _('Personal files');
    case 'system':
      return _('System');
    case 'temporary':
      return _('Temporary files');
    case 'folder':
      return _('Working folder');
  }
}

/** The banner's line. Three lines at 360 px at most: `Adw.Banner` cuts what is longer. */
export function diskNotice({ roles, free, stage }: LowDisk): string {
  const left = { free: diskText(free) };
  const role = mainRole(roles);
  if (stage === DISK_STAGE.veryLow) {
    if (role === 'temporary')
      return fmt(_('The space for temporary files is almost full: {free} left. Builds can fail.'), left);
    if (role === 'system')
      return fmt(_('The system disk is almost full: {free} left. Saving can fail.'), left);
    return fmt(_('The disk is almost full: {free} left. Saving can fail.'), left);
  }
  if (role === 'temporary') return fmt(_('The space for temporary files is running out: {free} left.'), left);
  if (role === 'system') return fmt(_('The system disk is running out of space: {free} left.'), left);
  return fmt(_('The disk is running out of space: {free} left.'), left);
}

/** Git said no although nothing here spoke against it. */
export const refusedText = (): string => _('Git did not remove it');

/** Each of `reasons` in a few words. */
export function keptTexts(reasons: readonly KeptReason[], { state }: Pick<Worktree, 'state'>): string[] {
  return reasons.map((reason) => {
    switch (reason) {
      case 'session':
        return _('A session uses it');
      case 'program':
        return _('A program works in it');
      case 'changed':
        return fmt(_n('{count} file not committed', '{count} files not committed', state?.changed ?? 0), {
          count: String(state?.changed ?? 0),
        });
      case 'unfinished':
        return _('A merge or rebase is not finished');
      case 'unmerged':
        return _('Not merged');
      case 'unpushed':
        return fmt(_n('{count} commit not pushed', '{count} commits not pushed', state?.unpushed ?? 0), {
          count: String(state?.unpushed ?? 0),
        });
      case 'local-files': {
        const [name = '', ...more] = state?.localFiles ?? [];
        if (more.length === 0) return fmt(_('Holds {name}, which git does not keep'), { name });
        return fmt(
          _n(
            'Holds {name} and {count} more that git does not keep',
            'Holds {name} and {count} more that git does not keep',
            more.length,
          ),
          { name, count: String(more.length) },
        );
      }
      case 'default-branch':
        return _('Holds the main branch');
      case 'no-branch':
        return _('On no branch');
      case 'locked':
        return _('Locked');
      case 'submodules':
        return _('Has submodules, so git does not remove it');
      case 'holds-another':
        return _('Another worktree is inside');
      case 'recent':
        return _('Used within a day');
      case 'unknown':
        return _('Not everything could be checked');
    }
  });
}
