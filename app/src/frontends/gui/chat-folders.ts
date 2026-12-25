/**
 * The chats' own working folders in "Disk Use" (ADR 0060): each with its chat, what keeps it, and *Remove Now*, which
 * saves its state first. The ones that are saved and removed are listed too, for the way back is in their chat.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import { releaseSoon } from '@lotsman/widget';
import {
  archivedFolderText,
  diskText,
  displayCwd,
  folderStaysText,
  ignoredText,
  keepFolderLabel,
  removeAnywayLabel,
  savedSummary,
  type IgnoredFiles,
} from '@lotsman/core';

import type { AskUsers, FolderUser, KeptFolder, RemovedFolder } from '../../core/folder-keeper.ts';
import type { TitleOf } from '../../core/memory-notice.ts';
import { _, fmt } from '../../i18n.ts';

export interface ChatFoldersHost {
  chatFolders(
    users: readonly FolderUser[],
    signal: AbortSignal,
    onProgress: (done: number, total: number) => void,
  ): Promise<readonly KeptFolder[]>;
  /** Save it and remove it. `agreed`: `IgnoredFiles.key` of what the person was shown and does not need. */
  removeChatFolder(
    id: string,
    agreed: string | null,
    users: AskUsers,
    /** Its chat was deleted, and the person read that nothing of it is kept. */
    forGood: boolean,
  ): Promise<RemovedFolder>;
}

export interface ChatFoldersOptions {
  readonly host: ChatFoldersHost;
  readonly users: AskUsers;
  readonly titleOf: TitleOf;
  readonly open: (id: string) => void;
  readonly keep: (id: string, key: string) => void;
  readonly toast: (title: string) => void;
  /** Something was removed, or is not as it was shown. */
  readonly changed: () => void;
  /** Where a program's size is shown; the page measures. */
  readonly sizeSlot: (path: string) => Gtk.Widget;
  /** Before a folder is looked at to be removed: whoever reads its size is a program with it open. */
  readonly stopReading: () => void;
}

/** Of a long list of files the first ones say what it is; the question names more than the page. */
const FILES_ASKED = 12;

const branchOf = ({ branch }: KeptFolder): string =>
  branch?.replace(/^refs\/heads\//, '') ?? _('on no branch');

const plainRow = (title: string, subtitle = ''): Adw.ActionRow =>
  new Adw.ActionRow({ title, subtitle, useMarkup: false });

/** Whether the person says yes to this one folder, and to losing exactly these files. */
function confirmRemoval(
  parent: Gtk.Widget,
  title: string,
  one: KeptFolder,
  ignored: IgnoredFiles | null,
): Promise<boolean> {
  const isLast = one.deleted && ignored === null;
  const dialog = new Adw.AlertDialog({
    heading: ignored
      ? _('These files are not saved')
      : isLast
        ? _('Delete this folder for good?')
        : _('Save and remove this folder?'),
    body: ignored
      ? [
          fmt(
            _(
              'The folder of “{chat}” holds files that git ignores and that nobody can make again. If the folder is removed, they are gone for good:',
            ),
            { chat: title },
          ),
          '',
          ignoredText(ignored, FILES_ASKED),
          '',
          one.deleted
            ? _('Its chat was deleted, so the rest of the folder is gone for good too.')
            : _('Everything else is saved and comes back with the folder.'),
        ].join('\n')
      : isLast
        ? [
            _('Its chat was deleted, so nothing brings it back.'),
            one.saved
              ? fmt(_('It holds {what}.'), { what: savedSummary(one.saved) })
              : _('Changes and commits that exist only there are gone.'),
          ].join(' ')
        : [
            fmt(
              _(
                'Lotsman saves the commits and all changes of “{chat}”, checks what it saved, and then deletes the folder. The next message in the chat brings it back, and so does a button there.',
              ),
              { chat: title },
            ),
            '',
            _('What was installed or built there is deleted and has to be made again.'),
          ].join('\n'),
  });
  dialog.add_response('keep', ignored ? keepFolderLabel() : _('Cancel'));
  dialog.add_response('remove', ignored ? removeAnywayLabel() : isLast ? _('Delete') : _('Remove'));
  dialog.set_response_appearance('remove', Adw.ResponseAppearance.DESTRUCTIVE);
  dialog.set_default_response('keep');
  dialog.set_close_response('keep');
  return new Promise((resolve) => {
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) =>
      resolve(response === 'remove'),
    );
    dialog.connect('closed', () => releaseSoon(dialog));
    dialog.present(parent);
  });
}

/** Asks, removes, and asks again when files are there that the person was not shown. */
async function removeNow(one: KeptFolder, title: string, parent: Gtk.Widget, options: ChatFoldersOptions) {
  let { ignored } = one;
  while (true) {
    if (!(await confirmRemoval(parent, title, one, ignored))) {
      const [session] = one.sessions;
      if (ignored && session !== undefined) options.keep(session, ignored.key);
      return;
    }
    options.stopReading();
    const result = await options.host.removeChatFolder(
      one.id,
      ignored?.key ?? null,
      options.users,
      one.deleted,
    );
    if (result.removed) {
      options.toast(one.deleted ? _('The folder was deleted') : archivedFolderText({ what: 'saved' }));
      return;
    }
    const [because] = result.stays;
    if (because !== undefined || result.ignored === null) {
      options.toast(archivedFolderText({ what: 'stays', why: because ?? 'unknown', toSave: result.toSave }));
      return;
    }
    ignored = result.ignored;
  }
}

export function chatFolderRow(one: KeptFolder, options: ChatFoldersOptions): Adw.ExpanderRow {
  const titles = one.sessions.flatMap((id) => {
    const title = options.titleOf(id);
    return title === null ? [] : [{ id, title }];
  });
  const name = titles[0]?.title ?? branchOf(one);
  const isLost = one.stays.includes('lost');
  const reasons = one.stays.map((why) => folderStaysText(why, one.toSave));
  const row = new Adw.ExpanderRow({
    title: name,
    subtitle: [
      one.repository,
      one.saved
        ? one.replaced
          ? _('Saved, but another folder is at its place')
          : archivedFolderText({ what: 'saved' })
        : isLost
          ? archivedFolderText({ what: 'stays', why: 'lost', toSave: null })
          : (reasons[0] ?? branchOf(one)),
      ...(reasons.length === 0 && one.ignored
        ? [one.kept ? _('Kept for files that git ignores') : _('Holds files that git ignores')]
        : []),
      ...(one.deleted ? [_('Its chat was deleted')] : []),
    ].join(' · '),
    titleLines: 2,
    useMarkup: false,
  });
  if (one.saved)
    row.add_suffix(
      new Gtk.Label({
        label: one.bytes === null ? _('Size unknown') : diskText(one.bytes),
        cssClasses: ['dim-label', 'numeric'],
      }),
    );
  else if (!isLost) row.add_suffix(options.sizeSlot(one.path));

  const details = (): Gtk.Widget[] => {
    const folder = plainRow(_('Folder'), displayCwd(one.path, GLib.get_home_dir()));
    folder.subtitleSelectable = true;
    return [
      ...reasons.slice(1).map((reason) => plainRow(reason)),
      plainRow(_('Branch'), branchOf(one)),
      ...(one.ignored ? [plainRow(_('Ignored by git, not saved'), ignoredText(one.ignored))] : []),
      folder,
      ...(one.saved && one.replaced
        ? [
            plainRow(
              _('What was saved is still there'),
              _(
                'The chat goes on in the folder that is there now. To bring back what was saved, move or rename that folder. The chat then offers it again.',
              ),
            ),
          ]
        : []),
      ...titles.map(({ id, title }) => {
        const session = plainRow(
          title,
          one.saved && !one.replaced
            ? _('Open the chat to bring the folder back')
            : isLost
              ? _('Open the chat to make the folder again')
              : _('Session'),
        );
        session.titleLines = 2;
        session.activatable = true;
        session.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
        session.connect('activated', () => options.open(id));
        return session;
      }),
    ];
  };
  let filled = false;
  row.connect('notify::expanded', () => {
    if (filled) return;
    filled = true;
    for (const child of details()) row.add_row(child);
    if (one.deleted ? one.stays.length > 0 : one.saved || one.stays.length > 0) return;
    const remove = new Gtk.Button({
      label: one.deleted ? _('Delete…') : _('Remove Now…'),
      halign: Gtk.Align.CENTER,
      marginTop: 12,
      marginBottom: 12,
      cssClasses: ['pill', 'destructive-action'],
    });
    remove.connect('clicked', () => {
      remove.sensitive = false;
      remove.label = _('Removing…');
      void removeNow(one, name, row, options)
        .catch((error: unknown) => options.toast(error instanceof Error ? error.message : String(error)))
        .finally(() => options.changed());
    });
    row.add_row(remove);
  });
  return row;
}
