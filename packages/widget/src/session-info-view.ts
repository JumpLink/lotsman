/**
 * "Session info": every MCP server this conversation runs with, and — once connected — the tools
 * each one offers. Read-only; `config-row.ts`'s "More options" is where a server is switched off.
 *
 * **Connects only while this page is open.** `describeSessionServers` (`@lotsman/core`) is the one
 * place lotsman actively reaches a server instead of only forwarding it unread (AGENTS.md: "MCP is
 * passed through, not known") — `map` starts it, so a page nobody opens starts nothing, and a
 * person who opens it twice gets two fresh answers rather than a stale one.
 *
 * **Every label is `useMarkup: false`.** The server name, the error text and the tool names all
 * come from outside lotsman.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { _, describeSessionServers, type McpServer, type McpServerTools } from '@lotsman/core';

import { sessionInfoRow, toolDetail } from './session-info-line.ts';

const WARNING_ICON = 'dialog-warning-symbolic';
const CHEVRON_ICON = 'go-next-symbolic';
const TOOLS_DIALOG_WIDTH_PX = 420;

export class SessionInfoPage {
  readonly page: Adw.PreferencesPage;
  readonly #group: Adw.PreferencesGroup;
  readonly #servers: readonly McpServer[];
  #rows: Adw.ActionRow[] = [];
  #results = new Map<string, McpServerTools>();
  /** Bumped on every `#start()`, so a stale promise from a closed-and-reopened page cannot write a
   * result into the row set the page is showing now. */
  #generation = 0;

  constructor(servers: readonly McpServer[]) {
    this.#servers = servers;
    this.page = new Adw.PreferencesPage({
      name: 'session-info',
      title: _('Session info'),
      iconName: 'dialog-information-symbolic',
    });
    this.#group = new Adw.PreferencesGroup({
      title: _('MCP servers'),
      description:
        servers.length === 0
          ? _('This conversation has no MCP servers.')
          : _('The tools each server offers, read from the server itself.'),
    });
    this.page.add(this.#group);
    this.page.connect('map', () => this.#start());
  }

  #start(): void {
    this.#generation += 1;
    const generation = this.#generation;
    this.#results = new Map();
    this.#render();
    const promises = describeSessionServers(this.#servers);
    this.#servers.forEach((server, index) => {
      void promises[index]!.then((result) => {
        if (generation !== this.#generation) return;
        this.#results.set(server.name, result);
        this.#render();
      });
    });
  }

  /**
   * Push the tools sub-dialog for `name` — `true` once there is something to show. Used by the
   * row's own tap and by `LOTSMAN_APP_SESSION_INFO_SERVER`: the devtools plane cannot press a row
   * any more than it can a combo box (`hooks.ts`).
   */
  openServer(name: string): boolean {
    const result = this.#results.get(name);
    if (!result || result.state !== 'ok' || result.tools.length === 0) return false;
    this.#openTools(name, result);
    return true;
  }

  #render(): void {
    for (const row of this.#rows) this.#group.remove(row);
    this.#rows = [];
    for (const server of this.#servers) {
      const result = this.#results.get(server.name) ?? null;
      const view = sessionInfoRow(server.name, result);
      const row = new Adw.ActionRow({
        title: view.title,
        subtitle: view.subtitle,
        useMarkup: false,
        activatable: view.tappable,
      });
      if (view.tone === 'loading') row.add_suffix(new Gtk.Spinner({ spinning: true }));
      if (view.tone === 'error') row.add_suffix(new Gtk.Image({ iconName: WARNING_ICON }));
      if (view.tappable) {
        row.add_suffix(new Gtk.Image({ iconName: CHEVRON_ICON }));
        row.connect('activated', () => this.openServer(server.name));
      }
      this.#group.add(row);
      this.#rows.push(row);
    }
  }

  /** The same dialog shape `provider-settings.ts`'s "Add a custom provider" form uses. */
  #openTools(name: string, result: McpServerTools): void {
    const dialog = new Adw.Dialog({ title: name, contentWidth: TOOLS_DIALOG_WIDTH_PX });
    const list = new Gtk.ListBox({ selectionMode: Gtk.SelectionMode.NONE, cssClasses: ['boxed-list'] });
    for (const tool of result.tools)
      list.append(new Adw.ActionRow({ title: toolDetail(tool), useMarkup: false }));
    const content = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      marginTop: 18,
      marginBottom: 18,
      marginStart: 18,
      marginEnd: 18,
    });
    content.append(list);
    const toolbar = new Adw.ToolbarView();
    toolbar.add_top_bar(new Adw.HeaderBar());
    toolbar.set_content(content);
    dialog.set_child(toolbar);
    dialog.present(this.page);
  }
}
