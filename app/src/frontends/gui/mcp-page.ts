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
import GLib from '@girs/glib-2.0';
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
  /** Browser sign-in for servers that want a login instead of a key (ADR 0027 point 7). */
  readonly oauth: {
    signedIn(name: string): Promise<boolean>;
    /** Opens the browser and resolves when the person has signed in; rejects with a sentence. */
    signIn(name: string, url: string): Promise<void>;
    signOut(name: string): Promise<void>;
    /** What the server at this address wants, found by asking it; never rejects. */
    detect(url: string): Promise<'none' | 'oauth' | 'key' | 'unreachable'>;
  };
  /** What the agents' own config files declare; never rejects. */
  readonly agentServers: () => Promise<readonly AgentMcpEntry[]>;
}

const REMOTE = 0;
const LOCAL = 1;

const AUTH_NONE = 0;
const AUTH_KEY = 1;
const AUTH_BROWSER = 2;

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
      if (isHttp(server) && !shadowsSystem && server.auth === 'oauth')
        void this.#actions.oauth.signOut(server.name).catch(() => undefined);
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

    const auth = new Adw.ComboRow({
      title: _('Sign-in'),
      model: new Gtk.StringList({ strings: [_('None'), _('API key'), _('Browser')] }),
      selected:
        http?.auth === 'oauth' ? AUTH_BROWSER : (http?.secretHeaders?.length ?? 0) > 0 ? AUTH_KEY : AUTH_NONE,
    });
    // The server tells what it wants: ask it once the address stops changing, unless the person chose.
    let chosen = existing !== null;
    let detectTimer = 0;
    let detectSeq = 0;
    auth.connect('notify::selected', () => {
      if (!detecting) chosen = true;
    });
    let detecting = false;
    const detect = () => {
      const address = url.get_text().trim();
      const seq = ++detectSeq;
      if (chosen || !/^https?:\/\/[^/]+/.test(address)) return;
      auth.subtitle = _('Checking what the server needs…');
      void this.#actions.oauth.detect(address).then((found) => {
        if (seq !== detectSeq || chosen) return;
        detecting = true;
        auth.subtitle =
          found === 'oauth'
            ? _('The server wants a browser sign-in.')
            : found === 'key'
              ? _('The server wants a key. Enter the header it expects.')
              : found === 'none'
                ? _('The server needs no sign-in.')
                : _('The server could not be reached; choose by hand.');
        if (found !== 'unreachable')
          auth.selected = found === 'oauth' ? AUTH_BROWSER : found === 'key' ? AUTH_KEY : AUTH_NONE;
        detecting = false;
      });
    };
    url.connect('notify::text', () => {
      if (detectTimer) GLib.source_remove(detectTimer);
      detectTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
        detectTimer = 0;
        detect();
        return GLib.SOURCE_REMOVE;
      });
    });
    // Browser sign-in: the status of the stored tokens, and the button that opens the browser.
    let signed = false;
    // Tokens stored by this dialog; if it closes unsaved, a new server must not leave them in the keyring.
    let signedHere = false;
    let saved = false;
    const account = new Adw.ActionRow({ title: _('Browser sign-in'), subtitle: _('Not signed in') });
    const signIn = new Gtk.Button({ label: _('Sign in'), valign: Gtk.Align.CENTER });
    account.add_suffix(signIn);
    const showSigned = (value: boolean) => {
      signed = value;
      account.subtitle = value ? _('Signed in') : _('Not signed in');
      signIn.label = value ? _('Sign in again') : _('Sign in');
    };
    if (http?.auth === 'oauth')
      void this.#actions.oauth.signedIn(http.name).then(showSigned, () => undefined);
    url.connect('notify::text', () => {
      // The tokens belong to one address; another address needs its own sign-in.
      if (signed && url.get_text().trim() !== http?.url) showSigned(false);
    });

    const identity = new Adw.PreferencesGroup();
    identity.add(name);
    identity.add(kind);
    const remote = new Adw.PreferencesGroup({
      description: _('Keys and sign-ins are kept in your desktop keyring, never in a file.'),
    });
    remote.add(url);
    remote.add(auth);
    remote.add(headerName);
    remote.add(secret);
    remote.add(account);
    const local = new Adw.PreferencesGroup();
    local.add(command);
    local.add(args);
    const problem = new Gtk.Label({ wrap: true, xalign: 0, visible: false, useMarkup: false });
    problem.add_css_class('error');
    const showProblem = (text: string) => {
      problem.label = text;
      problem.visible = true;
    };

    signIn.connect('clicked', () => {
      const given = name.get_text().trim();
      const address = url.get_text().trim();
      const checked = parseGlobalMcp([{ name: given, url: address, auth: 'oauth' }]);
      if (typeof checked === 'string') return showProblem(checked);
      problem.visible = false;
      signIn.sensitive = false;
      account.subtitle = _('Waiting for the browser…');
      this.#actions.oauth
        .signIn(given, address)
        .then(
          () => {
            showSigned(true);
            signedHere = true;
          },
          (error: unknown) => {
            showSigned(false);
            showProblem(
              fmt(_('Sign-in failed: {reason}'), {
                reason: error instanceof Error ? error.message : String(error),
              }),
            );
          },
        )
        .finally(() => {
          signIn.sensitive = true;
        });
    });

    const sync = () => {
      remote.visible = kind.selected === REMOTE;
      local.visible = kind.selected === LOCAL;
      headerName.visible = secret.visible = auth.selected === AUTH_KEY;
      account.visible = auth.selected === AUTH_BROWSER;
    };
    kind.connect('notify::selected', sync);
    auth.connect('notify::selected', sync);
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
      const header = auth.selected === AUTH_KEY ? headerName.get_text().trim() : '';
      const browser = kind.selected === REMOTE && auth.selected === AUTH_BROWSER;
      if (browser && !signed) return fail(_('Sign in first, then save.'));
      const candidate: GlobalMcpHttp | GlobalMcpStdio =
        kind.selected === REMOTE
          ? {
              name: name.get_text().trim(),
              url: url.get_text().trim(),
              ...(http?.headers ? { headers: http.headers } : {}),
              ...(header !== '' ? { secretHeaders: [header] } : {}),
              ...(browser ? { auth: 'oauth' as const } : {}),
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
            // Leaving browser sign-in (or changing the address) forgets the tokens of the old one.
            if (http?.auth === 'oauth' && !browser)
              await this.#actions.oauth.signOut(candidate.name).catch(() => undefined);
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
        saved = true;
        this.#renderMine();
        dialog.close();
      })();
    });
    dialog.connect('closed', () => {
      if (detectTimer) GLib.source_remove(detectTimer);
      detectSeq++;
      if (signedHere && !saved && http?.auth !== 'oauth')
        void this.#actions.oauth.signOut(name.get_text().trim()).catch(() => undefined);
    });
    dialog.present(this.page);
  }
}
