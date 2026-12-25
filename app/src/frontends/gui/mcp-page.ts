/**
 * Preferences → "MCP servers" (ADR 0027): the person's global list, and what each agent brings itself.
 *
 * **Two groups, two rules.** *Your servers* are edited here. The switch on a server's row says whether **new
 * sessions start with it** (ADR 0052); the row opens for the rest: offered at all, edit, remove. *Servers of
 * your agents* come from the agents' own config: Lotsman never writes another program's settings, so there is
 * one switch per agent, whether its sessions start them at all. A name that is in both lists follows the
 * first one.
 *
 * **Which of the global servers one chat uses is chosen on its new-chat card**, or later in the chat; this
 * page decides which ones exist and which are on without asking.
 *
 * A credential never touches the settings file: the form's secret field goes straight to the keyring
 * (`mcp-keyring.ts`), and an empty field on an edit keeps the stored value.
 */

import { _, fmt } from '../../i18n.ts';
import GLib from '@girs/glib-2.0';
import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import type { AgentMcpEntry } from '@lotsman/core';
import {
  isHttp,
  isOverride,
  mergeGlobalMcp,
  parseGlobalMcp,
  startsOn,
  withMcpSwitch,
  withOnlyLotsman,
  type GlobalMcpEntry,
  type GlobalMcpHttp,
  type GlobalMcpServer,
  type GlobalMcpStdio,
  type MergedMcp,
} from '../../core/global-mcp.ts';
import type { McpSecrets } from './mcp-keyring.ts';

/** An agent here and what its own files name. */
export interface OwnServersOfAgent {
  readonly id: string;
  readonly label: string;
  /** Whether its sessions start them. */
  readonly on: boolean;
  /** Why nobody can switch them here, in one short sentence; `null` when it works. */
  readonly why: string | null;
  readonly servers: readonly AgentMcpEntry[];
}

export interface McpPageActions {
  /** The person's own entries (`settings.json`): whole servers and `{name, enabled}` overrides. */
  readonly load: () => readonly GlobalMcpEntry[];
  /** What system packages bring; read-only. */
  readonly loadSystem: () => readonly GlobalMcpServer[];
  /** The switches over the agents' own servers that are stored, by agent id; one that is absent is on. */
  readonly loadAgents: () => Readonly<Record<string, boolean>>;
  /** Persist the whole list, and those switches when given; throws when the file cannot be written. */
  readonly save: (servers: readonly GlobalMcpEntry[], agents?: Readonly<Record<string, boolean>>) => void;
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
  readonly agentServers: () => Promise<readonly OwnServersOfAgent[]>;
}

const REMOTE = 0;
const LOCAL = 1;

const AUTH_NONE = 0;
const AUTH_KEY = 1;
const AUTH_BROWSER = 2;

/** One short line on what new sessions do with a server. */
function stateLine(server: GlobalMcpServer): string {
  if (server.enabled === false) return _('Not offered');
  return startsOn(server) ? _('On in new sessions') : _('Only when switched on');
}

/** A folder as a person reads it: the home folder as `~`. */
function shortFolder(folder: string): string {
  const home = GLib.get_home_dir();
  return folder === home || folder.startsWith(`${home}/`) ? `~${folder.slice(home.length)}` : folder;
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
  readonly #add: Adw.ButtonRow;
  /** The one tap, in a group of its own under the list it changes. */
  readonly #onlyLotsman: Adw.PreferencesGroup;
  readonly #theirs: Adw.PreferencesGroup;
  #rows: Gtk.Widget[] = [];
  #agentRows: Gtk.Widget[] = [];
  /** The agents shown whose own servers can be switched. */
  #switchable: readonly string[] = [];

  constructor(actions: McpPageActions) {
    this.#actions = actions;
    this.page = new Adw.PreferencesPage({
      name: 'mcp',
      title: _('MCP servers'),
      iconName: 'application-x-addon-symbolic',
    });
    this.#add = new Adw.ButtonRow({
      title: _('Add server'),
      startIconName: 'list-add-symbolic',
      tooltipText: _('Add an MCP server for every agent'),
    });
    this.#add.connect('activated', () => this.#edit(null));
    this.#mine = new Adw.PreferencesGroup({
      title: _('Your servers'),
      description: _(
        'A server that is on starts with every new session and uses memory there. Switch the others on in a chat when you need them.',
      ),
    });
    this.#theirs = new Adw.PreferencesGroup({
      title: _('Servers of your agents'),
      description: _(
        'Set up in the agents themselves; Lotsman never changes their files. Plugins and connectors from the agent’s account belong to them too, but cannot be listed here.',
      ),
    });
    // One tap for the whole list; "Undo" in the toast puts the list back as it was.
    const only = new Adw.ButtonRow({ title: _('Only Lotsman by Default') });
    this.#onlyLotsman = new Adw.PreferencesGroup();
    this.#onlyLotsman.add(only);
    only.connect('activated', () => {
      const before = this.#user();
      const agents = this.#agents();
      const off = Object.fromEntries(this.#switchable.map((id) => [id, false]));
      if (!this.#write(withOnlyLotsman(this.#system(), before), { ...agents, ...off })) return;
      this.#render();
      this.#toast(_('Only Lotsman on'), {
        label: _('Undo'),
        run: () => {
          if (this.#write(before, agents)) this.#render();
        },
      });
    });
    this.page.add(this.#mine);
    this.page.add(this.#onlyLotsman);
    this.page.add(this.#theirs);
    this.#render();
  }

  #render(): void {
    this.#renderMine();
    void this.#renderAgents();
  }

  #agents(): Readonly<Record<string, boolean>> {
    try {
      return this.#actions.loadAgents();
    } catch {
      return {};
    }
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
    this.#rows = [this.#ownRow(), ...servers.map((entry) => this.#row(entry)), this.#add];
    this.#showOnlyLotsman();
    if (servers.length === 0) {
      const empty = new Adw.ActionRow({
        title: _('No servers yet'),
        subtitle: _('Add one, for example a remote server with its URL and API key.'),
        useMarkup: false,
      });
      empty.add_css_class('dim-label');
      this.#rows = [this.#ownRow(), empty, this.#add];
    }
    for (const row of this.#rows) this.#mine.add(row);
  }

  /** Nothing to do once nothing but Lotsman's own server is on by default: then the button is not there. */
  #showOnlyLotsman(): void {
    const agents = this.#agents();
    this.#onlyLotsman.visible =
      this.#merged().some(({ server }) => startsOn(server)) ||
      this.#switchable.some((id) => agents[id] !== false);
  }

  /** Lotsman's own server: always on, and listed so the page says what every session has. */
  #ownRow(): Adw.ActionRow {
    const row = new Adw.ActionRow({
      title: 'Lotsman',
      subtitle: _('Lotsman itself · On in new sessions'),
      useMarkup: false,
    });
    row.add_prefix(
      new Gtk.Image({
        iconName: 'application-x-addon-symbolic',
        accessibleRole: Gtk.AccessibleRole.PRESENTATION,
      }),
    );
    return row;
  }

  #row({ server, origin, shadowsSystem }: MergedMcp): Adw.ExpanderRow {
    let current = server;
    const from =
      origin === 'system'
        ? _('from the system')
        : shadowsSystem
          ? _('replaces the system entry')
          : describe(server);
    const row = new Adw.ExpanderRow({ title: server.name, useMarkup: false });
    row.add_prefix(
      new Gtk.Image({
        iconName: isHttp(server) ? 'network-server-symbolic' : 'utilities-terminal-symbolic',
        accessibleRole: Gtk.AccessibleRole.PRESENTATION,
      }),
    );
    const starts = new Gtk.Switch({
      valign: Gtk.Align.CENTER,
      tooltipText: fmt(_('Start new sessions with {name}'), { name: server.name }),
    });
    starts.update_property(
      [Gtk.AccessibleProperty.LABEL],
      [fmt(_('Start new sessions with {name}'), { name: server.name })],
    );
    row.add_suffix(starts);
    const offered = new Adw.SwitchRow({
      title: _('Offer in Chats'),
      subtitle: _('Off keeps the entry here and shows it in no chat.'),
    });
    row.add_row(offered);

    let showing = false;
    const show = (): void => {
      showing = true;
      row.subtitle = `${stateLine(current)} · ${from}`;
      starts.active = startsOn(current);
      starts.sensitive = current.enabled !== false;
      offered.active = current.enabled !== false;
      showing = false;
    };
    const change = (what: { enabled?: boolean; defaultOn?: boolean }): void => {
      if (showing) return;
      if (this.#write(withMcpSwitch(this.#system(), this.#user(), server.name, what)))
        current = { ...current, ...what };
      // Also after a failed write: the switches show what is stored.
      show();
      this.#showOnlyLotsman();
    };
    show();
    starts.connect('notify::active', () => change({ defaultOn: starts.active }));
    offered.connect('notify::active', () => change({ enabled: offered.active }));

    const edit = new Adw.ButtonRow({ title: _('Edit…'), startIconName: 'document-edit-symbolic' });
    edit.connect('activated', () => this.#edit(current));
    row.add_row(edit);
    // A system server cannot be removed here (a package owns it); its switches and a copy of it can change.
    if (origin === 'user') {
      const remove = new Adw.ButtonRow({
        title: shadowsSystem ? _('Use System Version…') : _('Remove…'),
        startIconName: shadowsSystem ? 'edit-undo-symbolic' : 'user-trash-symbolic',
      });
      remove.add_css_class('destructive-action');
      remove.connect('activated', () => this.#confirmRemove(current, shadowsSystem));
      row.add_row(remove);
    }
    return row;
  }

  async #renderAgents(): Promise<void> {
    const agents = await this.#actions.agentServers().catch(() => []);
    for (const row of this.#agentRows) this.#theirs.remove(row);
    this.#switchable = agents.filter((agent) => agent.why === null).map((agent) => agent.id);
    this.#agentRows = agents.map((agent) => this.#agentRow(agent));
    if (this.#agentRows.length === 0) {
      const none = new Adw.ActionRow({ title: _('None found'), useMarkup: false });
      none.add_css_class('dim-label');
      this.#agentRows = [none];
    }
    for (const row of this.#agentRows) this.#theirs.add(row);
    this.#showOnlyLotsman();
  }

  /** One agent: the switch over its own servers, and in the row what its files name. */
  #agentRow(agent: OwnServersOfAgent): Adw.ExpanderRow {
    const row = new Adw.ExpanderRow({ title: agent.label, useMarkup: false });
    const starts = new Gtk.Switch({
      valign: Gtk.Align.CENTER,
      sensitive: agent.why === null,
      tooltipText: _('Start Its Own Servers Too'),
    });
    starts.update_property(
      [Gtk.AccessibleProperty.LABEL],
      [fmt(_('Start the own servers of {agent} too'), { agent: agent.label })],
    );
    row.add_suffix(starts);
    let on = agent.on;
    let showing = false;
    const show = (): void => {
      showing = true;
      // Where nobody can switch them they start, whatever is stored.
      starts.active = on || agent.why !== null;
      row.subtitle = agent.why ?? (on ? _('Its own servers start too') : _('Its own servers stay off'));
      showing = false;
    };
    show();
    starts.connect('notify::active', () => {
      if (showing) return;
      const wanted = starts.active;
      if (this.#write(this.#user(), { ...this.#agents(), [agent.id]: wanted })) on = wanted;
      show();
      this.#showOnlyLotsman();
    });
    const mine = new Set(this.#merged().map(({ server }) => server.name));
    for (const entry of agent.servers) {
      const line = new Adw.ActionRow({
        title: entry.name,
        subtitle: [
          mine.has(entry.name) ? _('follows your server above') : entry.where,
          entry.folder === undefined ? '' : fmt(_('from {folder}'), { folder: shortFolder(entry.folder) }),
        ]
          .filter((part) => part !== '')
          .join(' · '),
        useMarkup: false,
      });
      if (!entry.enabled) line.add_suffix(new Gtk.Label({ label: _('off'), cssClasses: ['dim-label'] }));
      row.add_row(line);
    }
    if (agent.servers.length === 0) {
      const none = new Adw.ActionRow({ title: _('None in its files'), useMarkup: false });
      none.add_css_class('dim-label');
      row.add_row(none);
    }
    return row;
  }

  #write(servers: readonly GlobalMcpEntry[], agents?: Readonly<Record<string, boolean>>): boolean {
    try {
      this.#actions.save(servers, agents);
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

  #toast(text: string, button?: { label: string; run: () => void }): void {
    const root = this.page.get_ancestor(Adw.PreferencesDialog.$gtype);
    if (!(root instanceof Adw.PreferencesDialog)) return;
    const toast = new Adw.Toast({ title: text });
    if (button) {
      toast.buttonLabel = button.label;
      toast.connect('button-clicked', button.run);
    }
    root.add_toast(toast);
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

    // Off for a new one: a server nobody said that about starts nowhere by itself (ADR 0052).
    const starts = new Adw.SwitchRow({
      title: _('On in New Sessions'),
      subtitle: _('Off: only in a chat you switch it on in.'),
      active: existing !== null && existing.defaultOn !== false,
    });

    const identity = new Adw.PreferencesGroup();
    identity.add(name);
    identity.add(kind);
    identity.add(starts);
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
      const enabled = {
        ...(existing?.enabled === false ? { enabled: false } : {}),
        // Said only where it differs from what an entry without it means, so an old entry stays as it was.
        ...(starts.active && existing?.defaultOn === undefined ? {} : { defaultOn: starts.active }),
      };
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
