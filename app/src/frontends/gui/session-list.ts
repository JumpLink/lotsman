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

import { avatarOfRow } from './session-avatar.ts';
import { _, _n, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';
import { basename } from 'node:path';

import { isAgentChild, labelOf, type SessionRecord } from '@lotsman/session';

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
import { ancestorsOf, CollapseState, descendantsOf, visibleRows } from '../../core/tree-collapse.ts';
import type { RowActivity } from './chat-pool.ts';
import { CSS } from './css.ts';
import type { PrielKit, PrielRefreshView, PrielSwipeSpec } from './priel.ts';
import { remoteRowActionsOf, rowActionsOf, swipeSidesOf, type RowAction } from './row-actions.ts';

/** Priel's list class for rows that hand their padding to the bin inside (`docs/design/swipe-bin.md`). */
const FLUSH_ROWS = 'flush-rows';

/** Wraps a row's content so the row has a menu: Priel's context bin. */
type RowMenuWrap = (content: Gtk.Widget, menu: Gio.MenuModel) => Gtk.Widget;

export interface SessionListOptions {
  /** A row was activated — by click, tap or Enter. Fires again for the row that is already open. */
  readonly onOpen: (record: SessionRecord) => void;
  /** A row of another device was activated (ADR 0034 amendment §8). */
  readonly onOpenRemote?: (origin: RemoteOrigin) => void;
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

type ListState = 'list' | 'empty' | 'error';

/** Read after the row's name, which is where "the one you are looking at" belongs. See `#mark`. */
const openSessionDesc = () => _('The session you are looking at.');
/** Read with the row, so the mark is never colour or motion alone (ADR 0015). */
const activityLabel = (activity: RowActivity): string => {
  switch (activity) {
    case 'running':
      return _('Running');
    case 'waiting':
      return _('Waiting for you');
    case 'failed':
      return _('The last message was not answered');
    case 'background':
      return _('Working in the background');
    case 'queued':
      return _('Interrupted, goes on in a moment');
    case 'stuck':
      return _('Interrupted, not continued');
  }
};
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
const takeOverLabel = () => _('Continue on this device');
const takeOverQuickLabel = () => _('Continue on this device without hand-over');
/** Each row action's words, shared by the menu item and the swipe's announcement. */
const actionLabels: Record<RowAction, () => string> = {
  rename: renameLabel,
  reset: resetLabel,
  'sub-session': subSessionLabel,
  'move-to': moveToLabel,
  'hand-over': handOverLabel,
  subscribe: subscribeLabel,
  'copy-id': copyIdLabel,
  'restart-agent': restartAgentLabel,
  'end-agent': endAgentLabel,
  'take-over': takeOverLabel,
  'take-over-quick': takeOverQuickLabel,
};
/** The icon in a swipe strip; the strip has no text, the menu carries the words. */
const swipeLook: Record<RowAction, Pick<PrielSwipeSpec, 'iconName' | 'role'>> = {
  rename: { iconName: 'document-edit-symbolic', role: 'accent' },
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
  // Never shown: a remote row has no swipe sides.
  'take-over': { iconName: 'send-to-symbolic', role: 'accent' },
  'take-over-quick': { iconName: 'send-to-symbolic', role: 'accent' },
};
/** The header above the pinned row, which stands outside the date groups. */
const mainHeader = () => _('Main session');

export class SessionList {
  /** Pack this. The list, the empty state and the error state are its three children. */
  readonly widget: Gtk.Stack;

  readonly #list: Gtk.ListBox;
  readonly #error: Adw.StatusPage;
  /** Row order, so `row.get_index()` names a record. Rebuilt with the rows, never patched. */
  #records: SessionRecord[] = [];
  /** Each row's depth in the session tree (ADR 0023), parallel to `#records`. */
  #depths: number[] = [];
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
  /** Each row's running / waiting slot, in row order. Rebuilt with the rows. */
  #slots: Gtk.Stack[] = [];
  /**
   * The rows themselves, so a rebuild can remove exactly these and nothing else.
   *
   * **Not `#list.remove_all()`.** The row menu's one `Gtk.PopoverMenu` is parented to `#list`
   * itself (`#installRowMenu`), so it is a widget-tree child of the list without being a row —
   * `remove_all()` walks every child, including it, and GTK has no graceful way to tell it "not a
   * row": measured, it logs "Tried to remove non-child" and never advances past it, spinning the
   * main thread. Removing only the rows this file actually appended leaves the popover alone.
   */
  #rows: Gtk.ListBoxRow[] = [];
  /** Which conversations run or wait, by id; kept across a rebuild of the rows. */
  #activity: ReadonlyMap<string, RowActivity> = new Map();
  /** Rows whose agent only background work keeps alive. */
  #endable: ReadonlySet<string> = new Set();
  /** Rows of this device whose agent runs, here or in `lotsman listen`. */
  #restartable: ReadonlySet<string> = new Set();
  /** The bin's menu of each row: it lives as long as the row, so a changed offer is put into it. */
  readonly #menus = new Map<string, Gio.Menu>();
  /** Which parents are expanded; memory only, kept across rebuilds. Collapsed by default. */
  readonly #collapse = new CollapseState();
  /** The current tree, for ancestor and descendant lookups: every session, with a row or not. */
  #tree: TreeRow[] = [];
  /** The rows of `#tree` that have a widget (`builtRows`), parallel to `#rows` and `#records`. */
  #built: TreeRow[] = [];
  /** Parents whose older ended subagents were asked for; memory only. */
  readonly #allShown = new Set<string>();
  /** Writes how many sessions under a parent work into its second line, in row order. */
  #counts: ((running: number) => void)[] = [];
  #below = new Map<string, string[]>();
  /** Each row's expander, by session id. */
  #expanders = new Map<string, Gtk.ToggleButton>();
  /** The pinned main session: its row goes first, under a header of its own. */
  #mainId: string | null = null;
  /** This device's records, as last given; the list is these plus `#remote`. */
  #local: readonly SessionRecord[] = [];
  /** Sessions of other devices, as rows of the same list (ADR 0034 amendment §8). */
  #remote: RemoteRows = RemoteRows.empty;
  /** *Only this device*: the remote rows are left out. Memory only. */
  #onlyHere = false;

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
      const node = this.#built[row.get_index()];
      if (!node) return;
      const { record } = node;
      if (node.more !== undefined && node.parent) {
        this.#showAll(node.parent.id, row.get_index());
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
      options.onMoveTo,
    );
    this.#menuOptions = options;
    this.#rowMenuWrap = hasMenu ? (options.priel?.newContextBin ?? null) : null;
    this.#swipeWrap = hasMenu ? (options.priel?.newSwipeBin ?? null) : null;
    if (hasMenu) this.#installRowMenu(options, this.#rowMenuWrap === null);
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

    this.widget = new Gtk.Stack({ vexpand: true });
    this.widget.add_named(this.#scroller(options), 'list');
    // An empty list is a page of its own on a phone, so it says what goes here and how to begin
    // rather than leaving one dim line at the top of a blank screen. No button: the `+` in the
    // header bar right above it is the affordance, and the text names it.
    this.widget.add_named(
      new Adw.StatusPage({
        iconName: 'chat-message-new-symbolic',
        title: _('No sessions yet'),
        description: _('Start a chat with the + button above. Your sessions are listed here.'),
        vexpand: true,
        cssClasses: ['compact', CSS.calm],
      }),
      'empty',
    );
    this.widget.add_named(this.#error, 'error');
    this.#show('empty');
  }

  /** A plain scrolled window, or Priel's scroll view inside a pull to refresh. */
  #scroller(options: SessionListOptions): Gtk.Widget {
    const { priel, onRefresh } = options;
    if (!priel) return new Gtk.ScrolledWindow({ child: this.#list, vexpand: true });
    const refresh = priel.newRefreshView(priel.newScrollView(this.#list));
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
   * **One popover parented to the list, not one per row**, because the rows are rebuilt on every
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
    if (this.#built.some((node) => node.more !== undefined && node.record === record)) return [];
    const origin = this.#remote.of(record.id);
    const copyId = Boolean(this.#menuOptions.onCopyId);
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
      });
    const options = this.#menuOptions;
    const handlers = {
      rename: Boolean(options.onRename),
      reset: Boolean(options.onReset),
      subSession: Boolean(options.onSubSession),
      moveTo: Boolean(options.onMoveTo) && options.canMoveTo?.(record) === true,
      handOver: Boolean(options.onHandOver),
      subscribe: Boolean(options.onSubscribe),
      copyId,
      restartAgent: Boolean(options.onRestartAgent) && this.#restartable.has(record.id),
      endAgent: Boolean(options.onEndAgent) && this.#endable.has(record.id),
    };
    // Without an `interest` the list cannot tell the main row from the others, so it offers neither.
    const pinned = this.#mainId !== null && options.interest !== undefined;
    return rowActionsOf(handlers, pinned, pinned ? (options.interest?.(record.id) ?? null) : null);
  }

  /** The row's context menu, or null when none of its entries applies. */
  #rowMenu(record: SessionRecord, actions: readonly RowAction[] = this.#actionsOf(record)): Gio.Menu | null {
    const menu = new Gio.Menu();
    this.#fillMenu(menu, record, actions);
    return menu.get_n_items() === 0 ? null : menu;
  }

  #fillMenu(menu: Gio.Menu, record: SessionRecord, actions: readonly RowAction[]): void {
    menu.remove_all();
    for (const action of actions) {
      const item = Gio.MenuItem.new(actionLabels[action](), null);
      item.set_action_and_target_value(`row.${action}`, GLib.Variant.new_string(record.id));
      menu.append_item(item);
    }
  }

  /**
   * The row's content inside its swipe bin and context bin, whichever this list has: row, context
   * bin, swipe bin, content — the nesting Priel specifies, so the menu belongs to the whole row and
   * its popover points at a widget that does not slide. The swipe bin only opens on a sideways drag,
   * so a vertical one still scrolls the list and pulls to refresh, and a long press gives up at the
   * 8 px drag threshold before the swipe claims at 16 px.
   */
  #wrapRow(record: SessionRecord, content: Gtk.Widget): Gtk.Widget {
    if (!this.#rowMenuWrap && !this.#swipeWrap) return content;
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
    const menu = this.#rowMenuWrap ? this.#rowMenu(record, actions) : null;
    if (menu) this.#menus.set(record.id, menu);
    return this.#rowMenuWrap && menu ? this.#rowMenuWrap(inner, menu) : inner;
  }

  #installRowMenu(options: SessionListOptions, listWide: boolean): void {
    const group = new Gio.SimpleActionGroup();
    const takeOver = (record: SessionRecord, round: boolean): void => {
      const origin = this.#remote.of(record.id);
      if (origin) options.onTakeOver?.(origin, record, round);
    };
    const handlers = {
      rename: options.onRename,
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
      'take-over': options.onTakeOver && ((record: SessionRecord) => takeOver(record, true)),
      'take-over-quick': options.onTakeOver && ((record: SessionRecord) => takeOver(record, false)),
    };
    for (const [name, handler] of Object.entries(handlers)) {
      if (!handler) continue;
      const action = new Gio.SimpleAction({ name, parameterType: new GLib.VariantType('s') });
      action.connect('activate', (_action, parameter) => {
        const id = parameter?.unpack() as string | undefined;
        const record = this.#records.find((candidate) => candidate.id === id);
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
      const record = row ? this.#records[row.get_index()] : undefined;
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
   * Replace the whole list.
   *
   * Rebuilt rather than diffed: the record count is a person's own history, not a feed, and a
   * rebuild cannot leave a stale index behind — which is the bug a hand-patched row list gets.
   */
  setSessions(records: readonly SessionRecord[], now: Date = new Date()): void {
    this.#local = records;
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

  get onlyHere(): boolean {
    return this.#onlyHere;
  }

  #rebuild(now: Date): void {
    const records = mergeRows(this.#local, this.#remote, this.#onlyHere);
    this.#now = now;
    // **Rows first, then `#records`** — and that order is load-bearing.
    // GTK calls the header func for rows it is removing as well: measured, removing a three-row
    // list this way calls it three times, each time for the row left at index 0. The func reads
    // `#records[row.get_index()]`, so with the new array already in place it would read record *n*
    // of the new list for row *n* of the old one — a wrong group header on a row already on its way
    // out. Emptying the list first means every one of those calls sees the array the rows were built
    // from.
    for (const row of this.#rows) this.#list.remove(row);
    this.#menus.clear();
    this.#rows = [];
    this.#marked = null;
    const main = records.find((record) => record.id === this.#mainId);
    const rest = main ? records.filter((record) => record !== main) : records;
    const ordered = groupByDate(rest, now).flatMap((group) => [...group.records]);
    if (main) ordered.unshift(main);
    // Children right under their parent (ADR 0023): the tree the session tools grew.
    this.#tree = nestTree(ordered);
    this.#below = descendantsOf(this.#tree);
    this.#expanders = new Map();
    this.#built = [];
    this.#records = [];
    this.#depths = [];
    this.#slots = [];
    this.#counts = [];
    for (const node of this.#wanted()) this.#addRow(node, this.#built.length);
    // The header func again, over every row: `append` evaluates only the row it inserted (measured
    // — appending a fifth row calls it for index 4 alone), so this is what makes each header a
    // function of the finished list rather than of the order the rows arrived in. One call, where
    // deciding headers row by row here would be one per row.
    this.#list.invalidate_headers();
    // A session that is no longer in the list is no longer open as far as the list is concerned.
    // Re-applied rather than kept: the rows are new widgets, so the old mark died with them.
    const open = this.#rowOf(this.#openId);
    this.#openId = open ? this.#openId : null;
    this.#mark(open);
    this.#applyCollapse();
    this.#records.forEach((_record, index) => this.#applyActivity(index));
    this.#show(this.#records.length === 0 ? 'empty' : 'list');
  }

  /** The rows this list has a widget for now. */
  #wanted(): TreeRow[] {
    return builtRows(this.#tree, {
      expanded: (id) => this.#collapse.isExpanded(id),
      kept: (id) => id === this.#openId || this.#activityOf(id) !== null,
      all: (parent) => this.#allShown.has(parent),
    });
  }

  #addRow(node: TreeRow, index: number): void {
    const { record } = node;
    const { row, slot, expander, count } = buildRow(
      node,
      this.#now,
      (content) => this.#wrapRow(record, content),
      this.#remote.of(record.id),
    );
    if (expander) {
      this.#expanders.set(record.id, expander);
      expander.connect('toggled', () => this.#setExpanded(record.id, expander.active));
    }
    // Before the insertion: GTK asks for the row's header at once, by index.
    this.#built.splice(index, 0, node);
    this.#records.splice(index, 0, record);
    this.#depths.splice(index, 0, node.depth);
    this.#rows.splice(index, 0, row);
    this.#slots.splice(index, 0, slot);
    this.#counts.splice(index, 0, count);
    this.#list.insert(row, index);
  }

  /**
   * Add and remove the rows that `builtRows` now wants or no longer does. The order never changes here, so
   * the rows that stay are left alone, with the focus and the scroll position.
   */
  #syncRows(): void {
    const wanted = this.#wanted();
    const ids = new Set(wanted.map((node) => node.record.id));
    for (let index = this.#built.length - 1; index >= 0; index--) {
      const { id } = this.#built[index]!.record;
      if (ids.has(id)) continue;
      const row = this.#rows[index]!;
      for (const list of [this.#built, this.#records, this.#depths, this.#rows, this.#slots, this.#counts])
        list.splice(index, 1);
      this.#menus.delete(id);
      this.#expanders.delete(id);
      if (this.#marked === row) this.#marked = null;
      this.#list.remove(row);
    }
    wanted.forEach((node, index) => {
      if (this.#built[index]?.record.id !== node.record.id) this.#addRow(node, index);
    });
    this.#list.invalidate_headers();
  }

  /** The row "Show all" at `index`: the older subagents take its place, and the focus goes to the first. */
  #showAll(parent: string, index: number): void {
    this.#allShown.add(parent);
    this.#syncRows();
    this.#applyCollapse();
    this.#rows[index]?.grab_focus();
  }

  /**
   * Which session is the main one. Its row moves to the top on the next `setSessions`, under its own
   * header, so a long history never buries it.
   */
  setMainId(id: string | null): void {
    this.#mainId = id;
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
    const changed = (id: string): boolean =>
      this.#endable.has(id) !== endable.has(id) || this.#restartable.has(id) !== restartable.has(id);
    const stale = this.#records.filter((record) => changed(record.id));
    this.#endable = new Set(endable);
    this.#restartable = new Set(restartable);
    for (const record of stale) {
      const menu = this.#menus.get(record.id);
      if (menu) this.#fillMenu(menu, record, this.#actionsOf(record));
    }
    const before = this.#activity;
    this.#activity = new Map(activity);
    // A collapsed parent shows what happens beneath it, so a change in a child redraws its ancestors too.
    const touched = new Set<string>();
    for (const { record } of this.#tree) {
      if (before.get(record.id) === activity.get(record.id)) continue;
      touched.add(record.id);
      for (const up of ancestorsOf(this.#tree, record.id)) touched.add(up);
    }
    this.#records.forEach((record, index) => {
      if (touched.has(record.id)) this.#applyActivity(index);
    });
  }

  /** What a row's slot shows: its own activity, or — collapsed — the strongest one beneath it. */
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

  /** A local row's activity from the window, a remote one's from its origin's list. */
  #activityOf(id: string): RowActivity | null {
    return this.#activity.get(id) ?? this.#remote.of(id)?.activity ?? null;
  }

  #setExpanded(id: string, expanded: boolean): void {
    if (!this.#collapse.set(id, expanded)) return;
    this.#syncRows();
    this.#applyCollapse();
  }

  /** Show or hide rows from the collapse state, and bring each expander and parent slot up to date. */
  #applyCollapse(): void {
    const shown = visibleRows(this.#built, this.#collapse);
    this.#rows.forEach((row, index) => (row.visible = shown[index] ?? true));
    for (const [id, button] of this.#expanders) {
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
    this.#records.forEach((_record, index) => this.#applyActivity(index));
  }

  /** Draw one row's slot and say it to a screen reader. */
  #applyActivity(index: number): void {
    const record = this.#records[index];
    const slot = this.#slots[index];
    if (!record || !slot) return;
    showActivity(slot, this.#shownActivity(record.id));
    const below = this.#below.get(record.id) ?? [];
    this.#counts[index]?.(below.filter((kid) => this.#activityOf(kid) === 'running').length);
    const row = this.#list.get_row_at_index(index);
    if (row) this.#describe(row);
  }

  /** The row's accessible description: the open mark and the activity, whichever apply. */
  #describe(row: Gtk.ListBoxRow): void {
    const record = this.#records[row.get_index()];
    const activity = record ? this.#shownActivity(record.id) : null;
    const hidden = record ? this.#waitingBelow(record.id) : 0;
    const origin = record ? this.#remote.of(record.id) : undefined;
    const parts = [
      ...(row === this.#marked ? [openSessionDesc()] : []),
      ...(origin ? [deviceDesc(origin)] : []),
      ...(record && isAgentChild(record) ? [subagentOf(this.#built[row.get_index()]?.parent)] : []),
      ...(activity === null ? [] : [activityLabel(activity)]),
      ...(hidden > 0 && !this.#collapse.isExpanded(record?.id ?? '')
        ? [
            fmt(_n('{count} sub-session waits for you', '{count} sub-sessions wait for you', hidden), {
              count: hidden,
            }),
          ]
        : []),
    ];
    row.update_property([Gtk.AccessibleProperty.DESCRIPTION], [parts.join(' ')]);
  }

  /** The file exists but could not be read or parsed. Its message is shown as it is. */
  showError(message: string): void {
    // `description` is Pango markup. A path with `&` in it would otherwise blank the whole page —
    // and the error page is the one place a broken rendering hides the actual problem.
    this.#error.description = GLib.markup_escape_text(message, -1);
    this.#show('error');
  }

  /** Mark a session as the open one, without activating it. Returns it, or `undefined`. */
  select(id: string): SessionRecord | undefined {
    if (!this.#tree.some(({ record }) => record.id === id)) return undefined;
    // First, so that a subagent of any age gets its row (`#wanted`).
    this.#openId = id;
    // A jump to a sub-session opens its parents, so the row it lands on is on screen.
    let opened = this.#rowOf(id) === null;
    for (const up of ancestorsOf(this.#tree, id)) opened = this.#collapse.set(up, true) || opened;
    if (opened) {
      this.#syncRows();
      this.#applyCollapse();
    }
    const row = this.#rowOf(id);
    if (!row) return undefined;
    this.#mark(row);
    return this.#records[row.get_index()];
  }

  /** Nothing is open: the mark goes, and no row stands for the pane. */
  clearSelection(): void {
    this.#openId = null;
    this.#mark(null);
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
    this.#marked = row;
    if (previous) {
      previous.remove_css_class(CSS.openRow);
      this.#describe(previous);
    }
    if (!row) return;
    row.add_css_class(CSS.openRow);
    this.#describe(row);
  }

  #rowOf(id: string | null): Gtk.ListBoxRow | null {
    if (id === null) return null;
    const index = this.#records.findIndex((record) => record.id === id);
    return index < 0 ? null : this.#list.get_row_at_index(index);
  }

  #show(state: ListState): void {
    this.widget.visibleChildName = state;
  }

  /**
   * A header above the first row of each group, and nowhere else.
   *
   * Called by GTK on every invalidation, and for rows it is removing as well — which is why
   * `setSessions` empties the list *before* it replaces `#records`. The `if (!record) return` is the
   * other half of that: this func is handed row indices, and a row whose index has no record behind
   * it is a row that no longer belongs to `#records`. It gets no header rather than the next row's.
   */
  #header(row: Gtk.ListBoxRow, before: Gtk.ListBoxRow | null): void {
    const index = row.get_index();
    const record = this.#records[index];
    if (!record) return;
    // A child sits under its parent, whatever day it last moved: no header of its own.
    if ((this.#depths[index] ?? 0) > 0) {
      row.set_header(null);
      return;
    }
    const group = groupOf(record.updatedAt, this.#now);
    // Compared with the previous root, not the previous row: a subtree in between says nothing of days.
    let back = before ? before.get_index() : -1;
    while (back > 0 && (this.#depths[back] ?? 0) > 0) back--;
    const previous = back >= 0 ? this.#records[back] : undefined;
    const isMain = record.id === this.#mainId;
    if (
      !isMain &&
      previous &&
      previous.id !== this.#mainId &&
      groupOf(previous.updatedAt, this.#now) === group
    ) {
      row.set_header(null);
      return;
    }
    const title = isMain ? mainHeader() : groupTitles()[group];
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
}

/**
 * The activity mark at the end of a row's title line: a spinner while a turn runs, the accent question
 * icon while it waits for the person. Hidden while idle, so an idle row is unchanged. Shared by the
 * rows of this device and those of other devices (ADR 0034).
 */
export function activitySlot(): Gtk.Stack {
  // As wide as the mark it shows: at the width of the widest one an icon left the title no room.
  const slot = new Gtk.Stack({ visible: false, valign: Gtk.Align.CENTER, hhomogeneous: false });
  slot.add_named(new Gtk.Box(), 'none');
  slot.add_named(new Gtk.Spinner({ widthRequest: 16, heightRequest: 16 }), 'running');
  // "Waits for you": a permission request or an agent's question (ADR 0032) is open in this session. The
  // icon alone, like a messenger's badge: the words took the title's place. They are the tooltip.
  const waits = new Gtk.Image({ iconName: 'dialog-question-symbolic', cssClasses: ['accent'] });
  slot.add_named(waits, 'waiting');
  const failed = new Gtk.Image({ iconName: 'dialog-warning-symbolic', cssClasses: ['warning'] });
  slot.add_named(failed, 'failed');
  slot.add_named(
    new Gtk.Image({ iconName: 'content-loading-symbolic', cssClasses: ['dim-label'] }),
    'queued',
  );
  slot.add_named(new Gtk.Image({ iconName: 'dialog-warning-symbolic', cssClasses: ['warning'] }), 'stuck');
  // Still, like the strip's icons: a watcher runs for hours, and motion costs frames.
  slot.add_named(new Gtk.Image({ iconName: 'system-run-symbolic', cssClasses: ['dim-label'] }), 'background');
  return slot;
}

/** Draw a mark from `activitySlot`; its tooltip is what a screen reader hears with the row. */
export function showActivity(slot: Gtk.Stack, activity: RowActivity | null): void {
  slot.visibleChildName = activity ?? 'none';
  const spinner = slot.get_child_by_name('running');
  // A spinner left spinning on a hidden page still costs frames on the phone.
  if (spinner instanceof Gtk.Spinner) spinner.spinning = activity === 'running';
  slot.visible = activity !== null;
  slot.tooltipText = activity === null ? null : activityLabel(activity);
}

/**
 * One session: its label and when, and under them where it ran.
 *
 * `Gtk.Label`s rather than an `Adw.ActionRow`, because `ActionRow.title` is **markup by default** and
 * the label here is the agent's own words — an answer containing `<` or `&` would render as nothing,
 * or as something else. A plain label has no markup unless asked for.
 */

/**
 * How far a sub-session sits in from its parent (ADR 0023). Two steps at most: every step comes off the
 * title, and a row that needs more than the sidebar's 260 px cuts off the whole list's left edge
 * (`tests/probes/session-row-width.ts`). The parent itself is in the row's description.
 */
const indentOf = (depth: number): number => 12 * Math.min(depth, 2);

function buildRow(
  node: TreeRow,
  now: Date,
  wrap: (content: Gtk.Widget) => Gtk.Widget,
  origin?: RemoteOrigin,
): {
  row: Gtk.ListBoxRow;
  slot: Gtk.Stack;
  expander: Gtk.ToggleButton | null;
  /** Say how many sessions under this one work now. */
  count: (running: number) => void;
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
  const slot = activitySlot();
  // The time closes the title line, where every conversation list keeps it: the eye runs down one
  // column of titles and one of times, and the line under them is left to say where.
  const when = new Gtk.Label({
    label: timeLabelOf(record.updatedAt, now),
    valign: Gtk.Align.BASELINE_CENTER,
    cssClasses: [CSS.dim, 'caption', 'numeric'],
  });
  const head = new Gtk.Box({ spacing: 8 });
  head.append(title);
  head.append(slot);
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
  if (origin) {
    // The device chip: the one thing that tells a remote row from a local one.
    const line = new Gtk.Box({ spacing: 6 });
    line.append(deviceChip(origin));
    line.append(where);
    box.append(line);
  } else box.append(where);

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
  outer.append(avatar);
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
    slot,
    expander,
    count: (running) => {
      const text = place(running);
      if (where.label !== text) where.label = text;
    },
  };
}

/** The row under a parent's newest subagents that brings the rest. */
function moreRow(node: TreeRow, count: number): ReturnType<typeof buildRow> {
  const label = new Gtk.Label({
    label: fmt(_n('Show {count} older subagent', 'Show {count} older subagents', count), { count }),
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
  return { row: new Gtk.ListBoxRow({ child: box }), slot: activitySlot(), expander: null, count: () => {} };
}

/** What a screen reader hears for a subagent's row. */
const subagentOf = (parent: SessionRecord | null | undefined): string =>
  parent ? fmt(_('Subagent of {parent}.'), { parent: labelOf(parent) }) : _('Subagent');

/** What a screen reader hears for a remote row's chip. */
function deviceDesc(origin: RemoteOrigin): string {
  return origin.online
    ? fmt(_('On {device}'), { device: origin.name })
    : fmt(_('On {device}, offline'), { device: origin.name });
}

/** A small computer icon and the device's name. */
export function deviceChip(origin: Pick<RemoteOrigin, 'name' | 'online'>): Gtk.Widget {
  const chip = new Gtk.Box({ spacing: 3, valign: Gtk.Align.CENTER, cssClasses: [CSS.deviceChip] });
  chip.append(new Gtk.Image({ iconName: 'computer-symbolic', pixelSize: 12 }));
  chip.append(
    new Gtk.Label({
      label: origin.online ? origin.name : fmt(_('{device} (offline)'), { device: origin.name }),
      ellipsize: Pango.EllipsizeMode.END,
      maxWidthChars: 16,
      cssClasses: ['caption'],
    }),
  );
  chip.tooltipText = deviceDesc({ ...origin, device: '', sessionId: '' });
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
