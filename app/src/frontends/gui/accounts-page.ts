/**
 * Preferences → Agent → "Accounts" (ADR 0056): the logins of Claude Code this device has, each with whether
 * it is signed in and what is left of its allowance; adding, renaming, signing in and taking one off the list.
 *
 * A page behind a row, like "Agents and updates". What a name and a folder may be is `core/account-edit.ts`.
 * Signing in is the agent's own login in the browser (ADR 0031); Lotsman sees its exit code.
 */

import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import { allowanceLine, folderForAccount, type AgentAccount, type AgentCommand } from '@lotsman/core';
import { SignInDialog } from '@lotsman/widget';

import type { AccountEntry } from '../../core/account-edit.ts';
import { _, _n, fmt } from '../../i18n.ts';

export interface AccountsPageActions {
  readonly list: () => readonly AccountEntry[];
  /** Throws a sentence. */
  readonly add: (given: { readonly name: string; readonly folder: string }) => AgentAccount;
  /** Throws a sentence. */
  readonly rename: (id: string, name: string) => void;
  /** Throws a sentence. */
  readonly remove: (id: string) => void;
  /** Whether the agent says it is signed in there, `null` when it could not say. Never rejects. */
  readonly signedIn: (account: string | null) => Promise<boolean | null>;
  /** The agent on that account, for its login. */
  readonly command: (account: string | null) => AgentCommand;
  /** A login there went through: what runs on it has to read it. */
  readonly onSignedIn: (account: string | null) => void;
  /** The list changed. */
  readonly onChanged: () => void;
}

type Status = boolean | null | 'asking';

const statusLine = (status: Status): string =>
  status === 'asking'
    ? _('Checking…')
    : status === null
      ? _('Sign-in not known')
      : status
        ? _('Signed in')
        : _('Not signed in');

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const chevron = () =>
  new Gtk.Image({ iconName: 'go-next-symbolic', accessibleRole: Gtk.AccessibleRole.PRESENTATION });

const textLabel = (label: string, cssClasses: string[]): Gtk.Label =>
  new Gtk.Label({
    label,
    useMarkup: false,
    wrap: true,
    wrapMode: Pango.WrapMode.WORD_CHAR,
    xalign: 0,
    cssClasses,
  });

/** What taking an account off the list means for the chats on it. */
export function removalBody(entry: AccountEntry): string {
  const folder = fmt(
    _('The account goes off Lotsman’s list. Its folder {folder} stays, with the login and everything in it.'),
    { folder: entry.folder },
  );
  if (entry.chats === 0) return folder;
  const chats = fmt(
    _n(
      '{n} chat is on this account. It can still be read, but takes no more messages until the account is added again. To go on with it, first choose another account in its chat options.',
      '{n} chats are on this account. They can still be read, but take no more messages until the account is added again. To go on with one, first choose another account in its chat options.',
      entry.chats,
    ),
    { n: String(entry.chats) },
  );
  return `${folder}\n\n${chats}`;
}

export class AccountsPage {
  /** The row on the Agent page that opens this one. */
  readonly row: Adw.ActionRow;
  readonly page: Adw.NavigationPage;
  readonly #actions: AccountsPageActions;
  readonly #open: (page: Adw.NavigationPage) => void;
  readonly #close: () => void;
  readonly #content = new Adw.PreferencesPage();
  readonly #signIn = new SignInDialog();
  readonly #status = new Map<string | null, Status>();
  #group: Adw.PreferencesGroup | null = null;
  #shown = false;
  #disposed = false;
  /** The account page on screen, drawn again when its status is known. */
  #redraw: (() => void) | null = null;

  /** `open` puts a page over the dialog, `close` takes the uppermost one away. */
  constructor(actions: AccountsPageActions, open: (page: Adw.NavigationPage) => void, close: () => void) {
    this.#actions = actions;
    this.#open = open;
    this.#close = close;
    this.row = new Adw.ActionRow({ title: _('Accounts'), useMarkup: false, activatable: true });
    this.row.add_suffix(chevron());
    this.row.connect('activated', () => this.show());
    this.page = this.#subPage(_('Accounts'), 'accounts', this.#content);
    this.#render();
  }

  /** Open the list, and ask the agent who is signed in: only now, because each answer is a start of it. */
  show(): void {
    this.#open(this.page);
    if (this.#shown) return;
    this.#shown = true;
    void this.#askAll();
  }

  dispose(): void {
    this.#disposed = true;
    this.#signIn.cancel();
  }

  #subPage(title: string, tag: string, content: Gtk.Widget): Adw.NavigationPage {
    const view = new Adw.ToolbarView({ content });
    view.add_top_bar(new Adw.HeaderBar());
    return new Adw.NavigationPage({ title, tag, child: view });
  }

  /** One after the other: each is a start of the agent, and nobody waits for the last. */
  async #askAll(): Promise<void> {
    for (const { account, folderGone } of this.#actions.list())
      if (!folderGone && !this.#disposed) await this.#ask(account);
  }

  async #ask(account: string | null): Promise<void> {
    this.#status.set(account, 'asking');
    this.#render();
    const status = await this.#actions.signedIn(account);
    if (this.#disposed) return;
    this.#status.set(account, status);
    this.#render();
  }

  #subtitle(entry: AccountEntry): string {
    if (entry.folderGone) return fmt(_('Its folder is not there: {folder}'), { folder: entry.folder });
    const status = this.#status.get(entry.account);
    const allowance = allowanceLine(entry);
    return status === undefined ? allowance : `${statusLine(status)} · ${allowance}`;
  }

  #render(): void {
    const entries = this.#actions.list();
    this.row.subtitle =
      entries.length < 2
        ? _('One account')
        : fmt(_n('{n} account', '{n} accounts', entries.length), { n: String(entries.length) });
    if (this.#group) this.#content.remove(this.#group);
    const group = new Adw.PreferencesGroup({
      title: 'Claude Code',
      description: _(
        'Each account has a login, settings and conversations of its own. A chat stays on its account until you choose another one in its options.',
      ),
    });
    for (const entry of entries) {
      const row = new Adw.ActionRow({
        title: entry.label,
        subtitle: this.#subtitle(entry),
        useMarkup: false,
        activatable: true,
      });
      row.add_suffix(chevron());
      row.connect('activated', () => this.#openAccount(entry.account));
      group.add(row);
    }
    const add = new Adw.ButtonRow({ title: _('Add Account…'), startIconName: 'list-add-symbolic' });
    add.connect('activated', () => this.#openAdd());
    group.add(add);
    this.#content.add(group);
    this.#group = group;
    this.#redraw?.();
  }

  #changed(): void {
    this.#actions.onChanged();
    this.#render();
  }

  // ─── one account ────────────────────────────────────────────────────────────────────────────

  #openAccount(account: string | null): void {
    const content = new Adw.PreferencesPage();
    const page = this.#subPage(
      this.#actions.list().find((entry) => entry.account === account)?.label ?? '',
      'account',
      content,
    );
    let groups: Adw.PreferencesGroup[] = [];
    // The name is not drawn again while the person types in it.
    const name = account === null ? null : this.#nameGroup(account, page);
    if (name) content.add(name);
    const draw = (): void => {
      const entry = this.#actions.list().find((one) => one.account === account);
      if (!entry) return;
      for (const group of groups) content.remove(group);
      groups = [this.#stateGroup(entry), ...(account === null ? [] : [this.#removeGroup(entry)])];
      for (const group of groups) content.add(group);
    };
    draw();
    this.#redraw = draw;
    page.connect('hidden', () => {
      if (this.#redraw === draw) this.#redraw = null;
    });
    this.#open(page);
  }

  #nameGroup(account: string, page: Adw.NavigationPage): Adw.PreferencesGroup {
    const group = new Adw.PreferencesGroup();
    const problem = textLabel('', ['error', 'caption']);
    problem.visible = false;
    problem.marginTop = 6;
    const row = new Adw.EntryRow({
      title: _('Name'),
      text: this.#actions.list().find((entry) => entry.account === account)?.name ?? '',
      showApplyButton: true,
    });
    row.connect('apply', () => {
      try {
        this.#actions.rename(account, row.text);
        problem.visible = false;
        this.#changed();
        page.title = this.#actions.list().find((entry) => entry.account === account)?.label ?? page.title;
      } catch (error) {
        problem.label = messageOf(error);
        problem.visible = true;
      }
    });
    group.add(row);
    group.add(problem);
    return group;
  }

  #stateGroup(entry: AccountEntry): Adw.PreferencesGroup {
    const group = new Adw.PreferencesGroup();
    const status = this.#status.get(entry.account) ?? null;
    const login = new Adw.ActionRow({
      title: entry.folderGone ? _('Its folder is not there') : statusLine(status),
      subtitle: entry.folderGone
        ? _('Nothing starts on this account until the folder is back.')
        : allowanceLine(entry),
      useMarkup: false,
    });
    if (!entry.folderGone) {
      const button = new Gtk.Button({
        label: status === true ? _('Sign In Again…') : _('Sign In…'),
        valign: Gtk.Align.CENTER,
        sensitive: status !== 'asking',
      });
      if (status === false) button.add_css_class('suggested-action');
      button.connect('clicked', () => this.#signInTo(entry.account, button));
      login.add_suffix(button);
    }
    group.add(login);
    const folder = new Adw.ActionRow({
      title: _('Folder'),
      subtitle: entry.folder,
      subtitleSelectable: true,
      useMarkup: false,
      cssClasses: ['property'],
    });
    group.add(folder);
    return group;
  }

  #signInTo(account: string | null, parent: Gtk.Widget): void {
    let agent: AgentCommand;
    try {
      agent = this.#actions.command(account);
    } catch (error) {
      this.#say(parent, _('Sign-in did not start'), messageOf(error));
      return;
    }
    this.#signIn.show(parent, agent, {
      onSignedIn: async () => {
        this.#actions.onSignedIn(account);
        await this.#ask(account);
        return true;
      },
      // The row says it.
      onHint: () => {},
    });
  }

  #removeGroup(entry: AccountEntry): Adw.PreferencesGroup {
    const group = new Adw.PreferencesGroup();
    const remove = new Adw.ButtonRow({ title: _('Remove Account…'), startIconName: 'user-trash-symbolic' });
    remove.add_css_class('destructive-action');
    remove.connect('activated', () => {
      const dialog = new Adw.AlertDialog({
        heading: fmt(_('Remove {account}?'), { account: entry.label }),
        body: removalBody(entry),
      });
      dialog.add_response('cancel', _('Cancel'));
      dialog.add_response('remove', _('Remove'));
      dialog.set_response_appearance('remove', Adw.ResponseAppearance.DESTRUCTIVE);
      dialog.set_default_response('cancel');
      dialog.set_close_response('cancel');
      dialog.connect('response', (_dialog, response) => {
        if (response !== 'remove') return;
        try {
          this.#actions.remove(entry.account!);
        } catch (error) {
          this.#say(remove, _('The account was not removed'), messageOf(error));
          return;
        }
        this.#status.delete(entry.account);
        this.#redraw = null;
        this.#close();
        this.#changed();
      });
      dialog.present(remove);
    });
    group.add(remove);
    return group;
  }

  #say(parent: Gtk.Widget, heading: string, body: string): void {
    const dialog = new Adw.AlertDialog({ heading, body });
    dialog.add_response('close', _('Close'));
    dialog.present(parent);
  }

  // ─── a new one ──────────────────────────────────────────────────────────────────────────────

  #openAdd(): void {
    const content = new Adw.PreferencesPage();
    const page = this.#subPage(_('Add Account'), 'add-account', content);
    const group = new Adw.PreferencesGroup({
      description: _(
        'Claude Code keeps each login in a folder of its own. Lotsman makes the folder; a folder that is signed in already can be used as it is. You sign in on the next page.',
      ),
    });
    const name = new Adw.EntryRow({ title: _('Name, such as Work') });
    const folder = new Adw.EntryRow({ title: _('Folder') });
    const choose = new Gtk.Button({
      iconName: 'folder-open-symbolic',
      tooltipText: _('Choose Folder'),
      valign: Gtk.Align.CENTER,
      cssClasses: ['flat'],
    });
    folder.add_suffix(choose);
    group.add(name);
    group.add(folder);
    content.add(group);
    const last = new Adw.PreferencesGroup();
    const problem = textLabel('', ['error', 'caption']);
    problem.visible = false;
    problem.marginBottom = 12;
    const add = new Gtk.Button({
      label: _('Add Account'),
      halign: Gtk.Align.CENTER,
      sensitive: false,
      cssClasses: ['suggested-action', 'pill'],
    });
    last.add(problem);
    last.add(add);
    content.add(last);

    // The folder follows the name until the person names one.
    let own = false;
    let filling = false;
    const fill = (text: string): void => {
      filling = true;
      folder.text = text;
      filling = false;
    };
    const ready = (): void => {
      problem.visible = false;
      add.sensitive = name.text.trim() !== '' && folder.text.trim() !== '';
    };
    name.connect('changed', () => {
      if (!own) fill(name.text.trim() === '' ? '' : folderForAccount(name.text));
      ready();
    });
    folder.connect('changed', () => {
      if (!filling) own = folder.text.trim() !== '';
      ready();
    });
    choose.connect('clicked', () => this.#chooseFolder(page, (path) => (folder.text = path)));
    const submit = (): void => {
      if (!add.sensitive) return;
      let made: AgentAccount;
      try {
        made = this.#actions.add({ name: name.text, folder: folder.text });
      } catch (error) {
        problem.label = messageOf(error);
        problem.visible = true;
        return;
      }
      this.#close();
      this.#changed();
      this.#openAccount(made.id);
      void this.#ask(made.id);
    };
    add.connect('clicked', submit);
    name.connect('entry-activated', submit);
    folder.connect('entry-activated', submit);
    this.#open(page);
    name.grab_focus();
  }

  #chooseFolder(from: Gtk.Widget, chosen: (path: string) => void): void {
    const dialog = new Gtk.FileDialog({ title: _('Choose Folder') });
    const root = from.get_root();
    dialog.select_folder(root instanceof Gtk.Window ? root : null, null, (_source, result) => {
      try {
        const path = dialog.select_folder_finish(result)?.get_path();
        if (path) chosen(path);
      } catch {
        // Closed without a choice.
      }
    });
  }
}
