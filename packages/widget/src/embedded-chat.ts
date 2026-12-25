/**
 * `EmbeddedChat` — the chat with everything about agents done, for an app that embeds it (ADR 0062).
 *
 * The app names a folder of its own and its MCP servers. The rest is as in Lotsman's window: the agents found on
 * the computer with the picker, the accounts and the last choice; the offer of a missing adapter; the shipped
 * opencode where there is none, or one page with one button that fetches it. **And every agent is held to the
 * app's tools**, unless the app writes `limits: 'none'`.
 *
 * What it finds is `AgentSetup`'s, what the first page says is `firstRunView`'s, both in `@lotsman/core`.
 * This puts one of three pages on screen: looking, the first page, or the `LotsmanChat`, which is built only
 * once there is an agent.
 */

import Adw from '@girs/adw-1';
import GLib from '@girs/glib-2.0';
import GObject from '@girs/gobject-2.0';
import Gtk from '@girs/gtk-4.0';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import {
  _,
  accountsFromSettings,
  AgentInstallError,
  AgentSetup,
  firstRunView,
  freeModelsAllowed,
  lotsmanPathsUnder,
  modelPolicyUnder,
  OPENCODE_COMMAND,
  transcriptHistory,
  type AgentChatOptions,
  type AgentLook,
  type AgentSetupOptions,
  type FirstRunState,
  type ModelPolicy,
} from '@lotsman/core';
import {
  createSessionStore,
  withFolder,
  withReported,
  withWanted,
  type SessionStore,
} from '@lotsman/session';

import { AdapterDialog } from './adapter-dialog.ts';
import { LotsmanChat, type LotsmanChatOptions } from './chat.ts';
import { installWidgetCss } from './css.ts';
import { FirstRunPage } from './first-run-page.ts';

/** The most the chat waits for what the agent offers. It opens all the same then. */
const OFFER_WAIT_MS = 20_000;

type OwnParts =
  | keyof AgentChatOptions
  | 'newChat'
  | 'adapterReadyAtOnce'
  | 'onAdapterInstalled'
  | 'noAgentPage';

export interface EmbeddedChatOptions
  extends
    Omit<LotsmanChatOptions, OwnParts>,
    Pick<AgentSetupOptions, 'limits' | 'setting' | 'accounts' | 'pinned'> {
  /**
   * A folder of the app's own, only for the chat. Made if it is not there, for its owner only. The conversations
   * with their full text go into it, a downloaded agent, the last choice.
   */
  readonly dir: string;
  /** See `LotsmanChatOptions.newChat`. Absent: an empty folder in `dir`; an agent held to tools reads no files. */
  readonly newChat?: LotsmanChatOptions['newChat'];
  /** The chat is there: open a stored conversation, or keep it for a menu. A new chat is on screen. */
  readonly onChat?: (chat: LotsmanChat) => void;
}

export class EmbeddedChat extends Adw.Bin {
  static readonly GTypeName = 'LotsmanEmbeddedChat';

  readonly #options: EmbeddedChatOptions;
  readonly #adapterDialog = new AdapterDialog();
  readonly #stopFetch = { now: null as AbortController | null };
  #page: FirstRunPage | null = null;
  #chat: LotsmanChat | null = null;
  #ended = false;
  /** What is known about the agents here, for an app that shows more of it. */
  readonly setup: AgentSetup;
  /** The conversations of this app. */
  readonly sessions: SessionStore;
  /** Resolves once the first look is over and a page or the chat is on screen. */
  readonly ready: Promise<void>;

  constructor(options: EmbeddedChatOptions) {
    super();
    installWidgetCss();
    this.#options = options;
    mkdirSync(options.dir, { recursive: true, mode: 0o700 });
    const paths = lotsmanPathsUnder(options.dir);
    this.sessions = createSessionStore(paths.sessionsFile);
    // Only the names and folders the person gave their accounts in Lotsman; out of reach in another sandbox.
    const settings = join(GLib.get_user_config_dir(), 'lotsman', 'settings.json');
    this.setup = new AgentSetup({
      paths,
      accounts: options.accounts ?? (() => accountsFromSettings(settings)),
      ...(options.limits ? { limits: options.limits } : {}),
      ...(options.setting ? { setting: options.setting } : {}),
      ...(options.pinned ? { pinned: options.pinned } : {}),
      log: (line) => this.#log(line),
    });
    this.setup.onOffered = () => this.#chat?.refreshOffered();
    this.#wait(_('Looking for an agent…'));
    this.ready = this.look().catch((error: unknown) => {
      this.#log(error instanceof Error ? error.message : String(error));
      this.#draw(this.setup.found, { kind: 'waiting' });
    });
  }

  /** The chat, once there is an agent. */
  get chat(): LotsmanChat | null {
    return this.#chat;
  }

  /** Look at this computer again, say after the app saw that something was installed. */
  async look(): Promise<void> {
    await this.#show(await this.setup.look());
  }

  /** Before the window goes: ends the agent's process, a download, a look. */
  async shutdown(): Promise<void> {
    this.#ended = true;
    this.#stopFetch.now?.abort();
    this.#adapterDialog.cancel();
    await Promise.all([this.setup.stop(), this.#chat?.shutdown()]);
  }

  /** What the host allows, without the free models where limits hold. */
  get #policy(): ModelPolicy | undefined {
    return modelPolicyUnder(this.setup.limits, this.#options.modelPolicy);
  }

  #log(line: string): void {
    if (this.#options.onNotice) this.#options.onNotice(line);
    else console.error(line);
  }

  async #show(look: AgentLook): Promise<void> {
    if (this.#ended) return;
    if (this.#chat) return this.#chat.setAgents(this.setup.chatOptions());
    if (look.agent === null) return this.#draw(look, { kind: 'waiting' });
    let { agents } = look;
    const [first] = agents;
    // opencode without a login takes a free model by itself, which one only it knows. The warning about it, or that
    // a provider is needed, has to stand there before the first message, so this one is asked first; it takes a
    // second or two.
    const needsProvider =
      first !== undefined && this.setup.needsProvider(first.id, this.#options.modelPolicy);
    if (first?.id === OPENCODE_COMMAND.id && (this.setup.cache.probed(first.id) === null || needsProvider)) {
      this.#wait(_('Starting the assistant…'));
      await Promise.race([
        // The person may have signed in elsewhere since.
        this.setup.probe([first], { force: needsProvider }),
        new Promise<void>((resolve) =>
          GLib.timeout_add(GLib.PRIORITY_DEFAULT, OFFER_WAIT_MS, () => (resolve(), GLib.SOURCE_REMOVE)),
        ),
      ]);
      if (this.#ended || this.#chat) return;
      agents = agents.slice(1);
    }
    this.#open();
    void this.setup.probe(agents);
  }

  #open(): void {
    const {
      dir,
      limits: _limits,
      setting: _setting,
      accounts: _accounts,
      pinned: _pinned,
      onChat,
      ...own
    } = this.#options;
    const { sessions } = this;
    const [first] = this.setup.found.agents;
    const work = join(dir, 'work');
    if (own.newChat === undefined) mkdirSync(work, { recursive: true, mode: 0o700 });
    const chat = new LotsmanChat({
      createSession: (record) => void sessions.create(record),
      appendTurns: (id, entries) => void sessions.append(id, entries),
      history: transcriptHistory(sessions),
      saveWanted: (id, wanted) => void sessions.update(id, (record) => withWanted(record, wanted)),
      saveReported: (id, reported) => void sessions.update(id, (record) => withReported(record, reported)),
      saveFolder: (id, cwd, news) => void sessions.update(id, (record) => withFolder(record, cwd, news)),
      // Without free models a provider is the first thing the person needs. What the agent offered tells better
      // than the login server whether there is one that works here; if it was not asked, the server is.
      providerOnboarding: freeModelsAllowed(this.#policy)
        ? 'in-warning'
        : first === undefined ||
          this.setup.cache.read(first.id) === null ||
          this.setup.needsProvider(first.id, this.#options.modelPolicy),
      ...own,
      newChat: own.newChat === undefined ? { cwd: work, home: GLib.get_home_dir() } : own.newChat,
      ...this.setup.chatOptions(),
      adapterReadyAtOnce: true,
      onAdapterInstalled: () => this.#lookAgain(),
    });
    chat.vexpand = true;
    this.#chat = chat;
    this.#page = null;
    this.child = chat;
    chat.newChat();
    onChat?.(chat);
  }

  #lookAgain(): void {
    this.look().catch((error: unknown) => this.#log(error instanceof Error ? error.message : String(error)));
  }

  #wait(title: string): void {
    this.#page = null;
    const spinner = new Adw.Spinner({ widthRequest: 32, heightRequest: 32, halign: Gtk.Align.CENTER });
    this.child = new Adw.StatusPage({ title, vexpand: true, cssClasses: ['compact'], child: spinner });
  }

  #draw(look: AgentLook, state: FirstRunState): void {
    const view = firstRunView(look, state, this.#policy);
    if (view === null || this.#ended) return;
    if (this.#page) return this.#page.update(view);
    this.#page = new FirstRunPage(view, {
      onFetch: () => void this.#fetch(),
      onStop: () => this.#stopFetch.now?.abort(),
      onInstallAdapter: (offer) =>
        this.#adapterDialog.ask(this, offer, { readyAtOnce: true, installed: () => this.#lookAgain() }),
    });
    this.child = this.#page.widget;
  }

  /** The person pressed the button that names what is fetched. */
  async #fetch(): Promise<void> {
    if (this.#stopFetch.now) return;
    const stop = (this.#stopFetch.now = new AbortController());
    const before = this.setup.found;
    let percent = -1;
    this.#draw(before, { kind: 'loading', received: 0 });
    try {
      const look = await this.setup.fetchAgent({
        signal: stop.signal,
        onProgress: (received) => {
          const now = Math.floor((received * 100) / (before.download?.bytes ?? received));
          if (now === percent) return;
          percent = now;
          this.#draw(before, { kind: 'loading', received });
        },
      });
      await this.#show(look);
    } catch (error) {
      const known = error instanceof AgentInstallError;
      this.#log(error instanceof Error ? error.message : String(error));
      this.#draw(before, { kind: 'failed', why: known ? error.kind : 'write' });
    } finally {
      this.#stopFetch.now = null;
    }
  }
}

GObject.registerClass({ GTypeName: EmbeddedChat.GTypeName }, EmbeddedChat);
