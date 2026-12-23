/**
 * The window's one place for agent updates (ADR 0054): what is installed, what is newer, and the one
 * dialog that asks and runs. The new chat cards and the preferences page show the same list and press the
 * same button, so there is never a second update beside a running one.
 */

import { chatUpdates, type ProgramState, type ProgramUpdater, type UpdateRecord } from '@lotsman/core';
import { AdapterDialog } from '@lotsman/widget';
import type Gtk from '@girs/gtk-4.0';

import type { UpdateRecords } from '../../core/update-records.ts';

export interface ProgramUpdatesOptions {
  /** Look at the programs; `force` asks for newer versions even when they were asked for today. */
  readonly gather: (force: boolean) => Promise<readonly ProgramState[]>;
  readonly updater: ProgramUpdater;
  readonly records: () => UpdateRecords;
  readonly saveRecord: (key: string, record: UpdateRecord) => void;
  readonly checkedAt: () => number | null;
}

export class ProgramUpdates {
  readonly #options: ProgramUpdatesOptions;
  readonly #dialog = new AdapterDialog();
  readonly #listeners = new Set<() => void>();
  #states: readonly ProgramState[] | null = null;
  #checking: Promise<void> | null = null;
  /** A program that chats run was changed from this window; the window tells its chats. */
  changed: (agentId: string) => void = () => {};

  constructor(options: ProgramUpdatesOptions) {
    this.#options = options;
  }

  /** `null` before the first look has answered. */
  get states(): readonly ProgramState[] | null {
    return this.#states;
  }

  /** What the new chat card offers: updates a chat would notice. */
  get offers(): readonly ProgramState[] {
    return chatUpdates(this.#states ?? []);
  }

  get checking(): boolean {
    return this.#checking !== null;
  }

  get checkedAt(): number | null {
    return this.#options.checkedAt();
  }

  get records(): UpdateRecords {
    return this.#options.records();
  }

  /** Called whenever the list, a record or `checking` moved. Returns the way to stop. */
  listen(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Look again; a look that is under way is shared. Never rejects. */
  refresh(force = false): Promise<void> {
    if (this.#checking) return this.#checking;
    const look = this.#options
      .gather(force)
      .then(
        (states) => {
          this.#states = states;
        },
        (error: unknown) => {
          console.log(
            `lotsman: could not look at the agents' versions — ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      )
      .then(() => {
        this.#checking = null;
        this.#tell();
      });
    this.#checking = look;
    this.#tell();
    return look;
  }

  /** Ask, and run it on a yes. */
  ask(parent: Gtk.Widget, state: ProgramState): void {
    // The window and not the page asked from: Preferences may be closed before an installer has ended.
    const window = (parent.get_root() as Gtk.Widget | null) ?? parent;
    this.#dialog.askUpdate(window, state, {
      updater: this.#options.updater,
      finished: (record) => {
        try {
          this.#options.saveRecord(state.known.key, record);
        } catch (error) {
          console.log(
            `lotsman: could not note the update — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (record.outcome !== 'failed' && record.outcome !== 'unchanged' && state.known.inChats)
          this.changed(state.known.agentId);
        void this.#again();
      },
    });
  }

  /** A look that began before the update ended may have read the old version. */
  async #again(): Promise<void> {
    await this.#checking;
    await this.refresh();
  }

  #tell(): void {
    for (const listener of this.#listeners) listener();
  }

  /** The window closes. A running installer is left to finish: cut off half-way it could leave no agent. */
  dispose(): void {
    this.#listeners.clear();
  }
}
