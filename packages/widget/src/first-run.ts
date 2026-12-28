/**
 * From "there is no agent here" to a chat that can start: the first page, the download behind its one button, an
 * adapter that is missing, and the moment the agent is asked what it offers. For an embedded chat (ADR 0062) and
 * for Lotsman's own window. What it finds is `AgentSetup`'s, what the page says is `firstRunView`'s, both in
 * `@lotsman/core`.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import type Gtk from '@girs/gtk-4.0';

import {
  _,
  AgentInstallError,
  firstRunView,
  modelPolicyUnder,
  OPENCODE_COMMAND,
  type AgentLook,
  type AgentSetup,
  type FirstRunState,
  type ModelPolicy,
} from '@lotsman/core';

import { AdapterDialog } from './adapter-dialog.ts';
import { FirstRunPage } from './first-run-page.ts';
import { waitingPage } from './waiting-page.ts';

/** The most the chat waits for what the agent offers. It opens all the same then. */
const OFFER_WAIT_MS = 20_000;

export interface FirstRunOptions {
  readonly setup: AgentSetup;
  readonly modelPolicy?: ModelPolicy;
  /** An agent is here and said what it offers: a chat can open. */
  readonly onReady: () => void;
  readonly log: (line: string) => void;
  /** The host's own ways in, at the end of the page. */
  readonly others?: Gtk.Widget;
}

export class FirstRun {
  readonly widget = new Adw.Bin();
  readonly #options: FirstRunOptions;
  readonly #adapterDialog = new AdapterDialog();
  #page: FirstRunPage | null = null;
  #fetching: AbortController | null = null;
  #ended = false;

  constructor(options: FirstRunOptions) {
    this.#options = options;
  }

  /** Look at this computer, at the start and again when something was installed. */
  async look(): Promise<void> {
    try {
      const look = await this.#options.setup.look();
      // A download is on the page, with the button that stops it: finding nothing changes nothing there.
      if (look.agent !== null || !this.#fetching) await this.show(look);
    } catch (error) {
      this.#log(error);
      if (!this.#fetching) this.#draw(this.#options.setup.found, { kind: 'waiting' });
    }
  }

  async show(look: AgentLook): Promise<void> {
    if (this.#ended) return;
    if (look.agent === null) return this.#draw(look, { kind: 'waiting' });
    const { setup, modelPolicy, onReady } = this.#options;
    let { agents } = look;
    const [first] = agents;
    // opencode without a login takes a free model by itself, which one only it knows. The warning about it, or that
    // a provider is needed, has to stand there before the first message, so this one is asked first; it takes a
    // second or two.
    const needsProvider = first !== undefined && setup.needsProvider(first.id, modelPolicy);
    if (first?.id === OPENCODE_COMMAND.id && (setup.cache.probed(first.id) === null || needsProvider)) {
      this.wait(_('Starting the assistant…'));
      await Promise.race([
        // The person may have signed in elsewhere since.
        setup.probe([first], { force: needsProvider }),
        new Promise<void>((resolve) =>
          GLib.timeout_add(GLib.PRIORITY_DEFAULT, OFFER_WAIT_MS, () => (resolve(), GLib.SOURCE_REMOVE)),
        ),
      ]);
      if (this.#ended) return;
      agents = agents.slice(1);
    }
    this.#ended = true;
    onReady();
    void setup.probe(agents);
  }

  wait(sentence: string): void {
    this.#page = null;
    this.widget.child = waitingPage(sentence);
  }

  /** Before the window goes: ends a download and an adapter's install. */
  stop(): void {
    this.#ended = true;
    this.#fetching?.abort();
    this.#adapterDialog.cancel();
  }

  #log(error: unknown): void {
    this.#options.log(error instanceof Error ? error.message : String(error));
  }

  #draw(look: AgentLook, state: FirstRunState): void {
    const { setup, modelPolicy, others } = this.#options;
    const view = firstRunView(look, state, modelPolicyUnder(setup.limits, modelPolicy));
    if (view === null || this.#ended) return;
    if (this.#page) return this.#page.update(view);
    others?.unparent();
    this.#page = new FirstRunPage(
      view,
      {
        onFetch: () => void this.#fetch(look),
        onStop: () => this.#fetching?.abort(),
        onInstallAdapter: (offer) =>
          this.#adapterDialog.ask(this.widget, offer, {
            readyAtOnce: true,
            installed: () => void this.look(),
          }),
      },
      others,
    );
    this.widget.child = this.#page.widget;
  }

  /** The person pressed the button that names what is fetched. */
  async #fetch(before: AgentLook): Promise<void> {
    if (this.#fetching) return;
    const stop = (this.#fetching = new AbortController());
    let percent = -1;
    this.#draw(before, { kind: 'loading', received: 0 });
    try {
      const look = await this.#options.setup.fetchAgent({
        signal: stop.signal,
        onProgress: (received) => {
          const now = Math.floor((received * 100) / (before.download?.bytes ?? received));
          if (now === percent) return;
          percent = now;
          this.#draw(before, { kind: 'loading', received });
        },
      });
      await this.show(look);
    } catch (error) {
      this.#log(error);
      this.#draw(before, { kind: 'failed', why: error instanceof AgentInstallError ? error.kind : 'write' });
    } finally {
      this.#fetching = null;
    }
  }
}
