/**
 * The sidebar's session list: lotsman's own records, grouped under "Today" / "Yesterday" / "This
 * week" / "Earlier", newest first.
 *
 * **The window never reads the store itself.** It is handed the records, or a failure, by whoever
 * built it — `main.ts` today, a file monitor later. That keeps the one question this widget answers
 * ("what does a list of sessions look like") separate from the one it must not answer ("where do
 * sessions come from"), which is the same split `@lotsman/session`'s store makes one layer down.
 *
 * Three states, one `Gtk.Stack`, and each is a different sentence: a list, **no sessions yet**, and
 * **the session file could not be read**. An empty list for the third would tell a person their
 * history is gone when it is only unreadable — the one lie this surface must never tell about a file
 * that holds their conversations.
 *
 * The grouping and the time labels are pure (`core/session-groups.ts`) and tested on both runtimes;
 * nothing in here decides which day a session belongs to.
 *
 * **The open session is marked by this file, not by `Gtk.ListBox`'s selection.** The list runs in
 * `SelectionMode.NONE` and the mark is a CSS class plus an accessible state; see `#mark` for why
 * that is not a preference but the only way to get what the window means by "open".
 */

import { deviceIcon, namedDevice } from './device-icon.ts';
import { activityLabel, activityMark, showActivity, type ActivityMark } from './activity-mark.ts';
import { avatarOfRow } from './session-avatar.ts';
import { _, _n, fmt } from '../../i18n.ts';
import { releaseSoon } from '@lotsman/widget';
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';
import { basename } from 'node:path';

import { byRecency, isAgentChild, labelOf, type SessionRecord } from '@lotsman/session';

import {
  builtRows,
  groupTitles,
  groupByDate,
  groupOf,
  nestTree,
  timeLabelOf,
  type TreeRow,
} from '../../core/session-groups.ts';
import { mergeRows, RemoteRows, type RemoteOrigin } from '../../core/remote-rows.ts';
import { awayRows, favouriteRows, rowMatches, searchWords } from '../../core/session-archive.ts';
import { ancestorsOf, CollapseState, descendantsOf, visibleRows } from '../../core/tree-collapse.ts';
import type { RowActivity } from './chat-pool.ts';
import { CSS } from './css.ts';
import type { PrielContextBin, PrielKit, PrielRefreshView, PrielSwipeSpec } from './priel.ts';
import {
  archivedRowActionsOf,
  LEAVING_ACTIONS,
  remoteRowActionsOf,
  rowActionsOf,
  swipeSidesOf,
  type RowAction,
} from './row-actions.ts';

/** Priel's list class for rows that hand their padding to the bin inside (`docs/design/swipe-bin.md`). */
const FLUSH_ROWS = 'flush-rows';

/** Wraps a row's content so the row has a menu: Priel's context bin. */
type RowMenuWrap = NonNullable<PrielKit['newContextBin']>;

/** How many rows the archive and a search build before the person asks for more. */
const PAGE = 60;

/** The archive (ADR 0055) in a list's rows. */
export interface ShelfHandlers {
  readonly archive: (record: SessionRecord) => void;
  readonly unarchive: (record: SessionRecord) => void;
  readonly delete: (record: SessionRecord) => void;
  /** Put it among the favourites, or take it out (ADR 0067). */
  readonly favourite: (record: SessionRecord, on: boolean) => void;
  /** The row above the list that says how many are archived was activated. */
  readonly open?: () => void;
}

export interface SessionListOptions {
  /** This list is the archive: it shows what is put away, where the other one leaves it out. */
  readonly archive?: boolean;
  /** Absent: nothing can be archived or deleted here. */
  readonly shelf?: ShelfHandlers;
  /** A row was activated — by click, tap or Enter. Fires again for the row that is already open. */
  readonly onOpen: (record: SessionRecord) => void;
  /** A row of another device was activated (ADR 0034 amendment §8). */
  readonly onOpenRemote?: (origin: RemoteOrigin) => void;
  /** Open the main session, or begin one. Set: a row for it stands on top while none is listed. */
  readonly onOpenMain?: () => void;
  /** Priel's widgets, when installed: the list scrolls like a phone and a pull down calls `onRefresh`. */
  readonly priel?: PrielKit;
  /** The pull to refresh asked for a re-read. The host calls `endRefresh` when it is done. */
  readonly onRefresh?: () => void;
  /**
   * "Rename…" in a row's menu (right-click, or a long press on a touch screen). Absent: the rows
   * have no menu at all, rather than a menu whose one entry does nothing.
   */
  readonly onRename?: (record: SessionRecord) => void;
  /** "Start Over…" in a row's menu (ADR 0029). The host confirms before anything happens. */
  readonly onReset?: (record: SessionRecord) => void;
  /** End the agent that only background work keeps alive (ADR 0016). The host confirms first. */
  readonly onEndAgent?: (record: SessionRecord) => void;
  /**
   * Start a row's agent again (#433); `origin` for a session of another device. The host asks first when
   * something would be lost.
   */
  readonly onRestartAgent?: (record: SessionRecord, origin?: RemoteOrigin) => void;
  /** "Copy Session ID" in a row's menu: `id` as its own device knows it, which is what agents take. */
  readonly onCopyId?: (id: string) => void;
  /**
   * The main session's interest in a row (ADR 0021): `'main'` for the main session itself, else
   * whether it holds the session or waits for its end. Absent: no main session, no such entries.
   */
  readonly interest?: (id: string) => 'main' | 'held' | 'subscribed' | null;
  /** "Hand over to the main session": it gets a notice on every finished turn and may steer it. */
  /** New sub-session from the row's menu (ADR 0034 §10, #319): a new chat under this row. */
  readonly onSubSession?: (record: SessionRecord) => void;
  readonly onHandOver?: (record: SessionRecord) => void;
  /** "Tell the main session when it is done": one notice when the session goes idle or fails. */
  readonly onSubscribe?: (record: SessionRecord) => void;
  /**
   * "Continue on this device" in the row of another device's session (ADR 0040): with the old agent's
   * hand-over round (`round`), or without it.
   */
  readonly onTakeOver?: (origin: RemoteOrigin, record: SessionRecord, round: boolean) => void;
  /** "Move to Device…" in the row of a session of this device (ADR 0040), where `canMoveTo` says so. */
  readonly onMoveTo?: (record: SessionRecord) => void;
  readonly canMoveTo?: (record: SessionRecord) => boolean;
}

type ListState = 'list' | 'empty' | 'error' | 'nothing-found';

/** Read after the row's name, which is where "the one you are looking at" belongs. See `#mark`. */
const openSessionDesc = () => _('The session you are looking at.');
/** The row menu's entry; the window's header menu says the same through `window.blp`. */
const renameLabel = () => _('Rename…');
/** The same words as the header menu's entry in `window.blp`. */
const resetLabel = () => _('Start Over…');
const subSessionLabel = () => _('New Sub-Session');
const handOverLabel = () => _('Hand over to the main session');
const subscribeLabel = () => _('Tell the main session when it is done');
const moveToLabel = () => _('Move to Device…');
/** The same words as the header menu's entry in `window.blp`. */
const copyIdLabel = () => _('Copy Session ID');
/** No ellipsis: it only asks when something would be lost. */
const restartAgentLabel = () => _('Restart Agent');
/** Scripts and watchers are its background work; the dialog after it names them. */
const endAgentLabel = () => _('End Agent and Its Background Work…');
/** The same words as the header menu's entries in `window.blp`. */
const favouriteLabel = () => _('Add to Favorites');
const unfavouriteLabel = () => _('Remove from Favorites');
const archiveLabel = () => _('Archive');
const unarchiveLabel = () => _('Unarchive');
/** It asks before anything goes. */
const deleteLabel = () => _('Delete…');
const takeOverLabel = () => _('Continue on this device');
const takeOverQuickLabel = () => _('Continue on this device without hand-over');
/** Each row action's words, shared by the menu item and the swipe's announcement. */
const actionLabels: Record<RowAction, () => string> = {
  rename: renameLabel,
  favourite: favouriteLabel,
  unfavourite: unfavouriteLabel,
  reset: resetLabel,
  'sub-session': subSessionLabel,
  'move-to': moveToLabel,
  'hand-over': handOverLabel,
  subscribe: subscribeLabel,
  'copy-id': copyIdLabel,
  'restart-agent': restartAgentLabel,
  'end-agent': endAgentLabel,
  archive: archiveLabel,
  unarchive: unarchiveLabel,
  delete: deleteLabel,
  'take-over': takeOverLabel,
  'take-over-quick': takeOverQuickLabel,
};
/** The icon in a swipe strip; the strip has no text, the menu carries the words. */
const swipeLook: Record<RowAction, Pick<PrielSwipeSpec, 'iconName' | 'role'>> = {
  rename: { iconName: 'document-edit-symbolic', role: 'accent' },
  // Never shown, both: a swipe has two sides, and they are taken.
  favourite: { iconName: 'starred-symbolic', role: 'accent' },
  unfavourite: { iconName: 'non-starred-symbolic', role: 'accent' },
  // Never shown: `swipeSidesOf` gives start over no side.
  reset: { iconName: 'view-refresh-symbolic', role: 'accent' },
  // Never shown either: a swipe side holds the row's own actions.
  'sub-session': { iconName: 'list-add-symbolic', role: 'accent' },
  // Never shown: a move asks where to, in a dialog.
  'move-to': { iconName: 'send-to-symbolic', role: 'accent' },
  'hand-over': { iconName: 'send-to-symbolic', role: 'success' },
  subscribe: { iconName: 'alarm-symbolic', role: 'success' },
  // Never shown: the menu has the words for it.
  'copy-id': { iconName: 'edit-copy-symbolic', role: 'accent' },
  // Never shown, both: a swipe must not end work.
  'restart-agent': { iconName: 'view-refresh-symbolic', role: 'accent' },
  'end-agent': { iconName: 'process-stop-symbolic', role: 'accent' },
  // An arrow into a tray: Adwaita has no box to put things in.
  archive: { iconName: 'folder-download-symbolic', role: 'warning' },
  unarchive: { iconName: 'edit-undo-symbolic', role: 'success' },
  // Never shown: a swipe must not be the way a conversation goes.
  delete: { iconName: 'user-trash-symbolic', role: 'destructive' },
  // Never shown: a swipe must not fetch a session from another device.
  'take-over': { iconName: 'send-to-symbolic', role: 'accent' },
  'take-over-quick': { iconName: 'send-to-symbolic', role: 'accent' },
};
/** A row on screen and what it was drawn from. */
interface DrawnRow {
  /** Which session it stands for, as last listed. */
  node: TreeRow;
  readonly row: Gtk.ListBoxRow;
  /** Where its state shows: the badge on the avatar and the word below the title. */
  readonly mark: ActivityMark;
  readonly expander: Gtk.ToggleButton | null;
  /** Writes how many sessions under it work into its second line. */
  readonly count: (running: number) => void;
  /** Writes when it last moved: a running session's changes every minute. */
  readonly time: (label: string) => void;
  /** Priel's bin around it, when it has a menu there. */
  readonly bin: PrielContextBin | null;
  /** Built as a search's result, not as a row of the list. */
  readonly found: boolean;
  /** Everything its widgets were built from (`#lookOf`): the same look, the same widgets. */
  look: string;
  /** The state drawn there, and whether it is the row's own; `undefined` before the first. */
  shows?: string;
  /** Its accessible description. */
  said?: string;
}

/** The header above the pinned row, which stands outside the date groups. */
const mainHeader = () => _('Main session');
/** The group below it, above the date groups (ADR 0067). */
const favouritesHeader = () => _('Favorites');

export class SessionList {
  /** Pack this: `#stack`, and over it the main session's row where `onOpenMain` is set. */
  readonly widget: Gtk.Widget;
  /** The list, the empty state and the error state are its children. */
  readonly #stack: Gtk.Stack;
  /** The main session while it has no record to be a row (`mainStartRow`). */
  readonly #mainStart: MainStartRow | null;
  /** Whether the rows have the main session among them. */
  #mainListed = false;
  /** Whether the first records are there: until then nobody knows what the list has. */
  #loaded = false;

  readonly #list: Gtk.ListBox;
  readonly #error: Adw.StatusPage;
  /**
   * The rows in their order, so `row.get_index()` names a session. Changed together with the list, one row
   * at a time and before GTK is told, which asks for headers by index in between (`#addRow`, `#dropRow`).
   */
  readonly #drawn: DrawnRow[] = [];
  /** The list's own rows while a search shows its results instead: its end puts them back and builds none. */
  readonly #aside = new Map<string, DrawnRow>();
  /** The clock the headers were computed against — one "now" per fill, so two rows never disagree. */
  #now = new Date();
  /** The session the content pane shows. `#marked` is where that is drawn; this names it. */
  #openId: string | null = null;
  /** The row carrying the mark, so `select` can take the old one off. Not a lookup by id. */
  #marked: Gtk.ListBoxRow | null = null;
  #refresh: PrielRefreshView | null = null;
  /** Set when each row carries its own menu (Priel); `null` when the list-wide popover serves them. */
  readonly #rowMenuWrap: RowMenuWrap | null;
  /** Priel's swipe bin, when the list has row actions and the library has one. */
  readonly #swipeWrap: PrielKit['newSwipeBin'];
  readonly #menuOptions: SessionListOptions;
  /** Which conversations run or wait, by id; kept across a rebuild of the rows. */
  #activity: ReadonlyMap<string, RowActivity> = new Map();
  /** Rows whose agent only background work keeps alive. */
  #endable: ReadonlySet<string> = new Set();
  /** Rows of this device whose agent runs, here or in `lotsman listen`. */
  #restartable: ReadonlySet<string> = new Set();
  /** What the row at hand has for a menu until it opens (`newContextBin`): one empty section, so there is one. */
  readonly #closedMenu = new Gio.Menu();
  /** The row at hand: the one row whose bin has a menu. */
  #atHand: DrawnRow | null = null;
  /** Which parents are expanded; memory only, kept across rebuilds. Collapsed by default. */
  readonly #collapse = new CollapseState();
  /** The current tree, for ancestor and descendant lookups: every session, with a row or not. */
  #tree: TreeRow[] = [];
  /** Parents whose older ended subagents were asked for; memory only. */
  readonly #allShown = new Set<string>();
  #below = new Map<string, string[]>();
  /** The pinned main session: its row goes first, under a header of its own. */
  #mainId: string | null = null;
  /** This device's records, as last given; the list is these plus `#remote`. */
  #local: readonly SessionRecord[] = [];
  /** Sessions of other devices, as rows of the same list (ADR 0034 amendment §8). */
  #remote: RemoteRows = RemoteRows.empty;
  /** *Only this device*: the remote rows are left out. Memory only. */
  #onlyHere = false;
  /** Every session this list was given, with a row in this view or not. */
  #known: SessionRecord[] = [];
  /** Those of them that are archived. */
  #away: ReadonlySet<string> = new Set();
  /** The favourites among them, the main session left out: that one has a place of its own. */
  #favourites: ReadonlySet<string> = new Set();
  /** What the person archived or brought back, until its device answered. */
  #asked: ReadonlyMap<string, boolean> = new Map();
  /** The words of a search, or none; a search looks through the list and the archive alike. */
  #words: readonly string[] = [];
  /** Sessions a message was found in, by row, with that message. */
  #found: ReadonlyMap<string, string> = new Map();
  /** How many of a long archive's or search's rows are built. */
  #limit = PAGE;
  /** The way into the archive, above the rows, and how many are in there. */
  readonly #archiveRow: { readonly widget: Gtk.Button; readonly count: Gtk.Label } | null;

  constructor(options: SessionListOptions) {
    // `NONE`, and not `SINGLE`. Measured on GTK 4.22.5: in `SINGLE` mode activating a row selects it
    // as well — `row-selected` fires and `selected_row` is that row — so the selection is a *second*
    // answer to "which session is open", one GTK owns. The first version listened to it and put the
    // selection back whenever it disagreed with `#openId`, which meant the handler meant to protect
    // the mark reverted the very click that produced it. Focus belongs to the keyboard, the mark
    // belongs to the content pane, and with nothing in between this list can hold the two apart.
    this.#list = new Gtk.ListBox({
      selectionMode: Gtk.SelectionMode.NONE,
      cssClasses: ['navigation-sidebar'],
    });
    this.#list.set_header_func((row, before) => this.#header(row, before));
    // `row-activated`, not `row-selected`: it fires for a click *and* for Enter on the focused row,
    // and it fires again for the row that is already open — which matters on a collapsed window,
    // where a person goes back and taps the same row again.
    this.#list.connect('row-activated', (_list, row) => {
      const node = this.#drawn[row.get_index()]?.node;
      if (!node) return;
      const { record } = node;
      if (node.more !== undefined) {
        if (node.parent) this.#showAll(node.parent.id, row.get_index());
        else this.#showMore(row.get_index());
        return;
      }
      this.select(record.id);
      const origin = this.#remote.of(record.id);
      if (origin) options.onOpenRemote?.(origin);
      else options.onOpen(record);
    });

    const hasMenu = Boolean(
      options.onRename ||
      options.onReset ||
      options.onSubSession ||
      options.onHandOver ||
      options.onSubscribe ||
      options.onCopyId ||
      options.onRestartAgent ||
      options.onTakeOver ||
      options.onMoveTo ||
      options.shelf,
    );
    this.#menuOptions = options;
    this.#rowMenuWrap = hasMenu ? (options.priel?.newContextBin ?? null) : null;
    this.#swipeWrap = hasMenu ? (options.priel?.newSwipeBin ?? null) : null;
    this.#closedMenu.append_section(null, new Gio.Menu());
    if (hasMenu) this.#installRowMenu(options, this.#rowMenuWrap === null);
    if (this.#rowMenuWrap) this.#installRowsAtHand();
    // Priel's `flush-rows`: the row drops its own padding and Priel's bins put it back on their
    // child, so a swipe strip reaches the row's rounded edge instead of stopping 8 px short with
    // square corners. Only with Priel's bins: the plain list keeps libadwaita's row as it is.
    if (this.#rowMenuWrap || this.#swipeWrap) this.#list.add_css_class(FLUSH_ROWS);

    this.#error = new Adw.StatusPage({
      iconName: 'dialog-warning-symbolic',
      title: _('Could not read the sessions'),
      vexpand: true,
      cssClasses: ['compact'],
    });

    const open = options.shelf?.open;
    this.#archiveRow = open && !options.archive ? archiveRow(open) : null;

    this.#stack = new Gtk.Stack({ vexpand: true });
    this.#stack.add_named(this.#scroller(options), 'list');
    // An empty list is a page of its own on a phone, so it says what goes here and how to begin
    // rather than leaving one dim line at the top of a blank screen. No button: the `+` in the
    // header bar right above it is the affordance, and the text names it.
    this.#stack.add_named(
      options.archive
        ? new Adw.StatusPage({
            iconName: 'folder-download-symbolic',
            title: _('No archived sessions'),
            description: _('Sessions you archive leave the list and are kept here.'),
            vexpand: true,
            cssClasses: ['compact', CSS.calm],
          })
        : new Adw.StatusPage({
            iconName: 'chat-message-new-symbolic',
            title: _('No sessions yet'),
            description: _('Start a chat with the + button above. Your sessions are listed here.'),
            vexpand: true,
            cssClasses: ['compact', CSS.calm],
          }),
      'empty',
    );
    this.#stack.add_named(
      new Adw.StatusPage({
        iconName: 'system-search-symbolic',
        title: _('No results found'),
        description: _('Try other words.'),
        vexpand: true,
        cssClasses: ['compact', CSS.calm],
      }),
      'nothing-found',
    );
    this.#stack.add_named(this.#error, 'error');
    this.#show('empty');

    const { onOpenMain } = options;
    this.#mainStart = onOpenMain && !options.archive ? mainStartRow(onOpenMain) : null;
    if (this.#mainStart) {
      const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
      box.append(this.#mainStart.widget);
      box.append(this.#stack);
      this.widget = box;
    } else this.widget = this.#stack;
    this.#syncMainStart();
  }

  /** Mark the main session's row as the open one, while its chat has no session yet. */
  markMainStart(): void {
    this.#openId = null;
    this.#mark(null);
    this.#mainStart?.row.add_css_class(CSS.openRow);
  }

  /** A search lists what it found, so the row steps aside for it. */
  #syncMainStart(): void {
    if (!this.#mainStart) return;
    this.#mainStart.widget.visible = this.#loaded && !this.#mainListed && this.#words.length === 0;
    this.#mainStart.state.visible = this.#mainId === null;
  }

  /** A plain scrolled window, or Priel's scroll view inside a pull to refresh. */
  #scroller(options: SessionListOptions): Gtk.Widget {
    const { priel, onRefresh } = options;
    let child: Gtk.Widget = this.#list;
    if (this.#archiveRow) {
      // Beside the rows, not one of them: a row's index names its session.
      const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
      box.append(this.#archiveRow.widget);
      box.append(this.#list);
      child = box;
    }
    if (!priel) return new Gtk.ScrolledWindow({ child, vexpand: true });
    const refresh = priel.newRefreshView(priel.newScrollView(child));
    refresh.vexpand = true;
    refresh.onRefreshRequested(() => {
      refresh.refreshing = true;
      onRefresh?.();
    });
    this.#refresh = refresh;
    return refresh;
  }

  /** The re-read is finished, or failed: the pull's spinner goes. */
  endRefresh(): void {
    if (this.#refresh) this.#refresh.refreshing = false;
  }

  /**
   * The row menu: one `Gtk.PopoverMenu` for the whole list, pointed at the row that was pressed.
   *
   * **One popover parented to the list, not one per row**, because rows come and go with every
   * `setSessions` and a popover parented to a row would have to be unparented before its row is
   * dropped — the GTK warning that skipping that step costs is printed at exit, long after the
   * cause. The menu's one action lives in a `row` group on the list itself, with the session id as
   * its target, so the menu stays this file's and the window only hears `onRename`.
   *
   * Right-click for a pointer, a long press for a finger (the phone has no right button), both
   * on the list rather than per row so a rebuilt row needs nothing re-attached.
   *
   * **With Priel, each row is a context bin instead** (`setSessions`), and `listWide` is false: the
   * bin arbitrates the long press against the scroll and the pull to refresh, buzzes when the menu
   * opens, and adds the Menu key. The action group stays here either way; the bin's menu finds it
   * up the widget tree.
   *
   * **The swipe bin activates the same `row.*` actions** with the same target, so a swipe and a menu
   * item are one code path, and `rowActionsOf` decides both: a side opens only for an action the
   * menu offers too.
   */
  /** What this row offers, in menu order. */
  #actionsOf(record: SessionRecord): RowAction[] {
    if (this.#drawn.some(({ node }) => node.more !== undefined && node.record === record)) return [];
    const origin = this.#remote.of(record.id);
    const copyId = Boolean(this.#menuOptions.onCopyId);
    const shelf = this.#menuOptions.shelf !== undefined;
    const archived = this.#away.has(record.id);
    // Its agent runs it (ADR 0051): the row can only be named and pointed at.
    if (isAgentChild(record))
      return [
        ...(this.#menuOptions.onRename && !origin ? (['rename'] as const) : []),
        ...(copyId ? (['copy-id'] as const) : []),
      ];
    // A remote row is renamed, started over and handed over on its own device; here it can be taken over.
    if (origin)
      return remoteRowActionsOf(Boolean(this.#menuOptions.onTakeOver), {
        online: origin.online,
        moved: record.movedTo !== undefined,
        restart: Boolean(this.#menuOptions.onRestartAgent) && origin.mayRestart === true,
        copyId,
        shelf: shelf && origin.mayArchive === true,
        archived,
        ...(shelf && origin.mayFavourite && record.parent === undefined
          ? { favourite: this.#favourites.has(record.id) ? 'unfavourite' : 'favourite' }
          : {}),
      });
    const options = this.#menuOptions;
    if (archived) return archivedRowActionsOf({ rename: Boolean(options.onRename), copyId, shelf });
    const handlers = {
      rename: Boolean(options.onRename),
      ...(shelf && record.parent === undefined && record.id !== this.#mainId
        ? { favourite: this.#favourites.has(record.id) ? ('unfavourite' as const) : ('favourite' as const) }
        : {}),
      reset: Boolean(options.onReset),
      subSession: Boolean(options.onSubSession),
      moveTo: Boolean(options.onMoveTo) && options.canMoveTo?.(record) === true,
      handOver: Boolean(options.onHandOver),
      subscribe: Boolean(options.onSubscribe),
      copyId,
      restartAgent: Boolean(options.onRestartAgent) && this.#restartable.has(record.id),
      endAgent: Boolean(options.onEndAgent) && this.#endable.has(record.id),
      shelf,
    };
    // Without an `interest` the list cannot tell the main row from the others, so it offers neither.
    const pinned = this.#mainId !== null && options.interest !== undefined;
    return rowActionsOf(handlers, pinned, pinned ? (options.interest?.(record.id) ?? null) : null);
  }

  /** The row's context menu as of now, or null when none of its entries applies. */
  #rowMenu(record: SessionRecord): Gio.Menu | null {
    const menu = new Gio.Menu();
    const actions = this.#actionsOf(record);
    const fill = (into: Gio.Menu, some: readonly RowAction[]): Gio.Menu => {
      for (const action of some) {
        const item = Gio.MenuItem.new(actionLabels[action](), null);
        item.set_action_and_target_value(`row.${action}`, GLib.Variant.new_string(record.id));
        into.append_item(item);
      }
      return into;
    };
    fill(
      menu,
      actions.filter((action) => !LEAVING_ACTIONS.includes(action)),
    );
    const leaving = actions.filter((action) => LEAVING_ACTIONS.includes(action));
    if (leaving.length > 0) menu.append_section(null, fill(new Gio.Menu(), leaving));
    return menu.get_n_items() === 0 ? null : menu;
  }

  /**
   * The row's content inside its swipe bin and context bin, whichever this list has: row, context
   * bin, swipe bin, content — the nesting Priel specifies, so the menu belongs to the whole row and
   * its popover points at a widget that does not slide. The swipe bin only opens on a sideways drag,
   * so a vertical one still scrolls the list and pulls to refresh, and a long press gives up at the
   * 8 px drag threshold before the swipe claims at 16 px.
   */
  #wrapRow(record: SessionRecord, content: Gtk.Widget): { widget: Gtk.Widget; bin: PrielContextBin | null } {
    if (!this.#rowMenuWrap && !this.#swipeWrap) return { widget: content, bin: null };
    const actions = this.#actionsOf(record);
    let inner = content;
    const sides = swipeSidesOf(actions);
    if (this.#swipeWrap && (sides.start || sides.end)) {
      const spec = (action: RowAction | null): PrielSwipeSpec | null =>
        action && {
          title: actionLabels[action](),
          actionName: `row.${action}`,
          target: GLib.Variant.new_string(record.id),
          iconName: swipeLook[action].iconName,
          role: swipeLook[action].role,
        };
      inner = this.#swipeWrap(content, { start: spec(sides.start), end: spec(sides.end) });
    }
    if (!this.#rowMenuWrap || actions.length === 0) return { widget: inner, bin: null };
    const { id } = record;
    // By id: the record of a row that stays is replaced by each newer one.
    const bin = this.#rowMenuWrap(inner, () => {
      const now = this.#drawn.find(({ node }) => node.record.id === id)?.node.record;
      return now ? this.#rowMenu(now) : null;
    });
    return { widget: bin, bin };
  }

  /**
   * Give the bin of the row at hand its menu, and take it from the row before. Everything that opens one goes
   * through here first, before the row sees it: a press, and a key for the row with the focus.
   */
  #takeInHand(drawn: DrawnRow | undefined): void {
    if (!drawn?.bin || drawn === this.#atHand) return;
    const before = this.#atHand;
    this.#atHand = drawn;
    if (before?.bin) {
      // An open one stays until it closes; Priel sees to that.
      before.bin.menuModel = null;
      saysMenu(before.row);
    }
    drawn.bin.menuModel = this.#closedMenu;
  }

  #installRowsAtHand(): void {
    const press = new Gtk.GestureClick({ button: 0, propagationPhase: Gtk.PropagationPhase.CAPTURE });
    press.connect('pressed', (_gesture, _n, _x, y) => {
      const row = this.#list.get_row_at_y(y);
      if (row) this.#takeInHand(this.#drawn[row.get_index()]);
    });
    this.#list.add_controller(press);
    const key = new Gtk.EventControllerKey({ propagationPhase: Gtk.PropagationPhase.CAPTURE });
    key.connect('key-pressed', () => {
      const focused = this.#list.get_focus_child();
      this.#takeInHand(this.#drawn.find(({ row }) => row === focused));
      return Gdk.EVENT_PROPAGATE;
    });
    this.#list.add_controller(key);
  }

  #installRowMenu(options: SessionListOptions, listWide: boolean): void {
    const group = new Gio.SimpleActionGroup();
    const takeOver = (record: SessionRecord, round: boolean): void => {
      const origin = this.#remote.of(record.id);
      if (origin) options.onTakeOver?.(origin, record, round);
    };
    const handlers = {
      rename: options.onRename,
      favourite: options.shelf && ((record: SessionRecord) => options.shelf?.favourite(record, true)),
      unfavourite: options.shelf && ((record: SessionRecord) => options.shelf?.favourite(record, false)),
      reset: options.onReset,
      'sub-session': options.onSubSession,
      'move-to': options.onMoveTo,
      'hand-over': options.onHandOver,
      subscribe: options.onSubscribe,
      'copy-id':
        options.onCopyId &&
        ((record: SessionRecord) => options.onCopyId?.(this.#remote.of(record.id)?.sessionId ?? record.id)),
      'restart-agent':
        options.onRestartAgent &&
        ((record: SessionRecord) => options.onRestartAgent?.(record, this.#remote.of(record.id))),
      'end-agent': options.onEndAgent,
      archive: options.shelf?.archive,
      unarchive: options.shelf?.unarchive,
      delete: options.shelf?.delete,
      'take-over': options.onTakeOver && ((record: SessionRecord) => takeOver(record, true)),
      'take-over-quick': options.onTakeOver && ((record: SessionRecord) => takeOver(record, false)),
    };
    for (const [name, handler] of Object.entries(handlers)) {
      if (!handler) continue;
      const action = new Gio.SimpleAction({ name, parameterType: new GLib.VariantType('s') });
      action.connect('activate', (_action, parameter) => {
        const id = parameter?.unpack() as string | undefined;
        const record = this.#drawn.find(({ node }) => node.record.id === id)?.node.record;
        if (record) handler(record);
      });
      group.add_action(action);
    }
    this.#list.insert_action_group('row', group);
    if (!listWide) return;

    const popover = new Gtk.PopoverMenu({ hasArrow: true });
    popover.set_parent(this.#list);
    const popup = (x: number, y: number): boolean => {
      const row = this.#list.get_row_at_y(y);
      const record = row ? this.#recordAt(row.get_index()) : undefined;
      if (!record) return false;
      const menu = this.#rowMenu(record);
      if (!menu) return false;
      popover.menuModel = menu;
      popover.set_pointing_to(new Gdk.Rectangle({ x: Math.round(x), y: Math.round(y), width: 1, height: 1 }));
      popover.popup();
      return true;
    };

    const click = new Gtk.GestureClick({ button: Gdk.BUTTON_SECONDARY });
    click.connect('pressed', (gesture, _n, x, y) => {
      if (popup(x, y)) gesture.set_state(Gtk.EventSequenceState.CLAIMED);
    });
    this.#list.add_controller(click);

    // `touchOnly`: a mouse already has the right button, and a long press with it would fight the
    // drag-to-scroll and the click that opens the row.
    const press = new Gtk.GestureLongPress({ touchOnly: true });
    press.connect('pressed', (gesture, x, y) => {
      // Claimed, so the release that ends the press does not also activate the row underneath.
      if (popup(x, y)) gesture.set_state(Gtk.EventSequenceState.CLAIMED);
    });
    this.#list.add_controller(press);
  }

  /**
   * Replace the whole list. What is drawn follows it, and only the rows that look different are built again
   * (`#syncRows`): the lists of other devices come every two seconds, and in most of them one session moved.
   */
  setSessions(records: readonly SessionRecord[], now: Date = new Date()): void {
    this.#local = records;
    this.#loaded = true;
    this.#rebuild(now);
  }

  /** The sessions of other devices, standing in the same list as this device's (ADR 0034 §8). */
  setRemote(rows: RemoteRows): void {
    this.#remote = rows;
    this.#rebuild(new Date());
  }

  /** *Only this device*: hide or show the rows of other devices. */
  setOnlyHere(onlyHere: boolean): void {
    if (this.#onlyHere === onlyHere) return;
    this.#onlyHere = onlyHere;
    this.#rebuild(new Date());
  }

  /**
   * What the person archived (`true`) or brought back and its device has not answered yet: the row goes
   * under the finger, not after a round trip.
   */
  setAsked(asked: ReadonlyMap<string, boolean>): void {
    if (asked.size === 0 && this.#asked.size === 0) return;
    this.#asked = new Map(asked);
    this.#rebuild(new Date());
  }

  /**
   * Show what matches `query`, archived or not, newest first; blank: the list again. `found` are the
   * sessions the words stand in the messages of, which the host reads as it goes.
   */
  setSearch(query: string, found: ReadonlyMap<string, string> = new Map()): void {
    const words = searchWords(query);
    const same = words.join(' ') === this.#words.join(' ');
    if (same && words.length === 0) return;
    if (!same) this.#limit = PAGE;
    this.#words = words;
    this.#found = found;
    this.#rebuild(new Date());
  }

  /** The sessions in the list, without the archived ones. */
  get listed(): readonly SessionRecord[] {
    return this.#known.filter(({ id }) => !this.#away.has(id));
  }

  /** Every session it knows, archived or not, of every device. */
  get known(): readonly SessionRecord[] {
    return this.#known;
  }

  isArchived(id: string): boolean {
    return this.#away.has(id);
  }

  /** Whether it has a star; the main session has none, for it has its own place. */
  isFavourite(id: string): boolean {
    return this.#favourites.has(id);
  }

  get onlyHere(): boolean {
    return this.#onlyHere;
  }

  #rebuild(now: Date): void {
    this.#known = mergeRows(this.#local, this.#remote, this.#onlyHere);
    this.#away = awayRows(this.#local, this.#remote, this.#asked);
    const favourites = favouriteRows(this.#local, this.#remote, this.#away);
    if (this.#mainId !== null) favourites.delete(this.#mainId);
    this.#favourites = favourites;
    const searching = this.#words.length > 0;
    const archive = this.#menuOptions.archive === true;
    const records = searching
      ? this.#known.filter(
          (record) =>
            !isAgentChild(record) &&
            (this.#found.has(record.id) || rowMatches(record, this.#remote.of(record.id)?.name, this.#words)),
        )
      : this.#known.filter(({ id }) => this.#away.has(id) === archive);
    this.#now = now;
    // A search has one order, by date: the main session is a result like any other.
    const main = searching ? undefined : records.find((record) => record.id === this.#mainId);
    const isApart = (record: SessionRecord): boolean => !searching && favourites.has(record.id);
    this.#mainListed = main !== undefined;
    this.#syncMainStart();
    const rest = records.filter((record) => record !== main && !isApart(record));
    const ordered = [
      ...(main ? [main] : []),
      ...records.filter(isApart).sort(byRecency),
      ...groupByDate(rest, now).flatMap((group) => [...group.records]),
    ];
    // Children right under their parent (ADR 0023): the tree the session tools grew.
    this.#tree = searching
      ? ordered.map((record) => ({ record, depth: 0, children: 0, parent: null }))
      : nestTree(ordered);
    this.#below = descendantsOf(this.#tree);
    // A session that is no longer in the list is no longer open as far as the list is concerned.
    if (!this.#known.some(({ id }) => id === this.#openId)) this.#openId = null;
    this.#syncRows();
    this.#mark(this.#rowOf(this.#openId));
    this.#applyCollapse();
    if (this.#archiveRow) {
      const count = nestTree(this.#known.filter(({ id }) => this.#away.has(id))).filter(
        ({ depth }) => depth === 0,
      ).length;
      this.#archiveRow.count.label = String(count);
      this.#archiveRow.widget.visible = count > 0 && !searching;
      // Everything is archived: the way to it must stay on screen.
      if (count > 0 && !searching) return this.#show('list');
    }
    this.#show(this.#drawn.length > 0 ? 'list' : searching ? 'nothing-found' : 'empty');
  }

  /** The rows this list has a widget for now. */
  #wanted(): TreeRow[] {
    const rows = builtRows(this.#tree, {
      expanded: (id) => this.#collapse.isExpanded(id),
      kept: (id) => id === this.#openId || this.#activityOf(id) !== null,
      all: (parent) => this.#allShown.has(parent),
    });
    // The list is what is relevant now and is built whole. The archive and a search can hold years.
    if (this.#menuOptions.archive !== true && this.#words.length === 0) return rows;
    let roots = 0;
    const end = rows.findIndex(({ depth }) => depth === 0 && ++roots > this.#limit);
    if (end === -1) return rows;
    const more = this.#tree.filter(({ depth }) => depth === 0).length - this.#limit;
    // Another id after each step, or the old row would stay with its old count.
    const stand = { ...rows[end]!.record, id: `${MORE_ROWS}${this.#limit}` };
    return [...rows.slice(0, end), { record: stand, depth: 0, children: 0, parent: null, more }];
  }

  /** The row at the end of a long archive or search: more take its place, and the focus the first. */
  #showMore(index: number): void {
    this.#limit += PAGE;
    this.#syncRows();
    this.#applyCollapse();
    this.#drawn[index]?.row.grab_focus();
  }

  #recordAt(index: number): SessionRecord | undefined {
    return this.#drawn[index]?.node.record;
  }

  #resultNote(id: string): ResultNote | undefined {
    if (this.#words.length === 0) return undefined;
    return { archived: this.#away.has(id), text: this.#found.get(id) };
  }

  /**
   * Everything a row's widgets are built from, by `buildRow` and `#wrapRow`. **What is added there belongs in
   * here**, or the row keeps showing the old one. Its mark, its count, its time and its expander's state are
   * not in it: those are written into the row that is there. Nor is its menu, which is made as it opens.
   */
  #lookOf(node: TreeRow): string {
    const { record, parent } = node;
    const origin = this.#remote.of(record.id);
    const actions = node.more === undefined ? this.#actionsOf(record) : [];
    return JSON.stringify([
      node.depth,
      node.children,
      node.more,
      parent && labelOf(parent),
      labelOf(record),
      record.agent,
      record.cwd,
      record.avatarIcon,
      isAgentChild(record),
      this.#favourites.has(record.id),
      origin && [origin.name, origin.online, origin.look?.os, origin.look?.form],
      this.#resultNote(record.id),
      actions.length > 0 && swipeSidesOf(actions),
    ]);
  }

  #addRow(node: TreeRow, index: number, look: string): void {
    const { record } = node;
    let bin: PrielContextBin | null = null;
    const { row, mark, expander, count, time } = buildRow(
      node,
      (content) => {
        const wrapped = this.#wrapRow(record, content);
        bin = wrapped.bin;
        return wrapped.widget;
      },
      this.#remote.of(record.id),
      this.#resultNote(record.id),
      this.#favourites.has(record.id),
    );
    expander?.connect('toggled', () => this.#setExpanded(record.id, expander.active));
    // Priel says so only of a bin that has its menu, and takes it back as the row comes into the window.
    if (bin) row.connect('map', saysMenu);
    this.#putRow({ node, row, mark, expander, count, time, bin, look, found: this.#words.length > 0 }, index);
  }

  #putRow(drawn: DrawnRow, index: number): void {
    // Before the insertion: GTK asks for the row's header at once, by index.
    this.#drawn.splice(index, 0, drawn);
    this.#list.insert(drawn.row, index);
  }

  /** Before the removal, too: GTK then asks for the header of the row that moved up. */
  #dropRow(index: number): DrawnRow {
    const [drawn] = this.#drawn.splice(index, 1);
    this.#list.remove(drawn!.row);
    return drawn!;
  }

  /**
   * Bring the rows in line with what `builtRows` wants now. A row that looks the same stays the same widget,
   * with the focus and the scroll position, and is moved where the order changed.
   *
   * **Not `#list.remove_all()`** where everything goes: the row menu's `Gtk.PopoverMenu` is parented to
   * `#list` (`#installRowMenu`), a child without being a row. Measured, GTK logs "Tried to remove non-child"
   * for it and never advances past it, spinning the main thread.
   */
  #syncRows(): void {
    const searching = this.#words.length > 0;
    const wanted = this.#wanted();
    const looks = new Map(wanted.map((node) => [node.record.id, this.#lookOf(node)]));
    for (let index = this.#drawn.length - 1; index >= 0; index--) {
      const { node, look } = this.#drawn[index]!;
      if (looks.get(node.record.id) === look) continue;
      const drawn = this.#dropRow(index);
      if (drawn.row === this.#marked) this.#marked = null;
      if (drawn === this.#atHand) this.#atHand = null;
      if (searching && !drawn.found) this.#aside.set(node.record.id, drawn);
      else releaseSoon(drawn.row);
    }
    wanted.forEach((node, index) => {
      const { id } = node.record;
      if (this.#recordAt(index)?.id !== id) {
        const from = this.#drawn.findIndex((drawn, at) => at > index && drawn.node.record.id === id);
        const aside = this.#aside.get(id);
        if (from === -1 && aside?.look === looks.get(id)) {
          this.#aside.delete(id);
          this.#putRow(aside!, index);
        } else if (from === -1) this.#addRow(node, index, looks.get(id)!);
        else this.#putRow(this.#dropRow(from), index);
      }
      const drawn = this.#drawn[index]!;
      drawn.node = node;
      drawn.time(timeLabelOf(node.record.updatedAt, this.#now));
    });
    if (!searching) {
      for (const { row } of this.#aside.values()) releaseSoon(row);
      this.#aside.clear();
    }
    // GTK asks for a header only where it inserts or removes, and what one says depends on the finished list.
    this.#list.invalidate_headers();
  }

  /** The row "Show all" at `index`: the older subagents take its place, and the focus goes to the first. */
  #showAll(parent: string, index: number): void {
    this.#allShown.add(parent);
    this.#syncRows();
    this.#applyCollapse();
    this.#drawn[index]?.row.grab_focus();
  }

  /**
   * Which session is the main one. Its row moves to the top on the next `setSessions`, under its own
   * header, so a long history never buries it.
   */
  setMainId(id: string | null): void {
    this.#mainId = id;
    this.#mainListed = id !== null && this.#drawn.some(({ node }) => node.record.id === id);
    this.#syncMainStart();
  }

  /**
   * Which conversations have a turn running or wait for the person. Replaces the whole set: the
   * window computes it from every live chat on each change, so a row absent here is idle. `endable` and
   * `restartable` are the rows whose agent can be ended and started again.
   */
  setActivity(
    activity: ReadonlyMap<string, RowActivity>,
    endable: ReadonlySet<string> = new Set(),
    restartable: ReadonlySet<string> = new Set(),
  ): void {
    this.#endable = new Set(endable);
    this.#restartable = new Set(restartable);
    const before = this.#activity;
    this.#activity = new Map(activity);
    // A collapsed parent shows what happens beneath it, so a change in a child redraws its ancestors too.
    const touched = new Set<string>();
    for (const { record } of this.#tree) {
      if (before.get(record.id) === activity.get(record.id)) continue;
      touched.add(record.id);
      for (const up of ancestorsOf(this.#tree, record.id)) touched.add(up);
    }
    for (const drawn of this.#drawn) if (touched.has(drawn.node.record.id)) this.#applyActivity(drawn);
  }

  /** What a row shows: its own activity, or — collapsed — the strongest one beneath it. */
  #shownActivity(id: string): RowActivity | null {
    const own = this.#activityOf(id);
    if (own === 'waiting' || this.#collapse.isExpanded(id)) return own;
    const kids = (this.#below.get(id) ?? []).map((kid) => this.#activityOf(kid));
    if (kids.includes('waiting')) return 'waiting';
    if (own === 'running' || kids.includes('running')) return 'running';
    return own ?? (['stuck', 'queued', 'background'] as const).find((mark) => kids.includes(mark)) ?? null;
  }

  /** How many sub-sessions under this row wait for the person. */
  #waitingBelow(id: string): number {
    return (this.#below.get(id) ?? []).filter((kid) => this.#activityOf(kid) === 'waiting').length;
  }

  /** What a session does, as its row says it. */
  activityOf(id: string): RowActivity | null {
    return this.#activityOf(id);
  }

  /** A local row's activity from the window, a remote one's from its origin's list. */
  #activityOf(id: string): RowActivity | null {
    return this.#activity.get(id) ?? this.#remote.of(id)?.activity ?? null;
  }

  #setExpanded(id: string, expanded: boolean): void {
    if (!this.#collapse.set(id, expanded)) return;
    this.#syncRows();
    this.#applyCollapse();
  }

  /** Show or hide rows from the collapse state, and bring each expander and parent mark up to date. */
  #applyCollapse(): void {
    const shown = visibleRows(
      this.#drawn.map(({ node }) => node),
      this.#collapse,
    );
    this.#drawn.forEach(({ row }, index) => {
      const visible = shown[index] ?? true;
      if (row.visible !== visible) row.visible = visible;
    });
    for (const { node, expander: button } of this.#drawn) {
      if (!button) continue;
      const { id } = node.record;
      const expanded = this.#collapse.isExpanded(id);
      if (button.active !== expanded) button.active = expanded;
      button.iconName = expanded ? 'pan-down-symbolic' : 'pan-end-symbolic';
      const count = this.#tree.find((row) => row.record.id === id)?.children ?? 0;
      button.update_property(
        [Gtk.AccessibleProperty.LABEL],
        [fmt(_n('{count} sub-session', '{count} sub-sessions', count), { count })],
      );
      button.tooltipText = expanded ? _('Hide sub-sessions') : _('Show sub-sessions');
    }
    for (const drawn of this.#drawn) this.#applyActivity(drawn);
  }

  /** Draw one row's state and say it to a screen reader. What is there already is not written again. */
  #applyActivity(drawn: DrawnRow): void {
    const { id } = drawn.node.record;
    const activity = this.#shownActivity(id);
    // Work beneath a parent is said by the count of its sub-sessions, not as the parent's own.
    const own = activity !== 'running' || this.#activityOf(id) === 'running';
    const shows = `${activity} ${own}`;
    if (drawn.shows !== shows) showActivity(drawn.mark, activity, own);
    drawn.shows = shows;
    const below = this.#below.get(id) ?? [];
    drawn.count(below.filter((kid) => this.#activityOf(kid) === 'running').length);
    this.#describe(drawn);
  }

  /** The row's accessible description: the open mark and the activity, whichever apply. */
  #describe(drawn: DrawnRow): void {
    const { record, parent } = drawn.node;
    const { row } = drawn;
    const activity = this.#shownActivity(record.id);
    const hidden = this.#waitingBelow(record.id);
    const origin = this.#remote.of(record.id);
    const parts = [
      ...(row === this.#marked ? [openSessionDesc()] : []),
      ...(this.#favourites.has(record.id) ? [favouriteDesc()] : []),
      ...(origin ? [deviceDesc(origin)] : []),
      ...(this.#words.length > 0 && this.#away.has(record.id) ? [_('Archived')] : []),
      ...(isAgentChild(record) ? [subagentOf(parent)] : []),
      ...(activity === null ? [] : [activityLabel(activity)]),
      ...(hidden > 0 && !this.#collapse.isExpanded(record.id)
        ? [
            fmt(_n('{count} sub-session waits for you', '{count} sub-sessions wait for you', hidden), {
              count: hidden,
            }),
          ]
        : []),
    ];
    const said = parts.join(' ');
    if (drawn.said === said) return;
    drawn.said = said;
    row.update_property([Gtk.AccessibleProperty.DESCRIPTION], [said]);
  }

  /** The file exists but could not be read or parsed. Its message is shown as it is. */
  showError(message: string): void {
    // `description` is Pango markup. A path with `&` in it would otherwise blank the whole page —
    // and the error page is the one place a broken rendering hides the actual problem.
    this.#error.description = GLib.markup_escape_text(message, -1);
    this.#show('error');
    this.#loaded = true;
    this.#syncMainStart();
  }

  /**
   * Mark a session as the open one, without activating it. Returns it, or `undefined`. One without a row in
   * this view (archived, or not among the results) is open all the same: its row is marked once it has one.
   */
  select(id: string): SessionRecord | undefined {
    const known = this.#known.find((record) => record.id === id);
    if (!known) return undefined;
    this.#mainStart?.row.remove_css_class(CSS.openRow);
    // First, so that a subagent of any age gets its row (`#wanted`).
    this.#openId = id;
    if (!this.#tree.some(({ record }) => record.id === id)) {
      this.#mark(null);
      return known;
    }
    // A jump to a sub-session opens its parents, so the row it lands on is on screen.
    let opened = this.#rowOf(id) === null;
    for (const up of ancestorsOf(this.#tree, id)) opened = this.#collapse.set(up, true) || opened;
    if (opened) {
      this.#syncRows();
      this.#applyCollapse();
    }
    // Past the end of a long archive there is no row to mark.
    this.#mark(this.#rowOf(id));
    return known;
  }

  /** Nothing is open: the mark goes, and no row stands for the pane. */
  clearSelection(): void {
    this.#openId = null;
    this.#mark(null);
    this.#mainStart?.row.remove_css_class(CSS.openRow);
  }

  /**
   * Move the mark to this row, or to none.
   *
   * A CSS class for the eye and an `AccessibleProperty.DESCRIPTION` for a screen reader, because the
   * class is invisible to one and the description is invisible to everybody. Neither is GTK's own
   * selection: with `SelectionMode.NONE` no row ever gets `:selected`, so the theme's selected-row
   * styling never fires here and the mark has to be one this file applies.
   *
   * **The description, not `AccessibleState.SELECTED`, and that is a measurement.** The obvious
   * encoding of "this is the open session" is the selected state, and it cannot be set from GJS on
   * GTK 4.22.5: `row.update_state([Gtk.AccessibleState.SELECTED], [true])` emits
   * `GLib-GObject-CRITICAL: g_value_get_int: assertion 'G_VALUE_HOLDS_INT (value)' failed` — GTK holds
   * the state as an integer, GJS hands over a boolean — and it does so **once per call**, so every
   * click in the list cost a warning. Measured and ruled out, all on GTK 4.22.5 / GJS 1.88.1:
   * `[true]`, `[1]`, the states flattened into one array, and a `GObject.Value` typed as boolean
   * (`new GObject.Value(GObject.TYPE_BOOLEAN)`, which GJS rejects outright as "not initialized with a
   * type"). `Gtk.AccessibleProperty.SELECTED_TEXT` is the same defect — it warns too.
   * `AccessibleProperty.DESCRIPTION` and `.LABEL` are clean, and a description is the better sentence
   * anyway: it is read after the name, which is where "the session you are looking at" belongs.
   *
   * What is lost: a screen reader no longer reports the row as *selected*, which is a state some
   * assistive technology surfaces as such. In exchange the surface stops writing a critical to stderr
   * on every click, and stderr is where this project's own warnings are counted. `AGENTS.md` sends
   * that class of defect upstream rather than working around it silently — this comment is that note.
   */
  #mark(row: Gtk.ListBoxRow | null): void {
    const previous = this.#marked;
    if (previous === row) return;
    this.#marked = row;
    previous?.remove_css_class(CSS.openRow);
    row?.add_css_class(CSS.openRow);
    for (const drawn of this.#drawn) if (drawn.row === previous || drawn.row === row) this.#describe(drawn);
  }

  #rowOf(id: string | null): Gtk.ListBoxRow | null {
    return this.#drawn.find(({ node }) => node.record.id === id)?.row ?? null;
  }

  #show(state: ListState): void {
    this.#stack.visibleChildName = state;
  }

  /**
   * A header above the first row of each group, and nowhere else.
   *
   * Called by GTK on every invalidation, and while rows come and go, by index: `#drawn` is changed before the
   * list is, so the index always names the row's own session.
   */
  #header(row: Gtk.ListBoxRow, before: Gtk.ListBoxRow | null): void {
    const index = row.get_index();
    const record = this.#recordAt(index);
    if (!record) return;
    if (record.id.startsWith(MORE_ROWS)) {
      row.set_header(null);
      return;
    }
    // A child sits under its parent, whatever day it last moved: no header of its own.
    const depthAt = (at: number): number => this.#drawn[at]?.node.depth ?? 0;
    if (depthAt(index) > 0) {
      row.set_header(null);
      return;
    }
    // Compared with the previous root, not the previous row: a subtree in between says nothing of days.
    let back = before ? before.get_index() : -1;
    while (back > 0 && depthAt(back) > 0) back--;
    const previous = this.#recordAt(back);
    const title = this.#groupTitle(record);
    if (previous && this.#groupTitle(previous) === title) {
      row.set_header(null);
      return;
    }
    // Rebuilt only when it changes: GTK calls this on every invalidation, and a new label each time
    // would churn widgets for a header that says the same word.
    const current = row.get_header();
    if (current instanceof Gtk.Label && current.label === title) return;
    row.set_header(
      new Gtk.Label({
        label: title,
        xalign: 0,
        cssClasses: [CSS.dateHeader, CSS.dim],
      }),
    );
  }

  /** The group a root stands in. A search has the days only, for it has one order. */
  #groupTitle({ id, updatedAt }: SessionRecord): string {
    if (id === this.#mainId) return mainHeader();
    if (this.#words.length === 0 && this.#favourites.has(id)) return favouritesHeader();
    return groupTitles()[groupOf(updatedAt, this.#now)];
  }
}

/**
 * One session: its label and when, and under them where it ran.
 *
 * `Gtk.Label`s rather than an `Adw.ActionRow`, because `ActionRow.title` is **markup by default** and
 * the label here is the agent's own words — an answer containing `<` or `&` would render as nothing,
 * or as something else. A plain label has no markup unless asked for.
 */

interface MainStartRow {
  readonly widget: Gtk.ListBox;
  readonly row: Gtk.ListBoxRow;
  /** "Not started yet": true only while none is pinned. */
  readonly state: Gtk.Label;
}

/** A list of its own, beside the sessions: a row's index there names its session. */
function mainStartRow(open: () => void): MainStartRow {
  const text = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  text.append(new Gtk.Label({ label: mainHeader(), xalign: 0, ellipsize: Pango.EllipsizeMode.END }));
  const state = new Gtk.Label({
    label: _('Not started yet'),
    xalign: 0,
    ellipsize: Pango.EllipsizeMode.END,
    cssClasses: ['caption', CSS.dim],
  });
  text.append(state);
  const row = new Gtk.ListBoxRow({ child: text });
  const widget = new Gtk.ListBox({
    selectionMode: Gtk.SelectionMode.NONE,
    cssClasses: ['navigation-sidebar'],
  });
  widget.append(row);
  widget.connect('row-activated', () => open());
  return { widget, row, state };
}

/** The id of the row that brings more of a long archive or search. It is no session. */
const MORE_ROWS = 'more-rows:';

/** What a search result says beside the session itself. */
interface ResultNote {
  readonly archived: boolean;
  /** The message the words were found in. */
  readonly text: string | undefined;
}

/** Tell a screen reader that the row has a menu. */
const saysMenu = (row: Gtk.Widget): void =>
  row.update_property([Gtk.AccessibleProperty.HAS_POPUP], [true as unknown as string]);

/**
 * How far a sub-session sits in from its parent (ADR 0023). Two steps at most: every step comes off the
 * title, and a row that needs more than the sidebar's 260 px cuts off the whole list's left edge
 * (`tests/probes/session-row-width.ts`). The parent itself is in the row's description.
 */
const indentOf = (depth: number): number => 12 * Math.min(depth, 2);

function buildRow(
  node: TreeRow,
  wrap: (content: Gtk.Widget) => Gtk.Widget,
  origin?: RemoteOrigin,
  result?: ResultNote,
  favourite = false,
): {
  row: Gtk.ListBoxRow;
  mark: ActivityMark;
  expander: Gtk.ToggleButton | null;
  /** Say how many sessions under this one work now. */
  count: (running: number) => void;
  /** Say when it last moved. */
  time: (label: string) => void;
} {
  const record = node.record;
  if (node.more !== undefined) return moreRow(node, node.more);
  const title = new Gtk.Label({
    label: labelOf(record),
    xalign: 0,
    hexpand: true,
    // Ellipsized, not wrapped — see `.lotsman-session-title`.
    ellipsize: Pango.EllipsizeMode.END,
    cssClasses: [CSS.sessionTitle],
  });
  const mark = activityMark();
  // The time closes the title line, where every conversation list keeps it: the eye runs down one
  // column of titles and one of times, and the line under them is left to say where.
  const when = new Gtk.Label({
    valign: Gtk.Align.BASELINE_CENTER,
    cssClasses: [CSS.dim, 'caption', 'numeric'],
  });
  const head = new Gtk.Box({ spacing: 8 });
  head.append(title);
  head.append(when);
  const subagent = isAgentChild(record);
  const place = (running: number): string =>
    // Only the parts that are there: a record with no usable `cwd` reads "opencode", not
    // "opencode · " — a dangling separator is the only thing on screen, which is the worst of both.
    [
      // The mark that its agent runs it by itself. Its folder is its parent's, right above.
      subagent ? _('Subagent') : '',
      record.agent,
      subagent ? '' : basenameOf(record.cwd),
      running > 0
        ? fmt(_n('{count} sub-session running', '{count} sub-sessions running', running), { count: running })
        : node.children > 0
          ? fmt(_n('{count} sub-session', '{count} sub-sessions', node.children), { count: node.children })
          : '',
    ]
      .filter((part) => part !== '')
      .join(' · ');
  const where = new Gtk.Label({
    label: place(0),
    xalign: 0,
    hexpand: true,
    ellipsize: Pango.EllipsizeMode.END,
    cssClasses: [CSS.dim, 'caption'],
  });
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 3,
    // A finger's row, not a pointer's: with the two lines this comes to 56 px. The side inset on top
    // of the list's own 8 px puts the text on the group headers' 12 px line.
    marginTop: 10,
    marginBottom: 10,
    marginEnd: 4,
  });
  // The expander: a real button, so Tab reaches it and Space/Enter toggle it. Collapsed by default;
  // the list owns the state and sets `active` / the label in `#applyCollapse`.
  let expander: Gtk.ToggleButton | null = null;
  if (node.children > 0) {
    expander = new Gtk.ToggleButton({
      iconName: 'pan-end-symbolic',
      cssClasses: ['flat', 'circular'],
      valign: Gtk.Align.CENTER,
      focusOnClick: false,
    });
    // After the time, not before the title: a leading button pushed a parent's title right of its siblings'.
    head.append(expander);
  }
  box.append(head);
  const line = new Gtk.Box({ spacing: 6 });
  if (result?.archived) line.append(archivedChip());
  // The device chip: the one thing that tells a remote row from a local one.
  if (origin) line.append(deviceChip(origin));
  line.append(mark.word);
  line.append(where);
  // Below the time, where messengers have their pin: beside the title it would cost the title's end.
  if (favourite) line.append(star());
  box.append(line);
  if (result?.text !== undefined)
    box.append(
      new Gtk.Label({
        label: result.text,
        xalign: 0,
        ellipsize: Pango.EllipsizeMode.END,
        cssClasses: ['caption'],
      }),
    );

  // The avatar (#323): a messenger's list is scanned by picture first, title second.
  const look = avatarOfRow(record.id, origin, record.avatarIcon);
  const avatar = new Gtk.Image({
    iconName: look.icon,
    pixelSize: 20,
    valign: Gtk.Align.CENTER,
    cssClasses: [CSS.avatar, look.color],
  });
  avatar.update_property([Gtk.AccessibleProperty.LABEL], ['']);
  const outer = new Gtk.Box({ spacing: 10 });
  const picture = new Gtk.Overlay({ child: avatar, valign: Gtk.Align.CENTER });
  picture.add_overlay(mark.badge);
  outer.append(picture);
  outer.marginStart = 4 + indentOf(node.depth);
  outer.append(box);

  // The bins go directly into the row, as Priel asks, so the row is what they mark.
  const row = new Gtk.ListBoxRow({ child: wrap(outer) });
  // Offline: greyed with its last list (ADR 0034 §8), still opens its last transcript.
  if (origin && !origin.online) row.add_css_class(CSS.dim);
  // The accessible name is the label, not "label, agent, dir, time" read as one run-on sentence.
  row.update_property([Gtk.AccessibleProperty.LABEL], [labelOf(record)]);
  if (node.parent)
    row.update_property(
      [Gtk.AccessibleProperty.DESCRIPTION],
      [fmt(_('Sub-session of {parent}'), { parent: labelOf(node.parent) })],
    );
  return {
    row,
    mark,
    expander,
    count: (running) => {
      const text = place(running);
      if (where.label !== text) where.label = text;
    },
    time: (label) => {
      if (when.label !== label) when.label = label;
    },
  };
}

/** The row under a parent's newest subagents, or at the end of a long archive or search, that brings more. */
function moreRow(node: TreeRow, count: number): ReturnType<typeof buildRow> {
  const label = new Gtk.Label({
    label: node.parent
      ? fmt(_n('Show {count} older subagent', 'Show {count} older subagents', count), { count })
      : fmt(_n('Show more ({count} left)', 'Show more ({count} left)', count), { count }),
    xalign: 0,
    ellipsize: Pango.EllipsizeMode.END,
    marginTop: 10,
    marginBottom: 10,
    marginStart: 4 + indentOf(node.depth),
    marginEnd: 4,
    cssClasses: [CSS.dim, 'caption'],
  });
  // In a box, like every row's content: the list's own style pads that one (`css.ts`).
  const box = new Gtk.Box();
  box.append(label);
  return {
    row: new Gtk.ListBoxRow({ child: box }),
    mark: activityMark(),
    expander: null,
    count: () => {},
    time: () => {},
  };
}

/** The slim row above the list that leads into the archive, as messengers have it. */
function archiveRow(open: () => void): { widget: Gtk.Button; count: Gtk.Label } {
  const count = new Gtk.Label({ cssClasses: [CSS.dim, 'caption', 'numeric'] });
  const line = new Gtk.Box({ spacing: 10, marginStart: 4, marginEnd: 4 });
  // As wide as the avatars below, so that the words stand on the titles' line.
  line.append(
    new Gtk.Image({ iconName: 'folder-download-symbolic', widthRequest: 36, cssClasses: [CSS.dim] }),
  );
  line.append(new Gtk.Label({ label: _('Archived'), xalign: 0, hexpand: true }));
  line.append(count);
  const widget = new Gtk.Button({ child: line, visible: false, cssClasses: ['flat', CSS.archiveRow] });
  widget.connect('clicked', open);
  return { widget, count };
}

/** The mark of a favourite. The row's description has the word (`#describe`). */
function star(): Gtk.Widget {
  const image = new Gtk.Image({
    iconName: 'starred-symbolic',
    pixelSize: 12,
    valign: Gtk.Align.CENTER,
    cssClasses: [CSS.dim],
  });
  image.update_property([Gtk.AccessibleProperty.LABEL], ['']);
  return image;
}

const favouriteDesc = (): string => _('Favorite.');

/** Marks a search result that is not in the list. */
function archivedChip(): Gtk.Widget {
  return new Gtk.Label({ label: _('Archived'), cssClasses: ['caption', CSS.deviceChip] });
}

/** What a screen reader hears for a subagent's row. */
const subagentOf = (parent: SessionRecord | null | undefined): string =>
  parent ? fmt(_('Subagent of {parent}.'), { parent: labelOf(parent) }) : _('Subagent');

/** What a screen reader hears for a remote row's chip. */
function deviceDesc(origin: Pick<RemoteOrigin, 'name' | 'online' | 'look'>): string {
  const device = namedDevice(origin.name, origin.look);
  return origin.online ? fmt(_('On {device}'), { device }) : fmt(_('On {device}, offline'), { device });
}

/** The device's picture and name. */
export function deviceChip(origin: Pick<RemoteOrigin, 'name' | 'online' | 'look'>): Gtk.Widget {
  const chip = new Gtk.Box({ spacing: 3, valign: Gtk.Align.CENTER, cssClasses: [CSS.deviceChip] });
  chip.append(deviceIcon(origin.look, 14));
  chip.append(
    new Gtk.Label({
      label: origin.online ? origin.name : fmt(_('{device} (offline)'), { device: origin.name }),
      ellipsize: Pango.EllipsizeMode.END,
      maxWidthChars: 16,
      cssClasses: ['caption'],
    }),
  );
  chip.tooltipText = deviceDesc(origin);
  return chip;
}

/**
 * The last path segment, or the whole string when there is nothing to shorten.
 *
 * Guarded on the *type*, not on emptiness: `SessionRecord.cwd` is typed `string` and the store is a
 * file a person can edit, and `basename(undefined)` throws. One record with a missing `cwd` would
 * take the whole list down with it — and `#load`'s try/catch turns that into the "could not read the
 * sessions" page, so the page would be about a store that reads fine and has one bad row in it.
 */
function basenameOf(cwd: unknown): string {
  return typeof cwd === 'string' && cwd.length > 0 ? basename(cwd) : '';
}
