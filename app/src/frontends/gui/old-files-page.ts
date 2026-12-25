/**
 * "Old Temporary Files" in *Disk Use* (ADR 0057 point 17): one line with the size, and behind it a page with what
 * programs left in `/tmp` and `/var/tmp`. What one program made is one row. Files that somebody may have written by
 * hand stand apart and are not ticked, and neither are the folders of sessions that rest.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { diskText, oldFamilies, type OldFamily, type OldFile, type OldKept } from '@lotsman/core';

import type { TitleOf } from '../../core/memory-notice.ts';
import type { OldFilesLook, OldFilesRemoval } from '../../core/old-files.ts';
import type { RestingFolder } from '../../core/session-tmp-cleaner.ts';
import type { SessionFolder } from '../../core/worktree-desk.ts';
import { _, _n, fmt } from '../../i18n.ts';

export interface OldFilesHost {
  look(
    sessions: readonly SessionFolder[],
    signal: AbortSignal,
    onProgress: (done: number, total: number) => void,
  ): Promise<OldFilesLook>;
  /** Looks at each again; what has a reason to stay by now is handed back with it. */
  remove(
    chosen: readonly OldFile[],
    sessions: () => readonly SessionFolder[],
    onProgress: (done: number, total: number) => void,
  ): Promise<OldFilesRemoval>;
  /** The temporary folders of sessions that rest. */
  resting(sessions: () => readonly SessionFolder[]): Promise<readonly RestingFolder[]>;
  removeResting(name: string, sessions: () => readonly SessionFolder[]): Promise<boolean>;
}

export interface OldFilesOptions {
  readonly host: OldFilesHost;
  readonly sessions: () => readonly SessionFolder[];
  readonly titleOf: TitleOf;
  readonly show: (page: Adw.NavigationPage) => void;
  readonly toast: (text: string) => void;
  /** Something was removed, so the free space is another one. */
  readonly changed: () => void;
}

/** More rows than this are no list any more; the smaller ones are one row together. */
const ROWS_MOST = 25;
/** Of the members of a row, the largest say what it is. */
const MEMBERS_SHOWN = 10;
const NAMES_ASKED = 8;
const KINDS_ASKED = 4;
const DAY_MS = 24 * 60 * 60 * 1000;

const plainRow = (title: string, subtitle = ''): Adw.ActionRow =>
  new Adw.ActionRow({ title, subtitle, useMarkup: false, titleLines: 2 });

/** `diskText` rounds up, and a note of a few words is no megabyte. */
const sizeText = (bytes: number): string => (bytes < 1_000_000 ? _('under 1 MB') : diskText(bytes));

const sizeLabel = (bytes: number): Gtk.Label =>
  new Gtk.Label({
    label: sizeText(bytes),
    cssClasses: ['dim-label', 'numeric'],
    valign: Gtk.Align.CENTER,
  });

const sum = (files: readonly { readonly bytes: number }[]): number =>
  files.reduce((all, { bytes }) => all + bytes, 0);

const andMore = (count: number): string =>
  fmt(_n('and {count} more', 'and {count} more', count), { count: String(count) });

const thingsText = (count: number): string =>
  fmt(_n('{count} file or folder', '{count} files and folders', count), { count: String(count) });

function ageText(files: readonly OldFile[]): string {
  const newest = files.reduce((at, { changedAt }) => Math.max(at, changedAt), 0);
  const days = Math.max(1, Math.floor((Date.now() - newest) / DAY_MS));
  return fmt(_n('unchanged for {count} day', 'unchanged for {count} days', days), { count: String(days) });
}

function kindText(files: readonly OldFile[]): string {
  const [first] = files;
  if (files.length === 1 && first!.kind === 'folder')
    return fmt(_n('Folder with {count} file', 'Folder with {count} files', first!.files), {
      count: String(first!.files),
    });
  const count = { count: String(files.length) };
  if (files.every(({ kind }) => kind === 'folder'))
    return fmt(_n('{count} folder', '{count} folders', files.length), count);
  if (files.every(({ kind }) => kind === 'file'))
    return fmt(_n('{count} file', '{count} files', files.length), count);
  return thingsText(files.length);
}

/** The names of what somebody may have written, each once. */
const handNames = (files: readonly OldFile[]): readonly string[] => [
  ...new Set(files.flatMap((file) => file.handNames)),
];

const handText = (files: readonly OldFile[]): string => {
  const names = handNames(files);
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} …` : names.join(', ');
};

function keptText(reason: OldKept): string {
  switch (reason) {
    case 'other-user':
      return _('Of other users');
    case 'living':
      return _('Programs look for them by name');
    case 'program':
      return _('A program uses them');
    case 'session':
      return _('A session works there');
    case 'socket':
      return _('Sockets and locks of programs');
    case 'git':
      return _('With a git folder');
    case 'other-disk':
      return _('With another file system in them');
    case 'recent':
      return _('Changed within a day');
    case 'unknown':
      return _('Could not be checked');
  }
}

/** A row of the list: what one program made, or the rest of them together. */
interface Group {
  readonly key: string;
  readonly title: string;
  readonly files: readonly OldFile[];
}

const groupOf = ({ root, title, files }: OldFamily): Group => ({
  key: `${root}/${title}`,
  title,
  files,
});

function groupsOf(files: readonly OldFile[], kind: string): readonly Group[] {
  const families = oldFamilies(files);
  if (families.length <= ROWS_MOST) return families.map(groupOf);
  const rest = families.slice(ROWS_MOST - 1);
  return [
    ...families.slice(0, ROWS_MOST - 1).map(groupOf),
    {
      key: `rest ${kind}`,
      title: fmt(_n('{count} smaller one', '{count} smaller ones', rest.length), {
        count: String(rest.length),
      }),
      files: rest.flatMap((family) => family.files).sort((a, b) => b.bytes - a.bytes),
    },
  ];
}

/** The largest members by name; for a single one its place and what may be somebody's. */
function membersOf({ files }: Group): Gtk.Widget[] {
  if (files.length === 1) {
    const [file] = files;
    const place = plainRow(_('Place'), `${file!.root}/${file!.name}`);
    place.subtitleSelectable = true;
    const names = file!.handNames;
    if (names.length === 0 || file!.kind !== 'folder') return [place];
    const more = file!.byHand - names.length;
    return [
      place,
      plainRow(_('Perhaps written by hand'), [...names, ...(more > 0 ? [andMore(more)] : [])].join('\n')),
    ];
  }
  const rows = files.slice(0, MEMBERS_SHOWN).map((file) => {
    const row = plainRow(file.name, file.kind === 'folder' ? handText([file]) : '');
    row.add_suffix(sizeLabel(file.bytes));
    return row;
  });
  const more = files.length - rows.length;
  return more > 0 ? [...rows, plainRow(andMore(more))] : rows;
}

/** What is ticked, for the question and for the removal. */
interface Wanted {
  readonly groups: readonly Group[];
  readonly files: readonly OldFile[];
  readonly folders: readonly RestingFolder[];
  readonly bytes: number;
}

/** What it is, how much, and that it does not come back. What may be somebody's work is named. */
function confirmRemoval(
  parent: Gtk.Widget,
  { groups, files, folders, bytes }: Wanted,
  titles: readonly string[],
  inMemory: number,
): Promise<boolean> {
  const byHand = files.filter((file) => file.byHand > 0);
  const named = byHand
    .slice(0, NAMES_ASKED)
    .map((file) => (file.kind === 'folder' ? `${file.name}: ${handText([file])}` : file.name));
  const left = groups.filter((group) => group.files.every((file) => file.byHand === 0));
  const kinds = left
    .slice(0, KINDS_ASKED)
    .map(({ title, files: { length } }) => (length === 1 ? title : `${title} (${length})`));
  const size = { size: sizeText(bytes), memory: sizeText(inMemory) };
  const count = files.length + folders.length;
  const dialog = new Adw.AlertDialog({
    heading: fmt(_n('Remove {count} File or Folder?', 'Remove {count} Files and Folders?', count), {
      count: String(count),
    }),
    body: [
      inMemory === 0
        ? fmt(_('This frees {size}.'), size)
        : inMemory === bytes
          ? fmt(_('This frees {size} of memory.'), size)
          : fmt(_('This frees {size}, {memory} of it memory.'), size),
      _('They cannot be brought back.'),
      ...(kinds.length === 0
        ? []
        : [
            '',
            _('Left by programs:'),
            ...kinds,
            ...(left.length > kinds.length ? [andMore(left.length - kinds.length)] : []),
          ]),
      ...(byHand.length === 0
        ? []
        : [
            '',
            _('Perhaps written by hand:'),
            ...named,
            ...(byHand.length > named.length ? [andMore(byHand.length - named.length)] : []),
          ]),
      ...(folders.length === 0
        ? []
        : [
            '',
            _('Temporary files of these sessions:'),
            ...titles.slice(0, NAMES_ASKED),
            ...(folders.length > NAMES_ASKED ? [andMore(folders.length - NAMES_ASKED)] : []),
          ]),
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

export class OldFilesEntry {
  /** The one line in *Disk Use*. */
  readonly row = plainRow(_('Old Temporary Files'));
  readonly #options: OldFilesOptions;
  readonly #slot = new Adw.Bin({ valign: Gtk.Align.CENTER });
  readonly #page: Adw.NavigationPage;
  readonly #list = new Adw.PreferencesPage();
  readonly #remove = new Gtk.Button({
    halign: Gtk.Align.CENTER,
    marginTop: 8,
    marginBottom: 8,
    cssClasses: ['pill', 'destructive-action'],
  });
  #groups: Adw.PreferencesGroup[] = [];
  #look: OldFilesLook = { roots: [], files: [], blind: [], more: false };
  #resting: readonly RestingFolder[] = [];
  /** What the person ticked or left out, by the key of its row; it outlives another look. */
  readonly #ticks = new Map<string, boolean>();
  readonly #chosen = new Map<string, Group>();
  readonly #folders = new Map<string, RestingFolder>();
  /** What a yes did not remove, until the person looks again. */
  #stayed: readonly OldFile[] = [];
  #isRemoving = false;

  constructor(options: OldFilesOptions) {
    this.#options = options;
    this.row.add_suffix(this.#slot);
    this.row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    this.row.connect('activated', () => options.show(this.#page));
    const view = new Adw.ToolbarView({ content: this.#list, bottomBarStyle: Adw.ToolbarStyle.RAISED });
    view.add_top_bar(new Adw.HeaderBar());
    view.add_bottom_bar(this.#remove);
    this.#page = new Adw.NavigationPage({ title: _('Old Temporary Files'), child: view });
    this.#remove.connect('clicked', () => void this.#ask());
    this.#wait();
  }

  /** The person asked for a fresh look. */
  forgetStayed(): void {
    this.#stayed = [];
  }

  async load(signal: AbortSignal): Promise<void> {
    if (this.#isRemoving) return;
    this.#wait();
    const { host, sessions } = this.#options;
    try {
      const look = await host.look(sessions(), signal, (at, all) => {
        if (!signal.aborted)
          this.row.subtitle = fmt(_('{at} of {all}'), { at: String(at), all: String(all) });
      });
      // Theirs is a different question; without an answer the rest is shown all the same.
      const resting = await host.resting(sessions).catch(() => []);
      if (signal.aborted || this.#isRemoving) return;
      this.#look = look;
      this.#resting = resting;
      this.#draw();
    } catch (error) {
      if (signal.aborted) return;
      this.#slot.child = null;
      this.row.subtitle = `${_('Could not look')}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }

  #wait(): void {
    this.row.activatable = false;
    this.row.subtitle = _('Looking…');
    this.#slot.child = new Adw.Spinner();
  }

  get #free(): readonly OldFile[] {
    return this.#look.files.filter(({ because }) => because.length === 0);
  }

  #draw(): void {
    for (const group of this.#groups) this.#list.remove(group);
    this.#groups = [];
    this.#chosen.clear();
    this.#folders.clear();
    const { files, blind, more } = this.#look;
    const free = this.#free;
    const all = [...free, ...this.#resting];
    const [left, byHand] = [free.filter((file) => file.byHand === 0), free.filter((file) => file.byHand > 0)];
    this.row.activatable = files.length > 0 || this.#resting.length > 0;
    // The size of what is ticked by itself: more would promise too much.
    this.#slot.child = left.length > 0 ? sizeLabel(sum(left)) : null;
    this.row.subtitle =
      blind.length > 0
        ? fmt(_('Cannot be told while {program} runs'), { program: blind[0]! })
        : all.length === 0
          ? _('None that could be removed')
          : [
              ...(left.length > 0 ? [thingsText(left.length)] : []),
              ...(byHand.length > 0
                ? [
                    fmt(
                      _n('{count} perhaps written by hand', '{count} perhaps written by hand', byHand.length),
                      { count: String(byHand.length) },
                    ),
                  ]
                : []),
              ...(this.#resting.length > 0
                ? [
                    fmt(
                      _n(
                        '{count} folder of a resting session',
                        '{count} folders of resting sessions',
                        this.#resting.length,
                      ),
                      { count: String(this.#resting.length) },
                    ),
                  ]
                : []),
            ].join(' · ');

    this.#drawIntro(all.length, more);
    this.#drawStayed();
    this.#drawFiles(
      _('No Longer Used'),
      _('Programs left them. Nothing in them has changed for a day, and no program uses them.'),
      groupsOf(left, 'left'),
      true,
    );
    this.#drawFiles(
      _('Perhaps Written by Hand'),
      _('With scripts, notes, patches or drawings. Look at them before you tick one.'),
      groupsOf(byHand, 'hand'),
      false,
    );
    this.#drawResting();
    this.#drawKept(files.filter(({ because }) => because.length > 0));
    this.#remove.visible = all.length > 0;
    this.#count();
  }

  #add(title: string, description: string, rows: readonly Gtk.Widget[], bytes?: number): void {
    const group = new Adw.PreferencesGroup({ title, description });
    if (bytes !== undefined) group.headerSuffix = sizeLabel(bytes);
    for (const row of rows) group.add(row);
    this.#list.add(group);
    this.#groups.push(group);
  }

  /** Where they lie, and what is freed: on many computers `/tmp` is memory. */
  #drawIntro(count: number, more: boolean): void {
    const { blind, roots } = this.#look;
    const inMemory = roots.filter((root) => root.inMemory).map(({ path }) => path);
    const texts = [
      ...(blind.length > 0
        ? [
            fmt(
              _(
                'Nothing can be removed while {programs} runs: it does not show which files it uses. End it and look again.',
              ),
              { programs: blind.join(', ') },
            ),
          ]
        : count === 0
          ? [_('There is nothing here that is surely no longer used.')]
          : []),
      ...(inMemory.length > 0
        ? [
            fmt(_('What lies in {folder} takes up memory on this device, not disk space.'), {
              folder: inMemory.join(', '),
            }),
          ]
        : []),
      ...(more ? [_('There is more than was looked at. Look again after you have removed some.')] : []),
    ];
    if (texts.length > 0) this.#add('', texts.join('\n'), []);
  }

  #drawStayed(): void {
    if (this.#stayed.length === 0) return;
    const rows = this.#stayed
      .slice(0, MEMBERS_SHOWN)
      .map((file) => plainRow(file.name, keptText(file.because[0]!)));
    const more = this.#stayed.length - rows.length;
    this.#add(_('Not Removed'), _('These changed after you were asked, or could not be removed.'), [
      ...rows,
      ...(more > 0 ? [plainRow(andMore(more))] : []),
    ]);
  }

  #tick(key: string, name: string, isTicked: boolean, take: (on: boolean) => void): Gtk.CheckButton {
    const check = new Gtk.CheckButton({ active: this.#ticks.get(key) ?? isTicked, valign: Gtk.Align.CENTER });
    check.update_property([Gtk.AccessibleProperty.LABEL], [fmt(_('Remove {name}'), { name })]);
    take(check.active);
    check.connect('toggled', () => {
      this.#ticks.set(key, check.active);
      take(check.active);
      this.#count();
    });
    return check;
  }

  #drawFiles(title: string, description: string, groups: readonly Group[], isTicked: boolean): void {
    if (groups.length === 0) return;
    const rows = groups.map((group) => {
      const { files, key } = group;
      const names = isTicked || (files.length === 1 && files[0]!.kind !== 'folder') ? '' : handText(files);
      // The first is where nearly all of them are, and the page says so.
      const roots = [...new Set(files.map(({ root }) => root))].filter(
        (root) => root !== this.#look.roots[0]?.path,
      );
      const row = new Adw.ExpanderRow({
        title: group.title,
        subtitle: [names || kindText(files), ageText(files), ...roots].join(' · '),
        titleLines: 2,
        useMarkup: false,
      });
      row.add_suffix(sizeLabel(sum(files)));
      row.add_prefix(
        this.#tick(key, group.title, isTicked, (on) => {
          if (on) this.#chosen.set(key, group);
          else this.#chosen.delete(key);
        }),
      );
      this.#fill(row, () => membersOf(group));
      return row;
    });
    this.#add(title, description, rows, sum(groups.flatMap(({ files }) => files)));
  }

  /** Only when somebody looks: hundreds of rows would be thousands of widgets. */
  #fill(row: Adw.ExpanderRow, children: () => readonly Gtk.Widget[]): void {
    let isFilled = false;
    row.connect('notify::expanded', () => {
      if (isFilled) return;
      isFilled = true;
      for (const child of children()) row.add_row(child);
    });
  }

  #titleOf({ sessions }: RestingFolder): string {
    return sessions.map((id) => this.#options.titleOf(id) ?? id).join(', ');
  }

  #drawResting(): void {
    if (this.#resting.length === 0) return;
    const rows = this.#resting.map((folder) => {
      const title = this.#titleOf(folder);
      const row = plainRow(title);
      row.add_suffix(sizeLabel(folder.bytes));
      const check = this.#tick(`session ${folder.name}`, title, false, (on) => {
        if (on) this.#folders.set(folder.name, folder);
        else this.#folders.delete(folder.name);
      });
      row.add_prefix(check);
      row.activatableWidget = check;
      return row;
    });
    this.#add(
      _('Of Resting Sessions'),
      _('What the agents of these sessions put aside. A session stays, and goes on without these files.'),
      rows,
      sum(this.#resting),
    );
  }

  #drawKept(kept: readonly OldFile[]): void {
    if (kept.length === 0) return;
    const byReason = new Map<OldKept, OldFile[]>();
    for (const file of kept) {
      const [reason] = file.because;
      byReason.set(reason!, [...(byReason.get(reason!) ?? []), file]);
    }
    const rows = [...byReason]
      .map(([reason, files]) => ({ reason, files, bytes: sum(files) }))
      .sort((a, b) => b.bytes - a.bytes)
      .map(({ reason, files, bytes }) => {
        const row = new Adw.ExpanderRow({
          title: keptText(reason),
          subtitle: thingsText(files.length),
          titleLines: 2,
          useMarkup: false,
        });
        // Another user's folder is not gone into, so its size is not known.
        if (reason !== 'other-user' && bytes > 0) row.add_suffix(sizeLabel(bytes));
        const group = { key: '', title: '', files: [...files].sort((a, b) => b.bytes - a.bytes) };
        this.#fill(row, () => membersOf(group));
        return row;
      });
    this.#add(_('Kept'), _('Lotsman does not remove these.'), rows);
  }

  get #wanted(): Wanted {
    const groups = [...this.#chosen.values()];
    const files = groups.flatMap((group) => group.files);
    const folders = [...this.#folders.values()];
    return { groups, files, folders, bytes: sum(files) + sum(folders) };
  }

  #count(): void {
    const { files, folders, bytes } = this.#wanted;
    const count = files.length + folders.length;
    this.#remove.label =
      count === 0
        ? _('Remove…')
        : fmt(_('Remove {count} ({size})…'), { count: String(count), size: sizeText(bytes) });
    this.#remove.sensitive = count > 0 && !this.#isRemoving;
  }

  async #ask(): Promise<void> {
    const wanted = this.#wanted;
    const { files, folders } = wanted;
    const inMemory = new Set(this.#look.roots.filter((root) => root.inMemory).map(({ path }) => path));
    const memory = sum(files.filter(({ root }) => inMemory.has(root)));
    const titles = folders.map((folder) => this.#titleOf(folder));
    if (!(await confirmRemoval(this.#page, wanted, titles, memory))) return;
    this.#isRemoving = true;
    this.#list.sensitive = false;
    this.#remove.sensitive = false;
    const { host, sessions, toast, changed } = this.#options;
    const all = files.length + folders.length;
    const progress = (at: number): void => {
      this.#remove.label = fmt(_('Removing {at} of {all}…'), { at: String(at), all: String(all) });
    };
    progress(0);
    let [count, freed, failed] = [0, 0, 0];
    // A yes stands when the page is closed meanwhile; each is looked at again before it goes.
    for (const folder of folders) {
      if (await host.removeResting(folder.name, sessions).catch(() => false)) {
        count += 1;
        freed += folder.bytes;
      } else failed += 1;
      progress(count + failed);
    }
    const result = await host
      .remove(files, sessions, (done) => progress(folders.length + done))
      .catch((): OldFilesRemoval => ({
        removed: [],
        stayed: files.map((file) => ({ ...file, because: ['unknown'] })),
      }));
    count += result.removed.length;
    freed += sum(result.removed);
    failed += result.stayed.length;
    this.#stayed = result.stayed;
    this.#isRemoving = false;
    this.#list.sensitive = true;
    const done = fmt(_('{size} freed'), { size: sizeText(freed) });
    toast(
      count === 0
        ? _('Nothing was removed')
        : failed === 0
          ? done
          : fmt(_('{done}, {count} kept'), { done, count: String(failed) }),
    );
    changed();
  }
}
