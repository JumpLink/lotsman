/**
 * Sessions of other devices in the window (ADR 0034 §8, plan 4.3, 4.8): a group per device under the
 * session list, and a page for one session that is **the same `LotsmanChat`** as a local one, over a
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

import { _, fmt } from '../../i18n.ts';
import Gtk from '@girs/gtk-4.0';
import Pango from '@girs/pango-1.0';

import {
  LinkCaller,
  RemoteBackend,
  RemoteSessions,
  TunnelLink,
  asChatBackend,
  isOpen,
  parseHostInfo,
  type HostInfo,
  transcriptEntryOf,
  type ChatBackendFactory,
  type Question,
  type RemoteDevice,
  type SessionFetcher,
  type WireEntry,
  type WireSession,
} from '@lotsman/core';
import { newSession, type SessionRecord } from '@lotsman/session';
import type { LotsmanChat } from '@lotsman/widget';

import { CollapseState } from '../../core/tree-collapse.ts';
import type { RemotePeer } from '../../core/remote-peers.ts';
import { CSS } from './css.ts';
import { activitySlot, showActivity } from './session-list.ts';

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
}

export interface RemoteSessionsOptions {
  readonly host: RemoteSessionsHost;
  /** Put `page` on screen: the window shows it in its content pane. */
  readonly show: () => void;
  /** The window's chat, built like a local one on `backend`, not added to the window's own chats. */
  readonly chat: (backend: ChatBackendFactory) => LotsmanChat;
  readonly log?: (line: string) => void;
}

/** A remote session on screen, and the chat drawing it. */
interface OpenPage {
  readonly device: string;
  readonly sessionId: string;
  readonly chat: LotsmanChat;
  readonly caller: LinkCaller | null;
  /** The origin's host took this chat as a viewer: live events, and what the device's rights allow. */
  live: boolean;
  /** How many polled lines the chat was opened with; `-1` before the first. */
  shown: number;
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

/** A remote session as the chat opens it: the folder's last segment, never the origin's path. */
function recordOf(session: WireSession, entries: readonly WireEntry[]): SessionRecord {
  const base = newSession({
    id: session.id,
    agent: session.agent,
    cwd: session.folder,
    title: session.label,
    at: session.updatedAt,
  });
  return { ...base, turns: entries.map(transcriptEntryOf) };
}

export class RemoteSessionsPane {
  readonly sidebar = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 4, visible: false });
  readonly page = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL });
  readonly #options: RemoteSessionsOptions;
  readonly #sessions: RemoteSessions;
  readonly #title = new Gtk.Label({ xalign: 0, ellipsize: Pango.EllipsizeMode.END, cssClasses: ['heading'] });
  readonly #subtitle = new Gtk.Label({ xalign: 0, wrap: true, cssClasses: [CSS.dim, 'caption'] });
  /** Which device groups are open; a group starts closed and its heading says whether a session waits. */
  readonly #collapse = new CollapseState();
  #open: OpenPage | null = null;
  /** "Run where?" on screen, before its chat. */
  #form: Gtk.Widget | null = null;
  #signature = '';
  #busy = false;

  constructor(options: RemoteSessionsOptions) {
    this.#options = options;
    this.#sessions = new RemoteSessions(options.host.fetcher);
    const head = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 2,
      marginTop: 8,
      marginBottom: 8,
      marginStart: 12,
      marginEnd: 12,
    });
    head.append(this.#title);
    head.append(this.#subtitle);
    this.page.append(head);
    this.sidebar.marginTop = 8;
    this.sidebar.marginBottom = 8;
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

  /** Open a session's page; with `question`, scroll to its card once the transcript is in. */
  async open(device: string, sessionId: string, question?: string): Promise<void> {
    const session = this.#sessions.session(device, sessionId);
    if (!session) return;
    if (this.#collapse.set(`device:${device}`, true)) {
      this.#signature = '';
      this.#drawSidebar();
    }
    if (this.#open?.device !== device || this.#open.sessionId !== sessionId) {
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
    this.#title.label = session.label;
    this.#drawSubtitle();
    this.#options.show();
    await this.#follow();
    if (question) this.#open?.chat.revealQuestion(question);
  }

  /** The chat on `caller`, on screen as the open page. */
  #mount(
    device: string,
    sessionId: string,
    caller: LinkCaller | null,
    target: { readonly resume: string } | { readonly start: { agent: string; cwd: string } },
  ): void {
    let remote: RemoteBackend | null = null;
    const chat = this.#options.chat((options) => {
      remote = new RemoteBackend(caller ?? goneLink(), options, target);
      return asChatBackend(remote);
    });
    chat.vexpand = true;
    this.page.append(chat);
    const page: OpenPage = { device, sessionId, chat, caller, live: false, shown: -1 };
    this.#open = page;
    const ready = (remote as RemoteBackend | null)?.ready;
    void ready?.then((sub) => {
      page.live = sub !== null;
      if (this.#open === page) this.#drawSubtitle();
    });
  }

  /**
   * "Run where?" on `device` (plan 4.5): its OS and agents from its host (`info`), a folder typed as a
   * path there, then the same chat on a session that host starts (`start`). Its host checks `start`.
   */
  async newSession(device: string): Promise<void> {
    this.#close();
    if (this.#form) this.page.remove(this.#form);
    this.#form = null;
    const name = this.#sessions.devices().find((entry) => entry.id === device)?.name ?? device;
    this.#title.label = _('New session');
    this.#subtitle.label = fmt(_('Session on {device}'), { device: name });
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
    form.append(agent);
    const folder = new Gtk.Entry({ text: info.home, hexpand: true });
    folder.update_property([Gtk.AccessibleProperty.LABEL], [fmt(_('Folder on {device}'), { device: name })]);
    form.append(
      new Gtk.Label({
        label: fmt(_('Folder on {device}'), { device: name }),
        xalign: 0,
        cssClasses: [CSS.dim, 'caption'],
      }),
    );
    form.append(folder);
    const start = new Gtk.Button({
      label: _('Start'),
      cssClasses: ['suggested-action', 'pill'],
      halign: Gtk.Align.END,
    });
    form.append(start);
    const go = (): void => {
      const chosen = agents[agent.selected];
      if (!chosen) return;
      problem.visible = false;
      if (this.#form !== form) return;
      this.page.remove(form);
      this.#form = null;
      this.#title.label = _('New session');
      this.#mount(device, '', caller, { start: { agent: chosen.id, cwd: folder.text.trim() } });
      this.#drawSubtitle();
    };
    start.connect('clicked', go);
    folder.connect('activate', go);
  }

  #drawSubtitle(): void {
    const open = this.#open;
    if (!open) return;
    const name = this.#sessions.devices().find((entry) => entry.id === open.device)?.name ?? open.device;
    this.#subtitle.label = open.live
      ? fmt(_('Session on {device}'), { device: name })
      : fmt(_('On {device} · read only'), { device: name });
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

  /** The page left the screen: stop following, forget the transcript. */
  hide(): void {
    this.#close();
  }

  /** Every few seconds: lists of every peer, and the open transcript. Never two at once. */
  async tick(): Promise<void> {
    if (this.#busy) return;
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
      const known = new Set(peers.map((peer) => peer.id));
      for (const device of this.#sessions.devices())
        if (!known.has(device.id)) this.#sessions.forget(device.id);
      for (const peer of peers) await this.#sessions.refresh(peer.id, peer.name, peer.online);
      this.#drawSidebar();
      await this.#follow();
    } finally {
      this.#busy = false;
    }
  }

  /** The window closes: nothing stays. */
  dispose(): void {
    this.#close();
    this.#sessions.clear();
  }

  async #follow(): Promise<void> {
    const open = this.#open;
    // A session started here has no id in the device's list yet: the chat hears it live.
    if (!open || open.sessionId === '') return;
    try {
      await this.#sessions.follow(open.device, open.sessionId);
    } catch (error) {
      this.#options.log?.(`remote session: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (this.#open !== open) return;
    // Live, the chat hears the origin's own events; the poll only fills it once. Not live, every poll
    // that brought lines redraws the stored transcript.
    if (open.live && open.shown >= 0) return;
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
    this.#sessions.unfollow(open.device, open.sessionId);
    this.page.remove(open.chat);
    // The chat leaves as a viewer; the session goes on at its origin.
    void open.chat.shutdown().finally(() => open.caller?.link.close());
  }

  #drawSidebar(): void {
    const devices = this.#sessions.devices();
    const held = devices.length === 0 && this.#options.host.listenHoldsNode?.() === true;
    const signature = JSON.stringify([held, devices]);
    if (signature === this.#signature) return;
    this.#signature = signature;
    for (let child = this.sidebar.get_first_child(); child;) {
      const next = child.get_next_sibling();
      this.sidebar.remove(child);
      child = next;
    }
    if (held) {
      this.sidebar.append(
        new Gtk.Label({
          label: _('Sessions of other devices are not shown while `lotsman listen` runs the device node.'),
          wrap: true,
          xalign: 0,
          marginStart: 12,
          marginEnd: 12,
          cssClasses: [CSS.dim, 'caption'],
        }),
      );
    }
    for (const device of devices) this.sidebar.append(this.#group(device));
    this.sidebar.visible = held || devices.length > 0;
  }

  #group(device: RemoteDevice): Gtk.Widget {
    const key = `device:${device.id}`;
    const expanded = this.#collapse.isExpanded(key);
    const box = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2, sensitive: device.online });
    const heading = new Gtk.Box({ spacing: 6 });
    heading.append(new Gtk.Image({ iconName: expanded ? 'pan-down-symbolic' : 'pan-end-symbolic' }));
    heading.append(
      new Gtk.Label({
        label: device.online ? device.name : fmt(_('{device} (offline)'), { device: device.name }),
        xalign: 0,
        hexpand: true,
        ellipsize: Pango.EllipsizeMode.END,
        cssClasses: [CSS.dateHeader, CSS.dim],
      }),
    );
    // Closed, the heading still carries the strongest mark of its sessions: *waits for you* first.
    const marks = device.sessions.map((session) => session.activity);
    const mark = marks.includes('waiting') ? 'waiting' : marks.includes('running') ? 'running' : null;
    if (!expanded && mark) {
      const slot = activitySlot();
      showActivity(slot, mark);
      heading.append(slot);
    }
    const toggle = new Gtk.Button({
      child: heading,
      cssClasses: ['flat'],
      marginStart: 6,
      marginEnd: 6,
      marginTop: 4,
    });
    toggle.update_property(
      [Gtk.AccessibleProperty.LABEL],
      [fmt(_('Sessions on {device}'), { device: device.name })],
    );
    toggle.update_state([Gtk.AccessibleState.EXPANDED], [expanded]);
    toggle.connect('clicked', () => {
      this.#collapse.toggle(key);
      this.#signature = '';
      this.#drawSidebar();
    });
    toggle.hexpand = true;
    const row = new Gtk.Box();
    row.append(toggle);
    if (device.online && this.#options.host.tunnel) {
      const add = new Gtk.Button({
        iconName: 'list-add-symbolic',
        cssClasses: ['flat'],
        valign: Gtk.Align.CENTER,
        marginEnd: 6,
        tooltipText: fmt(_('New session on {device}'), { device: device.name }),
      });
      add.update_property(
        [Gtk.AccessibleProperty.LABEL],
        [fmt(_('New session on {device}'), { device: device.name })],
      );
      add.connect('clicked', () => void this.newSession(device.id));
      row.append(add);
    }
    box.append(row);
    if (!expanded) return box;
    const list = new Gtk.ListBox({
      selectionMode: Gtk.SelectionMode.NONE,
      cssClasses: ['navigation-sidebar'],
    });
    list.update_property(
      [Gtk.AccessibleProperty.LABEL],
      [fmt(_('Sessions on {device}'), { device: device.name })],
    );
    const sessions = [...device.sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const session of sessions) list.append(this.#row(session));
    list.connect('row-activated', (_list, row) => {
      const session = sessions[row.get_index()];
      if (session) void this.open(device.id, session.id);
    });
    if (sessions.length === 0) {
      box.append(
        new Gtk.Label({
          label: _('No sessions'),
          xalign: 0,
          marginStart: 12,
          cssClasses: [CSS.dim, 'caption'],
        }),
      );
    } else box.append(list);
    return box;
  }

  #row(session: WireSession): Gtk.ListBoxRow {
    const title = new Gtk.Label({
      label: session.label,
      xalign: 0,
      hexpand: true,
      ellipsize: Pango.EllipsizeMode.END,
      cssClasses: [CSS.sessionTitle],
    });
    const slot = activitySlot();
    showActivity(slot, session.activity ?? null);
    const head = new Gtk.Box({ spacing: 8 });
    head.append(title);
    head.append(slot);
    const where = new Gtk.Label({
      label: [session.agent, session.folder].filter((part) => part !== '').join(' · '),
      xalign: 0,
      ellipsize: Pango.EllipsizeMode.END,
      cssClasses: [CSS.dim, 'caption'],
    });
    const content = new Gtk.Box({ orientation: Gtk.Orientation.VERTICAL, spacing: 2 });
    content.append(head);
    content.append(where);
    return new Gtk.ListBoxRow({ child: content });
  }
}
