/**
 * Sessions of other devices in the window (ADR 0034 §8 as amended, plan 4.12, 4.8): their rows go into
 * the one session list (`onDevices`, `SessionList.setRemote`), and a page for one session that is **the same `LotsmanChat`** as a local one, over a
 * `ChatBackend` whose calls go through a tunnel to the origin's session host (`RemoteBackend`, `resume`).
 * The origin checks every call against this device's rights: `view` follows, `start` prompts, cancels
 * and switches the model or mode, `grant` answers a card. Without a tunnel (an older origin, no right to
 * start a stored session) the chat shows the polled transcript and says why it cannot send.
 *
 * **Memory only.** Lists and transcripts live in a `RemoteSessions` (`@lotsman/core`) for the window's
 * lifetime; nothing is written. A device that goes offline keeps its last list, greyed; one that is
 * revoked or takes `view` away disappears.
 *
 * **Cards** are the hosted session's own, drawn by the chat (without `*_always`, ADR 0034 §4); the
 * strip's mirrors still answer through the origin (`reply`/`grant`), first answer wins.
 *
 * **Through whichever process runs the node.** The window's own node, or `lotsman listen`'s over the
 * session host's link (`devices.*` calls). Only when `listen` holds the node and no link reaches it does
 * the sidebar say so in one line.
 */

import type { DeviceLooks } from '../../core/device-looks.ts';
import { _, fmt } from '../../i18n.ts';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  LinkCaller,
  RemoteBackend,
  startOnDevice,
  talkOnDevice,
  type DeviceTalk,
  type StartParent,
  type AgentCommand,
  RemoteSessions,
  TunnelLink,
  asChatBackend,
  isOpen,
  mirrorAsks,
  type AskAnswer,
  parseHostInfo,
  parseLiveEntries,
  type DeviceLook,
  type HostInfo,
  type PromptImage,
  transcriptEntryOf,
  type ChatBackendFactory,
  type Question,
  type RemoteDevice,
  type SessionFetcher,
  type WireEntry,
  type WireSession,
  joinFolder,
  parentFolder,
  parseFolderList,
} from '@lotsman/core';
import { newSession, type SessionRecord } from '@lotsman/session';
import type { LotsmanChat } from '@lotsman/widget';

import { DeviceInfos } from '../../core/device-infos.ts';
import { REMOTE_ASIDE_MS } from '../../core/remote-pace.ts';
import type { RemotePeer } from '../../core/remote-peers.ts';
import type { RestartHost } from '../../core/restart-agent.ts';
import { CSS } from './css.ts';
import type { DeviceChoice } from '../../core/device-choice.ts';
import { RemoteFolderSwitch } from './remote-folder-switch.ts';

export interface RemoteSessionsHost {
  /** Paired devices the node knows: the window's own, or `listen`'s over the link. */
  peers(): RemotePeer[] | Promise<RemotePeer[]>;
  readonly fetcher: SessionFetcher;
  /** The question store, fresh: the mirrors are the cards of a remote session. */
  questions(): Question[];
  /** Hand an answer to a mirror on (the strip's `RemoteQuestionHost.answer`). */
  answer(mirrorId: string, text: string): void;
  /** Whether a `listen` holds the node and the window cannot reach it: nothing shown, the sidebar says why. */
  listenHoldsNode?(): boolean;
  /** A caller to the device's session host (plan 4.8); absent or rejecting: the chat only reads. */
  tunnel?(device: string): Promise<LinkCaller>;
  /** Bytes to a device as a file (ADR 0036 §4): how a pasted image reaches a session there. */
  upload?(
    device: string,
    bytes: Uint8Array,
    offer: { readonly name?: string; readonly mime?: string; readonly meta?: unknown },
  ): Promise<string>;
}

export interface RemoteSessionsOptions {
  readonly host: RemoteSessionsHost;
  /** Put `page` on screen: the window shows it in its content pane. */
  readonly show: () => void;
  /** What is on the page and on which device: the window's header bar says it, the page does not. */
  readonly onHeading: (title: string, subtitle: string) => void;
  /** The window's chat, built like a local one on `backend`, not added to the window's own chats. */
  readonly chat: (backend: ChatBackendFactory, device: string) => LotsmanChat;
  readonly log?: (line: string) => void;
  /** What each device last said it is, kept for when it is away. */
  readonly looks?: Pick<DeviceLooks, 'get' | 'set'>;
  /** The devices and their sessions changed: the window puts them into its session list. */
  readonly onDevices?: (devices: readonly (RemoteDevice & { readonly look?: DeviceLook })[]) => void;
  /** *This device* chosen on the form's *Device* row: the window opens its own new chat. */
  readonly onLocal?: (carry: NewSessionCarry) => void;
  /** The *Device* row's entries, *this device* first (`deviceChoices`). */
  readonly choices?: () => readonly DeviceChoice[];
}

/** How long a dialog waits for the devices to say what they run before it goes by what they said last. */
const INFO_WAIT_MS = 2500;

/** A remote session on screen, and the chat drawing it. */
interface OpenPage {
  readonly device: string;
  readonly sessionId: string;
  readonly chat: LotsmanChat;
  readonly caller: LinkCaller | null;
  /** The origin's host took this chat as a viewer: live events, and what the device's rights allow. */
  live: boolean;
  /** That host took it once: when its tunnel ends, the page tries to open it anew. */
  wasLive: boolean;
  /** When it was last opened anew, or a try to do so began. */
  triedAt: number;
  isTrying: boolean;
  /** What came of the tries: nobody there took it, or why it is refused. Then only the person tries again. */
  outcome: 'unanswered' | { readonly refused: string } | null;
  /** The device's name, also when it is not known any more. */
  deviceName: string;
  /** The session's id there; `''` before a new one has it. */
  readonly session: () => string;
  /** How many polled lines the chat was opened with; `-1` before the first. */
  shown: number;
  /** The ask mirrors shown as cards here (#358), by local mirror id. */
  readonly asks: Map<
    string,
    { settle(end: { answer: AskAnswer; where: string | null } | { why: string }): void }
  >;
}

/** A link that is already gone: the chat built on it reads only. */
function goneLink(): LinkCaller {
  const link = new TunnelLink(
    () => undefined,
    () => undefined,
  );
  link.ended();
  return new LinkCaller(link);
}

/** After the first try at once. A device can be there for hours without a session host. */
const REOPEN_MS = REMOTE_ASIDE_MS;

/** A chat its host once took has no tunnel any more. */
const isLost = (page: OpenPage): boolean => page.wasLive && page.caller?.link.closed === true;

/** A remote session as the chat opens it: the folder's last segment, never the origin's path. */
function recordOf(session: WireSession, entries: readonly WireEntry[]): SessionRecord {
  const base = newSession({
    id: session.id,
    agent: session.agent,
    cwd: session.folder,
    title: session.label,
    at: session.updatedAt,
  });
  return {
    ...base,
    ...(session.agentChild && session.parent !== undefined
      ? { parent: session.parent, agentChild: true as const }
      : {}),
    turns: entries.map(transcriptEntryOf),
  };
}

/**
 * What a new session takes along when the person switches its device (ADR 0034 §10, #319): the
 * session it goes under, and what they had typed. The draft is text only, like every carried draft.
 */
export interface NewSessionCarry {
  /** The local session it is a sub-session of; the origin stores it as `parent` on this device. */
  readonly parent?: string;
  readonly draft?: string;
  /** What the form said, for the way back to it when its worktree could not be made. */
  readonly form?: RemoteStart;
}

interface RemoteStart {
  readonly agent: string;
  readonly cwd: string;
  /** Its own worktree there, on this branch; `null`: that device names it. */
  readonly worktree?: { readonly branch: string | null };
}

export class RemoteSessionsPane {
  readonly sidebar = new Gtk.Label({
    label: _('Sessions of other devices are not shown while `lotsman listen` runs the device node.'),
    wrap: true,
    xalign: 0,
    marginStart: 12,
    marginEnd: 12,
    marginTop: 8,
    marginBottom: 8,
    visible: false,
    cssClasses: [CSS.dim, 'caption'],
  });
  readonly page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  readonly #options: RemoteSessionsOptions;
  readonly #sessions: RemoteSessions;
  #title = '';
  /** Why the chat does not go on now, over it: too long for the header bar. */
  readonly #lost = new Gtk.Label({ xalign: 0, wrap: true, cssClasses: [CSS.dim, 'caption'] });
  /** Back to "Run where?" from a chat that could not begin, with what was written. */
  readonly #back = new Gtk.Button({
    label: _('Change Folder or Branch'),
    halign: Gtk.Align.START,
    visible: false,
  });
  /** The two above; not there while neither has anything to say. */
  readonly #head = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    marginTop: 8,
    marginBottom: 8,
    marginStart: 12,
    marginEnd: 12,
    visible: false,
  });
  #again: NewSessionCarry = {};
  #open: OpenPage | null = null;
  /** "Run where?" on screen, before its chat. */
  #form: Gtk.Widget | null = null;
  /** What the rows were last drawn from; `null`: they are drawn again, whatever it was. */
  #drawn: { readonly held: boolean; readonly peers: boolean; readonly changes: number } | null = null;
  #busy = false;
  /** The lists were asked for while a tick ran. */
  #owed = false;
  /** What each online device's host said about itself (`info`); dropped when it goes offline. */
  readonly #infos = new DeviceInfos((device) => this.#askInfo(device));
  /** The paired devices of the last tick, also those that show no sessions. */
  #peers: readonly RemotePeer[] = [];

  constructor(options: RemoteSessionsOptions) {
    this.#options = options;
    this.#sessions = new RemoteSessions(options.host.fetcher);
    this.#head.append(this.#lost);
    this.#head.append(this.#back);
    this.#back.connect('clicked', () => {
      const open = this.#open;
      if (!open) return;
      const { draft: _sent, ...rest } = this.#again;
      const draft = open.chat.unsent;
      void this.newSession(open.device, { ...rest, ...(draft.trim() === '' ? {} : { draft }) });
    });
    this.page.append(this.#head);
  }

  /** The devices with their last lists and what they are, as the window shows them. */
  devices(): readonly (RemoteDevice & { readonly look?: DeviceLook })[] {
    return this.#sessions.devices().map((device) => {
      const look = this.#options.looks?.get(device.id);
      return look ? { ...device, look } : device;
    });
  }

  /** A device's OS, arch and agents, once its host answered `info`. */
  info(device: string): HostInfo | null | undefined {
    return this.#infos.get(device);
  }

  /** Whether any device is paired, so a session could go somewhere. */
  get hasPeers(): boolean {
    return this.#peers.length > 0;
  }

  /**
   * The paired devices and what each online one says about itself now: a right granted a minute ago
   * counts. One that does not answer in time keeps what it said before.
   */
  async peersWithInfo(): Promise<readonly (RemotePeer & { readonly info: HostInfo | null })[]> {
    const peers = await this.#options.host.peers();
    return Promise.all(
      peers.map(async (peer) => {
        if (!peer.online) return { ...peer, info: this.#infos.get(peer.id) ?? null };
        return { ...peer, info: await this.infoNow(peer.id) };
      }),
    );
  }

  /** What an online device says about itself now; what it said before when it does not answer in time. */
  async infoNow(device: string): Promise<HostInfo | null> {
    const known = this.#infos.get(device) ?? null;
    const fresh = this.#infos.ask(device).then(
      (info) => info ?? known,
      () => known,
    );
    const late = new Promise<HostInfo | null>((resolve) => setTimeout(() => resolve(known), INFO_WAIT_MS));
    return Promise.race([fresh, late]);
  }

  async #askInfo(device: string): Promise<HostInfo | null> {
    const caller = await this.#options.host.tunnel?.(device);
    if (!caller) return null;
    try {
      return parseHostInfo(await caller.call('info'));
    } finally {
      caller.link.close();
    }
  }

  /** Ask each online device's host for its OS and agents until it answered; never waits, never twice at once. */
  #learnInfo(peers: readonly RemotePeer[]): void {
    const tunnel = this.#options.host.tunnel;
    for (const peer of peers) {
      if (!peer.online) {
        this.#infos.drop(peer.id);
        continue;
      }
      if (!tunnel || !this.#infos.due(peer.id, Date.now())) continue;
      void this.#infos
        .ask(peer.id)
        .then((info) => {
          if (!info) return;
          this.#options.looks?.set(peer.id, info);
          this.#drawn = null;
          this.#drawSidebar();
        })
        .catch((error: unknown) =>
          this.#options.log?.(`device info: ${error instanceof Error ? error.message : String(error)}`),
        );
    }
  }

  /** Whether a session of another device can be shown (`routeTarget`'s `hasRemote`). */
  has(device: string, sessionId: string): boolean {
    return this.#sessions.has(device, sessionId);
  }

  /** Whether the page on screen holds the open card of this question. */
  holdsQuestion(device: string, sessionId: string, question: string): boolean {
    const open = this.#open;
    return (
      open !== null &&
      open.device === device &&
      open.sessionId === sessionId &&
      open.chat.holdsQuestion(question)
    );
  }

  /**
   * Start a session on `device` and send its first message without opening a page (#317): the
   * asking session's child, shown under it across devices. `null` when no tunnel or nothing started.
   */
  async startHeadless(
    device: string,
    start: { readonly agent: string; readonly cwd: string },
    prompt: string,
    parent: string | null,
    command: AgentCommand,
  ): Promise<string | null> {
    const caller = await this.#options.host.tunnel?.(device);
    if (!caller) return null;
    try {
      return await startOnDevice(
        caller,
        { ...start, ...(parent ? { parent: { id: parent, onCaller: true as const } } : {}) },
        prompt,
        command,
      );
    } finally {
      caller.link.close();
    }
  }

  /** An agent's message to a session there (ADR 0035 §3), headless; that device checks it. */
  async talkHeadless(
    device: string,
    id: string,
    text: string,
    from: { readonly session: string; readonly label: string },
    waitMs: number | null,
    command: AgentCommand,
  ): Promise<DeviceTalk> {
    const caller = await this.#options.host.tunnel?.(device);
    if (!caller) throw new Error('that device cannot be reached from here');
    try {
      return await talkOnDevice(caller, from, id, text, command, waitMs);
    } finally {
      caller.link.close();
    }
  }

  /** One call to the session host of `device`, which checks this device's rights. */
  async call(device: string, op: string, args: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
    const caller = await this.#options.host.tunnel?.(device);
    if (!caller) throw new Error('that device cannot be reached from here');
    try {
      return await caller.call(op, args);
    } finally {
      caller.link.close();
    }
  }

  /** Read the lists of `devices` again now, after something changed there. */
  async refresh(devices: readonly string[]): Promise<void> {
    await Promise.all(
      this.#peers
        .filter(({ id }) => devices.includes(id))
        .map(({ id, name, online }) => this.#sessions.refresh(id, name, online)),
    );
    this.#drawSidebar();
  }

  /** The session host of `device`, for restarting an agent there (#433). */
  restartHost(device: string): RestartHost {
    const call = (op: string, args: Record<string, unknown> = {}): Promise<unknown> =>
      this.call(device, op, args);
    return {
      live: async () => parseLiveEntries(await call('list')),
      restart: (id, stop) => call('restart', { id, stop }),
    };
  }

  /** A device's sessions, fresh, for a session tool. */
  listFor(device: string): Promise<readonly WireSession[]> {
    return this.#options.host.fetcher.listSessions(device);
  }

  /** A session's latest window there, for a session tool. */
  async readFor(device: string, id: string): Promise<readonly WireEntry[]> {
    return (await this.#options.host.fetcher.readSession(device, id)).entries;
  }

  /** Open a session's page; with `question`, scroll to its card once the transcript is in. */
  async open(device: string, sessionId: string, question?: string): Promise<void> {
    const session = this.#sessions.session(device, sessionId);
    if (!session) return;
    const here = this.#open;
    if (here?.device === device && isLost(here) && here.session() === sessionId) void this.#reopen(true);
    else if (here?.device !== device || here.sessionId !== sessionId) {
      this.#close();
      let caller: LinkCaller | null = null;
      try {
        caller = (await this.#options.host.tunnel?.(device)) ?? null;
      } catch (error) {
        this.#options.log?.(`remote chat: ${error instanceof Error ? error.message : String(error)}`);
      }
      // Another click won the race while the tunnel opened.
      if (this.#open) caller?.link.close();
      if (this.#open) return;
      this.#mount(device, sessionId, caller, { resume: sessionId });
    }
    this.#title = session.label;
    this.#drawHeading();
    this.#options.show();
    await this.#follow();
    if (question) this.#open?.chat.revealQuestion(question);
  }

  /** The chat on `caller`, on screen as the open page. */
  #mount(
    device: string,
    sessionId: string,
    caller: LinkCaller | null,
    target: { readonly resume: string } | { readonly start: RemoteStart & { parent?: StartParent } },
    /** Its worktree was not made, or the start was refused: nothing began, and the message is in the entry. */
    notStarted?: () => void,
  ): OpenPage {
    let remote: RemoteBackend | null = null;
    // An image is for the session as the host knows it; a new one has its id once it started.
    const session = (): string =>
      ((remote?.read('snapshot') as { sessionId?: string | null } | null)?.sessionId ?? sessionId) ||
      sessionId;
    const chat = this.#options.chat((given) => {
      const options = {
        ...given,
        events: {
          ...given.events,
          onNotStarted: (text: string, images: readonly PromptImage[]) => {
            given.events.onNotStarted?.(text, images);
            notStarted?.();
          },
        },
      };
      const upload = this.#options.host.upload;
      remote = new RemoteBackend(caller ?? goneLink(), options, {
        ...target,
        ...(upload
          ? {
              upload: (bytes: Uint8Array, image: { readonly mimeType: string }) =>
                upload(device, bytes, {
                  name: image.mimeType === 'image/png' ? 'image.png' : 'image.jpg',
                  mime: image.mimeType,
                  meta: { prompt: session() },
                }),
            }
          : {}),
      });
      return asChatBackend(remote);
    }, device);
    chat.vexpand = true;
    this.page.append(chat);
    const page: OpenPage = {
      device,
      sessionId,
      chat,
      caller,
      live: false,
      wasLive: false,
      triedAt: -REOPEN_MS,
      isTrying: false,
      outcome: null,
      deviceName: device,
      session,
      shown: -1,
      asks: new Map(),
    };
    this.#open = page;
    const ready = (remote as RemoteBackend | null)?.ready;
    void ready?.then((sub) => {
      page.live = sub !== null && caller?.link.closed === false;
      page.wasLive ||= sub !== null;
      if (sub === null) notStarted?.();
      if (this.#open === page) this.#drawHeading();
    });
    caller?.link.onClose(() => {
      page.live = false;
      if (this.#open !== page) return;
      this.#drawHeading();
      void this.tick().catch((error: unknown) => this.#options.log?.(`remote sessions: ${String(error)}`));
    });
    return page;
  }

  /**
   * "Run where?" on `device` (plan 4.5): its OS and agents from its host (`info`), a folder typed as a
   * path there, then the same chat on a session that host starts (`start`). Its host checks `start`.
   */
  async newSession(device: string, carry: NewSessionCarry = {}): Promise<void> {
    this.#close();
    if (this.#form) this.page.remove(this.#form);
    this.#form = null;
    const name = this.#sessions.devices().find((entry) => entry.id === device)?.name ?? device;
    this.#title = _('New session');
    this.#options.onHeading(this.#title, fmt(_('Session on {device}'), { device: name }));
    const form = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 12,
      marginStart: 12,
      marginEnd: 12,
      marginTop: 12,
      vexpand: true,
    });
    this.#form = form;
    this.page.append(form);
    this.#options.show();
    form.append(this.#deviceRow(device, carry));
    const problem = new Gtk.Label({ wrap: true, xalign: 0, visible: false, cssClasses: ['error'] });
    form.append(problem);
    const fail = (error: unknown): void => {
      problem.label = error instanceof Error ? error.message : String(error);
      problem.visible = true;
    };
    let caller: LinkCaller;
    let info: HostInfo | null;
    try {
      const opened = this.#options.host.tunnel?.(device);
      if (!opened) throw new Error(_('This window reaches no device node.'));
      caller = await opened;
      info = parseHostInfo(await caller.call('info'));
    } catch (error) {
      return fail(error);
    }
    if (this.#form !== form) return caller.link.close();
    if (!info || info.agents.length === 0) {
      caller.link.close();
      return fail(_('That device offers no agent to start.'));
    }
    const agents = info.agents;
    form.append(
      new Gtk.Label({
        label: fmt(_('Run where? {device} · {os} {arch}'), { device: name, os: info.os, arch: info.arch }),
        xalign: 0,
        wrap: true,
        cssClasses: ['heading'],
      }),
    );
    const agent = Gtk.DropDown.new_from_strings(agents.map((entry) => entry.label));
    agent.update_property([Gtk.AccessibleProperty.LABEL], [_('Agent')]);
    agent.selected = Math.max(
      0,
      agents.findIndex(({ id }) => id === carry.form?.agent),
    );
    form.append(agent);
    const folder = new Gtk.Entry({ text: carry.form?.cwd ?? info.home, hexpand: true });
    folder.update_property([Gtk.AccessibleProperty.LABEL], [fmt(_('Folder on {device}'), { device: name })]);
    form.append(
      new Gtk.Label({
        label: fmt(_('Folder on {device}'), { device: name }),
        xalign: 0,
        cssClasses: [CSS.dim, 'caption'],
      }),
    );
    const folderLine = new Gtk.Box({ spacing: 6 });
    folderLine.append(folder);
    folderLine.append(this.#folderPicker(caller, folder));
    form.append(folderLine);
    const own = new RemoteFolderSwitch(caller, () => folder.text.trim(), carry.form?.worktree);
    folder.connect('changed', () => own.look());
    form.append(own.widget);
    const start = new Gtk.Button({
      label: _('Start'),
      cssClasses: ['suggested-action', 'pill'],
      halign: Gtk.Align.END,
    });
    form.append(start);
    const go = async (): Promise<void> => {
      const chosen = agents[agent.selected];
      if (!chosen || !start.sensitive) return;
      problem.visible = false;
      const cwd = folder.text.trim();
      // Asked again for the name that is written there: a taken one is said here, where it can be changed.
      start.sensitive = false;
      let worktree: RemoteStart['worktree'] | null;
      try {
        worktree = await own.wish();
      } catch (error) {
        return fail(error);
      } finally {
        start.sensitive = true;
      }
      if (this.#form !== form) return;
      this.page.remove(form);
      this.#form = null;
      const parent = carry.parent ? { parent: { id: carry.parent, onCaller: true as const } } : {};
      const wanted: RemoteStart = { agent: chosen.id, cwd, ...(worktree ? { worktree } : {}) };
      const isAgain = worktree
        ? () => {
            this.#again = { ...carry, form: wanted };
            this.#back.visible = true;
            this.#drawHeading();
          }
        : undefined;
      this.#mount(device, '', caller, { start: { ...wanted, ...parent } }, isAgain);
      if (carry.draft) this.#open?.chat.restoreDraft(carry.draft);
      this.#drawHeading();
    };
    start.connect('clicked', () => void go());
    folder.connect('activate', () => void go());
  }

  /**
   * Browse the device's folders (#323): a popover of the subfolders of what the entry holds, one
   * level per click, the entry following. Names only, under the `start` right; a device without it
   * gets the reason in the popover and keeps typing.
   */
  #folderPicker(caller: LinkCaller, entry: Gtk.Entry): Gtk.MenuButton {
    const list = new Gtk.ListBox({
      selectionMode: Gtk.SelectionMode.NONE,
      cssClasses: ['navigation-sidebar'],
    });
    const scroller = new Gtk.ScrolledWindow({
      child: list,
      hscrollbarPolicy: Gtk.PolicyType.NEVER,
      propagateNaturalHeight: true,
      maxContentHeight: 320,
      minContentWidth: 240,
    });
    const popover = new Gtk.Popover({ child: scroller });
    const button = new Gtk.MenuButton({
      iconName: 'folder-open-symbolic',
      tooltipText: _('Browse folders'),
      popover,
      valign: Gtk.Align.CENTER,
    });
    button.update_property([Gtk.AccessibleProperty.LABEL], [_('Browse folders')]);
    const row = (label: string, onPick: (() => void) | null): void => {
      const item = new Gtk.ListBoxRow({
        child: new Gtk.Label({ label, xalign: 0, ellipsize: Pango.EllipsizeMode.MIDDLE }),
        activatable: onPick !== null,
      });
      if (onPick) item.connect('activate', onPick);
      list.append(item);
    };
    const show = async (path: string): Promise<void> => {
      list.remove_all();
      try {
        const found = parseFolderList(await caller.call('folders', { path }));
        if (!found) throw new Error(_('The device sent no folder list.'));
        entry.text = found.path;
        const up = parentFolder(found.path);
        if (up !== null) row('..', () => void show(up));
        for (const dir of found.dirs) row(dir, () => void show(joinFolder(found.path, dir)));
        if (found.dirs.length === 0) row(_('No subfolders'), null);
      } catch (error) {
        row(error instanceof Error ? error.message : String(error), null);
      }
    };
    popover.connect('show', () => void show(entry.text.trim() || '/'));
    return button;
  }

  /**
   * The same *Device* row as on the new-chat card (ADR 0034 §10): switching to *this device* hands back
   * to the window's own new chat, another device redraws this form for it.
   */
  #deviceRow(device: string, carry: NewSessionCarry): Gtk.Widget {
    const choices = this.#options.choices?.() ?? [];
    const here = choices.findIndex((choice) => choice.id === device);
    const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4 });
    if (choices.length < 2 || here < 0) return box;
    box.append(new Gtk.Label({ label: _('Device'), xalign: 0, cssClasses: [CSS.dim, 'caption'] }));
    const drop = Gtk.DropDown.new_from_strings(choices.map((choice) => choice.title));
    drop.selected = here;
    drop.update_property([Gtk.AccessibleProperty.LABEL], [_('Device')]);
    drop.connect('notify::selected', () => {
      const chosen = choices[drop.selected];
      if (!chosen || chosen.id === device) return;
      if (chosen.id === null) {
        this.#close();
        this.#options.onLocal?.(carry);
      } else void this.newSession(chosen.id, carry);
    });
    box.append(drop);
    return box;
  }

  #drawHeading(): void {
    const open = this.#open;
    if (!open) return;
    // A session started here gets its title there, and one can be renamed while it is on screen.
    this.#title = this.#sessions.session(open.device, open.session())?.label ?? this.#title;
    open.deviceName =
      this.#sessions.devices().find((entry) => entry.id === open.device)?.name ?? open.deviceName;
    const where = open.live || isLost(open) ? _('Session on {device}') : _('On {device} · read only');
    this.#options.onHeading(this.#title, fmt(where, { device: open.deviceName }));
    this.#lost.visible = isLost(open);
    if (isLost(open)) this.#lost.label = this.#lostText(open);
    this.#head.visible = this.#lost.visible || this.#back.visible;
  }

  /** The first open card of a listed remote session, for `LOTSMAN_APP_REMOTE_CARD`. */
  firstCard(): { device: string; sessionId: string; question: string } | null {
    const now = new Date();
    for (const question of this.#options.host.questions()) {
      const origin = question.origin;
      if (!origin || !question.sessionId || !question.card || !isOpen(question, now)) continue;
      if (this.#sessions.has(origin.device, question.sessionId))
        return { device: origin.device, sessionId: question.sessionId, question: origin.id };
    }
    return null;
  }

  /** Send `text` in the remote chat on screen, as the entry would; `'ignored'` when none is live. */
  send(text: string): 'sent' | 'queued' | 'ignored' {
    const open = this.#open;
    return open?.live ? open.chat.send(text) : 'ignored';
  }

  /** Press a button of the page on screen by its label, as a click would; whether one was there. */
  press(label: string): boolean {
    const find = (widget: Gtk.Widget): Gtk.Button | null => {
      if (widget instanceof Gtk.Button && widget.label === label) return widget;
      for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const button = find(this.page);
    button?.emit('clicked');
    return button !== null;
  }

  /** The session on screen, or `null` when no page is open. */
  current(): { readonly device: string; readonly sessionId: string } | null {
    return this.#open ? { device: this.#open.device, sessionId: this.#open.sessionId } : null;
  }

  /** The chat on screen, or `null` when no page is open. */
  get chat(): LotsmanChat | null {
    return this.#open?.chat ?? null;
  }

  /** The page left the screen: stop following, forget the transcript. */
  hide(): void {
    this.#close();
  }

  /**
   * As often as `remotePaceMs` says: the lists of every connected peer, and the open transcript. With
   * `'presence'`, for a window nobody sees, only who is there. Never two at once.
   */
  async tick(what: 'lists' | 'presence' = 'lists'): Promise<void> {
    if (this.#busy) {
      this.#owed ||= what === 'lists';
      return;
    }
    this.#busy = true;
    try {
      let peers: RemotePeer[];
      try {
        peers = await this.#options.host.peers();
      } catch (error) {
        // `listen` went away or runs no node yet: keep what is shown, greyed like an offline device.
        this.#options.log?.(`remote sessions: ${error instanceof Error ? error.message : String(error)}`);
        peers = this.#sessions.devices().map((device) => ({ ...device, online: false }));
      }
      this.#peers = peers;
      const known = new Set(peers.map((peer) => peer.id));
      for (const device of this.#sessions.devices())
        if (!known.has(device.id)) this.#sessions.forget(device.id);
      const listed = new Set(this.#sessions.devices().map((device) => device.id));
      for (const { id, name, online } of peers)
        if (what === 'lists' || !listed.has(id)) await this.#sessions.refresh(id, name, online);
        else this.#sessions.presence(id, name, online);
      this.#learnInfo(peers);
      if (what === 'presence') return;
      this.#drawSidebar();
      this.#drawHeading();
      // Not awaited: without a channel its answer takes as long as a tunnel waits for one.
      void this.#reopen();
      await this.#follow();
      this.#syncAsks();
    } finally {
      this.#busy = false;
      if (this.#owed) {
        this.#owed = false;
        void this.tick().catch((error: unknown) => this.#options.log?.(`remote sessions: ${String(error)}`));
      }
    }
  }

  /** The window closes: nothing stays. */
  dispose(): void {
    this.#close();
    this.#sessions.clear();
  }

  /**
   * The open page's ask cards follow the question store (#358): a new mirror becomes a card, an answer
   * typed on it goes back through the mirror, and a mirror closed elsewhere closes its card.
   */
  #syncAsks(): void {
    const open = this.#open;
    if (!open || open.sessionId === '') return;
    const questions = this.#options.host.questions();
    const now = new Date();
    for (const mirror of mirrorAsks(questions, open.device, open.sessionId, now)) {
      if (open.asks.has(mirror.id)) continue;
      const card = open.chat.showMirrorAsk(mirror.origin, mirror.ask, (answer) =>
        this.#options.host.answer(mirror.id, answer.text),
      );
      open.asks.set(mirror.id, card);
    }
    for (const [id, card] of open.asks) {
      const question = questions.find((candidate) => candidate.id === id && candidate.origin !== undefined);
      if (question && isOpen(question, now)) continue;
      open.asks.delete(id);
      const answer = question?.status === 'answered' && question.answer !== null ? question.answer : null;
      card.settle(
        answer !== null
          ? {
              answer: { text: answer, choice: false },
              where: question?.answeredOn ?? question?.origin?.name ?? null,
            }
          : { why: question?.resolution ?? _('closed on the other device') },
      );
    }
  }

  /**
   * The tunnel under the page ended because it could not follow a change of the channel (ADR 0059 §13). Once the
   * device is there the chat opens anew, with what the person had not sent in its entry. The page stays as it is
   * until the host there has said yes: somebody may be reading or typing on it.
   */
  async #reopen(isWanted = false): Promise<void> {
    const open = this.#open;
    if (!open || !isLost(open) || open.isTrying) return;
    if (!this.#sessions.devices().some(({ id, online }) => id === open.device && online)) return;
    const isRefused = open.outcome !== null && open.outcome !== 'unanswered';
    if (!isWanted && (isRefused || performance.now() - open.triedAt < REOPEN_MS)) return;
    const id = open.session();
    open.isTrying = true;
    open.triedAt = performance.now();
    let caller: LinkCaller | null = null;
    try {
      caller = (await this.#options.host.tunnel?.(open.device)) ?? null;
      const first = (await caller?.call('resume', { id })) as { readonly sub: number } | undefined;
      if (!caller || !first) throw new Error('no tunnel');
      if (this.#open !== open) return caller.link.close();
      const { text, images } = open.chat.takeUnsent();
      const { listening } = open.chat;
      this.#close();
      const page = this.#mount(open.device, id, caller, { resume: id });
      page.live = page.wasLive = true;
      page.triedAt = open.triedAt;
      page.chat.restoreDraft(text, images);
      this.#drawHeading();
      // The page is a viewer of its own by now.
      void caller.call('detach', { sub: first.sub }).catch(() => undefined);
      await this.#follow();
      // A conversation goes on in the new chat; the old one let go of the microphone.
      if (listening && this.#open === page && !page.chat.listening) page.chat.toggleListening(true);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      this.#options.log?.(`remote chat: ${why}`);
      // A host that says no leaves the tunnel open. Without one there the tunnel ends.
      open.outcome = caller && !caller.link.closed ? { refused: why } : 'unanswered';
      caller?.link.close();
    } finally {
      open.isTrying = false;
      this.#drawHeading();
    }
  }

  /** Why a chat that was live is not any more, and what happens next. */
  #lostText({ device, deviceName, outcome, session }: OpenPage): string {
    const known = this.#sessions.devices().find(({ id }) => id === device);
    const text = (): string => {
      if (!known) return _('{device} no longer shows its sessions here.');
      if (!known.online) return _('Not connected to {device}. The chat goes on when it is back.');
      if (outcome === null) return _('Opening the chat on {device} again…');
      if (outcome === 'unanswered')
        return _('{device} is connected, but Lotsman there is not taking this chat. Trying again.');
      if (!this.#sessions.has(device, session())) return _('This session is no longer there on {device}.');
      return _('{device} does not open this chat again: {reason}');
    };
    const reason = outcome !== null && outcome !== 'unanswered' ? outcome.refused : '';
    return fmt(text(), { device: deviceName, reason });
  }

  async #follow(): Promise<void> {
    const open = this.#open;
    // A session started here has no id in the device's list yet: the chat hears it live.
    if (!open || open.sessionId === '' || isLost(open)) return;
    // Live, the chat hears the origin's own events; the poll only fills it once. Not live, every poll
    // that brought lines redraws the stored transcript.
    const filled = (): boolean => open.live && open.shown >= 0;
    const offline = this.#sessions.devices().some(({ id, online }) => id === open.device && !online);
    if (filled() || offline) return;
    try {
      await this.#sessions.follow(open.device, open.sessionId);
    } catch (error) {
      this.#options.log?.(`remote session: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.#open !== open || filled()) return;
    const entries = this.#sessions.transcript(open.device, open.sessionId);
    const session = this.#sessions.session(open.device, open.sessionId);
    if (!session || entries.length === open.shown) return;
    open.shown = entries.length;
    open.chat.open(recordOf(session, entries));
  }

  #close(): void {
    if (this.#form) this.page.remove(this.#form);
    this.#form = null;
    const open = this.#open;
    if (!open) return;
    this.#open = null;
    this.#back.visible = false;
    this.#lost.visible = false;
    this.#head.visible = false;
    this.#sessions.unfollow(open.device, open.sessionId);
    this.page.remove(open.chat);
    // The chat leaves as a viewer; the session goes on at its origin.
    void open.chat.shutdown().finally(() => {
      open.caller?.link.close();
      open.chat.release();
    });
  }

  /**
   * The rows go into the one session list (ADR 0034 amendment §8) through `onDevices`; the sidebar
   * itself keeps only the line that says why nothing is shown when `listen` holds the node.
   */
  #drawSidebar(): void {
    const devices = this.devices();
    const held = devices.length === 0 && this.#options.host.listenHoldsNode?.() === true;
    // The rows offer a move only while there is a device, so they are drawn again when that changes.
    const now = { held, peers: this.hasPeers, changes: this.#sessions.changes };
    const before = this.#drawn;
    if (before && before.held === held && before.peers === now.peers && before.changes === now.changes)
      return;
    this.#drawn = now;
    this.sidebar.visible = held;
    this.#options.onDevices?.(devices);
  }
}
