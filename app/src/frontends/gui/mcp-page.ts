/**
 * Preferences → "MCP servers" (ADR 0027): the person's global list, and what each agent brings itself.
 *
 * **Two groups, two rules.** *Your servers* are edited here: a switch (on for new chats), edit and
 * remove, and "Add server" in the header. *Servers of your agents* come from the agents' own config
 * and are only listed — Lotsman never writes another program's settings.
 *
 * **Which of the global servers a chat uses is chosen on its new-chat card**, before the first message;
 * this page decides which ones exist and whether they are offered at all.
 *
 * A credential never touches the settings file: the form's secret field goes straight to the keyring
 * (`mcp-keyring.ts`), and an empty field on an edit keeps the stored value.
 */

import { _, fmt } from '../../i18n.ts';
import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import type { AgentMcpEntry } from '../../core/agent-mcp.ts';
import {
  isHttp,
  isOverride,
  mergeGlobalMcp,
  parseGlobalMcp,
  type GlobalMcpEntry,
  type GlobalMcpHttp,
  type GlobalMcpServer,
  type GlobalMcpStdio,
  type MergedMcp,
} from '../../core/global-mcp.ts';
import type { McpSecrets } from './mcp-keyring.ts';

export interface McpPageActions {
  /** The person's own entries (`settings.json`): whole servers and `{name, enabled}` overrides. */
  readonly load: () => readonly GlobalMcpEntry[];
  /** What system packages bring; read-only. */
  readonly loadSystem: () => readonly GlobalMcpServer[];
  /** Persist the whole list; throws when the file cannot be written. */
  readonly save: (servers: readonly GlobalMcpEntry[]) => void;
  readonly secrets: McpSecrets;
  /** What the agents' own config files declare; never rejects. */
  readonly agentServers: () => Promise<readonly AgentMcpEntry[]>;
}

const REMOTE = 0;
const LOCAL = 1;

/** Keeps the order the list had, so a switch does not move a row. */
function byOrder(before: readonly GlobalMcpEntry[]): (a: GlobalMcpEntry, b: GlobalMcpEntry) => number {
  const index = (entry: GlobalMcpEntry) => before.findIndex((other) => other.name === entry.name);
  return (a, b) => index(a) - index(b);
}

function describe(server: GlobalMcpServer): string {
  if (isHttp(server)) {
    try {
      return new URL(server.url).host;
    } catch {
      return server.url;
    }
  }
  return server.command.split('/').pop() ?? server.command;
}

export class McpServersPage {
  readonly page: Adw.PreferencesPage;
  readonly #actions: McpPageActions;
  readonly #mine: Adw.PreferencesGroup;
  readonly #theirs: Adw.PreferencesGroup;
  #rows: Gtk.Widget[] = [];
  #agentRows: Gtk.Widget[] = [];

  constructor(actions: McpPageActions) {
    this.#actions = actions;
    this.page = new Adw.PreferencesPage({
      name: 'mcp',
      title: _('MCP servers'),
      iconName: 'application-x-addon-symbolic',
    });
    const add = new Gtk.Button({
      child: new Adw.ButtonContent({ iconName: 'list-add-symbolic', label: _('Add server') }),
      valign: Gtk.Align.CENTER,
      tooltipText: _('Add an MCP server for every agent'),
    });
    add.add_css_class('suggested-action');
    add.connect('clicked', () => this.#edit(null));
    this.#mine = new Adw.PreferencesGroup({
      title: _('Your servers'),
      description: _(
        'Available to every agent. You choose which ones a chat uses on its new-chat card, before the first message.',
      ),
      headerSuffix: add,
    });
    this.#theirs = new Adw.PreferencesGroup({
      title: _('Servers of your agents'),
      description: _('Set up in the agents themselves. Lotsman shows them here but never changes them.'),
    });
    this.page.add(this.#mine);
    this.page.add(this.#theirs);
    this.#renderMine();
    void this.#renderAgents();
  }

  /** The person's own entries. */
  #user(): readonly GlobalMcpEntry[] {
    try {
      return this.#actions.load();
    } catch {
      return [];
    }
  }

  #system(): readonly GlobalMcpServer[] {
    try {
      return this.#actions.loadSystem();
    } catch {
      return [];
    }
  }

  /** What is on offer: the system's, with the person's choices on top. */
  #merged(): MergedMcp[] {
    return mergeGlobalMcp(this.#system(), this.#user());
  }

  #renderMine(): void {
    for (const row of this.#rows) this.#mine.remove(row);
    const servers = this.#merged();
    this.#rows = servers.map((entry) => this.#row(entry));
    if (servers.length === 0) {
      const empty = new Adw.ActionRow({
        title: _('No servers yet'),
        subtitle: _('Add one, for example a remote server with its URL and API key.'),
        useMarkup: false,
      });
      empty.add_css_class('dim-label');
      this.#rows = [empty];
    }
    for (const row of this.#rows) this.#mine.add(row);
  }

  #row({ server, origin, shadowsSystem }: MergedMcp): Adw.SwitchRow {
    const row = new Adw.SwitchRow({
      title: server.name,
      subtitle:
        origin === 'system'
          ? `${describe(server)} · ${_('from the system')}`
          : shadowsSystem
            ? `${describe(server)} · ${_('replaces the system entry')}`
            : describe(server),
      useMarkup: false,
      active: server.enabled !== false,
    });
    row.add_prefix(
      new Gtk.Image({
        iconName: isHttp(server) ? 'network-server-symbolic' : 'utilities-terminal-symbolic',
        accessibleRole: Gtk.AccessibleRole.PRESENTATION,
      }),
    );
    const edit = new Gtk.Button({
      iconName: 'document-edit-symbolic',
      valign: Gtk.Align.CENTER,
      tooltipText: fmt(_('Edit {name}'), { name: server.name }),
    });
    edit.add_css_class('flat');
    edit.connect('clicked', () => this.#edit(server));
    row.add_suffix(edit);
    // A system server cannot be removed here (a package owns it); its switch and a copy of it can change.
    if (origin === 'user') {
      const remove = new Gtk.Button({
        iconName: shadowsSystem ? 'edit-undo-symbolic' : 'user-trash-symbolic',
        valign: Gtk.Align.CENTER,
        tooltipText: shadowsSystem
          ? fmt(_('Use the system version of {name}'), { name: server.name })
          : fmt(_('Remove {name}'), { name: server.name }),
      });
      remove.add_css_class('flat');
      remove.connect('clicked', () => this.#confirmRemove(server, shadowsSystem));
      row.add_suffix(remove);
    }
    row.connect('notify::active', () => {
      const rest = this.#user().filter((entry) => entry.name !== server.name);
      const own = this.#user().find((entry) => entry.name === server.name && !isOverride(entry));
      if (origin === 'system') {
        // Off is a note, on is no note at all: the system's own default applies again.
        this.#write(row.active ? rest : [...rest, { name: server.name, enabled: false }]);
      } else if (own) {
        this.#write([...rest, { ...own, enabled: row.active }].sort(byOrder(this.#user())));
      }
    });
    return row;
  }

  async #renderAgents(): Promise<void> {
    const entries = await this.#actions.agentServers().catch(() => []);
    for (const row of this.#agentRows) this.#theirs.remove(row);
    this.#agentRows = entries.map((entry) => {
      const row = new Adw.ActionRow({
        title: entry.name,
        subtitle: [entry.agent, entry.where].filter((part) => part !== '').join(' · '),
        useMarkup: false,
      });
      row.add_prefix(
        new Gtk.Image({
          iconName: 'application-x-addon-symbolic',
          accessibleRole: Gtk.AccessibleRole.PRESENTATION,
        }),
      );
      if (!entry.enabled) row.add_suffix(new Gtk.Label({ label: _('off'), cssClasses: ['dim-label'] }));
      return row;
    });
    if (this.#agentRows.length === 0) {
      const none = new Adw.ActionRow({ title: _('None found'), useMarkup: false });
      none.add_css_class('dim-label');
      this.#agentRows = [none];
    }
    for (const row of this.#agentRows) this.#theirs.add(row);
  }

  #write(servers: readonly GlobalMcpEntry[]): boolean {
    try {
      this.#actions.save(servers);
      return true;
    } catch (error) {
      this.#toast(
        fmt(_('Could not save your choice: {reason}'), {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    }
  }

  #toast(text: string): void {
    const root = this.page.get_ancestor(Adw.PreferencesDialog.$gtype);
    if (root instanceof Adw.PreferencesDialog) root.add_toast(new Adw.Toast({ title: text }));
  }

  #confirmRemove(server: GlobalMcpServer, shadowsSystem: boolean): void {
    const dialog = new Adw.AlertDialog({
      heading: shadowsSystem
        ? fmt(_('Use the system version of {name}?'), { name: server.name })
        : fmt(_('Remove {name}?'), { name: server.name }),
      body: shadowsSystem
        ? _('Your own entry is deleted and the one from the system applies again.')
        : _('Chats that have started keep it. New chats will not offer it, and its stored key is deleted.'),
    });
    dialog.add_response('cancel', _('Cancel'));
    dialog.add_response('remove', shadowsSystem ? _('Use system version') : _('Remove'));
    dialog.set_response_appearance('remove', Adw.ResponseAppearance.DESTRUCTIVE);
    dialog.set_default_response('cancel');
    dialog.set_close_response('cancel');
    dialog.connect('response', (_d, response: string) => {
      if (response !== 'remove') return;
      const rest = this.#user().filter((other) => other.name !== server.name);
      if (!this.#write(rest)) return;
      if (isHttp(server) && !shadowsSystem)
        for (const header of server.secretHeaders ?? [])
          void this.#actions.secrets.clear(server.name, header).catch(() => undefined);
      this.#renderMine();
    });
    dialog.present(this.page);
  }

  /** The form, for a new server (`existing` null) or an edit; the name is fixed once saved. */
  #edit(existing: GlobalMcpServer | null): void {
    const dialog = new Adw.Dialog({
      title: existing ? fmt(_('Edit {name}'), { name: existing.name }) : _('Add MCP server'),
      contentWidth: 440,
    });
    const view = new Adw.ToolbarView();
    const header = new Adw.HeaderBar({ showEndTitleButtons: false, showStartTitleButtons: false });
    const cancel = new Gtk.Button({ label: _('Cancel') });
    const save = new Gtk.Button({ label: existing ? _('Save') : _('Add') });
    save.add_css_class('suggested-action');
    header.pack_start(cancel);
    header.pack_end(save);
    view.add_top_bar(header);

    const name = new Adw.EntryRow({ title: _('Name'), text: existing?.name ?? '' });
    if (existing) name.sensitive = false;
    const kind = new Adw.ComboRow({
      title: _('Kind'),
      model: new Gtk.StringList({ strings: [_('Remote (URL)'), _('Local (command)')] }),
      selected: existing && !isHttp(existing) ? LOCAL : REMOTE,
    });
    const http = existing && isHttp(existing) ? existing : null;
    const stdio = existing && !isHttp(existing) ? existing : null;
    const url = new Adw.EntryRow({ title: _('URL'), text: http?.url ?? '' });
    const headerName = new Adw.EntryRow({
      title: _('Key header (e.g. xi-api-key)'),
      text: http?.secretHeaders?.[0] ?? '',
    });
    const secret = new Adw.PasswordEntryRow({
      title: existing ? _('API key (empty keeps the stored one)') : _('API key'),
    });
    const command = new Adw.EntryRow({ title: _('Command'), text: stdio?.command ?? '' });
    const args = new Adw.EntryRow({ title: _('Arguments'), text: stdio?.args.join(' ') ?? '' });

    const identity = new Adw.PreferencesGroup();
    identity.add(name);
    identity.add(kind);
    const remote = new Adw.PreferencesGroup({
      description: _('The key is kept in your desktop keyring, never in a file.'),
    });
    remote.add(url);
    remote.add(headerName);
    remote.add(secret);
    const local = new Adw.PreferencesGroup();
    local.add(command);
    local.add(args);
    const problem = new Gtk.Label({ wrap: true, xalign: 0, visible: false, useMarkup: false });
    problem.add_css_class('error');

    const sync = () => {
      remote.visible = kind.selected === REMOTE;
      local.visible = kind.selected === LOCAL;
    };
    kind.connect('notify::selected', sync);
    sync();

    const box = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 18,
      marginTop: 12,
      marginBottom: 24,
      marginStart: 12,
      marginEnd: 12,
    });
    box.append(identity);
    box.append(remote);
    box.append(local);
    box.append(problem);
    view.content = new Gtk.ScrolledWindow({
      child: box,
      hscrollbarPolicy: Gtk.PolicyType.NEVER,
      propagateNaturalHeight: true,
    });
    dialog.child = view;
    dialog.defaultWidget = save;

    cancel.connect('clicked', () => dialog.close());
    save.connect('clicked', () => {
      const fail = (text: string) => {
        problem.label = text;
        problem.visible = true;
      };
      const enabled = existing?.enabled === false ? { enabled: false } : {};
      const header = headerName.get_text().trim();
      const candidate: GlobalMcpHttp | GlobalMcpStdio =
        kind.selected === REMOTE
          ? {
              name: name.get_text().trim(),
              url: url.get_text().trim(),
              ...(http?.headers ? { headers: http.headers } : {}),
              ...(header !== '' ? { secretHeaders: [header] } : {}),
              ...enabled,
            }
          : {
              name: name.get_text().trim(),
              command: command.get_text().trim(),
              args: args.get_text().trim().split(/\s+/).filter(Boolean),
              ...(stdio?.env ? { env: stdio.env } : {}),
              ...enabled,
            };
      // A name is taken by another server, whether the person's own or the system's; an edit of one's own
      // (or of a system server, which saves a copy that replaces it) keeps its name.
      const others = this.#user().filter((entry) => entry.name !== existing?.name);
      const taken = [...others.filter((entry) => !isOverride(entry)), ...this.#system()];
      if (
        taken.some((server) => server.name === candidate.name) &&
        !(existing && existing.name === candidate.name)
      )
        return fail(fmt(_('There is already a server called {name}.'), { name: candidate.name }));
      const checked = parseGlobalMcp([candidate]);
      if (typeof checked === 'string') return fail(checked);
      const key = secret.get_text();
      if (isHttp(candidate) && header !== '' && key === '' && !(http?.secretHeaders ?? []).includes(header))
        return fail(_('Enter the key for this header, or leave the header empty.'));
      void (async () => {
        try {
          if (isHttp(candidate)) {
            if (key !== '' && header !== '') await this.#actions.secrets.store(candidate.name, header, key);
            for (const old of http?.secretHeaders ?? [])
              if (!(candidate.secretHeaders ?? []).includes(old))
                await this.#actions.secrets.clear(candidate.name, old).catch(() => undefined);
          }
        } catch (error) {
          return fail(
            fmt(_('Could not store the key in the keyring: {reason}'), {
              reason: error instanceof Error ? error.message : String(error),
            }),
          );
        }
        // Replace in place when the person already had an entry of this name; otherwise append.
        const had = this.#user().some((entry) => entry.name === candidate.name && !isOverride(entry));
        const next = had
          ? this.#user().map((entry) =>
              entry.name === candidate.name && !isOverride(entry) ? candidate : entry,
            )
          : [
              ...this.#user().filter((entry) => entry.name !== candidate.name || !isOverride(entry)),
              candidate,
            ];
        if (!this.#write(next)) return;
        this.#renderMine();
        dialog.close();
      })();
    });
    dialog.present(this.page);
  }
}
