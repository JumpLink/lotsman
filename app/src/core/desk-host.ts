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

import { readFileSync, statSync } from 'node:fs';

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  ACP_TRACE_FILE,
  quotaView,
  traceOfSession,
  type TraceFilter,
  type LiveStatus,
  type NewChatAgent,
  type NewSessionSpec,
} from '@lotsman/core';
import type { SessionRecord } from '@lotsman/session';

import { join } from 'node:path';

import { agentModeOf } from './main-session.ts';
import { listenPaths } from './paths.ts';
import { quotaStore } from './quota.ts';
import { memAvailableFrom, type DeskDevice, type LiveSession, type SessionHost } from './session-desk.ts';

/** What only a window can do for the desk. */
export interface DeskWindow {
  records(): readonly SessionRecord[];
  /** A chat of this window on `id`, as the desk sees it; `null` when none holds it. */
  chat(id: string): LiveSession | null;
  /** Stop the running turn of this window's chat on `id`; `null` when no chat holds it. */
  cancelChat(id: string): boolean | null;
  agents(): readonly NewChatAgent[];
  defaultCwd(): string;
  mcpServers(): readonly string[];
  start: SessionHost['start'];
  send: SessionHost['send'];
  ask?: SessionHost['ask'];
  devices?(): readonly DeskDevice[];
  startOn?: SessionHost['startOn'];
  talkOn?: SessionHost['talkOn'];
  listOn?: SessionHost['listOn'];
  readOn?: SessionHost['readOn'];
  end: SessionHost['end'];
  mainModel(): string | null;
  modelOf(id: string): string | null;
  offered(agentId: string): readonly SessionConfigOption[] | null;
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

export function memAvailable(): number | null {
  try {
    return memAvailableFrom(readFileSync('/proc/meminfo', 'utf8'));
  } catch {
    return null;
  }
}

export function deskHost(window: DeskWindow, host?: DeskHostSide): SessionHost {
  return {
    records: () => window.records(),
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
    start: (spec, prompt, ask, parent, root) => window.start(spec, prompt, ask, parent, root),
    send: (id, text, interrupt) => window.send(id, text, interrupt),
    ...(window.ask ? { ask: window.ask } : {}),
    ...(window.devices ? { devices: () => window.devices?.() ?? [] } : {}),
    ...(window.startOn ? { startOn: window.startOn } : {}),
    ...(window.talkOn ? { talkOn: window.talkOn } : {}),
    ...(window.listOn ? { listOn: window.listOn } : {}),
    ...(window.readOn ? { readOn: window.readOn } : {}),
    cancel: (id) => window.cancelChat(id) ?? host?.cancel(id) ?? false,
    end: (id) => window.end(id),
    memAvailableKiB: memAvailable,
    // The mode the agent last offered as current, from the cache the New chat card reads. None known
    // asks: the strict answer.
    agentMode: (spec: NewSessionSpec) => agentModeOf(window.offered(spec.agent.id)),
    mainModel: () => window.mainModel(),
    modelOf: (id) => window.modelOf(id),
    // A window session has no profile, so none is public: a free main model never reads its text.
    dataTier: () => 'private',
    trace: (id, last, filter) => readTrace(join(listenPaths().stateDir, ACP_TRACE_FILE), id, last, filter),
    offered: (agentId) => window.offered(agentId),
    quota: () => quotaView(quotaStore(listenPaths().stateDir).read(), Date.now()),
    rename: (id, title) => window.rename(id, title),
    reset: (id, note) => window.reset(id, note),
    ...(host?.vouch ? { vouch: host.vouch } : {}),
  };
}

/** A session's trace from the file the agents' process writes (`LOTSMAN_ACP_TRACE`); `null` without one. */
function readTrace(file: string, id: string, last: number, filter?: TraceFilter): string[] | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  return traceOfSession(text, id, last, filter);
}
