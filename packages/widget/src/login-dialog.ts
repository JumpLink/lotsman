/**
 * The login dialog: draws `LoginController`'s state and passes the person's choices back.
 *
 * **Nothing here decides anything.** Which step comes next, what a missing field is, when the agent is
 * restarted — all of it is `core/login/controller.ts`, tested without a display. This file turns one
 * `LoginState` into widgets and a click into a controller call, so a step that is wrong shows up in a
 * unit test and not only on a screen.
 *
 * Every string that comes from the provider (a name, a field title, the instructions with the device
 * code, an error) goes into a label with `useMarkup: false` — a provider's text is not lotsman's to trust
 * as markup. The dialog is one `Adw.Dialog` whose content is replaced on every state, which is why it has
 * no per-step teardown to get wrong.
 */

import { _, fmt } from '@lotsman/core';
import Adw from '@girs/adw-1';
import Gtk from '@girs/gtk-4.0';

import type { LoginController, LoginField, LoginMethod, LoginProvider, LoginState } from '@lotsman/core';

import { scrollArea, type ScrollAreaFactory } from './scroll-area.ts';

const CLAMP_PX = 420;

/** `selectable` only where a person copies something (the code, an error): a selectable label takes focus. */
function plainLabel(text: string, cssClasses: string[] = [], selectable = false): Gtk.Label {
  return new Gtk.Label({
    label: text,
    wrap: true,
    xalign: 0,
    useMarkup: false,
    selectable,
    cssClasses,
  });
}

function button(label: string, onClick: () => void, suggested = false): Gtk.Button {
  const widget = new Gtk.Button({
    label,
    cssClasses: suggested ? ['suggested-action', 'pill'] : ['pill'],
    halign: Gtk.Align.CENTER,
  });
  widget.connect('clicked', onClick);
  return widget;
}

export class LoginDialog {
  #dialog: Adw.Dialog | null = null;
  #controller: LoginController | null = null;
  #unsubscribe: (() => void) | null = null;
  #content: Gtk.Box | null = null;
  /** Read by `ready()`: the step the dialog is showing. A dev hook waits on it. */
  #step: LoginState['step'] = 'starting';
  readonly #scrollArea: ScrollAreaFactory | undefined;

  /** `scroller`: the host's touch scroller for the provider list; absent, a `Gtk.ScrolledWindow`. */
  constructor(scroller?: ScrollAreaFactory) {
    this.#scrollArea = scroller;
  }

  get open(): boolean {
    return this.#dialog !== null;
  }

  get step(): LoginState['step'] {
    return this.#step;
  }

  show(parent: Gtk.Widget, controller: LoginController): void {
    if (this.#dialog) return;
    const dialog = new Adw.Dialog({ title: _('Log in'), contentWidth: CLAMP_PX });
    const content = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 18,
      marginTop: 18,
      marginBottom: 24,
      marginStart: 18,
      marginEnd: 18,
    });
    const view = new Adw.ToolbarView();
    view.add_top_bar(new Adw.HeaderBar());
    view.set_content(content);
    dialog.set_child(view);

    this.#dialog = dialog;
    this.#controller = controller;
    this.#content = content;
    this.#unsubscribe = controller.subscribe((state) => this.#render(state));
    dialog.connect('closed', () => {
      // The dialog going away is the cancel: the controller stops its server and settles the attempt.
      this.#unsubscribe?.();
      this.#unsubscribe = null;
      this.#dialog = null;
      this.#content = null;
      const closing = this.#controller;
      this.#controller = null;
      void closing?.close();
    });
    this.#render(controller.state);
    dialog.present(parent);
    void controller.open();
  }

  close(): void {
    this.#dialog?.close();
  }

  #clear(): Gtk.Box | null {
    const content = this.#content;
    if (!content) return null;
    let child = content.get_first_child();
    while (child) {
      const next = child.get_next_sibling();
      content.remove(child);
      child = next;
    }
    return content;
  }

  #render(state: LoginState): void {
    this.#step = state.step;
    const content = this.#clear();
    const controller = this.#controller;
    if (!content || !controller) return;
    switch (state.step) {
      case 'starting':
      case 'beginning':
        content.append(new Gtk.Spinner({ spinning: true, widthRequest: 32, heightRequest: 32 }));
        content.append(
          plainLabel(
            state.step === 'starting'
              ? _('Starting the login…')
              : fmt(_('Contacting {provider}…'), { provider: state.provider.name }),
          ),
        );
        return;
      case 'unavailable':
        content.append(plainLabel(_('Logging in from this window is not possible')));
        content.append(plainLabel(state.reason));
        content.append(button(_('Close'), () => this.close()));
        return;
      case 'providers':
        this.#renderProviders(content, controller, state.providers);
        return;
      case 'methods': {
        content.append(
          plainLabel(fmt(_('How do you want to log in to {provider}?'), { provider: state.provider.name })),
        );
        const group = new Adw.PreferencesGroup();
        for (const method of state.provider.methods) {
          const row = new Adw.ActionRow({
            title: _(method.label),
            subtitle:
              method.kind === 'key'
                ? _('Paste a key from the provider’s console')
                : _('Log in in the browser'),
            activatable: true,
            useMarkup: false,
          });
          row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
          row.connect('activated', () => void controller.pickMethod(state.provider, method));
          group.add(row);
        }
        content.append(group);
        content.append(button(_('Back'), () => void controller.showProviders()));
        return;
      }
      case 'fields':
        this.#renderFields(content, controller, state.provider, state.method, state.missing);
        return;
      case 'key':
        this.#renderKey(content, controller, state.provider);
        return;
      case 'waiting': {
        content.append(
          plainLabel(fmt(_('Log in to {provider}'), { provider: state.provider.name }), ['title-3']),
        );
        if (state.prompt.instructions) content.append(plainLabel(state.prompt.instructions, [], true));
        content.append(
          new Gtk.LinkButton({
            uri: state.prompt.url,
            label: _('Open the login page'),
            halign: Gtk.Align.START,
          }),
        );
        // The URL itself is not drawn: an OAuth URL is one unbreakable line of a few hundred characters
        // and widened the whole dialog past the window (measured, 1378 px in a 1024 px window). The link
        // opens it and Copy hands it to a browser on another machine.
        const copy = new Gtk.Button({
          label: _('Copy the link'),
          halign: Gtk.Align.START,
          cssClasses: ['flat'],
        });
        copy.connect('clicked', () => {
          copy.get_clipboard().set(state.prompt.url);
          copy.set_label(_('Copied'));
        });
        content.append(copy);
        if (state.prompt.mode === 'code') {
          const entry = new Adw.EntryRow({ title: _('Code from the page') });
          const go = (): void => controller.submitCode(entry.get_text());
          entry.connect('entry-activated', go);
          const group = new Adw.PreferencesGroup();
          group.add(entry);
          content.append(group);
          content.append(button(_('Continue'), go, true));
        } else {
          const waiting = new Gtk.Box({ spacing: 12 });
          waiting.append(new Gtk.Spinner({ spinning: true }));
          waiting.append(plainLabel(_('Waiting until you are done in the browser…')));
          content.append(waiting);
        }
        content.append(button(_('Cancel'), () => controller.cancel()));
        return;
      }
      case 'connected':
        content.append(
          plainLabel(fmt(_('Logged in to {provider}.'), { provider: state.provider.name }), ['title-3']),
        );
        content.append(
          plainLabel(_('Send your prompt again; the agent has been restarted with the new login.')),
        );
        content.append(button(_('Done'), () => this.close(), true));
        return;
      case 'failed':
        content.append(plainLabel(_('The login did not work'), ['title-3']));
        content.append(plainLabel(state.message, [], true));
        content.append(button(_('Close'), () => this.close()));
        return;
      case 'denied':
        content.append(plainLabel(_('The login server refused the request'), ['title-3']));
        content.append(
          plainLabel(
            fmt(
              _(
                'opencode answered {status}: it wants a password Lotsman does not have. Close this and try again; if it stays, update Lotsman and opencode.',
              ),
              { status: String(state.status) },
            ),
            [],
            true,
          ),
        );
        content.append(button(_('Close'), () => this.close()));
        return;
      case 'expired':
        content.append(plainLabel(_('The login ran out of time'), ['title-3']));
        content.append(button(_('Try again'), () => void controller.showProviders(), true));
        return;
      case 'closed':
        return;
    }
  }

  #providerRow(provider: LoginProvider, controller: LoginController): Adw.ActionRow {
    const ways = [
      ...new Set(
        provider.methods.map((method) => (method.kind === 'key' ? _('API key') : _('Browser login'))),
      ),
    ];
    const notes = [
      ...(provider.connected ? [_('Logged in')] : []),
      ...(provider.europe ? [_('Europe')] : []),
      ways.join(' · '),
    ];
    const row = new Adw.ActionRow({
      title: provider.name,
      subtitle: notes.join(' · '),
      activatable: true,
      useMarkup: false,
    });
    row.add_suffix(new Gtk.Image({ iconName: 'go-next-symbolic' }));
    row.connect('activated', () => void controller.pickProvider(provider));
    return row;
  }

  /**
   * opencode's popular providers and the European ones first, everything else after, and a search over
   * both: the catalog is 200+ names long. The list scrolls inside the dialog so the search stays in view.
   */
  #renderProviders(content: Gtk.Box, controller: LoginController, providers: readonly LoginProvider[]): void {
    content.append(
      plainLabel(
        _('Use your own subscription, account or API key. Lotsman stores nothing: the agent keeps it.'),
      ),
    );
    if (providers.length === 0) {
      // Never a silent blank list: say what happened and what to do.
      content.append(plainLabel(_('No providers available'), ['title-3']));
      content.append(
        plainLabel(
          _(
            'opencode returned an empty provider list. It may still be starting or has no internet; try again in a moment.',
          ),
        ),
      );
      content.append(button(_('Try again'), () => void controller.showProviders(), true));
      content.append(button(_('Close'), () => this.close()));
      return;
    }
    const search = new Gtk.SearchEntry({ placeholderText: _('Search providers') });
    content.append(search);
    const list = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 18 });
    const entries: Array<{ row: Adw.ActionRow; haystack: string }> = [];
    const groups: Array<{ group: Adw.PreferencesGroup; rows: Adw.ActionRow[] }> = [];
    for (const [title, wanted] of [
      [_('Popular'), true],
      [_('Other'), false],
    ] as const) {
      const group = new Adw.PreferencesGroup({ title });
      const rows: Adw.ActionRow[] = [];
      for (const provider of providers.filter((candidate) => candidate.featured === wanted)) {
        const row = this.#providerRow(provider, controller);
        group.add(row);
        rows.push(row);
        entries.push({ row, haystack: `${provider.name} ${provider.id}`.toLowerCase() });
      }
      if (rows.length === 0) continue;
      groups.push({ group, rows });
      list.append(group);
    }
    search.connect('search-changed', () => {
      const query = search.get_text().trim().toLowerCase();
      for (const entry of entries) entry.row.set_visible(query === '' || entry.haystack.includes(query));
      for (const { group, rows } of groups) group.set_visible(rows.some((row) => row.get_visible()));
    });
    content.append(
      scrollArea(this.#scrollArea, list, {
        propagateNaturalHeight: true,
        // The floor matters in a small window: without it the dialog is squeezed to a one-row sliver.
        minContentHeight: 240,
        maxContentHeight: 380,
      }),
    );
    search.grab_focus();
  }

  #renderKey(content: Gtk.Box, controller: LoginController, provider: LoginProvider): void {
    content.append(plainLabel(fmt(_('{provider}: API key'), { provider: provider.name }), ['title-3']));
    content.append(
      plainLabel(
        _(
          'Paste the key from the provider’s console. It goes to the agent, which stores it; Lotsman keeps nothing.',
        ),
      ),
    );
    const entry = new Adw.PasswordEntryRow({ title: _('API key') });
    const group = new Adw.PreferencesGroup();
    group.add(entry);
    content.append(group);
    const go = (): void => void controller.submitKey(provider, entry.get_text());
    entry.connect('entry-activated', go);
    const next = button(_('Continue'), go, true);
    // Nothing to send until something is typed: a dead button would say nothing.
    next.set_sensitive(false);
    entry.connect('changed', () => next.set_sensitive(entry.get_text().trim() !== ''));
    content.append(next);
    content.append(button(_('Back'), () => void controller.showProviders()));
    entry.grab_focus();
  }

  #renderFields(
    content: Gtk.Box,
    controller: LoginController,
    provider: LoginProvider,
    method: LoginMethod,
    missing: readonly LoginField[],
  ): void {
    content.append(plainLabel(`${provider.name}: ${_(method.label)}`, ['title-3']));
    const group = new Adw.PreferencesGroup();
    const read: Array<() => [string, string]> = [];
    for (const field of missing) {
      if (field.options && field.options.length > 0) {
        const options = field.options;
        const row = new Adw.ComboRow({
          title: field.title,
          useMarkup: false,
          model: Gtk.StringList.new(options.map((option) => option.label)),
        });
        const at = Math.max(
          0,
          options.findIndex((option) => option.value === field.default),
        );
        row.set_selected(at);
        group.add(row);
        read.push(() => [field.key, options[row.get_selected()]?.value ?? '']);
      } else {
        const row = new Adw.EntryRow({ title: field.title, useMarkup: false });
        if (field.default) row.set_text(field.default);
        group.add(row);
        read.push(() => [field.key, row.get_text().trim()]);
      }
    }
    content.append(group);
    content.append(
      button(
        _('Continue'),
        () => void controller.submitFields(provider, method, Object.fromEntries(read.map((get) => get()))),
        true,
      ),
    );
    content.append(button(_('Back'), () => void controller.showProviders()));
  }
}
