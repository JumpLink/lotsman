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

import { _, type ComposerPage, type NewChatCard } from '@lotsman/core';

const CARD_MAX_WIDTH_PX = 480;
const CHEVRON_ICON = 'go-next-symbolic';
const FOLDER_ICON = 'folder-open-symbolic';

export interface NewChatCardOptions {
  /** The person picked the agent at `index` of the list last given to `setAgents`. */
  readonly onAgent: (index: number) => void;
  /** A row that is a page of the composer's sheet was activated; open it over `anchor`. */
  readonly onPage: (page: ComposerPage, anchor: Gtk.Widget) => void;
  readonly onFolder: () => void;
}

export class NewChatCardView {
  readonly widget: Gtk.Widget;
  readonly #group: Adw.PreferencesGroup;
  readonly #options: NewChatCardOptions;
  #agentRow: Adw.ComboRow | Adw.ActionRow | null = null;
  #agentLabels: readonly string[] = [];
  #rows: Gtk.Widget[] = [];
  /** True while `setAgents` moves the selection itself, so that move is not read as a pick. */
  #selecting = false;

  constructor(options: NewChatCardOptions) {
    this.#options = options;
    this.#group = new Adw.PreferencesGroup({
      title: _('Settings for this chat'),
      description: NewChatCardView.#plainCaption(),
    });
    this.widget = new Adw.Clamp({
      child: this.#group,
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
      subtitleLines: 2,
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
