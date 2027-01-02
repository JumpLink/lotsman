/**
 * Where this profile's session host runs, and how a window reaches it (plan session-host 3.7).
 *
 * One host per profile: `host/host.lock` in the state directory, the same `NodeLock` (pid, kind,
 * heartbeat) as the device node's. `lotsman listen` hosts when the lock is free; it never takes it from a
 * window, whose sessions would die with the handover. A window hosts in its own process when the lock is
 * free and connects to `listen`'s host over the local link when `listen` holds it.
 *
 * The link's address (`host.json`, the token in it, `0600`) lives under `$XDG_RUNTIME_DIR` (memory only,
 * gone at logout), named after the state directory so two profiles never meet. Without a runtime
 * directory it falls back to the state directory.
 *
 * No `gi://`.
 */

import { deviceForm } from './device-form.ts';
import { ownServersOf, resolveContext } from './agent-accounts.ts';
import { accountMover, forgetSetAside, otherAccountsWith } from './account-state.ts';
import { SHOW_TOOL } from './own-mcp.ts';
import { ownSessions } from './own-sessions.ts';
import { mcpSwitches } from './mcp-switches.ts';
import { FileInbox } from './file-inbox.ts';
import { questionBook } from './question-state.ts';
import { forgetSessions } from './session-leftovers.ts';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';

import {
  SessionShelf,
  agentCopies,
  isOpen,
  canHoldOwnMcp,
  boundSession,
  storedSubagent,
  subagentReadOnly,
  listFolders,
  lookAtOwnFolders,
  LinkCaller,
  type FrameLink,
  LimitMemory,
  NodeLock,
  type SessionService,
  type SessionServiceOptions,
  connectLink,
  newChatAgents,
  type NewChatAgent,
  listenLink,
  readHostFile,
  removeHostFile,
  resolveRecorded,
  serveHostLink,
  writeHostFile,
  type AgentSessionOptions,
  type BoundSession,
  type HostInfo,
  type HostServerOptions,
  type DeviceDesk,
  type DeviceRight,
  type HostSessionSpec,
  type LinkServer,
  type LotsmanPaths,
  type NodeKind,
  transcriptHistory,
  folderGone,
  makeFolder,
  runsAgent,
  works,
} from '@lotsman/core';
import type { McpServer } from '@lotsman/acp/types';
import {
  agentRefOf,
  LOCAL_PRINCIPAL,
  createSessionStore,
  createTurnWriter,
  holdsPrompt,
  isAgentChild,
  type SessionStore,
  type TurnWriter,
  withParent,
  withMcp,
  withReported,
  withAccount,
  withFolder,
  withWanted,
} from '@lotsman/session';
import { _, fmt } from '../i18n.ts';

import { fileConfigCache } from '@lotsman/core';
import { ArchivedFolders, overTimes } from './archived-folders.ts';
import { AutoArchive, AutoArchiveState, firstLookMs } from './auto-archive.ts';
import { FolderKeeper } from './folder-keeper.ts';
import { OwnFolders } from './own-folders.ts';
import { configCacheFile, listenPaths, ownFoldersRoot } from './paths.ts';
import { quotaStore } from './quota.ts';
import { agentCallsOpen, remoteAgentReach } from './agent-calls.ts';
import { devicePaths, readDevices } from './devices-state.ts';
import {
  autoArchiveDays,
  contextLimitSetting,
  folderSetupOf,
  keepsArchivedFolders,
  readSettings,
  wantsOwnFolder,
} from './settings.ts';
import { serversWithoutWindow, withOwnToken } from './listen-mcp.ts';
import { vouchFor } from './main-session.ts';

/** What a `SessionService` opens by itself: a stored chat whose subagent gets a message (ADR 0051). */
export function resumeFor(
  host: Pick<ReturnType<typeof hostSessionOptions>, 'resume' | 'optionsFor'>,
): NonNullable<SessionServiceOptions['resume']> {
  return (id) => {
    const stored = host.resume(id);
    return stored && { options: host.optionsFor(stored.spec), session: stored.session };
  };
}

/** An entry of the picker as a device names it back: `claude:host`, `claude:host:work`. */
const agentChoiceKey = (agent: NewChatAgent): string =>
  [agent.id, agent.source, ...(agent.account === undefined ? [] : [agent.account])].join(':');

export interface HostFiles {
  readonly lock: string;
  readonly address: string;
}

export function hostFiles(stateDir: string, env: NodeJS.ProcessEnv = process.env): HostFiles {
  const runtime = env['XDG_RUNTIME_DIR'];
  const key = createHash('sha256').update(stateDir).digest('hex').slice(0, 16);
  return {
    lock: join(stateDir, 'host', 'host.lock'),
    address: runtime ? join(runtime, 'lotsman', `host-${key}.json`) : join(stateDir, 'host', 'host.json'),
  };
}

/** How often a host touches its lock; well inside `STALE_MS`. */
export const HOST_HEARTBEAT_MS = 5000;

/**
 * The controller options of a session a window opens on this host: the store, the agent resolution and
 * the caches of this process, the plain values from the window.
 */
export function hostSessionOptions(
  paths: LotsmanPaths,
  /** The process's own store and writer, when it has them: one writer per file and process. */
  shared?: { readonly store: SessionStore; readonly writer: TurnWriter },
  /** This device's servers now. A window has more to give: a key from the keyring, a sign-in. */
  servers: () => readonly McpServer[] = () => serversWithoutWindow(paths.settingsFile),
): {
  optionsFor: (spec: HostSessionSpec) => Omit<AgentSessionOptions, 'events'>;
  flush: () => void;
  /** This profile's sessions, as a continuation names them to each other (ADR 0045). */
  records: () => readonly {
    readonly id: string;
    readonly title: string;
    readonly cwd: string;
    readonly parent?: string;
  }[];
  /**
   * Archives and deletes this profile's sessions (ADR 0055) beside `service`, which holds the live ones.
   * `forget`: what this process keeps of a deleted one in memory; called before the files are cleaned.
   */
  shelfFor: (
    service: SessionService,
    folders: ArchivedFolders,
    forget?: (ids: ReadonlySet<string>) => void,
  ) => SessionShelf;
  /** The worktrees of archived chats; whoever hosts the sessions starts it. */
  archivedFolders: (service: SessionService) => ArchivedFolders;
  /** Archives by itself what nobody touched for a while (ADR 0067), through `shelfFor`'s; started the same way. */
  autoArchive: (service: SessionService, shelf: SessionShelf) => AutoArchive;
  /** A stored session as a device resumes it (plan 4.8): the host's own record and resolution. */
  resume: (id: string) => { spec: HostSessionSpec; session: BoundSession } | null;
  /** A subagent's stored session, to be read without an agent (ADR 0051). */
  subagent: ReturnType<typeof storedSubagent>;
  /** This machine for a device's "Run where?" (plan 4.5). */
  info: () => HostInfo;
  /** A folder's subfolders for that form's picker (#323). */
  folders: NonNullable<HostServerOptions['folders']>;
  /** What a worktree for a new chat in a folder would be (ADR 0060), for that form's switch. */
  worktreeOffer: NonNullable<HostServerOptions['worktreeOffer']>;
  /** A device's new session by agent key (`agentChoiceKey`, from `info`) and folder, resolved here. */
  startFor: NonNullable<HostServerOptions['startFor']>;
  /** A started session's parent, display only (ADR 0034 amendment §11). */
  setParent: NonNullable<HostServerOptions['setParent']>;
  /** This machine's reach rule for an agent on a paired device (ADR 0035 §3), read per call. */
  agentReach: NonNullable<HostServerOptions['agentReach']>;
  /** A paired device's name in this profile's list, for an agent's sender line. */
  deviceName: NonNullable<HostServerOptions['deviceName']>;
  /** An image a device sent ahead for a prompt, from this profile's inbox, taken once (ADR 0036 §4). */
  takeImage: NonNullable<HostServerOptions['takeImage']>;
} {
  const store = shared?.store ?? createSessionStore(paths.sessionsFile);
  const worktrees = new OwnFolders({
    root: ownFoldersRoot(),
    log: (line) => console.log(`lotsman: ${line}`),
    // Read here and per start: the command never comes over the link (ADR 0060, point 17).
    setup: (common) => folderSetupOf(readSettings(paths.settingsFile).settings, common),
  });
  const keeper = new FolderKeeper({
    folders: worktrees,
    log: (line) => console.log(`lotsman: ${line}`),
  });
  const writer = shared?.writer ?? createTurnWriter(store);
  const own = ownSessions(store);
  const configCache = fileConfigCache(configCacheFile());
  const context = () => resolveContext(paths, false, false);
  // What no window opens gets this device's servers all the same (ADR 0052). Whoever opens a chat first starts
  // its agent, so without them a chat opened from a phone would have none for the window either.
  const serversHere = (): McpServer[] => withOwnToken(servers(), paths.settingsFile);
  const agedState = new AutoArchiveState(listenPaths().stateDir);
  const mine = (record: { readonly principal: string }): boolean => record.principal === LOCAL_PRINCIPAL;
  const limitMemory = new LimitMemory((news) => quotaStore(listenPaths().stateDir).take(news));
  return {
    agentReach: remoteAgentReach(
      () => agentCallsOpen(readSettings(paths.settingsFile).settings.agentCalls),
      (id) => own.head(id),
      (id) => worktrees.isAway(id),
    ),
    takeImage: (device, tid, session) =>
      new FileInbox(join(listenPaths().stateDir, 'devices', 'inbox')).take(device, tid, session),
    deviceName: (id) => readDevices(devicePaths(listenPaths().stateDir)).get(id)?.name ?? null,
    flush: () => writer.flush(),
    archivedFolders: (service) =>
      new ArchivedFolders({
        folders: worktrees,
        keeper: new FolderKeeper({
          folders: worktrees,
          log: (line) => console.log(`lotsman: ${line}`),
          gentle: true,
        }),
        stateDir: listenPaths().stateDir,
        heads: () => {
          writer.flush();
          return store.heads();
        },
        works: (id) => {
          const hosted = service.find(id);
          return hosted !== undefined && (works(hosted) || runsAgent(hosted));
        },
        // Settings nobody can read say nothing about it, so the folders stay.
        isOn: () => {
          const { settings, problem } = readSettings(paths.settingsFile);
          return problem === null && !keepsArchivedFolders(settings);
        },
        log: (line) => console.log(`lotsman: ${line}`),
        times: overTimes(),
      }),
    shelfFor: (service, folders, forget) => {
      const { stateDir } = listenPaths();
      const questions = questionBook(stateDir, () => new Date());
      return new SessionShelf({
        service,
        store,
        flush: () => writer.flush(),
        mine,
        // One that was mirrored from another device is about a session there.
        asks: (id) =>
          questions.read().some((q) => q.sessionId === id && q.origin === undefined && isOpen(q, new Date())),
        agents: agentCopies({
          resolve: ({ id, source, account }) => resolveRecorded(id, source, context(), account),
          alsoOn: (record) => otherAccountsWith(paths.settingsFile, agentRefOf(record), record.id),
        }),
        forget: (ids) => {
          forget?.(new Set(ids));
          return [...forgetSetAside(paths.settingsFile, ids), ...forgetSessions(stateDir, ids)];
        },
        folders,
        aged: agedState,
        log: (line) => console.log(`lotsman: sessions — ${line}`),
      });
    },
    autoArchive: (service, shelf) =>
      new AutoArchive({
        stateDir: listenPaths().stateDir,
        state: agedState,
        shelf,
        heads: () => {
          writer.flush();
          return store.heads().filter(mine);
        },
        isOpen: (id) => service.isAttended(id),
        days: () => {
          const { settings, problem } = readSettings(paths.settingsFile);
          return problem === null ? autoArchiveDays(settings) : 0;
        },
        log: (line) => console.log(`lotsman: sessions — ${line}`),
        firstMs: firstLookMs(),
      }),
    subagent: storedSubagent(store, writer, boundSession),
    records: () =>
      // A subagent goes on with its parent's turn, never by itself, so none is named there.
      own
        .heads()
        .filter((record) => !isAgentChild(record))
        .map((record) => ({
          id: record.id,
          title: record.label,
          cwd: record.cwd,
          ...(record.parent !== undefined && record.parentDevice === undefined
            ? { parent: record.parent }
            : {}),
        })),
    setParent: (id, parent, device) => {
      writer.flush();
      store.update(id, (record) => withParent(record, parent, device));
    },
    info: () => ({
      os: process.platform,
      arch: process.arch,
      form: deviceForm(),
      home: homedir(),
      agents: newChatAgents(context(), null).map((agent) => ({
        id: agentChoiceKey(agent),
        label: agent.label,
      })),
    }),
    folders: (path) => listFolders(path),
    worktreeOffer: async (cwd, branch) => {
      const found = await worktrees.check(cwd, { branch });
      if ('why' in found) return found;
      const { from, fetchedAt, common } = found;
      const { settings } = readSettings(paths.settingsFile);
      return {
        common,
        from,
        fetchedAt,
        setsUp: folderSetupOf(settings, common) !== null,
        goes: process.platform === 'linux' && !keepsArchivedFolders(settings),
        on: wantsOwnFolder(settings, common),
      };
    },
    startFor: ({ agent, cwd }) => {
      const [id, source, account] = agent.split(':');
      if (!id || (source !== 'host' && source !== 'bundled')) throw new Error(`unknown agent ${agent}`);
      let folder: string;
      try {
        folder = realpathSync(cwd);
      } catch {
        throw new Error(`there is no folder ${cwd} here`);
      }
      if (!statSync(folder).isDirectory()) throw new Error(`${cwd} is not a folder here`);
      const resolved = resolveRecorded(id, source, context(), account);
      if ('problem' in resolved) throw new Error(resolved.problem);
      return {
        spec: { command: resolved.agent.command, source: resolved.agent.source, mcpServers: serversHere() },
        agent: { id, source, ...(account === undefined ? {} : { account }) },
        cwd: folder,
      };
    },
    resume: (id) => {
      writer.flush();
      // Only what `s.list` shows a device: this machine's own sessions.
      const record = store.get(id);
      if (record?.principal !== LOCAL_PRINCIPAL) return null;
      // Its parent's process runs it, or nothing does (ADR 0051): no agent is started on it.
      if (isAgentChild(record)) throw new Error(subagentReadOnly());
      // A session another device took over is a read-only copy (ADR 0040): no device opens an agent on it.
      if (record.movedTo)
        throw new Error(fmt(_('This session continues on {device}.'), { device: record.movedTo.name }));
      let resolved;
      try {
        resolved = resolveRecorded(record.agent, record.agentSource, context(), record.agentAccount);
      } catch (error) {
        throw new Error(error instanceof Error ? error.message : String(error));
      }
      if ('problem' in resolved) throw new Error(resolved.problem);
      return {
        spec: { command: resolved.agent.command, source: resolved.agent.source, mcpServers: serversHere() },
        session: boundSession(record),
      };
    },
    optionsFor: (spec) => ({
      ...spec,
      // A session a device opens or starts brings none of its own.
      mcpDefaults: spec.mcpDefaults ?? mcpSwitches(paths.settingsFile).defaults,
      mcpKnown: () => mcpSwitches(paths.settingsFile).known,
      ownMcpServers: ownServersOf(paths.settingsFile),
      canHoldOwnMcp,
      showTool: SHOW_TOOL,
      inlinePermissions: true,
      configCache,
      limitMemory,
      inheritedEnv: process.env,
      append: (id, entries) => {
        // Whoever ended it or started it over: it goes on in its folder (ADR 0060).
        if (holdsPrompt(entries)) worktrees.goesOn(id);
        writer.append(id, entries);
      },
      history: transcriptHistory(store, writer),
      create: (record) => {
        writer.flush();
        store.create(record);
      },
      saveWanted: (id, wanted) => {
        writer.flush();
        store.update(id, (record) => withWanted(record, wanted));
      },
      saveReported: (id, reported) => {
        writer.flush();
        store.update(id, (record) => withReported(record, reported));
      },
      saveFolder: (id, cwd, news) => {
        writer.flush();
        store.update(id, (record) => withFolder(record, cwd, news));
      },
      toAccount: accountMover(paths.settingsFile),
      saveAccount: (id, account) => {
        writer.flush();
        store.update(id, (record) => withAccount(record, account));
      },
      saveMcp: (id, names) => {
        writer.flush();
        store.update(id, (record) => withMcp(record, names));
      },
      folderGone,
      makeFolder,
      makeOwnFolder: (cwd, wish, signal) => worktrees.make(cwd, wish, signal),
      savedFolder: {
        look: (cwd) => keeper.saved(cwd),
        restore: (cwd, repository) => keeper.restoreFor(cwd, repository),
        isLost: (cwd) => keeper.isLost(cwd),
        isOwn: (cwd, session) => worktrees.isOwnOf(cwd, session),
        remake: (cwd) => keeper.remakeFor(cwd),
      },
      contextLimit: (agentId) => contextLimitSetting(readSettings(paths.settingsFile).settings, agentId),
      resolveAgent: async (id, source, account) => {
        try {
          return resolveRecorded(id, source, context(), account);
        } catch (error) {
          return { problem: error instanceof Error ? error.message : String(error) };
        }
      },
    }),
  };
}

export interface RunningHost {
  readonly service: SessionService;
  readonly link: LinkServer;
  close(graceMs?: number): Promise<void>;
}

/**
 * Take `host.lock` as `kind` and serve the local link. `null` (and the holder) when another process
 * hosts this profile.
 */
export async function startSessionHost(options: {
  readonly kind: NodeKind;
  readonly stateDir: string;
  readonly service: SessionService;
  readonly optionsFor: (spec: HostSessionSpec) => Omit<AgentSessionOptions, 'events'>;
  readonly onClose?: () => void;
  /** The device node this process runs, for a window's `devices.*` calls (ADR 0034 §8). */
  readonly devices?: () => DeviceDesk | null;
  /** A stored session as a device resumes it (plan 4.8). */
  readonly resume?: (id: string) => { spec: HostSessionSpec; session: BoundSession } | null;
  /** A device's rights in this profile's list, for a node in another process relaying its tunnel. */
  readonly deviceRights?: (id: string) => readonly DeviceRight[] | null;
  /** A device's "Run where?" (plan 4.5). */
  readonly info?: HostServerOptions['info'];
  readonly folders?: HostServerOptions['folders'];
  readonly worktreeOffer?: HostServerOptions['worktreeOffer'];
  readonly startFor?: HostServerOptions['startFor'];
  readonly setParent?: HostServerOptions['setParent'];
  readonly agentReach?: HostServerOptions['agentReach'];
  readonly deviceName?: HostServerOptions['deviceName'];
  readonly memory?: HostServerOptions['memory'];
  readonly memoryReport?: HostServerOptions['memoryReport'];
  readonly turns?: HostServerOptions['turns'];
  readonly shelf?: HostServerOptions['shelf'];
}): Promise<{ host: RunningHost } | { heldBy: { pid: number; kind: NodeKind } }> {
  const files = hostFiles(options.stateDir);
  const lock = new NodeLock({ file: files.lock });
  const took = lock.acquire(options.kind);
  if (!took.ok) return { heldBy: took.heldBy };
  let link: LinkServer;
  try {
    link = await listenLink((socket) =>
      serveHostLink(socket, {
        service: options.service,
        optionsFor: options.optionsFor,
        ...(options.devices ? { devices: options.devices } : {}),
        ...(options.resume ? { resume: options.resume } : {}),
        ...(options.deviceRights ? { deviceRights: options.deviceRights } : {}),
        ...(options.info ? { info: options.info } : {}),
        ...(options.folders ? { folders: options.folders } : {}),
        ...(options.worktreeOffer ? { worktreeOffer: options.worktreeOffer } : {}),
        ...(options.startFor ? { startFor: options.startFor } : {}),
        ...(options.setParent ? { setParent: options.setParent } : {}),
        ...(options.agentReach ? { agentReach: options.agentReach } : {}),
        ...(options.deviceName ? { deviceName: options.deviceName } : {}),
        ...(options.memory ? { memory: options.memory } : {}),
        ...(options.memoryReport ? { memoryReport: options.memoryReport } : {}),
        ...(options.turns ? { turns: options.turns } : {}),
        ...(options.shelf ? { shelf: options.shelf } : {}),
        vouch: vouchFor,
      }),
    );
    writeHostFile(files.address, link.address);
  } catch (error) {
    lock.release();
    throw error;
  }
  const timer = setInterval(() => {
    lock.touch();
    // A window here asks often enough by itself; a paired device does not.
    lookAtOwnFolders(options.service);
  }, HOST_HEARTBEAT_MS);
  let closed = false;
  return {
    host: {
      service: options.service,
      link,
      close: async (graceMs) => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        await options.service.close(graceMs);
        await link.close();
        removeHostFile(files.address);
        lock.release();
        options.onClose?.();
      },
    },
  };
}

/**
 * Connect to `listen`'s host when it holds this profile's lock, else `null`: the caller hosts itself.
 * A window never connects to another window's host (each window process is its own app).
 */
export async function connectSessionHost(stateDir: string): Promise<LinkCaller | null> {
  const link = await linkToHost(stateDir);
  return link && new LinkCaller(link);
}

/** The bare link of `connectSessionHost`, for a caller that has lost its own. */
export async function linkToHost(stateDir: string): Promise<FrameLink | null> {
  const files = hostFiles(stateDir);
  const holder = new NodeLock({ file: files.lock }).holder();
  if (!holder || holder.kind !== 'listen') return null;
  const address = readHostFile(files.address);
  if (!address || address.pid !== holder.pid) return null;
  try {
    return await connectLink(address);
  } catch {
    return null;
  }
}

/**
 * Whether another process may be running `sessionId`: `listen`'s host says so itself. A window that hosts
 * its own sessions cannot be asked, so any open one counts.
 */
export async function sessionHeldElsewhere(stateDir: string, sessionId: string): Promise<boolean> {
  const holder = new NodeLock({ file: hostFiles(stateDir).lock }).holder();
  if (!holder) return false;
  const caller = await connectSessionHost(stateDir);
  if (!caller) return true;
  try {
    const live = (await caller.call('list', {})) as readonly { readonly id: string }[];
    return live.some((entry) => entry.id === sessionId);
  } finally {
    caller.link.close();
  }
}

/**
 * A window that hosts in its own process takes the lock too, without a link (nobody connects to a
 * window), so a `listen` started later does not host a second time. `null` when another holds it.
 */
export function holdHostLock(stateDir: string, kind: NodeKind = 'window'): { release(): void } | null {
  const lock = new NodeLock({ file: hostFiles(stateDir).lock });
  if (!lock.acquire(kind).ok) return null;
  const timer = setInterval(() => lock.touch(), HOST_HEARTBEAT_MS);
  return {
    release: () => {
      clearInterval(timer);
      lock.release();
    },
  };
}
