/**
 * *Own Working Folder* before the first message (ADR 0060): the switch, the branch's name, and the setup command. On
 * the card of a new chat here, and in the form for one on a paired device.
 */

import Adw from '@girs/adw-1';

import { _ } from '@lotsman/core';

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

export interface OwnFolderGroupOptions {
  /** The switch or the branch's name under it, each time either changes. */
  readonly onChange: (on: boolean, branch: string) => void;
  /** The person typed the setup command for that repository. */
  readonly onSetup?: (command: string) => void;
}

export class OwnFolderGroup {
  readonly widget = new Adw.PreferencesGroup({ visible: false });
  readonly #switch = new Adw.SwitchRow({
    title: _('Own Working Folder'),
    useMarkup: false,
    subtitleLines: 0,
  });
  readonly #branch = new Adw.EntryRow({ title: _('Branch Name (Optional)'), useMarkup: false });
  readonly #setup = new Adw.EntryRow({ title: _('Setup Command (Optional)'), useMarkup: false });
  /** True while `set` moves a row itself, so that move is not read as the person's. */
  #syncing = false;

  constructor({ onChange, onSetup }: OwnFolderGroupOptions) {
    for (const row of [this.#switch, this.#branch, this.#setup]) this.widget.add(row);
    const changed = (): void => {
      if (!this.#syncing) onChange(this.#switch.active, this.#branch.text);
    };
    this.#switch.connect('notify::active', changed);
    this.#branch.connect('changed', changed);
    this.#setup.connect('changed', () => {
      if (!this.#syncing) onSetup?.(this.#setup.text);
    });
  }

  /** `null`: the folder can have none, and nothing of it is shown. What was written goes with it. */
  set(own: OwnFolderView | null): void {
    this.#syncing = true;
    this.widget.visible = own !== null;
    const branch = own?.branch ?? '';
    // Not while it is typed: setting it moves the cursor.
    if (this.#branch.text !== branch) this.#branch.text = branch;
    this.#switch.active = own?.on === true;
    this.#switch.subtitle = own?.detail ?? '';
    this.#branch.visible = own?.on === true;
    const setup = own?.setup ?? '';
    if (this.#setup.text !== setup) this.#setup.text = setup;
    this.#setup.visible = own?.on === true && own.setup !== null;
    if (own?.wrongName) this.#branch.add_css_class('error');
    else this.#branch.remove_css_class('error');
    this.#syncing = false;
  }
}
