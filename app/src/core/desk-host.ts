/**
 * The `SessionHost` the session desk works through, out of the window (plan session-host 3.x leftover).
 *
 * The desk (`session-desk.ts`) asks one port for everything a session tool does. What only a window
 * can do (open a chat with a card, ask the person in a chat, rename in its list) comes from a
 * `DeskWindow`; what the session host knows (whether a session runs, cancelling its turn) is asked of
 * the host when no chat of the window holds the session, so a session hosted in `lotsman listen` or one
 * a closed chat left running is still seen and cancelled. A device principal (4.5–4.9) gets the same
 * calls through `callHost`; this port is the `session` principal's.
 *
 * No `gi://`: the folder check and `MemAvailable` read the filesystem through `node:fs`.
 */

import { statSync } from 'node:fs';

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  quotaView,
  readAcpTrace,
  traceOfSession,
  type TraceFilter,
  type LiveStatus,
  type McpOffer,
  type NewChatAgent,
  type NewSessionSpec,
} from '@lotsman/core';

import { agentModeOf } from './main-session.ts';
import { listenPaths } from './paths.ts';
import { quotaStore } from './quota.ts';
import { roomForSession } from './memory-watch.ts';
import { type DeskDevice, type LiveSession, type SessionHost } from './session-desk.ts';

/** What only a window can do for the desk. */
export interface DeskWindow {
  heads: SessionHost['heads'];
  head: SessionHost['head'];
  record: SessionHost['record'];
  ending: SessionHost['ending'];
  /** A chat of this window on `id`, as the desk sees it; `null` when none holds it. */
  chat(id: string): LiveSession | null;
  /** Stop the running turn of this window's chat on `id`; `null` when no chat holds it. */
  cancelChat(id: string): boolean | null;
  agents(): readonly NewChatAgent[];
  defaultCwd(): string;
  /** The person's MCP servers a new chat can have, and which are on by default (ADR 0052). */
  mcpServers(): readonly McpOffer[];
  /** The servers this window's chat on `id` has on (`null`: the main session's); `null` without a chat. */
  mcpOfChat?(id: string | null): readonly string[] | null;
  ownMcp?: SessionHost['ownMcp'];
  canHoldOwnMcp?: SessionHost['canHoldOwnMcp'];
  switchOn?: SessionHost['switchOn'];
  shows?: SessionHost['shows'];
  changeAccount?: SessionHost['changeAccount'];
  changeFolder?: SessionHost['changeFolder'];
  ownFolder?: SessionHost['ownFolder'];
  start: SessionHost['start'];
  holdStart?: SessionHost['holdStart'];
  dropStart?: SessionHost['dropStart'];
  send: SessionHost['send'];
  missingFolder?: SessionHost['missingFolder'];
  ask?: SessionHost['ask'];
  devices?(): readonly DeskDevice[];
  agentsOn?: SessionHost['agentsOn'];
  startOn?: SessionHost['startOn'];
  talkOn?: SessionHost['talkOn'];
  listOn?: SessionHost['listOn'];
  readOn?: SessionHost['readOn'];
  end: SessionHost['end'];
  mainModel(): string | null;
  modelOf(id: string): string | null;
  offered: SessionHost['offered'];
  rename(id: string, title: string): void;
  reset(id: string, note: string | null): void;
}

/** What the desk reads of the session host when no chat of the window holds a session. */
export interface DeskHostSide {
  status(id: string): LiveStatus | null;
  /** Cancel the running turn on the host; `false` when none ran or the host does not hold it. */
  cancel(id: string): boolean;
  /** Which session on the host filed a control request (#353). Absent: the host vouches for none. */
  readonly vouch?: SessionHost['vouch'];
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The servers session `id` has on: what its chat shows, else its record. A record without the field had
 * every server, as all sessions before ADR 0052.
 */
function mcpOf(window: DeskWindow, id: string | null): readonly string[] | null {
  const shown = window.mcpOfChat?.(id) ?? null;
  if (shown !== null || id === null) return shown;
  const record = window.head(id);
  if (!record) return null;
  return record.mcp ?? window.mcpServers().map((offer) => offer.name);
}

export function deskHost(
  window: DeskWindow,
  host?: DeskHostSide,
  onEnded?: (id: string) => void,
): SessionHost {
  return {
    heads: () => window.heads(),
    head: (id) => window.head(id),
    record: (id) => window.record(id),
    ending: (id) => window.ending(id),
    live: (id) => {
      const chat = window.chat(id);
      if (chat) return chat;
      const status = host?.status(id) ?? null;
      return status === null ? null : { status };
    },
    specContext: () => ({
      agents: window.agents(),
      // Never the person's default: a child inherits no Auto (ADR 0021, point 4).
      defaultMode: 'manual',
      defaultCwd: window.defaultCwd(),
      exists: isFolder,
      mcpServers: window.mcpServers(),
    }),
    mcpOf: (id) => mcpOf(window, id),
    ...(window.ownMcp ? { ownMcp: window.ownMcp } : {}),
    ...(window.canHoldOwnMcp ? { canHoldOwnMcp: window.canHoldOwnMcp } : {}),
    ...(window.switchOn ? { switchOn: window.switchOn } : {}),
    ...(window.shows ? { shows: window.shows } : {}),
    ...(window.changeAccount ? { changeAccount: window.changeAccount } : {}),
    ...(window.changeFolder ? { changeFolder: window.changeFolder } : {}),
    ...(window.ownFolder ? { ownFolder: window.ownFolder } : {}),
    start: (spec, prompt, ask, parent, root, asksFor) =>
      window.start(spec, prompt, ask, parent, root, asksFor),
    ...(window.holdStart ? { holdStart: window.holdStart } : {}),
    ...(window.dropStart ? { dropStart: window.dropStart } : {}),
    send: (id, text, interrupt) => window.send(id, text, interrupt),
    ...(window.missingFolder ? { missingFolder: window.missingFolder } : {}),
    ...(window.ask ? { ask: window.ask } : {}),
    ...(window.devices ? { devices: () => window.devices?.() ?? [] } : {}),
    ...(window.agentsOn ? { agentsOn: window.agentsOn } : {}),
    ...(window.startOn ? { startOn: window.startOn } : {}),
    ...(window.talkOn ? { talkOn: window.talkOn } : {}),
    ...(window.listOn ? { listOn: window.listOn } : {}),
    ...(window.readOn ? { readOn: window.readOn } : {}),
    cancel: (id) => window.cancelChat(id) ?? host?.cancel(id) ?? false,
    end: async (id) => {
      await window.end(id);
      // Only here: the desk ends a session for the one that started it, and nobody archives such a one.
      onEnded?.(id);
    },
    room: roomForSession,
    // The mode the agent last offered as current, from the cache the New chat card reads. None known
    // asks: the strict answer.
    agentMode: (spec: NewSessionSpec) => agentModeOf(window.offered(spec.agent.id, spec.agent.account)),
    mainModel: () => window.mainModel(),
    modelOf: (id) => window.modelOf(id),
    // A window session has no profile, so none is public: a free main model never reads its text.
    dataTier: () => 'private',
    trace: (id, last, filter) => readTrace(listenPaths().stateDir, id, last, filter),
    offered: (agentId, account) => window.offered(agentId, account),
    quota: () => quotaView(quotaStore(listenPaths().stateDir).read(), Date.now()),
    rename: (id, title) => window.rename(id, title),
    reset: (id, note) => window.reset(id, note),
    ...(host?.vouch ? { vouch: host.vouch } : {}),
  };
}

/** A session's trace from the files the agents' process writes (`LOTSMAN_ACP_TRACE`); `null` without one. */
function readTrace(stateDir: string, id: string, last: number, filter?: TraceFilter): string[] | null {
  const text = readAcpTrace(stateDir);
  return text === null ? null : traceOfSession(text, id, last, filter);
}
