/**
 * Preferences → Agent → "Agents and updates" (ADR 0054): one group per agent, its own program and its
 * adapter together, each with the version, the newer one, who installed it and how the last update went.
 *
 * A page of its own behind a row, not another tab: the dialog's switcher is already full at 360 px.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import {
  AGENT_UPDATE_MODES,
  agentLabel,
  agentUpdateNote,
  launcherIds,
  programRowView,
  updateModeView,
  type AgentUpdateMode,
} from '@lotsman/core';

import { _, _n, fmt } from '../../i18n.ts';
import type { ProgramUpdates } from './program-updates.ts';

export class UpdatesPage {
  /** The row on the Agent page that opens this one. */
  readonly row: Adw.ActionRow;
  readonly page: Adw.NavigationPage;
  readonly #updates: ProgramUpdates;
  readonly #content = new Adw.PreferencesPage();
  readonly #check: Gtk.Button;
  readonly #status: Adw.ActionRow;
  readonly #unlisten: () => void;
  #groups: Adw.PreferencesGroup[] = [];

  constructor(updates: ProgramUpdates, open: (page: Adw.NavigationPage) => void) {
    this.#updates = updates;
    this.row = new Adw.ActionRow({ title: _('Agents and updates'), useMarkup: false, activatable: true });
    this.row.add_suffix(
      new Gtk.Image({ iconName: 'go-next-symbolic', accessibleRole: Gtk.AccessibleRole.PRESENTATION }),
    );
    this.row.connect('activated', () => open(this.page));

    this.#check = new Gtk.Button({ valign: Gtk.Align.CENTER, label: _('Check now') });
    this.#check.connect('clicked', () => void this.#updates.refresh(true));
    this.#status = new Adw.ActionRow({ title: _('New versions'), useMarkup: false });
    this.#status.add_suffix(this.#check);
    const top = new Adw.PreferencesGroup();
    top.add(this.#status);
    this.#content.add(top);
    this.#content.add(this.#modeGroup());

    const view = new Adw.ToolbarView({ content: this.#content });
    view.add_top_bar(new Adw.HeaderBar());
    this.page = new Adw.NavigationPage({ title: _('Agents and updates'), tag: 'updates', child: view });

    this.#unlisten = updates.listen(() => this.#render());
    this.#render();
    if (updates.states === null) void updates.refresh();
  }

  /** The three choices. "By itself" is the standing yes of ADR 0054, so it says what it covers. */
  #modeGroup(): Adw.PreferencesGroup {
    const group = new Adw.PreferencesGroup({ title: _('Update agents') });
    const checks = new Map<AgentUpdateMode, Gtk.CheckButton>();
    for (const mode of AGENT_UPDATE_MODES) {
      const check = new Gtk.CheckButton({ valign: Gtk.Align.CENTER, active: mode === this.#updates.mode });
      const first = checks.get('off');
      if (first) check.set_group(first);
      checks.set(mode, check);
      const row = new Adw.ActionRow({
        ...updateModeView(mode),
        useMarkup: false,
        activatableWidget: check,
      });
      row.add_prefix(check);
      check.connect('toggled', () => {
        if (!check.active || this.#updates.mode === mode) return;
        try {
          this.#updates.setMode(mode);
        } catch (error) {
          group.description = fmt(_('Could not save your choice: {reason}'), {
            reason: error instanceof Error ? error.message : String(error),
          });
          checks.get(this.#updates.mode)?.set_active(true);
        }
      });
      group.add(row);
    }
    return group;
  }

  dispose(): void {
    this.#unlisten();
  }

  #render(): void {
    const { states, checking } = this.#updates;
    const waiting = (states ?? []).filter((state) => state.plan !== null).length;
    const summary =
      states === null || checking
        ? _('Looking for new versions…')
        : waiting === 0
          ? _('No updates')
          : fmt(_n('{n} update', '{n} updates', waiting), { n: String(waiting) });
    this.row.subtitle = summary;
    this.#check.sensitive = !checking;
    this.#status.subtitle = checking ? summary : this.#checkedLine();
    for (const group of this.#groups) this.#content.remove(group);
    this.#groups = [];
    if (states === null) return;
    const { records } = this.#updates;
    for (const id of launcherIds()) {
      const mine = states.filter((state) => state.known.agentId === id);
      if (mine.length === 0) continue;
      const group = new Adw.PreferencesGroup({
        title: agentLabel(id),
        description: agentUpdateNote(states, id) ?? '',
      });
      for (const state of mine) {
        const view = programRowView(state, records[state.known.key] ?? null, this.#updates.mode);
        const row = new Adw.ActionRow({ title: view.title, subtitle: view.subtitle, useMarkup: false });
        if (view.button !== null) {
          const button = new Gtk.Button({ label: view.button, valign: Gtk.Align.CENTER });
          button.connect('clicked', () => this.#updates.ask(this.page, state));
          row.add_suffix(button);
          row.activatableWidget = button;
        }
        group.add(row);
      }
      this.#content.add(group);
      this.#groups.push(group);
    }
    if (this.#groups.length === 0) {
      const none = new Adw.PreferencesGroup();
      none.add(
        new Adw.ActionRow({
          title: _('No agents found'),
          subtitle: _('Install Claude Code, OpenCode or Pi, then start Lotsman again.'),
          useMarkup: false,
        }),
      );
      this.#content.add(none);
      this.#groups.push(none);
    }
  }

  #checkedLine(): string {
    const at = this.#updates.checkedAt;
    if (at === null) return _('Not checked yet');
    const time = new Date(at).toLocaleString([], {
      day: 'numeric',
      month: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
    return fmt(_('Checked on {time}'), { time });
  }
}
