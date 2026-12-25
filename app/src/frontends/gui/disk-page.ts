/**
 * "Disk Use" (ADR 0057): how much space is free, and the git worktrees that agents left. One that is provably no
 * longer needed can be removed here, after a question that names each. The others say why they stay. What programs
 * left in the folders for temporary files has a page of its own behind one line (`old-files-page.ts`). The folders
 * Lotsman made for chats are a group of their own, with their own rules (`chat-folders.ts`).
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import { basename } from 'node:path';

import {
  DISK_STAGE,
  diskStageOf,
  diskText,
  displayCwd,
  fileSystemName,
  keptBecause,
  keptTexts,
  refusedText,
  type FileSystem,
  type LowDisk,
  type Worktree,
} from '@lotsman/core';

import type { AskUsers, KeptFolder } from '../../core/folder-keeper.ts';
import type { TitleOf } from '../../core/memory-notice.ts';
import type { RemoveResult, SessionFolder, WorktreeLook } from '../../core/worktree-desk.ts';
import { _, _n, fmt } from '../../i18n.ts';
import { chatFolderRow, type ChatFoldersHost } from './chat-folders.ts';
import { OldFilesEntry, type OldFilesHost } from './old-files-page.ts';

/** What the app does for the page and the banner. The sessions are the window's to name. */
export interface DiskHost extends ChatFoldersHost {
  /** Hear what to tell the person now, and from then on. */
  follow(listener: (low: LowDisk | null) => void): void;
  /** They have read it. */
  told(): void;
  fileSystems(): Promise<readonly FileSystem[]>;
  look(
    sessions: readonly SessionFolder[],
    signal: AbortSignal,
    onProgress: (done: number, total: number) => void,
  ): Promise<WorktreeLook>;
  measure(
    paths: readonly string[],
    onSize: (path: string, bytes: number | null) => void,
    signal: AbortSignal,
  ): Promise<void>;
  remove(shown: Worktree, sessions: () => readonly SessionFolder[]): Promise<RemoveResult>;
  readonly oldFiles: OldFilesHost;
}

export interface DiskUseOptions {
  readonly host: Omit<DiskHost, 'follow' | 'told'>;
  /** Read each time: a session can begin while the page is open. */
  readonly sessions: () => readonly SessionFolder[];
  /** The same sessions, and which of them are at work right now, as their host says. */
  readonly users: AskUsers;
  readonly titleOf: TitleOf;
  readonly open: (id: string) => void;
  /** *Keep Folder*: for the ignored files of `key`, in the folder of session `id`. */
  readonly keep: (id: string, key: string) => void;
}

/** Of a long list of files the first few say what it is. */
const FILES_SHOWN = 5;

const branchName = ({ branch, path }: Worktree): string =>
  branch === null ? basename(path) : branch.replace(/^refs\/heads\//, '');

const plainRow = (title: string, subtitle = ''): Adw.ActionRow =>
  new Adw.ActionRow({ title, subtitle, useMarkup: false });

const spinner = (): Adw.Spinner => new Adw.Spinner({ valign: Gtk.Align.CENTER });

/** Each by name: what is removed is what is written here. */
function confirmRemoval(parent: Gtk.Widget, chosen: readonly Worktree[]): Promise<boolean> {
  const count = chosen.length;
  const chats = chosen.some(({ sessions }) => sessions.length > 0);
  const dialog = new Adw.AlertDialog({
    heading: fmt(_n('Remove {count} worktree?', 'Remove {count} worktrees?', count), {
      count: String(count),
    }),
    body: [
      _('The folders are deleted, with everything a build made in them. The branches stay.'),
      ...(chats ? [_('Sessions that worked there lose their folder. What was said stays.')] : []),
      '',
      ...chosen.map((one) => `${branchName(one)} (${one.repository})`),
    ].join('\n'),
  });
  dialog.add_response('cancel', _('Cancel'));
  dialog.add_response('remove', _('Remove'));
  dialog.set_response_appearance('remove', Adw.ResponseAppearance.DESTRUCTIVE);
  dialog.set_default_response('cancel');
  dialog.set_close_response('cancel');
  return new Promise((resolve) => {
    dialog.connect('response', (_dialog: Adw.AlertDialog, response: string) =>
      resolve(response === 'remove'),
    );
    dialog.present(parent);
  });
}

function removedText(removed: number, stayed: number): string {
  if (removed === 0) return _('No worktree was removed');
  const done = fmt(_n('{count} worktree removed', '{count} worktrees removed', removed), {
    count: String(removed),
  });
  return stayed === 0 ? done : fmt(_('{done}, {count} kept'), { done, count: String(stayed) });
}

export function showDiskUse(parent: Gtk.Widget, options: DiskUseOptions): Adw.Dialog {
  const { host } = options;
  const dialog = new Adw.Dialog({ title: _('Disk Use'), contentWidth: 520, contentHeight: 600 });
  const toasts = new Adw.ToastOverlay();
  const view = new Adw.ToolbarView();
  const header = new Adw.HeaderBar();
  const again = new Gtk.Button({ iconName: 'view-refresh-symbolic', tooltipText: _('Look Again') });
  again.update_property([Gtk.AccessibleProperty.LABEL], [_('Look Again')]);
  header.pack_start(again);
  view.add_top_bar(header);
  const pages = new Adw.NavigationView();
  pages.add(new Adw.NavigationPage({ title: _('Disk Use'), child: view }));
  toasts.set_child(pages);
  dialog.set_child(toasts);

  /** Ends the look that runs: a new one begins, something is removed, or the page closes. */
  let stop = new AbortController();
  let closed = false;
  dialog.connect('closed', () => {
    closed = true;
    stop.abort();
  });

  /** What was measured, also for the order of the next look. */
  const sizes = new Map<string, number | null>();
  const chosen = new Map<string, Worktree>();
  /** What the person wants to keep, also after another look. */
  const spared = new Set<string>();
  /** What git did not let go. It stays with the kept ones until the person looks again. */
  const refused = new Set<string>();
  const sizeSlots = new Map<string, Adw.Bin>();
  const total = new Gtk.Label({ cssClasses: ['dim-label', 'numeric'], valign: Gtk.Align.CENTER });
  const remove = new Gtk.Button({
    halign: Gtk.Align.CENTER,
    marginTop: 12,
    cssClasses: ['pill', 'destructive-action'],
  });

  const slotFor = (path: string): Adw.Bin => {
    const slot = new Adw.Bin({ valign: Gtk.Align.CENTER, child: spinner() });
    sizeSlots.set(path, slot);
    showSize(path);
    return slot;
  };

  const showSize = (path: string): void => {
    const slot = sizeSlots.get(path);
    const bytes = sizes.get(path);
    if (!slot || bytes === undefined) return;
    slot.child = new Gtk.Label({
      label: bytes === null ? _('Size unknown') : diskText(bytes),
      cssClasses: ['dim-label', 'numeric'],
    });
  };

  const count = (): void => {
    const bytes = [...chosen.keys()].reduce((sum, path) => sum + (sizes.get(path) ?? 0), 0);
    total.label = bytes > 0 ? diskText(bytes) : '';
    remove.label =
      chosen.size === 0
        ? _('Remove Worktrees…')
        : fmt(_n('Remove {count} Worktree…', 'Remove {count} Worktrees…', chosen.size), {
            count: String(chosen.size),
          });
    remove.sensitive = chosen.size > 0;
  };

  const spaceRow = (system: FileSystem): Adw.ActionRow => {
    const row = plainRow(fileSystemName(system), fmt(_('of {total}'), { total: diskText(system.total) }));
    const low = diskStageOf(system) !== DISK_STAGE.fine;
    if (low) {
      const icon = new Gtk.Image({ iconName: 'dialog-warning-symbolic', cssClasses: ['warning'] });
      icon.update_property([Gtk.AccessibleProperty.LABEL], [_('Low')]);
      row.add_suffix(icon);
    }
    row.add_suffix(
      new Gtk.Label({
        label: fmt(_('{free} free'), { free: diskText(system.free) }),
        cssClasses: low ? ['numeric'] : ['dim-label', 'numeric'],
      }),
    );
    return row;
  };

  const details = (one: Worktree, reasons: readonly string[]): Gtk.Widget[] => {
    const files = one.state?.localFiles ?? [];
    const folder = plainRow(_('Folder'), displayCwd(one.path, GLib.get_home_dir()));
    folder.subtitleSelectable = true;
    return [
      ...reasons.slice(1).map((reason) => plainRow(reason)),
      ...(files.length > 1
        ? [
            plainRow(
              _('Not kept by git'),
              [...files.slice(0, FILES_SHOWN), ...(files.length > FILES_SHOWN ? ['…'] : [])].join('\n'),
            ),
          ]
        : []),
      folder,
      ...one.sessions.flatMap(({ id }) => {
        const title = options.titleOf(id);
        if (title === null) return [];
        const row = plainRow(title, _('Session'));
        row.titleLines = 2;
        row.activatable = true;
        row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
        row.connect('activated', () => {
          dialog.close();
          options.open(id);
        });
        return [row];
      }),
    ];
  };

  const worktreeRow = (one: Worktree, reasons: readonly string[]): Adw.ExpanderRow => {
    const row = new Adw.ExpanderRow({
      title: branchName(one),
      subtitle: [one.repository, ...reasons.slice(0, 1)].join(' · '),
      titleLines: 2,
      useMarkup: false,
    });
    row.add_suffix(slotFor(one.path));
    if (reasons.length === 0) {
      const check = new Gtk.CheckButton({ active: !spared.has(one.path), valign: Gtk.Align.CENTER });
      check.update_property(
        [Gtk.AccessibleProperty.LABEL],
        [fmt(_('Remove {name}'), { name: branchName(one) })],
      );
      const take = (): void => {
        if (check.active) {
          chosen.set(one.path, one);
          spared.delete(one.path);
        } else {
          chosen.delete(one.path);
          spared.add(one.path);
        }
      };
      take();
      check.connect('toggled', () => {
        take();
        count();
      });
      row.add_prefix(check);
    }
    // Only when somebody looks: a few hundred worktrees would be a few thousand widgets.
    let filled = false;
    row.connect('notify::expanded', () => {
      if (filled) return;
      filled = true;
      for (const child of details(one, reasons)) row.add_row(child);
    });
    return row;
  };

  const page = new Adw.PreferencesPage();
  let groups: Adw.PreferencesGroup[] = [];
  const clear = (): void => {
    for (const group of groups) page.remove(group);
    groups = [];
  };
  const add = (
    title: string,
    rows: readonly Gtk.Widget[],
    description = '',
    below: Gtk.Widget | null = null,
  ): Adw.PreferencesGroup => {
    const group = new Adw.PreferencesGroup({ title, description });
    for (const row of rows) group.add(row);
    if (below) group.add(below);
    page.add(group);
    groups.push(group);
    return group;
  };

  const toast = (title: string): void => {
    if (!closed) toasts.add_toast(new Adw.Toast({ title }));
  };

  const oldFiles = new OldFilesEntry({
    host: host.oldFiles,
    sessions: options.sessions,
    titleOf: options.titleOf,
    show: (sub) => pages.push(sub),
    toast,
    changed: () => {
      if (!closed) void load();
    },
  });

  const largestFirst = (a: Worktree, b: Worktree): number =>
    (sizes.get(b.path) ?? 0) - (sizes.get(a.path) ?? 0) ||
    a.repository.localeCompare(b.repository) ||
    branchName(a).localeCompare(branchName(b));

  const drawWorktrees = ({ worktrees, more }: WorktreeLook): readonly string[] => {
    chosen.clear();
    if (worktrees.length === 0) {
      add(_('Worktrees'), [
        plainRow(_('None found'), _('Agents left no git worktrees of the folders your sessions use.')),
      ]);
      return [];
    }
    const now = Date.now();
    const sorted = [...worktrees].sort(largestFirst);
    const judged = sorted.map((one) => {
      const reasons = keptBecause(one, now);
      const no = refused.has(one.path);
      const texts = [...(no ? [refusedText()] : []), ...keptTexts(reasons, one)];
      return { one, done: texts.length === 0, texts };
    });
    const done = judged.filter((each) => each.done);
    const kept = judged.filter((each) => !each.done);
    if (done.length > 0) {
      remove.unparent();
      total.unparent();
      add(
        _('No Longer Needed'),
        done.map(({ one }) => worktreeRow(one, [])),
        _('Merged, nothing in them to save, and no session uses them.'),
        remove,
      ).headerSuffix = total;
      count();
    }
    if (kept.length > 0)
      add(
        _('Kept'),
        kept.map(({ one, texts }) => worktreeRow(one, texts)),
        more
          ? _('Lotsman does not remove these. There are more than are shown here.')
          : _('Lotsman does not remove these.'),
      );
    return [...done, ...kept].map(({ one }) => one.path);
  };

  /** Of these the folders that are there, to be measured. */
  const drawChatFolders = (all: readonly KeptFolder[]): readonly string[] => {
    if (all.length === 0) return [];
    const sorted = [...all].sort(
      (a, b) =>
        Number(a.saved !== null) - Number(b.saved !== null) || a.repository.localeCompare(b.repository),
    );
    add(
      _('Working Folders of Chats'),
      sorted.map((one) =>
        chatFolderRow(one, {
          host,
          users: options.users,
          titleOf: options.titleOf,
          keep: options.keep,
          open: (id) => {
            dialog.close();
            options.open(id);
          },
          toast,
          changed: () => {
            if (!closed) void load();
          },
          sizeSlot: slotFor,
          stopReading: () => stop.abort(),
        }),
      ),
      _('Lotsman made these for one chat each. It saves what is in one before it removes the folder.'),
    );
    return sorted.filter(({ saved }) => saved === null).map(({ path }) => path);
  };

  const load = async (): Promise<void> => {
    stop.abort();
    stop = new AbortController();
    const { signal } = stop;
    again.sensitive = false;
    try {
      const systems = await host.fileSystems();
      if (signal.aborted) return;
      clear();
      if (systems.length > 0) add(_('Free Space'), systems.map(spaceRow));
      oldFiles.row.unparent();
      add(_('Temporary Files'), [oldFiles.row]);
      void oldFiles.load(signal);
      const looking = plainRow(_('Looking for worktrees…'));
      looking.add_prefix(spinner());
      const waiting = add(_('Worktrees'), [looking]);
      const onProgress = (at: number, all: number): void => {
        if (!signal.aborted) looking.subtitle = fmt(_('{at} of {all}'), { at: String(at), all: String(all) });
      };
      const chats = await host.chatFolders(await options.users(), signal, onProgress);
      if (signal.aborted) return;
      const look = await host.look(options.sessions(), signal, onProgress);
      if (signal.aborted) return;
      page.remove(waiting);
      groups = groups.filter((group) => group !== waiting);
      sizeSlots.clear();
      const inChats = drawChatFolders(chats);
      // One of Lotsman's that no chat has yet, or whose note is not here, is in neither place: nobody may remove it.
      const others = look.worktrees.filter(
        ({ path, own }) => !own && !chats.some((one) => one.path === path),
      );
      const paths = [...inChats, ...drawWorktrees({ ...look, worktrees: others })];
      again.sensitive = true;
      await host.measure(
        paths,
        (path, bytes) => {
          if (signal.aborted) return;
          sizes.set(path, bytes);
          showSize(path);
          count();
        },
        signal,
      );
    } catch (error) {
      if (signal.aborted) return;
      clear();
      add(_('Worktrees'), [
        plainRow(_('Could not look'), error instanceof Error ? error.message : String(error)),
      ]);
    } finally {
      if (!signal.aborted) again.sensitive = true;
    }
  };

  const removeChosen = async (): Promise<void> => {
    const wanted = [...chosen.values()];
    if (!(await confirmRemoval(dialog, wanted))) return;
    // The sizes are still being read: that is a program with the folder open.
    stop.abort();
    remove.sensitive = false;
    again.sensitive = false;
    let removed = 0;
    // A yes stands when the page is closed meanwhile; each is looked at again before it goes.
    for (const [at, one] of wanted.entries()) {
      remove.label = fmt(_('Removing {at} of {all}…'), { at: String(at + 1), all: String(wanted.length) });
      const result = await host.remove(one, options.sessions).catch(() => null);
      if (result?.removed) removed += 1;
      else if (!result || result.refused) refused.add(one.path);
    }
    if (closed) return;
    toasts.add_toast(new Adw.Toast({ title: removedText(removed, wanted.length - removed) }));
    void load();
  };

  again.connect('clicked', () => {
    refused.clear();
    oldFiles.forgetStayed();
    void load();
  });
  remove.connect('clicked', () => void removeChosen());
  view.set_content(page);
  void load();
  dialog.present(parent);
  return dialog;
}
