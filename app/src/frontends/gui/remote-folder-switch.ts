/**
 * *Own Working Folder* in the form for a new chat on a paired device (ADR 0060, point 20): the same switch as here,
 * with what that device says of its folder. A Lotsman there that does not know the question shows no switch.
 */

import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';

import {
  isBranchName,
  type LinkCaller,
  ownFolderGoesLine,
  ownFolderLine,
  ownFolderProblemText,
  parseFolderAnswer,
  type RemoteFolderOffer,
} from '@lotsman/core';
import { OwnFolderGroup } from '@lotsman/widget';

import { _ } from '../../i18n.ts';

/** So long nothing was typed before that device is asked. */
const TYPED_MS = 400;

export class RemoteFolderSwitch {
  readonly #group: OwnFolderGroup;
  readonly #caller: LinkCaller;
  readonly #folder: () => string;
  #offer: RemoteFolderOffer | null = null;
  #on = false;
  #branch = '';
  /** What was chosen before, on the way back to the form; `null` once a folder answered. */
  #kept: { readonly branch: string | null } | null;
  #timer = 0;
  #asked = 0;
  /** The look that runs. */
  #looking: Promise<void> = Promise.resolve();

  constructor(caller: LinkCaller, folder: () => string, kept?: { readonly branch: string | null }) {
    this.#caller = caller;
    this.#folder = folder;
    this.#kept = kept ?? null;
    this.#group = new OwnFolderGroup({
      onChange: (on, branch) => {
        this.#on = on;
        this.#branch = branch;
        this.#draw();
      },
    });
    caller.link.onClose(() => this.#cancel());
    this.#looking = this.#look();
  }

  get widget(): Gtk.Widget {
    return this.#group.widget;
  }

  /** The folder changed: what was offered was for another one. */
  look(): void {
    this.#cancel();
    this.#offer = null;
    this.#draw();
    this.#timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TYPED_MS, () => {
      this.#timer = 0;
      this.#looking = this.#look();
      return GLib.SOURCE_REMOVE;
    });
  }

  /** What to start with; `null`: in the folder itself. Rejects with why that device cannot, in words. */
  async wish(): Promise<{ readonly branch: string | null } | null> {
    // Start right after the folder was typed: not without a worktree only because the answer is still on its way.
    if (this.#timer !== 0) {
      this.#cancel();
      this.#looking = this.#look();
    }
    await this.#looking;
    if (!this.#on || this.#offer === null) return null;
    const branch = this.#branch.trim() || null;
    if (branch !== null && !isBranchName(branch))
      throw new Error(ownFolderProblemText({ why: 'name', branch }));
    const found = await this.#ask(branch);
    if (found === null || 'why' in found) throw new Error(ownFolderProblemText(found ?? { why: 'unable' }));
    return { branch };
  }

  async #look(): Promise<void> {
    const mine = ++this.#asked;
    // No right to start here, a folder that is not there, an older Lotsman: no switch, and nothing to say about it.
    const found = await this.#ask(null).catch(() => null);
    if (mine !== this.#asked) return;
    this.#offer = found === null || 'why' in found ? null : found;
    this.#on = this.#offer !== null && (this.#kept !== null || this.#offer.on);
    this.#branch = this.#kept?.branch ?? '';
    if (this.#offer) this.#kept = null;
    this.#draw();
  }

  async #ask(branch: string | null) {
    const path = this.#folder();
    if (!path.startsWith('/')) return null;
    return parseFolderAnswer(await this.#caller.call('worktree.look', { path, branch }));
  }

  #draw(): void {
    const offer = this.#offer;
    const branch = this.#branch.trim();
    this.#group.set(
      offer && {
        on: this.#on,
        branch: this.#branch,
        setup: null,
        detail: [
          ownFolderLine(offer, new Date()),
          offer.setsUp && _('Its setup command runs before your first message.'),
          offer.goes && ownFolderGoesLine(),
        ]
          .filter(Boolean)
          .join(' '),
        wrongName: branch !== '' && !isBranchName(branch),
      },
    );
  }

  #cancel(): void {
    this.#asked++;
    if (this.#timer !== 0) GLib.source_remove(this.#timer);
    this.#timer = 0;
  }
}
