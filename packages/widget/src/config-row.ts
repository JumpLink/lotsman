/**
 * The agent's settings for one chat, and the two places they show.
 *
 * **On a phone there is no row at all**: one quiet `options` button, which the composer puts inside
 * the bar before the entry, opens a sheet that lists everything — what the composer adds (read aloud,
 * the agent's commands; `addSheetRow`), then the model, the effort, the permission mode and "more".
 * A row of icons under the entry cost a line of the screen the keyboard had already halved, for
 * controls nobody touches while typing (owner report 2026-12-09: "the icon just sits above the
 * textbox").
 *
 * **On a wide window the row is back**, right-aligned under the bar: two flat text buttons, the model
 * with its effort and the permission mode, because there the current model is worth reading at a
 * glance and the line costs nothing. The options button stays, for the sheet's other rows.
 *
 * **This file draws; `core/composer-menu.ts` decides.** Which option is the model, which is the effort,
 * what goes under "More options" and what the button says is core's, and tested there.
 *
 * **One menu, two shells.** On a wide window the menu is a `Gtk.Popover` over the button; on a narrow
 * one it is an `Adw.Dialog`, which libadwaita presents as a bottom sheet at phone widths. The content is
 * the same `Adw.NavigationView` in both, so a sub-page (the effort, the other options) is one push
 * whichever shell holds it. Neither shell has a root header: the sheet has its own handle and the
 * popover is anchored to what opened it; a sub-page gets a header because it needs a way back.
 *
 * **An `Adw.BreakpointBin` measures the row itself**, so the framework owns the switch between the
 * two. It is always mapped, one pixel tall when its buttons are hidden: a hidden bin gets no
 * allocation and its breakpoint would never fire again.
 *
 * **Every label that could carry an agent's words says `useMarkup: false` in the constructor.** Pango
 * parses on assignment, so setting it afterwards is too late — and `a < b` is a plausible model name.
 *
 * **Rebuilt on every open, never kept.** A menu built from the view as it is *now* cannot show a stale
 * check mark; picking a value closes it, and the agent's answer redraws the button. Switches are the
 * one control that stays open, and they show what the person flipped.
 */

import Adw from '@girs/adw-1';
import type Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  _,
  accountConsequence,
  accountRow,
  allowanceLine,
  composerMenu,
  composerSettings,
  configSelection,
  emptyConfigRow,
  MODEL_CATEGORY,
  modeButton,
  modelList,
  NO_COMPOSER_MENU,
  NO_MCP_TOGGLES,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODES,
  permissionModeDescription,
  permissionModeName,
  valueText,
  type PermissionMode,
  type AccountChoice,
  type ComposerMenu,
  type ComposerPage,
  type ComposerSettings,
  type ConfigRowControl,
  type ConfigRowView,
  type McpTogglesView,
} from '@lotsman/core';
import { CSS } from './css.ts';
import { boxedList, choiceRow } from './menu-rows.ts';
import { modelListView } from './model-list.ts';
import { releaseSoon } from './release.ts';
import { scrollArea, type ScrollAreaFactory } from './scroll-area.ts';

/** From this window width up the menu is a popover; below it, a bottom sheet. */
const WIDE_WINDOW_PX = 600;
/**
 * Below this the row shows one settings icon instead of the two text buttons. It is the row's own
 * width, which at the 600 px window breakpoint is that minus the composer's 12 px margins.
 */
const COMPACT_ROW_PX = WIDE_WINDOW_PX - 24;
/** Three dots: "more about this chat". A gear would promise the app's preferences. */
const OPTIONS_ICON = 'view-more-horizontal-symbolic';
const optionsLabel = () => _('Chat options');
const MENU_WIDTH_PX = 340;
/** The tallest a list gets before it scrolls. */
const LIST_MAX_HEIGHT_PX = 360;
/** The space around what a page holds, on each side. */
const PAGE_MARGIN_PX = 12;
const CHEVRON_ICON = 'go-next-symbolic';

export interface ConfigRowOptions {
  /**
   * Called with a control id and a **value id** when a person picks one — the id and not an index,
   * because `configSelection` does the mapping in core against the view the menu was built from.
   */
  readonly onSelect: (controlId: string, value: string) => void;
  /** A boolean option (switch) was flipped by the person. */
  readonly onSwitch?: (controlId: string, on: boolean) => void;
  /** An MCP server toggle was flipped by the person. */
  readonly onMcpToggle?: (name: string, on: boolean) => void;
  /** Present when this chat has a permission mode to choose; the button exists only then. */
  readonly onPermissionMode?: (mode: PermissionMode) => void;
  /** The person picked another account of the agent for this session (ADR 0056). */
  readonly onAccount?: (choice: AccountChoice) => void;
  /** The accounts there are for it, asked whenever the row is drawn or opened: an allowance changes by itself. */
  readonly accounts?: () => readonly AccountChoice[];
  /** The ids of the models used last with this agent, newest first, asked when a long model list opens. */
  readonly recentModels?: () => readonly string[];
  /**
   * The rows of the settings sheet changed — what the new chat's card (`new-chat-card.ts`) draws, so
   * the card and the composer list the same model, effort and permissions without a second reading.
   */
  readonly onSettings?: (settings: ComposerSettings) => void;
  /** The host's touch scroller for the menu pages (`scroll-area.ts`); absent, `Gtk.ScrolledWindow`. */
  readonly scrollArea?: ScrollAreaFactory;
}

type Close = () => void;

/**
 * A row the composer adds to the top of the options sheet. Asked on every open, like the rest of the
 * menu: `visible` decides whether it is there (and whether the options button is), `build` makes it.
 */
export interface SheetRow {
  visible(): boolean;
  build(close: Close): Gtk.Widget;
}

export class ConfigRow {
  /** The wide row and the error caption; `Composer` packs it under the bar. */
  readonly widget: Gtk.Widget;
  /** The options button; `Composer` packs it into the bar, before the entry. Hidden with nothing to open. */
  readonly options: Gtk.Button;

  readonly #sheetRows: SheetRow[] = [];
  readonly #model: MenuButton;
  readonly #mode: MenuButton;
  /** Compact until measured: a phone must not flash the wide row for a frame. */
  #readOnly = false;
  #compact = true;
  readonly #onPermissionMode: ConfigRowOptions['onPermissionMode'];
  #permissionMode: PermissionMode = DEFAULT_PERMISSION_MODE;
  readonly #caption: Gtk.Label;
  readonly #onSelect: ConfigRowOptions['onSelect'];
  readonly #onSwitch: NonNullable<ConfigRowOptions['onSwitch']>;
  readonly #onMcpToggle: NonNullable<ConfigRowOptions['onMcpToggle']>;
  readonly #onSettings: ConfigRowOptions['onSettings'];
  readonly #scrollArea: ScrollAreaFactory | undefined;
  #view: ConfigRowView = emptyConfigRow();
  #mcp: McpTogglesView = NO_MCP_TOGGLES;
  readonly #onAccount: ConfigRowOptions['onAccount'];
  readonly #accounts: NonNullable<ConfigRowOptions['accounts']>;
  readonly #recentModels: NonNullable<ConfigRowOptions['recentModels']>;
  #menu: ComposerMenu = NO_COMPOSER_MENU;

  constructor(options: ConfigRowOptions) {
    this.#onSelect = options.onSelect;
    this.#onSwitch = options.onSwitch ?? (() => {});
    this.#onMcpToggle = options.onMcpToggle ?? (() => {});
    this.#onSettings = options.onSettings;
    this.#onAccount = options.onAccount;
    this.#accounts = options.accounts ?? (() => []);
    this.#recentModels = options.recentModels ?? (() => []);
    this.#scrollArea = options.scrollArea;

    this.#onPermissionMode = options.onPermissionMode;
    this.#model = new MenuButton((anchor) => this.#openModelMenu(anchor));
    this.#mode = new MenuButton((anchor) => this.#openModeMenu(anchor));
    this.#mode.widget.visible = this.#onPermissionMode !== undefined;
    this.options = new Gtk.Button({
      iconName: OPTIONS_ICON,
      valign: Gtk.Align.END,
      visible: false,
      tooltipText: optionsLabel(),
      cssClasses: ['flat', 'circular', CSS.optionsButton],
    });
    this.options.update_property([Gtk.AccessibleProperty.LABEL], [optionsLabel()]);
    this.options.connect('clicked', () => this.#openSettingsMenu(this.options));
    const line = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 2,
      hexpand: true,
      halign: Gtk.Align.END,
    });
    line.append(this.#mode.widget);
    line.append(this.#model.widget);
    // A breakpoint bin needs a minimum size of its own; one pixel keeps it mapped with nothing in it.
    const bin = new Adw.BreakpointBin({ child: line, hexpand: true, widthRequest: 120, heightRequest: 1 });
    const condition = Adw.BreakpointCondition.parse(`max-width: ${COMPACT_ROW_PX}px`);
    if (condition) {
      const breakpoint = new Adw.Breakpoint({ condition });
      breakpoint.connect('apply', () => this.#setCompact(true));
      breakpoint.connect('unapply', () => this.#setCompact(false));
      bin.add_breakpoint(breakpoint);
      // Its handlers hold this row (`release.ts`).
      bin.connect('destroy', () => breakpoint.run_dispose());
      // The row starts compact, so a phone never shows the wide line for a frame. A wide window
      // applies no breakpoint and so reports nothing: read it once the bin has a width.
      bin.add_tick_callback(() => {
        if (bin.get_width() <= 0) return true;
        if (bin.currentBreakpoint === null && this.#compact) this.#setCompact(false);
        return false;
      });
    }

    this.#caption = new Gtk.Label({
      useMarkup: false,
      xalign: 0,
      wrap: true,
      label: '',
      cssClasses: ['caption'],
    });
    const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, hexpand: true });
    column.append(bin);
    column.append(this.#caption);
    this.widget = column;
    this.#render();
  }

  /** Add a row to the top of the options sheet (`SheetRow`). */
  addSheetRow(row: SheetRow): void {
    this.#sheetRows.push(row);
    this.#render();
  }

  /** A sheet row's `visible()` changed (`Composer.setCommands`). */
  refresh(): void {
    this.#render();
  }

  /** Whether the row under the bar shows its two text buttons right now (a wide window). */
  get wide(): boolean {
    return !this.#compact;
  }

  /** The agent's own options, as the view `core/config-row.ts` made of them. */
  setView(view: ConfigRowView): void {
    this.#view = view;
    this.#render();
  }

  /** The conversation's MCP servers: they live under "More options". */
  setPermissionMode(mode: PermissionMode): void {
    this.#permissionMode = mode;
    this.#render();
  }

  /** Nothing here can be set: the page of a subagent (ADR 0051), whose questions always go to the person. */
  setReadOnly(readOnly: boolean): void {
    if (this.#readOnly === readOnly) return;
    this.#readOnly = readOnly;
    this.#render();
  }

  get #hasMode(): boolean {
    return this.#onPermissionMode !== undefined && !this.#readOnly;
  }

  setMcpToggles(view: McpTogglesView): void {
    this.#mcp = view;
    this.#render();
  }

  /** Whether the agent has a model option — what a failure dialog needs before it offers one. */
  hasModelControl(): boolean {
    return this.#menu.model !== null;
  }

  /** Open the model menu. `false` when there is no model button to open. */
  openModelMenu(): boolean {
    if (this.#menu.model === null) return false;
    if (this.#compact) this.#openSettingsMenu(this.options, 'model');
    else this.#model.activate();
    return true;
  }

  /**
   * Open the menu at one of its pages — for a screenshot run, which has no pointer to press the
   * button and the row. `false` when that page does not exist for this agent.
   */
  /** Open the options sheet at its root, as a tap on the options button does. */
  openOptions(): boolean {
    if (!this.options.visible) return false;
    this.#openSettingsMenu(this.options);
    return true;
  }

  openPage(page: ComposerPage): boolean {
    if (this.#compact) {
      const settings = composerSettings(this.#menu, this.#hasMode ? this.#permissionMode : null);
      if (!settings.rows.some((row) => row.page === page)) return false;
      this.#openSettingsMenu(this.options, page);
      return true;
    }
    if (page === 'mode') {
      if (!this.#hasMode) return false;
      this.#openModeMenu(this.#mode.widget);
      return true;
    }
    const menu = this.#menu;
    const missing: Partial<Record<ComposerPage, boolean>> = {
      effort: menu.effort === null,
      account: menu.accounts.length === 0,
      more: !menu.hasMore,
    };
    if (!menu.visible || missing[page] === true) return false;
    this.#openModelMenu(this.#model.widget, page);
    return true;
  }

  /** The settings sheet's rows as they are now: the model, the effort, the permissions, "more". */
  settings(): ComposerSettings {
    return composerSettings(this.#menu, this.#hasMode ? this.#permissionMode : null);
  }

  /**
   * Open one page of the menu over `anchor` — the new chat's card, whose rows are the sheet's rows and
   * open the very pages the composer's buttons open. `false` when the page does not exist.
   */
  openPageAt(page: ComposerPage, anchor: Gtk.Widget): boolean {
    if (!this.settings().rows.some((row) => row.page === page)) return false;
    if (page === 'mode') this.#openModeMenu(anchor);
    else this.#openModelMenu(anchor, page);
    return true;
  }

  #setCompact(compact: boolean): void {
    this.#compact = compact;
    this.#render();
  }

  #render(): void {
    this.#menu = this.#menuNow();
    const hasMode = this.#hasMode;
    this.#model.widget.visible = !this.#compact && this.#menu.visible;
    this.#mode.widget.visible = !this.#compact && hasMode;
    if (this.#menu.visible) this.#model.set(this.#menu.label, this.#menu.detail, this.#menu.tooltip);
    if (hasMode) {
      const button = modeButton(this.#permissionMode, this.#menu.agentMode);
      this.#mode.set(button.label, button.detail, button.tooltip);
    }
    const settings = composerSettings(this.#menu, hasMode ? this.#permissionMode : null);
    // Wide, the two text buttons already open every settings page; the dots are for the sheet's own rows.
    this.options.visible =
      this.#sheetRows.some((row) => row.visible()) || (this.#compact && settings.visible);
    this.#caption.label = this.#view.error ?? '';
    this.#caption.visible = this.#caption.label !== '';
    this.#onSettings?.(settings);
  }

  #menuNow(): ComposerMenu {
    return composerMenu(this.#view, this.#mcp, this.#readOnly ? [] : this.#accounts());
  }

  #openModelMenu(anchor: Gtk.Widget, page: 'model' | 'effort' | 'account' | 'more' = 'model'): void {
    const menu = this.#menuNow();
    openMenu(anchor, (close, nav) => {
      if (menu.model === null) {
        nav.add(this.#morePage(menu, close, nav, false));
        if (page === 'account') nav.push(this.#accountPage(menu, close));
        return;
      }
      nav.add(this.#modelPage(menu, menu.model, close, nav));
      if (page === 'effort' && menu.effort !== null) nav.push(this.#choicePage(menu.effort, close, nav));
      if (page === 'account' && menu.accounts.length > 0) nav.push(this.#accountPage(menu, close));
      if (page === 'more') nav.push(this.#morePage(menu, close, nav, true));
    });
  }

  /** The first page for an agent that names a model: the list, the effort row, and the way on. */
  /**
   * The one mode sheet: lotsman's own question — who answers the agent's permission requests — and,
   * under it, the agent's own `mode` option when it has one. One button, so there are never two
   * "modes" to look for; lotsman never sets the agent's option for the person.
   */
  #openModeMenu(anchor: Gtk.Widget): void {
    const menu = this.#menu;
    openMenu(anchor, (close, nav) => {
      const body = column();
      body.append(
        new Gtk.Label({
          label: _('Permissions'),
          useMarkup: false,
          xalign: 0,
          cssClasses: ['heading'],
        }),
      );
      this.#fillModeBody(body, menu, close, nav);
      nav.add(rootPage(body, this.#scrollArea));
    });
  }

  /**
   * The narrow window's one menu: a row per setting, each opening the page the wide buttons open.
   * `page` pushes one of them straight away, for a hook or the failure dialog's "choose a model".
   */
  #openSettingsMenu(anchor: Gtk.Widget, page: ComposerPage | null = null): void {
    const menu = this.#menuNow();
    const settings = composerSettings(menu, this.#hasMode ? this.#permissionMode : null);
    openMenu(anchor, (close, nav) => {
      const open = (target: ComposerPage) => nav.push(this.#settingsPage(menu, target, close, nav));
      const body = column();
      const extra = this.#sheetRows.filter((row) => row.visible());
      if (extra.length > 0) {
        const list = boxedList();
        for (const row of extra) list.append(row.build(close));
        body.append(list);
      }
      if (settings.rows.length > 0) {
        const list = boxedList();
        for (const row of settings.rows) list.append(navRow(row.title, row.value, () => open(row.page)));
        body.append(list);
      }
      nav.add(rootPage(body, this.#scrollArea));
      if (page !== null && settings.rows.some((row) => row.page === page)) open(page);
    });
  }

  #settingsPage(
    menu: ComposerMenu,
    page: ComposerPage,
    close: Close,
    nav: Adw.NavigationView,
  ): Adw.NavigationPage {
    if (page === 'model' && menu.model !== null) return this.#choicePage(menu.model, close, nav);
    if (page === 'effort' && menu.effort !== null) return this.#choicePage(menu.effort, close, nav);
    if (page === 'account') return this.#accountPage(menu, close);
    if (page === 'mode') {
      const body = column();
      this.#fillModeBody(body, menu, close, nav);
      return subPage(_('Permissions'), body, this.#scrollArea);
    }
    const more = composerSettings(menu, null).rows.find((row) => row.page === 'more');
    return this.#morePage(menu, close, nav, true, more?.title);
  }

  /** Lotsman's permission modes, then the agent's own mode as a row that opens its list. */
  #fillModeBody(body: Gtk.Box, menu: ComposerMenu, close: Close, nav: Adw.NavigationView): void {
    const list = boxedList();
    for (const mode of PERMISSION_MODES) {
      const row = choiceRow(
        permissionModeName(mode),
        permissionModeDescription(mode),
        mode === this.#permissionMode,
      );
      row.set_subtitle_lines(2);
      row.connect('activated', () => {
        close();
        if (mode !== this.#permissionMode) this.#onPermissionMode?.(mode);
      });
      list.append(row);
    }
    body.append(list);
    const agent = menu.agentMode;
    if (agent !== null) {
      const rest = boxedList();
      rest.append(
        navRow(_('Agent mode'), valueText(agent), () => nav.push(this.#choicePage(agent, close, nav))),
      );
      body.append(rest);
    }
  }

  #modelPage(
    menu: ComposerMenu,
    model: ConfigRowControl,
    close: Close,
    nav: Adw.NavigationView,
  ): Adw.NavigationPage {
    const body = column();
    if (menu.modelOnOwnPage) {
      const list = boxedList();
      list.append(navRow(model.name, valueText(model), () => nav.push(this.#choicePage(model, close, nav))));
      body.append(list);
    } else {
      body.append(this.#choiceList(model, close, false));
    }
    const rest = boxedList();
    if (menu.effort !== null) {
      const effort = menu.effort;
      rest.append(
        navRow(effort.name, valueText(effort), () => nav.push(this.#choicePage(effort, close, nav))),
      );
    }
    const account = accountRow(menu);
    if (account !== null)
      rest.append(navRow(account.title, account.value, () => nav.push(this.#accountPage(menu, close))));
    if (menu.hasMore) {
      rest.append(navRow(_('More options'), null, () => nav.push(this.#morePage(menu, close, nav, true))));
    }
    if (rest.get_first_child() !== null) body.append(rest);
    return rootPage(body, this.#scrollArea);
  }

  /** The other options: selects as rows that open a page, switches as switches, the tools last. */
  #morePage(
    menu: ComposerMenu,
    close: Close,
    nav: Adw.NavigationView,
    sub: boolean,
    title = _('More options'),
  ): Adw.NavigationPage {
    const list = boxedList();
    // Without a model there is no page in front of this one.
    const account = sub ? null : accountRow(menu);
    if (account !== null)
      list.append(navRow(account.title, account.value, () => nav.push(this.#accountPage(menu, close))));
    for (const control of menu.more.selects) {
      list.append(
        navRow(control.name, valueText(control), () => nav.push(this.#choicePage(control, close, nav))),
      );
    }
    for (const entry of menu.more.switches) {
      list.append(
        switchRow(
          entry.name,
          entry.description === entry.name ? null : entry.description,
          entry.on,
          entry.selectable,
          (on) => this.#onSwitch(entry.id, on),
        ),
      );
    }
    for (const tool of menu.more.tools) {
      list.append(
        switchRow(tool.title, tool.subtitle, tool.on, tool.selectable, (on) =>
          this.#onMcpToggle(tool.name, on),
        ),
      );
    }
    const body = column();
    body.append(list);
    return sub ? subPage(title, body, this.#scrollArea) : rootPage(body, this.#scrollArea);
  }

  /** The accounts with what is known of their allowance, and first what a change does to the conversation. */
  #accountPage(menu: ComposerMenu, close: Close): Adw.NavigationPage {
    const body = column();
    body.append(
      new Gtk.Label({
        label: accountConsequence(),
        useMarkup: false,
        xalign: 0,
        wrap: true,
        wrapMode: Pango.WrapMode.WORD_CHAR,
        cssClasses: ['dim-label'],
      }),
    );
    const list = boxedList();
    for (const choice of menu.accounts) {
      const row = choiceRow(choice.label, allowanceLine(choice), choice.current);
      row.set_subtitle_lines(2);
      row.connect('activated', () => {
        close();
        if (!choice.current) this.#onAccount?.(choice);
      });
      list.append(row);
    }
    body.append(list);
    return subPage(_('Account'), body, this.#scrollArea);
  }

  /** One select's values on a page of their own. */
  #choicePage(control: ConfigRowControl, close: Close, nav: Adw.NavigationView): Adw.NavigationPage {
    void nav;
    const body = column();
    body.append(
      control.category === MODEL_CATEGORY && control.searchable
        ? modelListView(
            modelList(control, this.#recentModels()),
            (index) => this.#pick(control, index, close),
            LIST_MAX_HEIGHT_PX - 2 * PAGE_MARGIN_PX,
          )
        : this.#choiceList(control, close, control.searchable),
    );
    return subPage(control.name, body, this.#scrollArea);
  }

  #pick(control: ConfigRowControl, index: number, close: Close): void {
    const row = control.placeholder === null ? index : index + 1;
    const selection = configSelection(this.#view, control.id, row);
    close();
    // The current value too: picking it keeps for this chat what the agent chose until now (ADR 0049).
    if (selection) this.#onSelect(selection.controlId, selection.value);
  }

  /** The values of one select as checkable rows, with a search field when the list is long. */
  #choiceList(control: ConfigRowControl, close: Close, search: boolean): Gtk.Widget {
    const list = boxedList();
    const rows: { row: Adw.ActionRow; text: string }[] = [];
    control.values.forEach((value, index) => {
      const row = choiceRow(value.name, value.description, index === control.selected);
      row.connect('activated', () => this.#pick(control, index, close));
      rows.push({ row, text: `${value.name} ${value.value}`.toLowerCase() });
      list.append(row);
    });
    if (!search) return list;
    const entry = new Gtk.SearchEntry({ placeholderText: _('Search') });
    list.set_filter_func((row) => {
      const query = entry.text.trim().toLowerCase();
      return query === '' || (rows.find((item) => item.row === row)?.text.includes(query) ?? false);
    });
    entry.connect('search-changed', () => list.invalidate_filter());
    const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
    box.append(entry);
    box.append(list);
    return box;
  }
}

/** A flat text button: the name, then a dimmer detail. Ellipsizes, so nothing leaves the window. */
class MenuButton {
  readonly widget: Gtk.Button;
  readonly #name: Gtk.Label;
  readonly #detail: Gtk.Label;

  constructor(onClick: (anchor: Gtk.Widget) => void) {
    this.#name = new Gtk.Label({
      useMarkup: false,
      ellipsize: Pango.EllipsizeMode.END,
      maxWidthChars: 22,
    });
    this.#detail = new Gtk.Label({
      useMarkup: false,
      ellipsize: Pango.EllipsizeMode.END,
      maxWidthChars: 12,
      cssClasses: [CSS.menuDetail],
    });
    const content = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 6 });
    content.append(this.#name);
    content.append(this.#detail);
    this.widget = new Gtk.Button({
      child: content,
      cssClasses: ['flat', CSS.menuButton],
      valign: Gtk.Align.CENTER,
    });
    this.widget.connect('clicked', () => onClick(this.widget));
  }

  set(name: string, detail: string | null, tooltip: string): void {
    this.#name.label = name;
    this.#detail.label = detail ?? '';
    this.#detail.visible = detail !== null && detail !== '';
    this.widget.tooltipText = tooltip;
    this.widget.update_property([Gtk.AccessibleProperty.LABEL], [tooltip]);
  }

  activate(): void {
    this.widget.emit('clicked');
  }
}

/**
 * Show a menu over `anchor`: a popover on a wide window, a bottom sheet on a narrow one. `fill` gets the
 * navigation view to add the first page to, and the one function that closes whichever shell is up.
 * `at`, in the anchor's coordinates, makes the popover a context menu: under the pointer, not over a button.
 */
export function openMenu(
  anchor: Gtk.Widget,
  fill: (close: Close, nav: Adw.NavigationView) => void,
  at?: Gdk.Rectangle,
): void {
  const nav = new Adw.NavigationView();
  const width = anchor.get_root()?.get_width() ?? 0;
  if (width >= WIDE_WINDOW_PX) {
    const popover = new Gtk.Popover({ child: nav, position: Gtk.PositionType.TOP, hasArrow: false });
    nav.widthRequest = MENU_WIDTH_PX;
    popover.set_parent(anchor);
    if (at) {
      popover.position = Gtk.PositionType.BOTTOM;
      popover.set_pointing_to(at);
    }
    popover.connect('closed', () => {
      popover.unparent();
      releaseSoon(popover);
    });
    fill(() => popover.popdown(), nav);
    popover.popup();
    return;
  }
  const dialog = new Adw.Dialog({ child: nav, contentWidth: MENU_WIDTH_PX, followsContentSize: true });
  fill(() => dialog.close(), nav);
  dialog.connect('closed', () => releaseSoon(dialog));
  dialog.present(anchor);
}

function column(): Gtk.Box {
  return new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
}

function scrolled(
  body: Gtk.Widget,
  scroller?: ScrollAreaFactory,
  maxContentHeight = LIST_MAX_HEIGHT_PX,
): Gtk.Widget {
  body.set_margin_top(PAGE_MARGIN_PX);
  body.set_margin_bottom(PAGE_MARGIN_PX);
  body.set_margin_start(PAGE_MARGIN_PX);
  body.set_margin_end(PAGE_MARGIN_PX);
  return scrollArea(scroller, body, { propagateNaturalHeight: true, maxContentHeight });
}

/** A page with no header: the first one, which the sheet's handle or the popover's anchor already frames. */
export function rootPage(
  body: Gtk.Widget,
  scroller?: ScrollAreaFactory,
  maxContentHeight?: number,
): Adw.NavigationPage {
  return new Adw.NavigationPage({
    child: scrolled(body, scroller, maxContentHeight),
    title: '',
    tag: 'root',
  });
}

/** A page with a header, whose back button is what the navigation view draws for it. */
function subPage(title: string, body: Gtk.Widget, scroller?: ScrollAreaFactory): Adw.NavigationPage {
  const view = new Adw.ToolbarView({ content: scrolled(body, scroller) });
  const header = new Adw.HeaderBar({ showStartTitleButtons: false, showEndTitleButtons: false });
  header.set_title_widget(new Adw.WindowTitle({ title, subtitle: '' }));
  view.add_top_bar(header);
  return new Adw.NavigationPage({ child: view, title });
}

/** A row that opens a page: the name, the current value dim, a chevron. */
export function navRow(title: string, value: string | null, onActivate: () => void): Adw.ActionRow {
  const row = new Adw.ActionRow({ title, useMarkup: false, activatable: true, titleLines: 1 });
  if (value !== null) {
    row.add_suffix(
      new Gtk.Label({
        label: value,
        useMarkup: false,
        ellipsize: Pango.EllipsizeMode.END,
        maxWidthChars: 18,
        cssClasses: ['dim-label'],
      }),
    );
  }
  row.add_suffix(new Gtk.Image({ iconName: CHEVRON_ICON }));
  row.connect('activated', onActivate);
  return row;
}

export function switchRow(
  title: string,
  subtitle: string | null,
  on: boolean,
  selectable: boolean,
  onToggle: (on: boolean) => void,
): Adw.SwitchRow {
  const row = new Adw.SwitchRow({
    title,
    subtitle: subtitle ?? '',
    useMarkup: false,
    active: on,
    sensitive: selectable,
    subtitleLines: 2,
  });
  let shown = on;
  row.connect('notify::active', () => {
    if (row.active === shown) return;
    shown = row.active;
    onToggle(shown);
  });
  return row;
}
