/**
 * Resetting a chat to an earlier message (ADR 0044), as the person sees it: what the menu row says, the
 * question before anything is lost, and the message back in the entry afterwards.
 *
 * What is reachable is the agent's word (`rewindTargets`), what is asked is core's (`reset-menu.ts`), and
 * the rows go when the backend says the conversation was reset (`onRewound`), in every window that shows
 * it. Only the window the person reset it from gets the message back into its entry.
 */

import Adw from '@girs/adw-1';
import type Gtk from '@girs/gtk-4.0';

import {
  _,
  messageIndexOf,
  resetChoice,
  resetQuestion,
  textToRestore,
  type ChatBackend,
  type ResetChoice,
  type ResetSurroundings,
  type RewindPoint,
  type RewindTargets,
  type TranscriptItem,
} from '@lotsman/core';

import type { ResetRow } from './row-menu.ts';

const CANCEL = 'cancel';
const RESET = 'reset';

/** An older host, or one that is gone, does not know the question: then nothing can be reset. */
const NOTHING: RewindTargets = { loaded: true, offered: false, points: [] };

export interface ChatResetHooks {
  readonly parent: Gtk.Widget;
  readonly backend: () => Pick<ChatBackend, 'rewind' | 'rewindTargets' | 'snapshot'>;
  readonly items: () => readonly TranscriptItem[];
  /** The session on screen, so that an answer for another one is told apart. */
  readonly sessionId: () => string | null;
  readonly surroundings: () => ResetSurroundings;
  /** Put the message back into the entry. `pictures` were in it and are not kept. */
  readonly restore: (text: string, pictures: number) => void;
  /** One line under the entry. */
  readonly hint: (text: string) => void;
}

export class ChatReset {
  readonly #hooks: ChatResetHooks;
  /** Takes the open question down as a no. */
  #dismiss: (() => void) | null = null;
  #busy = false;

  constructor(hooks: ChatResetHooks) {
    this.#hooks = hooks;
  }

  /** What the menu says about the row at `index`. Starts nothing. */
  async row(index: number): Promise<ResetRow> {
    // Kept by its time, not its place: rows may have come or gone when the answer is there.
    const at = this.#messageAt(index);
    const choice = this.#choice(at, await this.#targets(false));
    if (choice.kind === 'disabled') return { enabled: false, subtitle: choice.reason };
    return {
      enabled: true,
      subtitle: choice.kind === 'load' ? _('Starts the agent to find the place.') : '',
    };
  }

  /** The person chose the row at `index`: ask, reset, and give the message back. */
  async reset(index: number): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      await this.#reset(this.#messageAt(index), this.#hooks.sessionId());
    } finally {
      this.#busy = false;
    }
  }

  /** The chat shows something else now: a question about the messages before is about nothing. */
  close(): void {
    this.#dismiss?.();
  }

  async #reset(at: string | null, session: string | null): Promise<void> {
    const moved = (): boolean => this.#hooks.sessionId() !== session;
    let choice = this.#choice(at, await this.#targets(false));
    if (choice.kind === 'load') {
      this.#hooks.hint(_('Starting the agent…'));
      choice = this.#choice(at, await this.#targets(true));
      if (moved()) return;
      if (choice.kind === 'load')
        choice = { kind: 'disabled', reason: _('The agent did not start, so nothing was reset.') };
    }
    if (moved()) return;
    if (choice.kind === 'disabled') return this.#say(choice.reason);
    const { point } = choice;
    if (!(await this.#asked(point)) || moved()) return;
    const pictures = this.#pictures(point);
    let kept: boolean;
    try {
      kept = !(await this.#hooks.backend().rewind(point.cursorId)).modelNotRestored;
    } catch (error) {
      return this.#say(error instanceof Error ? error.message : String(error));
    }
    if (moved()) return;
    this.#hooks.restore(textToRestore(point), pictures);
    if (!kept) this.#hooks.hint(_('The model used before could not be selected again. Please choose it.'));
  }

  #messageAt(index: number): string | null {
    const items = this.#hooks.items();
    return items[messageIndexOf(items, index)]?.at ?? null;
  }

  #indexOf(at: string | null): number {
    return this.#hooks.items().findIndex((item) => item.kind === 'user' && item.at === at);
  }

  #choice(at: string | null, targets: RewindTargets): ResetChoice {
    const { rewinding } = this.#hooks.backend().snapshot;
    return resetChoice(this.#hooks.items(), this.#indexOf(at), targets, rewinding === true);
  }

  async #targets(start: boolean): Promise<RewindTargets> {
    try {
      return await this.#hooks.backend().rewindTargets(start);
    } catch (error) {
      console.warn(`lotsman: cannot ask what to reset to — ${String(error)}`);
      return NOTHING;
    }
  }

  #pictures(point: RewindPoint): number {
    const item = this.#hooks.items()[this.#indexOf(point.at)];
    return item?.kind === 'user' ? (item.images?.length ?? 0) : 0;
  }

  /** The question. Cancel is the default and what Escape means. */
  #asked(point: RewindPoint): Promise<boolean> {
    const { heading, body, confirm } = resetQuestion(
      this.#hooks.items(),
      this.#indexOf(point.at),
      this.#hooks.surroundings(),
    );
    const dialog = new Adw.AlertDialog({ heading, body, defaultResponse: CANCEL, closeResponse: CANCEL });
    dialog.add_response(CANCEL, _('Cancel'));
    dialog.add_response(RESET, confirm);
    dialog.set_response_appearance(RESET, Adw.ResponseAppearance.DESTRUCTIVE);
    return new Promise((resolve) => {
      const settle = (yes: boolean): void => {
        this.#dismiss = null;
        resolve(yes);
      };
      dialog.connect('response', (_dialog, response) => settle(response === RESET));
      this.#dismiss = () => {
        settle(false);
        dialog.force_close();
      };
      dialog.present(this.#hooks.parent);
    });
  }

  #say(reason: string): void {
    const dialog = new Adw.AlertDialog({
      heading: _('The chat was not reset'),
      body: reason,
      defaultResponse: CANCEL,
      closeResponse: CANCEL,
    });
    dialog.add_response(CANCEL, _('Close'));
    dialog.present(this.#hooks.parent);
  }
}
