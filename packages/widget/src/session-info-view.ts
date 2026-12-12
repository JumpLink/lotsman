/**
 * "Session info": every MCP server this conversation runs with, and — once connected — the tools
 * each one offers. Read-only; `config-row.ts`'s "More options" is where a server is switched off.
 *
 * **Connects only once this page is on screen, and once.** `describeSessionServers`
 * (`@lotsman/core`) is the one place lotsman actively reaches a server instead of only forwarding
 * it unread (AGENTS.md: "MCP is passed through, not known"). The first `map` starts it, so a page
 * nobody opens starts nothing; switching to another page and back does not start every server a
 * second time. A host builds a fresh page per dialog, which is what makes reopening a fresh answer.
 *
 * **Closing the dialog ends what is still running.** The page finds the `Adw.Dialog` it sits in
 * when it is mapped and aborts on its `closed`; rows that had no answer by then are asked again on
 * the next `map`. Core's deadline bounds a page whose host has no such dialog.
 *
 * **A row opens a subpage, not a second dialog.** Inside an `Adw.PreferencesDialog` the tools are
 * pushed with `push_subpage`, so at phone width there is one sheet with a back button rather than
 * a sheet on a sheet. Only a host without that dialog gets an `Adw.Dialog` of its own.
 *
 * **Every label is `useMarkup: false`.** The server name, the error text and the tool names all
 * come from outside lotsman.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import { _, describeSessionServers, type McpServer, type McpServerTools } from '@lotsman/core';

import { sessionInfoRow, toolRow, type SessionInfoRow } from './session-info-line.ts';

const WARNING_ICON = 'dialog-warning-symbolic';
const CHEVRON_ICON = 'go-next-symbolic';
const DETAIL_DIALOG_WIDTH_PX = 420;

export class SessionInfoPage {
  readonly page: Adw.PreferencesPage;
  readonly #group: Adw.PreferencesGroup;
  readonly #servers: readonly McpServer[];
  /** One row per server, same order; `#shown` is what each one currently says. */
  readonly #rows: Adw.ActionRow[] = [];
  readonly #shown: (SessionInfoRow | null)[] = [];
  /**
   * By position, not by name: nothing stops two servers from sharing a name, and a result filed
   * under the name would answer for both.
   */
  readonly #results = new Map<number, McpServerTools>();
  /** The run in flight, if any; aborting it closes every connection it still holds. */
  #run: AbortController | null = null;
  /** The dialog whose `closed` is already connected, so a second `map` does not connect it twice. */
  #host: Adw.Dialog | null = null;
  readonly #suffixes = new Map<Adw.ActionRow, Gtk.Widget>();

  constructor(servers: readonly McpServer[]) {
    this.#servers = servers;
    this.page = new Adw.PreferencesPage({
      name: 'session-info',
      title: _('Session info'),
      iconName: 'network-server-symbolic',
    });
    this.#group = new Adw.PreferencesGroup({
      title: _('MCP servers'),
      description:
        servers.length === 0
          ? _('This conversation has no MCP servers.')
          : _('The tools each server offers, read from the server itself.'),
    });
    this.page.add(this.#group);
    servers.forEach((server, index) => {
      const row = new Adw.ActionRow({ title: server.name, useMarkup: false });
      row.connect('activated', () => this.#open(index));
      this.#group.add(row);
      this.#rows.push(row);
      this.#shown.push(null);
      this.#update(index);
    });
    this.page.connect('map', () => this.#onMap());
  }

  #onMap(): void {
    const host = this.page.get_ancestor(Adw.Dialog.$gtype) as Adw.Dialog | null;
    if (host && host !== this.#host) {
      this.#host = host;
      host.connect('closed', () => this.#stop());
    }
    if (this.#run === null) this.#start();
  }

  /** Ask every server that has no answer yet. */
  #start(): void {
    const pending = this.#servers.map((_server, index) => index).filter((index) => !this.#results.has(index));
    if (pending.length === 0) return;
    const run = new AbortController();
    this.#run = run;
    const promises = describeSessionServers(
      pending.map((index) => this.#servers[index]!),
      { signal: run.signal },
    );
    let open = pending.length;
    pending.forEach((index, position) => {
      void promises[position]!.then((result) => {
        if (this.#run !== run) return;
        open -= 1;
        if (open === 0) this.#run = null;
        // A cancelled server has no answer; leaving it out is what gets it asked again.
        if (result.failure === 'cancelled') return;
        this.#results.set(index, result);
        this.#update(index);
      });
    });
  }

  #stop(): void {
    this.#run?.abort();
    this.#run = null;
  }

  /**
   * Open what the first row called `name` leads to — `true` once there is something to show. For
   * `LOTSMAN_APP_SESSION_INFO_SERVER`: the devtools plane cannot press a row any more than it can
   * a combo box (`hooks.ts`).
   */
  openServer(name: string): boolean {
    return this.#open(this.#servers.findIndex((server) => server.name === name));
  }

  #open(index: number): boolean {
    const server = this.#servers[index];
    const result = this.#results.get(index);
    if (!server || !result || !sessionInfoRow(server.name, result).tappable) return false;
    this.#openDetail(server.name, result);
    return true;
  }

  /**
   * Bring one row in line with its server's answer. The row itself stays — rebuilding the list on
   * every answer would take the keyboard focus and a screen reader's place away with it — only its
   * subtitle and its one suffix change.
   */
  #update(index: number): void {
    const row = this.#rows[index]!;
    const view = sessionInfoRow(this.#servers[index]!.name, this.#results.get(index) ?? null);
    const before = this.#shown[index];
    if (before && before.subtitle === view.subtitle && before.tone === view.tone) return;
    this.#shown[index] = view;
    row.subtitle = view.subtitle;
    row.activatable = view.tappable;
    const old = this.#suffixes.get(row);
    if (old) row.remove(old);
    const suffix = this.#suffix(view);
    if (suffix) {
      row.add_suffix(suffix);
      this.#suffixes.set(row, suffix);
    } else {
      this.#suffixes.delete(row);
    }
  }

  #suffix(view: SessionInfoRow): Gtk.Widget | null {
    if (view.tone === 'loading') return new Gtk.Spinner({ spinning: true });
    const box = new Gtk.Box({ spacing: 6 });
    if (view.tone === 'error') {
      box.append(new Gtk.Image({ iconName: WARNING_ICON, cssClasses: ['warning'] }));
    }
    if (view.tappable) {
      box.append(new Gtk.Image({ iconName: CHEVRON_ICON, cssClasses: ['dim-label'] }));
    }
    return box.get_first_child() ? box : null;
  }

  /** The tools of a server that answered, or the reason of one that did not. */
  #detail(result: McpServerTools): Adw.PreferencesPage {
    const group = new Adw.PreferencesGroup();
    if (result.state === 'error') {
      group.title = _('What the connection reported');
      group.add(
        new Adw.ActionRow({
          title: result.error ?? '',
          useMarkup: false,
          titleLines: 0,
          titleSelectable: true,
        }),
      );
    } else {
      group.title = _('Tools');
      for (const tool of result.tools) {
        const view = toolRow(tool);
        group.add(new Adw.ActionRow({ title: view.title, subtitle: view.subtitle, useMarkup: false }));
      }
    }
    const page = new Adw.PreferencesPage();
    page.add(group);
    return page;
  }

  #openDetail(name: string, result: McpServerTools): void {
    const toolbar = new Adw.ToolbarView();
    toolbar.add_top_bar(new Adw.HeaderBar());
    toolbar.set_content(this.#detail(result));
    const host = this.page.get_ancestor(Adw.PreferencesDialog.$gtype) as Adw.PreferencesDialog | null;
    if (host) {
      host.push_subpage(new Adw.NavigationPage({ child: toolbar, title: name }));
      return;
    }
    new Adw.Dialog({ title: name, contentWidth: DETAIL_DIALOG_WIDTH_PX, child: toolbar }).present(this.page);
  }
}
