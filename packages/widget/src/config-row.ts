/**
 * The row under the composer's entry: small icon buttons on the left, and on the right two flat text
 * buttons — the model with its effort, and (next to it) the permission mode. What is behind each button
 * is a menu, so the row stays one slim line at the 360 px phone floor instead of one pill per option.
 *
 * **This file draws; `core/composer-menu.ts` decides.** Which option is the model, which is the effort,
 * what goes under "More options" and what the button says is core's, and tested there. What is here is
 * GTK: a button, and the menu it opens.
 *
 * **One menu, two shells.** On a wide window the menu is a `Gtk.Popover` over the button; on a narrow
 * one it is an `Adw.Dialog`, which libadwaita presents as a bottom sheet at phone widths. The content is
 * the same `Adw.NavigationView` in both, so a sub-page (the effort, the other options) is one push
 * whichever shell holds it. Neither shell has a root header: the sheet has its own handle and the
 * popover is anchored to what opened it; a sub-page gets a header because it needs a way back.
 *
 * **A narrow row is one icon.** Below `COMPACT_ROW_PX` the two text buttons give way to a single
 * settings button whose first page lists the model, the effort, the permission mode and "more" — each
 * row opens the page the wide buttons open (`core/composer-menu.ts`'s `composerSettings` decides the
 * rows). An `Adw.BreakpointBin` measures the row itself, so the framework owns the switch; the shell
 * (popover or sheet) is still chosen by the window's width when a menu opens.
 *
 * **Every label that could carry an agent's words says `useMarkup: false` in the constructor.** Pango
 * parses on assignment, so setting it afterwards is too late — and `a < b` is a plausible model name.
 *
 * **Rebuilt on every open, never kept.** A menu built from the view as it is *now* cannot show a stale
 * check mark; picking a value closes it, and the agent's answer redraws the button. Switches are the
 * one control that stays open, and they show what the person flipped.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  _,
  composerMenu,
  composerSettings,
  configSelection,
  emptyConfigRow,
  isConfigChange,
  modeButton,
  NO_COMPOSER_MENU,
  NO_MCP_TOGGLES,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODES,
  permissionModeDescription,
  permissionModeName,
  type PermissionMode,
  type ComposerMenu,
  type ComposerPage,
  type ComposerSettings,
  type ConfigRowControl,
  type ConfigRowView,
  type McpTogglesView,
} from '@lotsman/core';
import { CSS } from './css.ts';
import { scrollArea, type ScrollAreaFactory } from './scroll-area.ts';

/** From this window width up the menu is a popover; below it, a bottom sheet. */
const WIDE_WINDOW_PX = 600;
/**
 * Below this the row shows one settings icon instead of the two text buttons. It is the row's own
 * width, which at the 600 px window breakpoint is that minus the composer's 12 px margins.
 */
const COMPACT_ROW_PX = WIDE_WINDOW_PX - 24;
const SETTINGS_ICON = 'emblem-system-symbolic';
const MENU_WIDTH_PX = 340;
/** The tallest a list gets before it scrolls. */
const LIST_MAX_HEIGHT_PX = 360;
const CHECK_ICON = 'object-select-symbolic';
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
  /**
   * The rows of the settings sheet changed — what the new chat's card (`new-chat-card.ts`) draws, so
   * the card and the composer list the same model, effort and permissions without a second reading.
   */
  readonly onSettings?: (settings: ComposerSettings) => void;
  /** The host's touch scroller for the menu pages (`scroll-area.ts`); absent, `Gtk.ScrolledWindow`. */
  readonly scrollArea?: ScrollAreaFactory;
}

type Close = () => void;

export class ConfigRow {
  /** Hand this to `Composer`. Hidden while there is neither a button nor an icon to show. */
  readonly widget: Gtk.Widget;

  readonly #start: Gtk.Box;
  readonly #model: MenuButton;
  readonly #mode: MenuButton;
  readonly #settings: Gtk.Button;
  #compact = false;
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
  #menu: ComposerMenu = NO_COMPOSER_MENU;
  #startCount = 0;

  constructor(options: ConfigRowOptions) {
    this.#onSelect = options.onSelect;
    this.#onSwitch = options.onSwitch ?? (() => {});
    this.#onMcpToggle = options.onMcpToggle ?? (() => {});
    this.#onSettings = options.onSettings;
    this.#scrollArea = options.scrollArea;

    this.#start = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 2,
      halign: Gtk.Align.START,
    });
    this.#onPermissionMode = options.onPermissionMode;
    this.#model = new MenuButton((anchor) => this.#openModelMenu(anchor));
    this.#mode = new MenuButton((anchor) => this.#openModeMenu(anchor));
    this.#mode.widget.visible = this.#onPermissionMode !== undefined;
    this.#settings = new Gtk.Button({
      iconName: SETTINGS_ICON,
      valign: Gtk.Align.CENTER,
      visible: false,
      cssClasses: ['flat', CSS.iconButton],
    });
    this.#settings.connect('clicked', () => this.#openSettingsMenu(this.#settings));
    const spacer = new Gtk.Box({ hexpand: true });
    const line = new Gtk.Box({ orientation: Gtk.Orientation.HORIZONTAL, spacing: 2, hexpand: true });
    line.append(this.#start);
    line.append(spacer);
    line.append(this.#mode.widget);
    line.append(this.#model.widget);
    line.append(this.#settings);
    // A breakpoint bin needs a minimum size of its own; the row's natural size is what it gets.
    const bin = new Adw.BreakpointBin({ child: line, hexpand: true, widthRequest: 120, heightRequest: 24 });
    const condition = Adw.BreakpointCondition.parse(`max-width: ${COMPACT_ROW_PX}px`);
    if (condition) {
      const breakpoint = new Adw.Breakpoint({ condition });
      breakpoint.connect('apply', () => this.#setCompact(true));
      breakpoint.connect('unapply', () => this.#setCompact(false));
      bin.add_breakpoint(breakpoint);
    }

    this.#caption = new Gtk.Label({
      useMarkup: false,
      xalign: 0,
      wrap: true,
      label: '',
      cssClasses: ['caption'],
    });
    const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4, hexpand: true });
    column.append(bin);
    column.append(this.#caption);
    this.widget = column;
    this.#render();
  }

  /** A small icon button on the left of the row (read aloud, push to talk). */
  addStart(button: Gtk.Widget): void {
    this.#start.append(button);
    this.#startCount += 1;
    this.#render();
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
    if (this.#compact) this.#openSettingsMenu(this.#settings, 'model');
    else this.#model.activate();
    return true;
  }

  /**
   * Open the menu at one of its pages — for a screenshot run, which has no pointer to press the
   * button and the row. `false` when that page does not exist for this agent.
   */
  openPage(page: ComposerPage): boolean {
    if (this.#compact) {
      const settings = composerSettings(
        this.#menu,
        this.#onPermissionMode === undefined ? null : this.#permissionMode,
      );
      if (!settings.rows.some((row) => row.page === page)) return false;
      this.#openSettingsMenu(this.#settings, page);
      return true;
    }
    if (page === 'mode') {
      if (this.#onPermissionMode === undefined) return false;
      this.#openModeMenu(this.#mode.widget);
      return true;
    }
    const menu = this.#menu;
    if (!menu.visible || (page === 'effort' && menu.effort === null) || (page === 'more' && !menu.hasMore)) {
      return false;
    }
    this.#openModelMenu(this.#model.widget, page);
    return true;
  }

  /** The settings sheet's rows as they are now: the model, the effort, the permissions, "more". */
  settings(): ComposerSettings {
    return composerSettings(this.#menu, this.#onPermissionMode === undefined ? null : this.#permissionMode);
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
    this.#menu = composerMenu(this.#view, this.#mcp);
    const hasMode = this.#onPermissionMode !== undefined;
    this.#model.widget.visible = !this.#compact && this.#menu.visible;
    this.#mode.widget.visible = !this.#compact && hasMode;
    if (this.#menu.visible) this.#model.set(this.#menu.label, this.#menu.detail, this.#menu.tooltip);
    if (hasMode) {
      const button = modeButton(this.#permissionMode, this.#menu.agentMode);
      this.#mode.set(button.label, button.detail, button.tooltip);
    }
    const settings = composerSettings(this.#menu, hasMode ? this.#permissionMode : null);
    this.#settings.visible = this.#compact && settings.visible;
    this.#settings.tooltipText = settings.label;
    this.#settings.update_property([Gtk.AccessibleProperty.LABEL], [settings.label]);
    this.widget.visible = this.#menu.visible || this.#startCount > 0 || hasMode;
    this.#caption.label = this.#view.error ?? '';
    this.#caption.visible = this.#caption.label !== '';
    this.#onSettings?.(settings);
  }

  #openModelMenu(anchor: Gtk.Widget, page: 'model' | 'effort' | 'more' = 'model'): void {
    const menu = this.#menu;
    openMenu(anchor, (close, nav) => {
      if (menu.model === null) {
        nav.add(this.#morePage(menu, close, nav, false));
        return;
      }
      nav.add(this.#modelPage(menu, menu.model, close, nav));
      if (page === 'effort' && menu.effort !== null) nav.push(this.#choicePage(menu.effort, close, nav));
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
    const menu = this.#menu;
    const settings = composerSettings(
      menu,
      this.#onPermissionMode === undefined ? null : this.#permissionMode,
    );
    openMenu(anchor, (close, nav) => {
      const open = (target: ComposerPage) => nav.push(this.#settingsPage(menu, target, close, nav));
      const list = boxedList();
      for (const row of settings.rows) list.append(navRow(row.title, row.value, () => open(row.page)));
      const body = column();
      body.append(list);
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
        navRow(_('Agent mode'), valueName(agent), () => nav.push(this.#choicePage(agent, close, nav))),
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
      list.append(navRow(model.name, valueName(model), () => nav.push(this.#choicePage(model, close, nav))));
      body.append(list);
    } else {
      body.append(this.#choiceList(model, close, false));
    }
    const rest = boxedList();
    if (menu.effort !== null) {
      const effort = menu.effort;
      rest.append(
        navRow(effort.name, valueName(effort), () => nav.push(this.#choicePage(effort, close, nav))),
      );
    }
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
    for (const control of menu.more.selects) {
      list.append(
        navRow(control.name, valueName(control), () => nav.push(this.#choicePage(control, close, nav))),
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

  /** One select's values on a page of their own. */
  #choicePage(control: ConfigRowControl, close: Close, nav: Adw.NavigationView): Adw.NavigationPage {
    void nav;
    const body = column();
    body.append(this.#choiceList(control, close, control.searchable));
    return subPage(control.name, body, this.#scrollArea);
  }

  /** The values of one select as checkable rows, with a search field when the list is long. */
  #choiceList(control: ConfigRowControl, close: Close, search: boolean): Gtk.Widget {
    const list = boxedList();
    const rows: { row: Adw.ActionRow; text: string }[] = [];
    control.values.forEach((value, index) => {
      const row = choiceRow(value.name, value.description, index === control.selected);
      row.connect('activated', () => {
        const selection = configSelection(
          this.#view,
          control.id,
          control.placeholder === null ? index : index + 1,
        );
        close();
        if (selection && isConfigChange(this.#view, selection.controlId, selection.value)) {
          this.#onSelect(selection.controlId, selection.value);
        }
      });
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
 */
export function openMenu(anchor: Gtk.Widget, fill: (close: Close, nav: Adw.NavigationView) => void): void {
  const nav = new Adw.NavigationView();
  const width = anchor.get_root()?.get_width() ?? 0;
  if (width >= WIDE_WINDOW_PX) {
    const popover = new Gtk.Popover({ child: nav, position: Gtk.PositionType.TOP, hasArrow: false });
    nav.widthRequest = MENU_WIDTH_PX;
    popover.set_parent(anchor);
    popover.connect('closed', () => popover.unparent());
    fill(() => popover.popdown(), nav);
    popover.popup();
    return;
  }
  const dialog = new Adw.Dialog({ child: nav, contentWidth: MENU_WIDTH_PX, followsContentSize: true });
  fill(() => dialog.close(), nav);
  dialog.present(anchor);
}

function column(): Gtk.Box {
  return new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 12 });
}

export function boxedList(): Gtk.ListBox {
  return new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
}

function scrolled(body: Gtk.Widget, scroller?: ScrollAreaFactory): Gtk.Widget {
  body.set_margin_top(12);
  body.set_margin_bottom(12);
  body.set_margin_start(12);
  body.set_margin_end(12);
  return scrollArea(scroller, body, { propagateNaturalHeight: true, maxContentHeight: LIST_MAX_HEIGHT_PX });
}

/** A page with no header: the first one, which the sheet's handle or the popover's anchor already frames. */
export function rootPage(body: Gtk.Widget, scroller?: ScrollAreaFactory): Adw.NavigationPage {
  return new Adw.NavigationPage({ child: scrolled(body, scroller), title: '', tag: 'root' });
}

/** A page with a header, whose back button is what the navigation view draws for it. */
function subPage(title: string, body: Gtk.Widget, scroller?: ScrollAreaFactory): Adw.NavigationPage {
  const view = new Adw.ToolbarView({ content: scrolled(body, scroller) });
  const header = new Adw.HeaderBar({ showStartTitleButtons: false, showEndTitleButtons: false });
  header.set_title_widget(new Adw.WindowTitle({ title, subtitle: '' }));
  view.add_top_bar(header);
  return new Adw.NavigationPage({ child: view, title });
}

function valueName(control: ConfigRowControl): string | null {
  const value = control.selected >= 0 ? control.values[control.selected] : undefined;
  return value ? value.name : null;
}

/** A row that opens a page: the name, the current value dim, a chevron. */
function navRow(title: string, value: string | null, onActivate: () => void): Adw.ActionRow {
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

/** A row that picks a value: title, a one-line description, a check on the current one. */
export function choiceRow(title: string, description: string | null, checked: boolean): Adw.ActionRow {
  const row = new Adw.ActionRow({
    title,
    subtitle: description ?? '',
    useMarkup: false,
    activatable: true,
    titleLines: 1,
    subtitleLines: 1,
  });
  row.add_suffix(new Gtk.Image({ iconName: CHECK_ICON, visible: checked }));
  return row;
}

function switchRow(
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
