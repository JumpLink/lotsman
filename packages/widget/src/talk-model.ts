/**
 * The offer to talk with a faster model (ADR 0069 point 9): one question when a conversation starts, and the way
 * back after it. What may be proposed and every word of it is `core/talk-model.ts`; whether to ask at all is the
 * host's (`FastModelHost`). One per chat.
 *
 * **Only the yes changes a model.** The refusal is remembered by the host for good. Esc means "not now": the
 * conversation starts as the chat is, and this chat is not asked again until Lotsman starts anew.
 */
import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import {
  talkModelLine,
  talkModelOffer,
  talkModelQuestion,
  talksWith,
  type ConfigRowView,
  type TalkModelOffer,
  type TalkSetting,
} from '@lotsman/core';

const KEEP = 'keep';
const USE = 'use';
const NOT_NOW = 'not-now';
/** The chat left the screen with the question open: no answer, and no conversation either. */
const GONE = 'gone';

/** What the host decides and remembers about the question. */
export interface FastModelHost {
  /** Whether Lotsman may ask now. `fresh`: nothing was said in this chat yet, so no work hangs on its model. */
  readonly due: (fresh: boolean) => boolean;
  /** The person keeps their model and wants no more of this question. */
  readonly onRefused: () => void;
}

export interface TalkModelHooks {
  readonly host: FastModelHost;
  readonly parent: Gtk.Widget;
  readonly view: () => ConfigRowView;
  readonly fresh: () => boolean;
  /** The tokens in the context of a chat that is not fresh, `null` while nobody knows. */
  readonly used: () => number | null;
  readonly choose: (controlId: string, value: string) => Promise<void>;
  /** Write a line into the chat. `false`: there is no session to keep it yet. */
  readonly record: (line: string) => boolean;
  readonly onChange: () => void;
}

export class TalkModel {
  readonly #hooks: TalkModelHooks;
  #dialog: Adw.AlertDialog | null = null;
  #settle: ((answer: string) => void) | null = null;
  #asked = false;
  #taken: TalkModelOffer | null = null;
  #dismissed = false;
  #unwritten: string | null = null;

  constructor(hooks: TalkModelHooks) {
    this.#hooks = hooks;
  }

  get asking(): boolean {
    return this.#dialog !== null;
  }

  /** What to ask before this conversation, or `null`. */
  offer(): TalkModelOffer | null {
    const fresh = this.#hooks.fresh();
    if (this.#asked || !this.#hooks.host.due(fresh)) return null;
    return talkModelOffer(this.#hooks.view(), fresh ? 0 : this.#hooks.used());
  }

  /** Ask, and change the model on a yes. `false`: the chat went away meanwhile. */
  async ask(offer: TalkModelOffer): Promise<boolean> {
    this.#asked = true;
    const answer = await this.#question(offer);
    if (answer === GONE) return false;
    if (answer === KEEP) this.#hooks.host.onRefused();
    if (answer === USE) {
      await this.#set(offer.fast);
      if (talksWith(this.#hooks.view(), offer.fast)) {
        this.#taken = offer;
        this.#dismissed = false;
        this.#unwritten = talkModelLine(offer);
        this.write();
      }
    }
    return true;
  }

  /** The line about the change goes into the record as soon as there is one: a new chat has none yet. */
  write(): void {
    if (this.#unwritten !== null && this.#hooks.record(this.#unwritten)) this.#unwritten = null;
  }

  /** The chat runs on the model it got for talking: the way back is offered after the conversation. */
  get leftover(): TalkModelOffer | null {
    return this.#dismissed ? null : this.#current;
  }

  /** The same, whether or not the person put the offer away: nothing a new chat should start with. */
  get forTalking(): boolean {
    return this.#current !== null;
  }

  get #current(): TalkModelOffer | null {
    return this.#taken && talksWith(this.#hooks.view(), this.#taken.fast) ? this.#taken : null;
  }

  async back(): Promise<void> {
    const taken = this.#current;
    if (!taken) return;
    this.#taken = null;
    // They said yes once, so the next conversation may ask again.
    this.#asked = false;
    this.#hooks.onChange();
    await this.#set(taken.now);
  }

  dismiss(): void {
    this.#dismissed = true;
    this.#hooks.onChange();
  }

  /** The person began to talk without waiting for the question: as it is, then. */
  notNow(): void {
    this.#end(NOT_NOW);
  }

  /** The chat is no longer on screen. */
  close(): void {
    this.#end(GONE);
  }

  /** Another conversation is in this chat now. */
  reset(): void {
    this.close();
    this.#asked = false;
    this.#taken = null;
    this.#unwritten = null;
  }

  async #set({ model, effort }: TalkSetting): Promise<void> {
    await this.#hooks.choose(model.controlId, model.value);
    // Another model has other levels.
    const levels = this.#hooks.view().controls.find(({ id }) => id === effort?.controlId)?.values;
    if (effort && levels?.some(({ value }) => value === effort.value))
      await this.#hooks.choose(effort.controlId, effort.value);
  }

  #end(answer: string): void {
    const dialog = this.#dialog;
    this.#settle?.(answer);
    dialog?.force_close();
  }

  #question(offer: TalkModelOffer): Promise<string> {
    return new Promise((resolve) => {
      const words = talkModelQuestion(offer);
      const dialog = new Adw.AlertDialog({ heading: words.heading, body: words.body });
      dialog.add_response(KEEP, words.refuse);
      dialog.add_response(USE, words.accept);
      dialog.set_response_appearance(USE, Adw.ResponseAppearance.SUGGESTED);
      dialog.set_default_response(USE);
      dialog.set_close_response(NOT_NOW);
      const settle = (answer: string): void => {
        if (this.#dialog !== dialog) return;
        this.#dialog = this.#settle = null;
        resolve(answer);
      };
      dialog.connect('response', (_dialog: Adw.AlertDialog, answer: string) => settle(answer));
      // `closed` comes before `response` (see `voice-dialogs.ts`): only without one a turn later it was no answer.
      dialog.connect('closed', () => {
        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
          settle(NOT_NOW);
          return GLib.SOURCE_REMOVE;
        });
      });
      this.#dialog = dialog;
      this.#settle = settle;
      dialog.present(this.#hooks.parent);
    });
  }
}
