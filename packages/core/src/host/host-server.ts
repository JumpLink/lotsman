/**
 * The session host behind a local link (plan session-host 3.5): what a window in another process calls.
 *
 * Every link is a `person` (the token proved it is this machine's user); every call still goes through
 * `callHost`'s rights check or a viewer's own `ChatBackend`, so a device or an agent principal (4.8, 4.9)
 * is a row in `mayCall`, not a second server.
 *
 * Calls (each `{id, op, args}`):
 * - `list`, `prompt`, `cancel`, `stop`, `answer`: the host call table (`host-calls.ts`).
 * - `open {spec}`: a new hosted session, built from `spec` by the host owner's `optionsFor`; the link
 *   becomes one of its viewers. `attach {id}`: a viewer of a live session. Both answer
 *   `{sub, state}`; `sub` names the viewer in every later frame.
 * - `call {sub, method, args, context?}`: one `ChatBackend` command of that viewer. `context` is the
 *   viewer's turn context at send time (the window's `turnContext`, which only the window can compute).
 * - `reply {sub, ask, value}`: a viewer's answer to a card or a host confirm it was shown.
 * - `detach {sub}`: the viewer leaves; the session goes on (a closed window, 3.8).
 * - `resume {id}`: a viewer of a stored session: `attach` when it is live or a subagent's (ADR 0051), else the host starts its agent
 *   from the host's own record (`HostServerOptions.resume`), never from what the caller sent.
 * - `as-device {device}`: from here on this link speaks for a paired device (the device node of another
 *   process relays a device's tunnel here, plan 4.8). Only as the first call; rights come from this host's
 *   own device list (`deviceRights`), read on every call.
 * - `archive`, `unarchive`, `delete.ask`, `delete`: a stored session, live or not (`session-shelf.ts`).
 * - `favourite {ids, on}`, `opened {ids}`: a mark, and that a person has it open (ADR 0067). `aged`, `aged.told`,
 *   `aged.undo`: what went into the archive by itself, for a window of this machine.
 * - `shelf.changes`: a number that is another one after each of them, for a window to look at.
 * - `devices.*`: other devices' sessions through this process's device node (`device-desk.ts`).
 *
 * **Principals (plan 4.8).** A link is a `person` unless the server was given a device principal (a
 * tunnel from a paired device, `tunnel.ts`) or the link said `as-device`. A device's every call is checked
 * with `mayCall` when it arrives: `attach`/`resume` of a live session need `view` (`read`); `resume` of a
 * stored one, `prompt`, `stop` (cancel) and the model/mode/option commands need `start`; a card answer
 * needs `grant` and is never an `*_always` (ADR 0030, 0034 §4), so those options never reach it. A device
 * opens no new session (`open`, plan 4.5), runs no host confirmation and no other command, and reaches no
 * `devices.*` call.
 *
 * Events (`{sub, event, data}`): every `AgentSessionEvents` callback by name, each preceded by a
 * `state` frame with every getter a surface reads, so a handler that reads the controller sees the state
 * the event was raised in. `onPermission` and `onHostConfirm` carry an `ask` id answered by `reply`.
 *
 * No `gi://`.
 */

import { isDeviceForm, type DeviceForm } from '../device-look.ts';
import { modelInUse } from '../model-policy.ts';
import type { AgentSessionEvents, AgentSessionOptions, AgentSnapshot, NewChatRef } from '../agent-session.ts';
import {
  EVENT_COPY,
  EVENT_OFFER,
  OP_TAKE_COPIES,
  OP_TAKE_OFFERS,
  callDevices,
  isDeviceOp,
  type DeviceDesk,
} from './device-desk.ts';
import type { BoundSession } from '../agent-session.ts';
import type { DeviceRight } from '../devices.ts';
import type { PermissionQuestion } from '../permission.ts';
import { callHost, isHostOp, mayCall, type CheckOp, type Principal } from './host-calls.ts';
import { RewindInProgressError } from '../rewind.ts';
import type { TurnOffer } from './left-turns.ts';
import type { HostedSession, HostedView, ViewerEvents } from './hosted-session.ts';
import { CHAT_BACKEND_GETTERS, CHAT_BACKEND_METHODS, type HostSessionSpec } from './remote-backend.ts';
import type { Frame, FrameLink } from './local-link.ts';
import type { SessionService } from './session-service.ts';
import { callShelf, isShelfOp, type SessionShelf } from './session-shelf.ts';
import { MEMORY_FINE, type MemoryWatchState } from '../memory/watchdog.ts';
import { pipeLinks } from './tunnel.ts';
import { folderAnswer, wantedBranch, type HostFolderOffer } from './worktree-offer.ts';
import { OwnFolderError } from '../failure.ts';
import type { OwnFolderProblem } from '../disk/own-folder.ts';
import { originLine } from '../origin-line.ts';
import { readAnswer } from '../fragment/answer.ts';
import { voiceContextIn } from '../voice-context.ts';
import { Buffer } from 'node:buffer';
import { IMAGE_MAX_COUNT, PNG_MAX_BYTES, PREVIEW_MAX_EDGE, type PromptImage } from '../prompt-images.ts';

const WIRE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg']);

/**
 * A prompt's images as a viewer sent them: inline `data` from this machine, a transfer id `tid` from
 * a device. The receiver checks ADR 0028's limits again; the sender scaled, but is not trusted to.
 */
function wireImages(raw: unknown, take: (tid: string) => string, byFile: boolean): PromptImage[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error('bad images');
  if (raw.length > IMAGE_MAX_COUNT) throw new Error(`at most ${IMAGE_MAX_COUNT} images`);
  return raw.map((item: unknown): PromptImage => {
    const image = (item ?? {}) as Record<string, unknown>;
    const { mimeType, width, height, tid, preview } = image;
    if (typeof mimeType !== 'string' || !WIRE_IMAGE_TYPES.has(mimeType)) throw new Error('not a PNG or JPEG');
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height)) throw new Error('bad image size');
    const p = (preview ?? {}) as Record<string, unknown>;
    if (
      typeof p['data'] !== 'string' ||
      typeof p['mimeType'] !== 'string' ||
      typeof p['width'] !== 'number' ||
      typeof p['height'] !== 'number' ||
      Math.max(p['width'], p['height']) > PREVIEW_MAX_EDGE
    )
      throw new Error('bad image preview');
    let data: string;
    if (byFile) {
      if (typeof tid !== 'string') throw new Error('a device sends an image as a file first');
      data = take(tid);
    } else if (typeof image['data'] === 'string') data = image['data'];
    else throw new Error('no image data');
    if (Buffer.byteLength(data, 'base64') > PNG_MAX_BYTES) throw new Error('the image is too large');
    return {
      mimeType,
      data,
      width: width as number,
      height: height as number,
      preview: { mimeType: p['mimeType'], data: p['data'], width: p['width'], height: p['height'] },
    };
  });
}

const PERSON: Principal = { kind: 'person' };

export interface HostServerOptions {
  readonly service: SessionService;
  /**
   * The whole controller options for a session a remote viewer opens, without `events`: the store,
   * the agent resolution, the caches, the session tools. The host owner's, never the caller's: only
   * plain values cross the link.
   */
  readonly optionsFor: (spec: HostSessionSpec) => Omit<AgentSessionOptions, 'events'>;
  readonly log?: (line: string) => void;
  /** The device node of this process, while it runs one; `null` or absent: `devices.*` calls fail. */
  readonly devices?: () => DeviceDesk | null;
  /**
   * Who speaks on this link, read on every call so a right taken away applies to the next one. Absent:
   * the person (the local link's token proved this machine's user).
   */
  readonly principal?: () => Principal;
  /**
   * A stored session as the host would start it: the spec from the host's own resolution of the record's
   * agent and the session to bind. `null` when there is no such record. Absent: `resume` only joins.
   */
  readonly resume?: (id: string) => { spec: HostSessionSpec; session: BoundSession } | null;
  /** A paired device's rights in this host's own list, for `as-device`; `null` when unknown or revoked. */
  readonly deviceRights?: (id: string) => readonly DeviceRight[] | null;
  /** What this machine offers a device that starts a session here (plan 4.5); absent: `info` fails. */
  readonly info?: () => HostInfo;
  /** What a worktree for a new chat in `cwd` would be, on `branch` when a name is given. Absent: a device gets none. */
  readonly worktreeOffer?: (
    cwd: string,
    branch: string | null,
  ) => Promise<HostFolderOffer | OwnFolderProblem>;
  /** The subfolders of a path here, for "Run where?" (#323). Absent: the device types the path. */
  readonly folders?: (path: string) => unknown;
  /**
   * A new session a device asked for, by agent id and folder (plan 4.5): the host's own resolution of
   * that agent, never a command line from the device. Throws for an unknown agent or a folder that is
   * not an existing directory here. Absent: a device starts nothing.
   */
  /**
   * A device without `start` wants to start a new session (plan 4.7): ask this machine's person.
   * `true` allows that one session for this link — its prompts, cancel and switches — and nothing else.
   * Absent: refused with the rights' reason.
   */
  readonly askStart?: (request: StartRequest) => Promise<boolean>;
  /**
   * Write a started session's parent (ADR 0034 amendment §11), display only: `device` is the paired
   * device the parent runs on, absent when it runs here.
   */
  readonly setParent?: (id: string, parent: string, device?: string) => void;
  /**
   * Whether an agent on a paired device may reach session `target` here (ADR 0035 §3): this machine's
   * own reach rule — open to agents, or started by that remote session. Absent: no agent reaches any.
   */
  readonly agentReach?: (
    target: string,
    from: { readonly device: string; readonly session: string },
  ) => boolean;
  /** A paired device's name, for the sender line of an agent's message; absent: "another device". */
  readonly deviceName?: (id: string) => string | null;
  /**
   * The bytes of an image a device sent ahead for `session`'s prompt (ADR 0036 §4), taken once.
   * Absent: a device's prompt carries no image.
   */
  readonly takeImage?: (device: string, tid: string, session: string) => Uint8Array | null;
  /**
   * Which scope the token behind a control request's proof gives, read from one agent's MCP servers:
   * `null` when they hold no token with that proof. A window that restarted asks with `vouch` which
   * live session filed a request, so an agent that outlived it keeps its tools (#353). The token never
   * crosses the link; only the request (id and proof) does. Absent: `vouch` answers `null`.
   */
  readonly vouch?: (
    servers: NonNullable<AgentSessionOptions['mcpServers']>,
    request: unknown,
  ) => string | null;
  /** What the memory watchdog of this process says (ADR 0050), for a window whose sessions run here. */
  readonly memory?: () => MemoryWatchState;
  /** What holds the memory now and held it before (ADR 0053), plain values. */
  readonly memoryReport?: () => Promise<unknown>;
  /** The turns this host found cut off, for a window that goes on with them (ADR 0045). */
  readonly turns?: TurnOffer;
  /** Archives and deletes this profile's sessions (ADR 0055). Absent: these calls fail. */
  readonly shelf?: SessionShelf;
  readonly startFor?: (request: { readonly agent: string; readonly cwd: string }) => {
    readonly spec: HostSessionSpec;
    readonly agent: NewChatRef;
    readonly cwd: string;
  };
}

/**
 * A `start`'s `parent` (ADR 0034 amendment §11): `{id, onCaller: true}` for a session on the device
 * that asks, `{id, device}` for one on another paired device, `{id}` for one here. Malformed: none.
 */
function parentOf(value: unknown, caller: string): { id: string; device?: string } | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = v['id'];
  if (typeof id !== 'string' || id === '' || id.length > 200) return null;
  if (v['onCaller'] === true) return caller === '' ? { id } : { id, device: caller };
  const device = v['device'];
  if (typeof device === 'string' && device !== '' && device.length <= 200) return { id, device };
  return { id };
}

/** What a device without `start` asks this machine's person to allow, once (plan 4.7). */
export interface StartRequest {
  readonly device: string;
  /** The agent key from `info`, e.g. `opencode:host`. */
  readonly agent: string;
  /** The folder as this machine resolved it. */
  readonly cwd: string;
}

/** A machine as a device picks it in "Run where?" (plan 4.5): plain values, no paths but the home. */
export interface HostInfo {
  /** `process.platform`, e.g. `linux`. */
  readonly os: string;
  readonly arch: string;
  /** What kind of machine it is, for its picture. Absent: a Lotsman from before it was said. */
  readonly form?: DeviceForm;
  /** Where a folder path is suggested from; the device types a path on this machine. */
  readonly home: string;
  /** The agents a new session here can run, as the new-chat picker shows them. */
  readonly agents: readonly { readonly id: string; readonly label: string }[];
  /**
   * Whether the device that asked may start sessions here now, added by the host per asker. Absent: a
   * Lotsman from before a session could be offered (`s.offer`).
   */
  readonly mayStart?: boolean;
}

/** `info`'s answer, checked: a malformed one is `null`. */
export function parseHostInfo(value: unknown): HostInfo | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v['os'] !== 'string' || typeof v['arch'] !== 'string' || typeof v['home'] !== 'string')
    return null;
  if (!Array.isArray(v['agents'])) return null;
  const agents = v['agents'].filter(
    (a): a is { id: string; label: string } =>
      !!a && typeof a === 'object' && typeof a.id === 'string' && typeof a.label === 'string',
  );
  return {
    os: v['os'],
    arch: v['arch'],
    ...(isDeviceForm(v['form']) ? { form: v['form'] } : {}),
    home: v['home'],
    agents: agents.map((a) => ({ id: a.id, label: a.label })),
    ...(typeof v['mayStart'] === 'boolean' ? { mayStart: v['mayStart'] } : {}),
  };
}

/** The commands a device may send on a session it follows, and the right each one is checked as. */
const DEVICE_COMMANDS: Readonly<Record<string, CheckOp>> = {
  prompt: 'prompt',
  // A message into the running turn (ADR 0037) is a message: the same right, the same checks.
  steer: 'prompt',
  stop: 'cancel',
  // Not `cancel`: an agent on another device may end a turn it asked for, never someone's script.
  stopTask: 'stop',
  setConfigOption: 'config',
  setConfigSwitch: 'config',
  stageConfigOption: 'config',
  setPermissionMode: 'config',
  // A server of this machine's own list, on or off: less than the permission mode above.
  setMcpServer: 'config',
  // Opening the session it follows: a no-op on the host (`HostedView.bind`); any other target is refused.
  bind: 'read',
  // A device's card going away is that viewer leaving, never an answer (`#reply` answers).
  dismissPermission: 'read',
  // Going back drives the session as a prompt does. Asking what is reachable starts nothing here.
  rewind: 'prompt',
  rewindTargets: 'read',
  // Starts the agent, as a prompt does.
  warmUp: 'prompt',
  // Making the session's own folder again, empty, is the first half of a prompt. No other folder: see `deviceCall`.
  restoreFolder: 'prompt',
};

/** A card as a device sees it: without the options it may not choose (a remote yes is `allow_once`). */
export function deviceCard(question: PermissionQuestion): PermissionQuestion {
  return {
    ...question,
    view: {
      ...question.view,
      options: question.view.options.filter((o) => o.kind !== 'allow_always' && o.kind !== 'reject_always'),
    },
  };
}

/** The getters of a viewer, as plain values. */
export function backendState(view: object): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const key of CHAT_BACKEND_GETTERS) state[key] = (view as Record<string, unknown>)[key] ?? null;
  return state;
}

interface Viewer {
  readonly sub: number;
  readonly hosted: HostedSession;
  readonly view: HostedView;
  readonly events: ViewerEvents;
}

/** The live session of `service` that filed `request`, by the token in its agent's servers, or `null`. */
export function vouchedIn(
  service: SessionService,
  vouch: NonNullable<HostServerOptions['vouch']>,
  request: unknown,
): { readonly id: string | null; readonly scope: string; readonly model: string | null } | null {
  for (const hosted of service.all) {
    const scope = hosted.mcpServers ? vouch(hosted.mcpServers, request) : null;
    if (scope !== null)
      return {
        id: hosted.controller.snapshot.sessionId,
        scope,
        model: modelInUse(hosted.controller.configOptions),
      };
  }
  return null;
}

/** Serve one link until it closes. */
export function serveHostLink(link: FrameLink, options: HostServerOptions): void {
  const viewers = new Map<number, Viewer>();
  const asks = new Map<string, (value: unknown) => void>();
  const contexts = new WeakMap<HostedSession, string | null>();
  /** What each open ask is, so a device's reply is checked as what it answers. */
  const askKinds = new Map<string, { event: string; question?: PermissionQuestion; sub: number }>();
  /** Set while this link was given the cut-off turns and has not said that it has them on record. */
  let holdsTurns = false;
  /** Set while this link is a window that takes offered sessions. */
  let unwatchOffers: (() => void) | null = null;
  let unwatchCopies: (() => void) | null = null;
  let nextSub = 1;
  let nextAsk = 1;
  let principalOf: () => Principal = options.principal ?? (() => PERSON);
  const isDevice = (): boolean => principalOf().kind !== 'person' && principalOf().kind !== 'session';
  /** For an agent principal, the reach rule here; anything else passes. */
  const reach = (target: string): void => {
    const principal = principalOf();
    if (principal.kind !== 'agent') return;
    if (!options.agentReach?.(target, { device: principal.device, session: principal.session }))
      throw new Error(`session ${target} is not reachable for agents here`);
  };
  /** The label an agent principal sent with `as-agent`, for the sender line. */
  let agentLabel: string | null = null;
  /** Sessions this machine's person let a device without `start` drive, on this link (plan 4.7). */
  const allowedOnce = new WeakSet<HostedSession>();
  /** `start`, or the person's yes to this request; throws the rights' reason or the refusal. */
  const mayStart = async (request: StartRequest): Promise<void> => {
    const allowed = mayCall(principalOf(), 'start');
    if (allowed.ok) return;
    if (!options.askStart) throw new Error(allowed.why);
    if (!(await options.askStart(request))) throw new Error('the person here said no');
  };
  /** Like `check`, but a session the person allowed is driven without `start`. */
  const checkOn = (hosted: HostedSession, op: CheckOp): void => {
    if (allowedOnce.has(hosted) && (op === 'prompt' || op === 'cancel' || op === 'config')) return;
    check(op);
  };
  const deviceId = (): string => {
    const principal = principalOf();
    return principal.kind === 'device' ? principal.id : principal.kind === 'agent' ? principal.device : '';
  };
  const check = (op: CheckOp): void => {
    const allowed = mayCall(principalOf(), op);
    if (!allowed.ok) throw new Error(allowed.why);
  };

  const answer = (
    id: unknown,
    result: { ok: true; value: unknown } | { ok: false; error: string; code?: string },
  ): void => link.send({ id: id as number, ...result });

  /**
   * A device is not offered another folder: it would pick one of its own, and the session runs here. For a worktree
   * (ADR 0060) it asks with `start`, and it does not hear what the setup command is.
   */
  const shownTo = (snapshot: AgentSnapshot): AgentSnapshot => {
    if (!isDevice()) return snapshot;
    const { makesOwnFolder: _made, setsUpFolder: _sets, settingUp, ...others } = snapshot;
    const rest: AgentSnapshot = settingUp ? { ...others, waitsForSetup: true } : others;
    if (!rest.missingFolder) return rest;
    // Nor asked where the repository is now, which is a folder here as well.
    const { saved } = rest.missingFolder;
    return {
      ...rest,
      missingFolder: {
        ...rest.missingFolder,
        elsewhere: false,
        ...(saved?.stuck ? { saved: { ...saved, stuck: 'other' } } : {}),
      },
    };
  };
  const stateOf = (view: HostedView): Record<string, unknown> => {
    const state = backendState(view);
    return { ...state, snapshot: shownTo(state['snapshot'] as AgentSnapshot) };
  };

  const eventsFor = (sub: number, view: () => HostedView | null): ViewerEvents => {
    const device = isDevice();
    const emit = (event: string, data: unknown): void => {
      const current = view();
      if (current) link.send({ sub, event: 'state', data: stateOf(current) });
      link.send({ sub, event, data: data as Frame[string] });
    };
    const ask = <T>(event: string, data: unknown, fallback: T, original?: PermissionQuestion): Promise<T> =>
      new Promise<T>((resolve) => {
        const key = `${sub}:${nextAsk++}`;
        const question =
          original ?? (Array.isArray(data) ? (data[0] as PermissionQuestion | undefined) : undefined);
        askKinds.set(key, { event, sub, ...(question ? { question } : {}) });
        asks.set(key, (value) => {
          askKinds.delete(key);
          resolve(value as T);
        });
        const current = view();
        if (current) link.send({ sub, event: 'state', data: stateOf(current) });
        link.send({ sub, event, data: data as Frame[string], ask: key });
        link.onClose(() => {
          askKinds.delete(key);
          if (asks.delete(key)) resolve(fallback);
        });
      });
    const events: AgentSessionEvents = {
      onSnapshot: (snapshot) => emit('onSnapshot', [shownTo(snapshot)]),
      onEntries: (entries) => emit('onEntries', [entries]),
      onNotice: (message) => emit('onNotice', [message]),
      onImagesRefused: (text) => emit('onImagesRefused', [text, []]),
      onNotStarted: (text) => emit('onNotStarted', [text, []]),
      onConfig: (v) => emit('onConfig', [v]),
      onPermissionMode: (mode, chosen) => emit('onPermissionMode', [mode, chosen]),
      onMcpToggles: (v) => emit('onMcpToggles', [v]),
      onTasks: (v) => emit('onTasks', [v]),
      onUsage: (v) => emit('onUsage', [v]),
      onCommands: (v) => emit('onCommands', [v]),
      onConversation: (record, current) => emit('onConversation', [record, current]),
      onRewound: (sessionId, result) => emit('onRewound', [sessionId, result]),
      onFolder: (sessionId, cwd) => emit('onFolder', [sessionId, cwd]),
      onAccount: (sessionId, account) => emit('onAccount', [sessionId, account]),
      onPermissionSettled: (question, option) => emit('onPermissionSettled', [question, option]),
      // A link that drops is a viewer that never answered: the card waits for another (guardrail 2).
      onPermission: (question) =>
        ask<string | null | undefined>(
          'onPermission',
          [device ? deviceCard(question) : question],
          undefined,
          question,
        ),
    };
    // A host confirmation runs a function of this machine's window; a device is never asked it.
    if (!device) events.onHostConfirm = (question) => ask<boolean>('onHostConfirm', [question], false);
    return events;
  };

  const adopt = (build: (events: ViewerEvents) => { hosted: HostedSession; view: HostedView }): Viewer => {
    const sub = nextSub++;
    let viewer: Viewer | null = null;
    const events = eventsFor(sub, () => viewers.get(sub)?.view ?? viewer?.view ?? null);
    const made = build(events);
    viewer = { sub, ...made, events };
    viewers.set(sub, viewer);
    return viewer;
  };

  /**
   * A new chat that never began goes with its last viewer: nobody can come back to it, and a worktree made for it
   * would lie there until the next start (ADR 0060). One whose first message is on its way goes on.
   */
  const leave = ({ view, hosted }: Viewer): void => {
    view.detach();
    const { controller } = hosted;
    if (hosted.viewers > 0 || controller.snapshot.sessionId !== null) return;
    if (!controller.turnRunning) void options.service.release(hosted);
  };

  const serve = async (op: string, args: Frame): Promise<unknown> => {
    if (op === 'as-device') {
      const id = args['device'];
      if (typeof id !== 'string' || id === '') throw new Error('no device');
      if (!options.deviceRights) throw new Error('this host knows no devices');
      if (principalOf().kind !== 'person' || viewers.size > 0 || nextSub > 1)
        throw new Error('as-device is the first call of a link');
      const rights = options.deviceRights;
      principalOf = () => ({ kind: 'device', id, rights: rights(id) ?? [] });
      return true;
    }
    if (op === 'as-agent') {
      // ADR 0035 §3: a device's link speaks for one of its agents from here on, never back.
      const session = args['session'];
      const label = args['label'];
      if (typeof session !== 'string' || session === '' || session.length > 200)
        throw new Error('no sending session');
      if (label !== undefined && (typeof label !== 'string' || label.length > 200))
        throw new Error('a bad label');
      const base = principalOf;
      if (base().kind !== 'device' || viewers.size > 0)
        throw new Error('as-agent is the first call of a device link');
      agentLabel = typeof label === 'string' && label !== '' ? label : session;
      principalOf = () => {
        const p = base();
        return p.kind === 'device' ? { kind: 'agent', device: p.id, session, rights: p.rights } : p;
      };
      return true;
    }
    if (op === 'resume') {
      const id = args['id'];
      if (typeof id !== 'string' || id === '') throw new Error('no session id');
      check('read');
      reach(id);
      options.shelf?.assertThere(id);
      const live = options.service.join(id);
      if (live) {
        const viewer = adopt((events) => ({ hosted: live, view: live.attach(events) }));
        return { sub: viewer.sub, state: stateOf(viewer.view) };
      }
      // Opening a stored session to read it asks nobody: without `start` it stays read-only (4.8).
      check('resume');
      const stored = options.resume?.(id) ?? null;
      if (!stored) throw new Error(`there is no session ${id} here`);
      const viewer = adopt((events) => {
        const made = options.service.host({ ...options.optionsFor(stored.spec), events });
        return { hosted: made.hosted, view: made.view };
      });
      viewer.view.bind(stored.session);
      return { sub: viewer.sub, state: stateOf(viewer.view) };
    }
    if (op === 'vouch') {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine asks that');
      if (!options.vouch) return null;
      return vouchedIn(options.service, options.vouch, args['request']);
    }
    if (op === 'memory') {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine asks that');
      return options.memory?.() ?? MEMORY_FINE;
    }
    if (op === 'memory.report') {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine asks that');
      if (!options.memoryReport) throw new Error('this host does not look at the memory');
      return options.memoryReport();
    }
    if (op === 'agent.sessions') {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine asks that');
      return options.service.agentSessions();
    }
    if (op === 'memory.rest') {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine asks that');
      const id = args['id'];
      if (typeof id !== 'string' || id === '') throw new Error('which session?');
      return (await options.service.restIdle(id)) > 0;
    }
    if (op === 'turns' || op === 'turns.taken') {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine takes turns');
      if (op === 'turns') {
        const turns = options.turns?.offer() ?? [];
        holdsTurns ||= turns.length > 0;
        return turns as unknown;
      }
      if (holdsTurns) options.turns?.taken();
      holdsTurns = false;
      return true;
    }
    if (op === 'info') {
      check('read');
      if (!options.info) throw new Error('this host offers no new sessions');
      // Said here and not by `options.info`: it depends on who asks. A device offers no session where its
      // offer would be refused (ADR 0040).
      return { ...options.info(), mayStart: mayCall(principalOf(), 'start').ok };
    }
    if (op === 'folders') {
      // Folder names only, and only to whoever may already start an agent in any of them.
      check('read');
      check('start');
      const path = args['path'];
      if (typeof path !== 'string' || !path.startsWith('/'))
        throw new Error('the folder is not an absolute path');
      if (!options.folders) throw new Error('this host lists no folders');
      return options.folders(path);
    }
    if (op === 'worktree.look') {
      // What a worktree for a new chat there would be. The same rights as `folders`, for the same folders.
      if (principalOf().kind === 'agent')
        throw new Error('an agent on another device starts no session here');
      check('read');
      check('start');
      const path = args['path'];
      if (typeof path !== 'string' || !path.startsWith('/'))
        throw new Error('the folder is not an absolute path');
      if (!options.worktreeOffer) return folderAnswer({ why: 'unable' });
      return folderAnswer(await options.worktreeOffer(path, wantedBranch(args['branch'])));
    }
    if (op === 'start') {
      // A device's new session (plan 4.5): agent and folder by name, resolved here.
      if (!isDevice()) throw new Error('a window opens its sessions with open');
      check('read');
      if (principalOf().kind === 'agent')
        throw new Error('an agent on another device starts no session here');
      const agent = args['agent'];
      const cwd = args['cwd'];
      if (typeof agent !== 'string' || agent === '') throw new Error('no agent');
      if (typeof cwd !== 'string' || !cwd.startsWith('/'))
        throw new Error('the folder is not an absolute path');
      if (!options.startFor) throw new Error('this host starts no sessions for devices');
      const parent = parentOf(args['parent'], deviceId());
      // Resolved before the person is asked: they are asked about what would run, not a typo.
      const made = options.startFor({ agent, cwd });
      const wanted = args['worktree'];
      let own: { readonly branch: string | null; readonly common: string } | null = null;
      if (typeof wanted === 'object' && wanted !== null) {
        // Not on a yes for this one session: that question says nothing about a branch and a folder.
        check('start');
        const branch = wantedBranch((wanted as Record<string, unknown>)['branch']);
        const found = (await options.worktreeOffer?.(made.cwd, branch)) ?? { why: 'unable' as const };
        if ('why' in found) throw new OwnFolderError(found);
        own = { branch, common: found.common };
      }
      const asked = !mayCall(principalOf(), 'start').ok;
      await mayStart({ device: deviceId(), agent, cwd: made.cwd });
      const setParent = options.setParent;
      const viewer = adopt((events) => {
        const withParent: typeof events =
          parent && setParent
            ? {
                ...events,
                // The record exists by now (`create` comes first); its parent is written once.
                onConversation: (record, current) => {
                  try {
                    setParent(record.id, parent.id, parent.device);
                  } catch {
                    // Display only: a parent that cannot be written leaves a root row, nothing worse.
                  }
                  events.onConversation?.(record, current);
                },
              }
            : events;
        const hosted = options.service.host({ ...options.optionsFor(made.spec), events: withParent });
        return { hosted: hosted.hosted, view: hosted.view };
      });
      viewer.view.startConversation(made.cwd, made.agent);
      if (own) viewer.view.chooseNewChatOwnFolder(own);
      if (asked) allowedOnce.add(viewer.hosted);
      return { sub: viewer.sub, state: stateOf(viewer.view), ...(own ? { worktree: true } : {}) };
    }
    if (op === 'open') {
      if (isDevice()) throw new Error('a device does not open new sessions here');
      const spec = args['spec'] as HostSessionSpec | undefined;
      if (!spec || typeof spec !== 'object' || typeof spec.command !== 'object')
        throw new Error('no session spec');
      const viewer = adopt((events) => {
        const base = options.optionsFor(spec);
        let held: HostedSession | null = null;
        const made = options.service.host({
          ...base,
          // The window's turn context, sent with its last prompt; the host's own otherwise.
          turnContext: () =>
            held && contexts.has(held) ? (contexts.get(held) ?? null) : (base.turnContext?.() ?? null),
          events,
        });
        held = made.hosted;
        return { hosted: made.hosted, view: made.view };
      });
      return { sub: viewer.sub, state: stateOf(viewer.view) };
    }
    if (op === 'attach') {
      const id = args['id'];
      if (typeof id !== 'string') throw new Error('no session id');
      check('read');
      reach(id);
      const hosted = options.service.find(id);
      if (!hosted) throw new Error(`session ${id} is not live here`);
      const viewer = adopt((events) => ({ hosted, view: hosted.attach(events) }));
      return { sub: viewer.sub, state: stateOf(viewer.view) };
    }
    if (op === 'reply') {
      const key = args['ask'];
      const resolve = typeof key === 'string' ? asks.get(key) : undefined;
      if (!resolve) return false;
      if (isDevice()) checkDeviceReply(askKinds.get(key as string), args['value']);
      asks.delete(key as string);
      resolve(args['value']);
      return true;
    }
    const sub = args['sub'];
    const viewer = typeof sub === 'number' ? viewers.get(sub) : undefined;
    if (op === 'detach') {
      if (!viewer) return false;
      viewers.delete(viewer.sub);
      leave(viewer);
      return true;
    }
    if (op === 'call') {
      if (!viewer) throw new Error('no such viewer');
      const method = args['method'];
      if (typeof method !== 'string' || !(CHAT_BACKEND_METHODS as readonly string[]).includes(method))
        throw new Error('not a session command');
      const list = Array.isArray(args['args']) ? (args['args'] as unknown[]) : [];
      if (isDevice()) return deviceCall(viewer, method, list, args['context']);
      // Opening a session that already runs here (a window reopened after it closed) joins it: a
      // second controller on one session would be two agents writing one transcript.
      const target = method === 'bind' ? (list[0] as { id?: unknown; agentChild?: unknown } | null) : null;
      if (typeof target?.id === 'string') options.shelf?.assertThere(target.id);
      // A subagent's session is joined also when it has ended: this host's own record says what it is.
      const live =
        target && typeof target.id === 'string'
          ? target.agentChild === true
            ? options.service.join(target.id)
            : options.service.find(target.id)
          : undefined;
      if (live && live !== viewer.hosted) {
        viewer.view.detach();
        const own = viewer.hosted;
        // Before anything is awaited: the calls right behind this one are meant for the joined session.
        const joined: Viewer = { ...viewer, hosted: live, view: live.attach(viewer.events) };
        viewers.set(viewer.sub, joined);
        if (own.viewers === 0 && own.controller.snapshot.sessionId === null)
          await options.service.release(own);
        link.send({ sub: viewer.sub, event: 'state', data: stateOf(joined.view) });
        return null;
      }
      if ('context' in args) contexts.set(viewer.hosted, (args['context'] as string | null) ?? null);
      const fn = (viewer.view as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!;
      const value = await fn(...list);
      link.send({ sub: viewer.sub, event: 'state', data: stateOf(viewer.view) });
      return value === undefined ? null : value;
    }
    if (op === OP_TAKE_OFFERS) {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine takes offers');
      const relay = options.devices?.()?.offerRelay;
      if (!relay) throw new Error('no device node runs here');
      unwatchOffers?.();
      unwatchOffers = relay.watch((key, offer) => link.send({ event: EVENT_OFFER, key, offer }));
      return true;
    }
    if (op === OP_TAKE_COPIES) {
      if (principalOf().kind !== 'person') throw new Error('only a window of this machine copies settings');
      const relay = options.devices?.()?.copyRelay;
      if (!relay) throw new Error('no device node runs here');
      unwatchCopies?.();
      unwatchCopies = relay.watch((key, request) => link.send({ event: EVENT_COPY, key, request }));
      return true;
    }
    if (isDeviceOp(op)) {
      if (op.startsWith('devices.copy') && principalOf().kind !== 'person')
        throw new Error('only a window of this machine copies settings');
      if (isDevice()) throw new Error('a device reaches no other device through this host');
      const desk = options.devices?.() ?? null;
      if (!desk) throw new Error('no device node runs here');
      return callDevices(desk, op, args);
    }
    if (isHostOp(op)) {
      const result = await callHost(options.service, principalOf(), op, args);
      if (!result.ok) throw new Error(result.error);
      return result.value;
    }
    if (isShelfOp(op)) {
      if (!options.shelf) throw new Error('this host archives and deletes nothing');
      return callShelf(options.shelf, principalOf(), op, args);
    }
    throw new Error(`unknown call ${op}`);
  };

  /** A device's answer to a card: only a permission card, with `grant`, never an "always". */
  const checkDeviceReply = (
    kind: { event: string; question?: PermissionQuestion } | undefined,
    value: unknown,
  ): void => {
    if (!kind || kind.event !== 'onPermission' || !kind.question)
      throw new Error('a device answers only a card');
    const allowed = mayCall(principalOf(), 'answer', 'permission');
    if (!allowed.ok) throw new Error(allowed.why);
    if (value === null || value === undefined) return;
    const option = kind.question.view.options.find((o) => o.optionId === value);
    if (!option) throw new Error('not one of the agent’s options');
    if (option.kind === 'allow_always' || option.kind === 'reject_always')
      throw new Error('a device answers once, never always');
  };

  /** One command of a device's viewer, checked per call. Of the device's turn context only the voice counts. */
  const deviceCall = async (
    viewer: Viewer,
    method: string,
    list: unknown[],
    context: unknown,
  ): Promise<unknown> => {
    const op = DEVICE_COMMANDS[method];
    if (!op) throw new Error('a device may not do that here');
    checkOn(viewer.hosted, op);
    if (method === 'bind') {
      const target = list[0] as { id?: unknown } | null;
      if (!target || target.id !== viewer.hosted.controller.snapshot.sessionId)
        throw new Error('a device follows the session it opened');
    }
    if (method === 'dismissPermission') return null;
    // A person resets a chat. An agent of another device never takes messages out of a session here.
    if (method === 'rewind' && principalOf().kind === 'agent')
      throw new Error('an agent does not reset a session');
    if (method === 'warmUp') {
      // It is for a person who begins to talk. An agent's message starts the agent by itself.
      if (principalOf().kind === 'agent')
        throw new Error('an agent does not start an agent without a message');
      list = [];
    }
    if (method === 'restoreFolder') {
      if (principalOf().kind === 'agent')
        throw new Error('an agent does not restore the folder of a session');
      // A folder of this machine is picked at this machine.
      if (list[0] !== undefined && list[0] !== null)
        throw new Error('a device does not move a session to another folder');
      list = list[1] === 'without' || list[1] === 'again' ? [null, list[1]] : [];
    }
    if (method === 'rewindTargets') {
      // Exactly what was checked is passed on: a `1` must not pass here as "no" and start the agent there.
      const start = Boolean(list[0]);
      if (start) checkOn(viewer.hosted, 'prompt');
      list = [start];
    }
    const fn = (viewer.view as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!;
    let value: unknown;
    if (method === 'prompt' || method === 'steer') {
      const principal = principalOf();
      // Messages of the person's that never went out. Sending them is their act: an agent names none.
      const earlier =
        method === 'prompt' && principal.kind !== 'agent' && Array.isArray(list[4])
          ? list[4].filter((one) => typeof one === 'string')
          : [];
      if (typeof list[0] !== 'string' || (list[0].trim() === '' && earlier.length === 0))
        throw new Error('no text');
      const from =
        principal.kind === 'device' ? principal.id : principal.kind === 'agent' ? principal.device : null;
      // A device's image came ahead as a file with its own right (ADR 0036 §4); only this machine inlines.
      const images = wireImages(
        list[1],
        (tid) => {
          if (from === null) throw new Error('an image here is sent inline');
          const bytes = options.takeImage?.(from, tid, viewer.hosted.controller.snapshot.sessionId ?? '');
          if (!bytes) throw new Error('that image did not arrive here as a file');
          return Buffer.from(bytes).toString('base64');
        },
        from !== null,
      );
      if (viewer.hosted.controller.snapshot.subagent) {
        if (principal.kind === 'agent') throw new Error('write to the session it belongs to');
        // Its chat's agent is started for it, as for a stored chat.
        if (options.service.wakes(viewer.hosted)) check('resume');
      }
      // Its message would go into a turn someone else started, unasked; it waits for the turn like a prompt.
      if (method === 'steer' && principal.kind === 'agent')
        throw new Error('an agent on another device may not add to a running turn');
      // An agent answers nothing in the person's name. Said here, since the prompt itself is not awaited.
      const answers = principal.kind === 'agent' ? null : readAnswer(list[method === 'prompt' ? 5 : 4]);
      if (method === 'prompt') viewer.hosted.controller.checkAnswer(answers, list[0]);
      if (method === 'prompt' && viewer.hosted.controller.turnRunning)
        throw new Error('a turn is running; cancel it or wait');
      if (viewer.hosted.controller.snapshot.rewinding) throw new RewindInProgressError();
      // An agent's message carries the line this machine writes (ADR 0035 §2): the device name is this
      // host's own, so a remote agent cannot claim to be someone else.
      if (principal.kind === 'agent') {
        reach(viewer.hosted.controller.snapshot.sessionId ?? '');
        const device = options.deviceName?.(principal.device) ?? 'another device';
        list = [`${originLine(agentLabel, device)}\n${list[0]}`, list[1], null, list[3]];
      }
      // `again` is a claim (its messages are in the record already); the session checks it against its own.
      const again = Array.isArray(list[3]) ? list[3].filter((one) => typeof one === 'string') : [];
      const rest =
        method === 'prompt'
          ? // The voice that will read the answer is the device's, so what it knows is said by the device.
            [principal.kind === 'device' ? voiceContextIn(context) : null, again, earlier, answers]
          : [null, typeof list[3] === 'string' ? list[3] : null, answers];
      if (method === 'steer') {
        value = await fn(list[0], images, ...rest);
        link.send({ sub: viewer.sub, event: 'state', data: stateOf(viewer.view) });
        return value;
      }
      // Not awaited: the call says it went out. The turn's end is a state frame like every change.
      void Promise.resolve(fn(list[0], images, ...rest))
        .catch(() => undefined)
        .finally(() => link.send({ sub: viewer.sub, event: 'state', data: stateOf(viewer.view) }));
      value = 'sent';
    } else value = await fn(...list);
    link.send({ sub: viewer.sub, event: 'state', data: stateOf(viewer.view) });
    return value === undefined ? null : value;
  };

  link.onFrame((frame) => {
    const id = frame['id'];
    const op = frame['op'];
    const args = (frame['args'] ?? {}) as Frame;
    if (op === 'devices.pipe') {
      // Not through `serve`: once answered, this link is the tunnel and nothing here reads it again.
      const desk = options.devices?.() ?? null;
      const device = args['device'];
      if (isDevice() || viewers.size > 0)
        return answer(id, { ok: false, error: 'a pipe is a fresh link of this machine' });
      if (!desk?.openTunnel) return answer(id, { ok: false, error: 'no device node runs here' });
      if (typeof device !== 'string' || device === '') return answer(id, { ok: false, error: 'no device' });
      let tunnel: FrameLink;
      try {
        tunnel = desk.openTunnel(device);
      } catch (error) {
        return answer(id, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
      answer(id, { ok: true, value: true });
      return pipeLinks(link, tunnel);
    }
    if (typeof op !== 'string' || typeof args !== 'object')
      return answer(id, { ok: false, error: 'bad frame' });
    serve(op, args).then(
      (value) => answer(id, { ok: true, value }),
      (error: unknown) => {
        // The code goes along (a device's `forbidden`), so a viewer can tell a refusal from a timeout.
        const code = (error as { code?: unknown } | null)?.code;
        answer(id, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          ...(typeof code === 'string' ? { code } : {}),
        });
      },
    );
  });
  link.onClose(() => {
    unwatchOffers?.();
    unwatchCopies?.();
    if (holdsTurns) options.turns?.back();
    for (const viewer of viewers.values()) leave(viewer);
    viewers.clear();
  });
}
