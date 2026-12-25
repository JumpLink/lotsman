/**
 * The settings card on the empty new chat (ADR 0021 stage 1): agent, model, effort, permissions and
 * folder, set before the first message.
 *
 * **This file draws; core decides.** The rows are `core/new-session.ts`'s `newChatCard`, which takes
 * the composer's own settings sheet (`composerSettings`) as they stand, so the card and the composer
 * never disagree about the model. A row opens the page the composer's buttons open (`ConfigRow.openPageAt`):
 * there is one model list, one effort list and one permission sheet, drawn by one class.
 *
 * **Phone-first.** An `Adw.PreferencesGroup` of rows in a clamp: one column at the 360 px floor, the
 * value on the row's second line so a long model name wraps instead of pushing the chevron off the
 * edge. The group's accessible description is the card as one sentence ("Claude Code, Opus, …, in
 * ~/project"), so a screen reader — and later the spoken main session — reads what a glance shows.
 *
 * **Rebuilt rows, kept group.** The rows under the agent row are replaced on every update; the agent
 * row is kept while the list of agents is the same, so its drop-down does not close under the person.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import {
  _,
  fmt,
  adapterRowView,
  updateOfferView,
  type AdapterOffer,
  type ComposerPage,
  mcpTitle,
  NO_MCP_TOGGLES,
  type McpToggle,
  type McpTogglesView,
  type NewChatCard,
  type ProgramState,
} from '@lotsman/core';

const CARD_MAX_WIDTH_PX = 480;
const CHEVRON_ICON = 'go-next-symbolic';
const FOLDER_ICON = 'folder-open-symbolic';

/** How a host lets the person keep the card's switches as the start of every new chat. */
export interface McpDefaultsKeeper {
  /** Whether new chats start with other servers than these say. */
  readonly differ: (toggles: readonly McpToggle[]) => boolean;
  /** From now on they start with these. */
  readonly keep: (toggles: readonly McpToggle[]) => void;
}

export interface NewChatCardOptions {
  /** The person picked the agent at `index` of the list last given to `setAgents`. */
  readonly onAgent: (index: number) => void;
  /** A row that is a page of the composer's sheet was activated; open it over `anchor`. */
  readonly onPage: (page: ComposerPage, anchor: Gtk.Widget) => void;
  readonly onFolder: () => void;
  /** The switch or the branch's name under it, each time either changes (ADR 0060). */
  readonly onOwnFolder?: (on: boolean, branch: string) => void;
  /** The person typed the setup command for that repository. */
  readonly onFolderSetup?: (command: string) => void;
  /** A server's switch was flipped on the card. */
  readonly onMcpToggle?: (name: string, on: boolean) => void;
  readonly mcpDefaults?: McpDefaultsKeeper;
  /** The person picked the device at `index` of the list last given to `setDevices` (ADR 0034 §10). */
  readonly onDevice?: (index: number) => void;
  /** Install… on an agent that needs its adapter (ADR 0038): the offer last given to `setAdapters`. */
  readonly onInstallAdapter?: (offer: AdapterOffer) => void;
  /** Update… on an agent or adapter with a newer version (ADR 0054): one of those given to `setUpdates`. */
  readonly onUpdate?: (state: ProgramState) => void;
}

/** One entry of the card's *Device* row: a name and a line under it (OS, agents, offline). */
export interface NewChatDeviceLabel {
  readonly title: string;
  readonly detail: string;
}

/** A worktree of its own for the waiting chat, as the card shows it. */
export interface OwnFolderView {
  readonly on: boolean;
  /** The name of its branch as it is written there. */
  readonly branch: string;
  readonly detail: string;
  /** The command that runs in it before the first message; `null` where none can. */
  readonly setup: string | null;
  /** Git takes no branch of the name that is written there. */
  readonly wrongName: boolean;
}

/** Who filled the card, and which MCP servers that session asks for beyond its own (ADR 0052). */
export function proposalCaption(asksFor: readonly string[]): string {
  const proposed = _('Proposed by an agent session. Nothing runs until you send it.');
  if (asksFor.length === 0) return proposed;
  const servers = fmt(_('It asks for MCP servers it does not have itself: {names}.'), {
    names: asksFor.map(mcpTitle).join(', '),
  });
  return `${proposed} ${servers}`;
}

export class NewChatCardView {
  readonly widget: Gtk.Widget;
  readonly #group: Adw.PreferencesGroup;
  readonly #options: NewChatCardOptions;
  #agentRow: Adw.ComboRow | Adw.ActionRow | null = null;
  #agentLabels: readonly string[] = [];
  #rows: Gtk.Widget[] = [];
  /** Right under the folder, and kept while the rows above are rebuilt: a name may be half written. */
  readonly #own = new Adw.PreferencesGroup({ visible: false });
  readonly #ownSwitch = new Adw.SwitchRow({
    title: _('Own Working Folder'),
    useMarkup: false,
    subtitleLines: 6,
  });
  readonly #ownBranch = new Adw.EntryRow({ title: _('Branch Name (Optional)'), useMarkup: false });
  readonly #ownSetup = new Adw.EntryRow({ title: _('Setup Command (Optional)'), useMarkup: false });
  readonly #tools: Adw.PreferencesGroup;
  /** The *Device* row's group: shown only when another device can be chosen. */
  readonly #where: Adw.PreferencesGroup;
  /** Agents installed without their adapter: shown under the card, never in the agent drop-down. */
  readonly #setup: Adw.PreferencesGroup;
  #setupRows: Gtk.Widget[] = [];
  #setupKey = '';
  readonly #updates: Adw.PreferencesGroup;
  #updateRows: Gtk.Widget[] = [];
  #updatesKey = '';
  #deviceRow: Adw.ComboRow | null = null;
  #deviceKey = '';
  #toolRows = new Map<string, Adw.SwitchRow>();
  /** Keeps the switches for new chats; shown while they say something else than the defaults. */
  readonly #keepTools = new Adw.ButtonRow({ title: _('Use as Default for New Chats'), visible: false });
  #toggles: McpTogglesView = NO_MCP_TOGGLES;
  #proposed = false;
  /** True while `setMcpToggles` or `setOwnFolder` moves a switch itself, so that move is not read as a click. */
  #syncing = false;
  /** True while `setAgents` moves the selection itself, so that move is not read as a pick. */
  #selecting = false;

  constructor(options: NewChatCardOptions) {
    this.#options = options;
    this.#group = new Adw.PreferencesGroup({
      title: _('Settings for this chat'),
      description: NewChatCardView.#plainCaption(),
    });
    this.#tools = new Adw.PreferencesGroup({
      title: _('MCP servers'),
      description: _('The ones switched on start with this chat. You can change that later too.'),
      visible: false,
    });
    this.#tools.add(this.#keepTools);
    this.#keepTools.connect('activated', () => {
      options.mcpDefaults?.keep(this.#toggles.toggles);
      this.#syncKeepTools();
    });
    this.#own.add(this.#ownSwitch);
    this.#own.add(this.#ownBranch);
    this.#own.add(this.#ownSetup);
    this.#ownSwitch.connect('notify::active', () => this.#ownChanged());
    this.#ownBranch.connect('changed', () => this.#ownChanged());
    this.#ownSetup.connect('changed', () => {
      if (!this.#syncing) this.#options.onFolderSetup?.(this.#ownSetup.text);
    });
    this.#where = new Adw.PreferencesGroup({ visible: false });
    this.#setup = new Adw.PreferencesGroup({
      title: _('Not set up yet'),
      description: _('Installed on this device, but Lotsman cannot start them yet.'),
      visible: false,
    });
    this.#updates = new Adw.PreferencesGroup({
      title: _('Updates'),
      description: _('New models of an agent often need a newer version.'),
      visible: false,
    });
    const column = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 24 });
    column.append(this.#where);
    column.append(this.#group);
    column.append(this.#own);
    column.append(this.#setup);
    column.append(this.#updates);
    column.append(this.#tools);
    this.widget = new Adw.Clamp({
      child: column,
      maximumSize: CARD_MAX_WIDTH_PX,
      tighteningThreshold: CARD_MAX_WIDTH_PX,
    });
  }

  /**
   * The agents to choose from, labelled, and the one selected. One agent is a plain row: a drop-down
   * with a single entry offers a choice that does not exist.
   */
  setAgents(labels: readonly string[], selected: number): void {
    const same =
      labels.length === this.#agentLabels.length &&
      labels.every((label, i) => label === this.#agentLabels[i]);
    if (!same || this.#agentRow === null) {
      if (this.#agentRow !== null) this.#group.remove(this.#agentRow);
      this.#agentRow = labels.length > 1 ? this.#comboRow(labels) : this.#plainAgentRow(labels[0] ?? '');
      this.#agentLabels = [...labels];
      // First in the group: the rows below are rebuilt by `update`, the agent row is not.
      for (const row of this.#rows) this.#group.remove(row);
      this.#group.add(this.#agentRow);
      for (const row of this.#rows) this.#group.add(row);
    }
    if (this.#agentRow instanceof Adw.ComboRow) {
      this.#selecting = true;
      this.#agentRow.selected = Math.max(0, selected);
      this.#selecting = false;
    }
  }

  /**
   * Where the chat runs (ADR 0034 amendment §10): *This device* first, then the paired devices. One
   * entry hides the row; a choice that does not exist is not offered. Rebuilt only when the list changes.
   */
  setDevices(devices: readonly NewChatDeviceLabel[], selected: number): void {
    this.#where.visible = devices.length > 1;
    const key = JSON.stringify(devices);
    if (key !== this.#deviceKey) {
      this.#deviceKey = key;
      if (this.#deviceRow) this.#where.remove(this.#deviceRow);
      this.#deviceRow = null;
      if (devices.length > 1) {
        const row = new Adw.ComboRow({
          title: _('Device'),
          subtitle: _('Where the agent runs'),
          useMarkup: false,
          model: new Gtk.StringList({ strings: devices.map((device) => device.title) }),
        });
        const details = devices.map((device) => device.detail);
        const showDetail = (): void => {
          row.subtitle = details[row.selected] || _('Where the agent runs');
        };
        row.connect('notify::selected', () => {
          showDetail();
          if (!this.#selecting) this.#options.onDevice?.(row.selected);
        });
        this.#deviceRow = row;
        this.#where.add(row);
      }
    }
    if (this.#deviceRow) {
      this.#selecting = true;
      this.#deviceRow.selected = Math.max(0, selected);
      this.#selecting = false;
      this.#deviceRow.subtitle = devices[this.#deviceRow.selected]?.detail || _('Where the agent runs');
    }
  }

  /**
   * The agents that need their adapter (ADR 0038 point 2), each with Install…. Kept apart from the agent
   * drop-down on purpose: a chat can only start on an agent that can start, and this row says why the
   * person's own agent is not in that list. Rebuilt only when the list changes; hidden when empty, or when
   * the host gave no way to install.
   */
  setAdapters(offers: readonly AdapterOffer[]): void {
    const shown = this.#options.onInstallAdapter ? offers : [];
    this.#setup.visible = shown.length > 0;
    const key = JSON.stringify(shown);
    if (key === this.#setupKey) return;
    this.#setupKey = key;
    for (const row of this.#setupRows) this.#setup.remove(row);
    this.#setupRows = shown.map((offer) => {
      const view = adapterRowView(offer);
      const row = new Adw.ActionRow({ title: view.title, subtitle: view.subtitle, useMarkup: false });
      const install = new Gtk.Button({ label: view.button, valign: Gtk.Align.CENTER });
      install.connect('clicked', () => this.#options.onInstallAdapter?.(offer));
      row.add_suffix(install);
      row.activatableWidget = install;
      this.#setup.add(row);
      return row;
    });
  }

  /**
   * The agents and adapters with a newer version (ADR 0054), each with Update…. Its own group: the agent
   * already works, so it does not belong under "Not set up yet". Hidden when empty or when the host gave
   * no way to update; rebuilt only when the list changes.
   */
  setUpdates(updates: readonly ProgramState[]): void {
    const shown = this.#options.onUpdate ? updates : [];
    this.#updates.visible = shown.length > 0;
    const key = JSON.stringify(shown);
    if (key === this.#updatesKey) return;
    this.#updatesKey = key;
    for (const row of this.#updateRows) this.#updates.remove(row);
    this.#updateRows = shown.map((update) => {
      const view = updateOfferView(update);
      const row = new Adw.ActionRow({ title: view.title, subtitle: view.subtitle, useMarkup: false });
      const button = new Gtk.Button({ label: view.button ?? '', valign: Gtk.Align.CENTER });
      button.connect('clicked', () => this.#options.onUpdate?.(update));
      row.add_suffix(button);
      row.activatableWidget = button;
      this.#updates.add(row);
      return row;
    });
  }

  /** `null`: the folder can have none, and nothing of it is shown. What was written goes with it. */
  setOwnFolder(own: OwnFolderView | null): void {
    this.#syncing = true;
    this.#own.visible = own !== null;
    const branch = own?.branch ?? '';
    // Not while it is typed: setting it moves the cursor.
    if (this.#ownBranch.text !== branch) this.#ownBranch.text = branch;
    this.#ownSwitch.active = own?.on === true;
    this.#ownSwitch.subtitle = own?.detail ?? '';
    this.#ownBranch.visible = own?.on === true;
    const setup = own?.setup ?? '';
    if (this.#ownSetup.text !== setup) this.#ownSetup.text = setup;
    this.#ownSetup.visible = own?.on === true && own.setup !== null;
    if (own?.wrongName) this.#ownBranch.add_css_class('error');
    else this.#ownBranch.remove_css_class('error');
    this.#syncing = false;
  }

  #ownChanged(): void {
    if (!this.#syncing) this.#options.onOwnFolder?.(this.#ownSwitch.active, this.#ownBranch.text);
  }

  static #plainCaption(): string {
    return _('Set them before the first message. Model and effort can still change later.');
  }

  /**
   * Say who filled the card: a main session's proposed start (ADR 0021) names itself, so the person
   * knows the settings and the first message are not their own and that nothing runs until they send
   * it. `null` goes back to the plain caption, which every new chat starts on.
   */
  setProposal(text: string | null): void {
    this.#group.description = text ?? NewChatCardView.#plainCaption();
    this.#proposed = text !== null;
    this.#syncKeepTools();
  }

  update(card: NewChatCard): void {
    for (const row of this.#rows) this.#group.remove(row);
    this.#rows = card.rows.map((row) => {
      if (row.kind === 'page') return this.#pageRow(row.page, row.title, row.value);
      if (row.kind === 'folder') return this.#folderRow(row.title, row.value);
      const pending = new Adw.ActionRow({
        title: row.title,
        subtitle: row.value,
        useMarkup: false,
        subtitleLines: 2,
      });
      pending.add_css_class('dim-label');
      return pending;
    });
    for (const row of this.#rows) this.#group.add(row);
    this.#group.update_property([Gtk.AccessibleProperty.DESCRIPTION], [card.summary]);
  }

  /**
   * One switch per MCP server (ADR 0027). Rows are kept while the list of names is the same, so a flip
   * does not rebuild the group under the person's finger; the group is hidden when there are none.
   */
  setMcpToggles(view: McpTogglesView): void {
    this.#tools.visible = view.visible;
    const names = view.toggles.map((toggle) => toggle.name);
    const same = names.length === this.#toolRows.size && names.every((name) => this.#toolRows.has(name));
    if (!same) {
      for (const row of [...this.#toolRows.values(), this.#keepTools]) this.#tools.remove(row);
      this.#toolRows = new Map();
      for (const toggle of view.toggles) {
        const row = new Adw.SwitchRow({ title: toggle.title ?? toggle.name, useMarkup: false });
        row.add_prefix(
          new Gtk.Image({
            iconName: 'application-x-addon-symbolic',
            accessibleRole: Gtk.AccessibleRole.PRESENTATION,
          }),
        );
        row.connect('notify::active', () => {
          if (!this.#syncing) this.#options.onMcpToggle?.(toggle.name, row.active);
        });
        this.#toolRows.set(toggle.name, row);
        this.#tools.add(row);
      }
      this.#tools.add(this.#keepTools);
    }
    this.#syncing = true;
    for (const toggle of view.toggles) {
      const row = this.#toolRows.get(toggle.name)!;
      row.active = toggle.on;
      row.subtitle = toggle.detail;
      row.sensitive = view.selectable;
      row.tooltipText = toggle.tooltip;
    }
    this.#syncing = false;
    this.#toggles = view;
    this.#syncKeepTools();
  }

  /** Not on a card an agent filled: its choice is for that one session. */
  #syncKeepTools(): void {
    const { toggles, selectable } = this.#toggles;
    this.#keepTools.visible =
      selectable && !this.#proposed && this.#options.mcpDefaults?.differ(toggles) === true;
  }

  #comboRow(labels: readonly string[]): Adw.ComboRow {
    const row = new Adw.ComboRow({
      title: _('Agent'),
      useMarkup: false,
      model: new Gtk.StringList({ strings: [...labels] }),
    });
    row.connect('notify::selected', () => {
      if (!this.#selecting) this.#options.onAgent(row.selected);
    });
    return row;
  }

  #plainAgentRow(label: string): Adw.ActionRow {
    return new Adw.ActionRow({ title: _('Agent'), subtitle: label, useMarkup: false });
  }

  #pageRow(page: ComposerPage, title: string, value: string | null): Adw.ActionRow {
    const row = new Adw.ActionRow({
      title,
      subtitle: value ?? '',
      useMarkup: false,
      activatable: true,
      // A long path, and why it may not last.
      subtitleLines: 4,
    });
    row.add_suffix(
      new Gtk.Image({ iconName: CHEVRON_ICON, accessibleRole: Gtk.AccessibleRole.PRESENTATION }),
    );
    row.connect('activated', () => this.#options.onPage(page, row));
    return row;
  }

  #folderRow(title: string, path: string): Adw.ActionRow {
    const row = new Adw.ActionRow({
      title,
      subtitle: path,
      useMarkup: false,
      activatable: true,
      subtitleLines: 2,
      tooltipText: _('Choose the working folder for this chat'),
    });
    row.add_suffix(new Gtk.Image({ iconName: FOLDER_ICON, accessibleRole: Gtk.AccessibleRole.PRESENTATION }));
    row.connect('activated', () => this.#options.onFolder());
    return row;
  }
}
