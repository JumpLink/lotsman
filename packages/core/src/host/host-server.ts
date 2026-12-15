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
 * - `devices.*`: other devices' sessions through this process's device node (`device-desk.ts`).
 *
 * Events (`{sub, event, data}`): every `AgentSessionEvents` callback by name, each preceded by a
 * `state` frame with every getter a surface reads, so a handler that reads the controller sees the state
 * the event was raised in. `onPermission` and `onHostConfirm` carry an `ask` id answered by `reply`.
 *
 * No `gi://`.
 */

import type { AgentSessionEvents, AgentSessionOptions } from '../agent-session.ts';
import { callDevices, isDeviceOp, type DeviceDesk } from './device-desk.ts';
import { callHost, isHostOp, type Principal } from './host-calls.ts';
import type { HostedSession, HostedView, ViewerEvents } from './hosted-session.ts';
import { CHAT_BACKEND_GETTERS, CHAT_BACKEND_METHODS, type HostSessionSpec } from './remote-backend.ts';
import type { Frame, FrameSocket } from './local-link.ts';
import type { SessionService } from './session-service.ts';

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

/** Serve one link until it closes. */
export function serveHostLink(link: FrameSocket, options: HostServerOptions): void {
  const viewers = new Map<number, Viewer>();
  const asks = new Map<string, (value: unknown) => void>();
  const contexts = new WeakMap<HostedSession, string | null>();
  let nextSub = 1;
  let nextAsk = 1;

  const answer = (id: unknown, result: { ok: true; value: unknown } | { ok: false; error: string }): void =>
    link.send({ id: id as number, ...result });

  const eventsFor = (sub: number, view: () => HostedView | null): ViewerEvents => {
    const emit = (event: string, data: unknown): void => {
      const current = view();
      if (current) link.send({ sub, event: 'state', data: backendState(current) });
      link.send({ sub, event, data: data as Frame[string] });
    };
    const ask = <T>(event: string, data: unknown, fallback: T): Promise<T> =>
      new Promise<T>((resolve) => {
        const key = `${sub}:${nextAsk++}`;
        asks.set(key, (value) => resolve(value as T));
        const current = view();
        if (current) link.send({ sub, event: 'state', data: backendState(current) });
        link.send({ sub, event, data: data as Frame[string], ask: key });
        link.onClose(() => {
          if (asks.delete(key)) resolve(fallback);
        });
      });
    const events: AgentSessionEvents = {
      onSnapshot: (snapshot) => emit('onSnapshot', [snapshot]),
      onEntries: (entries) => emit('onEntries', [entries]),
      onNotice: (message) => emit('onNotice', [message]),
      onImagesRefused: (text) => emit('onImagesRefused', [text, []]),
      onConfig: (v) => emit('onConfig', [v]),
      onPermissionMode: (mode, chosen) => emit('onPermissionMode', [mode, chosen]),
      onMcpToggles: (v) => emit('onMcpToggles', [v]),
      onTasks: (v) => emit('onTasks', [v]),
      onUsage: (v) => emit('onUsage', [v]),
      onCommands: (v) => emit('onCommands', [v]),
      onConversation: (record, current) => emit('onConversation', [record, current]),
      onPermissionSettled: (question, option) => emit('onPermissionSettled', [question, option]),
      // A link that drops is a viewer that never answered: the card waits for another (guardrail 2).
      onPermission: (question) => ask<string | null | undefined>('onPermission', [question], undefined),
      onHostConfirm: (question) => ask<boolean>('onHostConfirm', [question], false),
    };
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

  const serve = async (op: string, args: Frame): Promise<unknown> => {
    if (op === 'open') {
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
      return { sub: viewer.sub, state: backendState(viewer.view) };
    }
    if (op === 'attach') {
      const id = args['id'];
      if (typeof id !== 'string') throw new Error('no session id');
      const hosted = options.service.find(id);
      if (!hosted) throw new Error(`session ${id} is not live here`);
      const viewer = adopt((events) => ({ hosted, view: hosted.attach(events) }));
      return { sub: viewer.sub, state: backendState(viewer.view) };
    }
    if (op === 'reply') {
      const key = args['ask'];
      const resolve = typeof key === 'string' ? asks.get(key) : undefined;
      if (!resolve) return false;
      asks.delete(key as string);
      resolve(args['value']);
      return true;
    }
    const sub = args['sub'];
    const viewer = typeof sub === 'number' ? viewers.get(sub) : undefined;
    if (op === 'detach') {
      if (!viewer) return false;
      viewers.delete(viewer.sub);
      viewer.view.detach();
      return true;
    }
    if (op === 'call') {
      if (!viewer) throw new Error('no such viewer');
      const method = args['method'];
      if (typeof method !== 'string' || !(CHAT_BACKEND_METHODS as readonly string[]).includes(method))
        throw new Error('not a session command');
      const list = Array.isArray(args['args']) ? (args['args'] as unknown[]) : [];
      // Opening a session that already runs here (a window reopened after it closed) joins it: a
      // second controller on one session would be two agents writing one transcript.
      const target = method === 'bind' ? (list[0] as { id?: unknown } | null) : null;
      const live = target && typeof target.id === 'string' ? options.service.find(target.id) : undefined;
      if (live && live !== viewer.hosted) {
        viewer.view.detach();
        const own = viewer.hosted;
        if (own.viewers === 0 && own.controller.snapshot.sessionId === null)
          await options.service.release(own);
        const joined: Viewer = { ...viewer, hosted: live, view: live.attach(viewer.events) };
        viewers.set(viewer.sub, joined);
        link.send({ sub: viewer.sub, event: 'state', data: backendState(joined.view) });
        return null;
      }
      if ('context' in args) contexts.set(viewer.hosted, (args['context'] as string | null) ?? null);
      const fn = (viewer.view as unknown as Record<string, (...a: unknown[]) => unknown>)[method]!;
      const value = await fn(...list);
      link.send({ sub: viewer.sub, event: 'state', data: backendState(viewer.view) });
      return value === undefined ? null : value;
    }
    if (isDeviceOp(op)) {
      const desk = options.devices?.() ?? null;
      if (!desk) throw new Error('no device node runs here');
      return callDevices(desk, op, args);
    }
    if (isHostOp(op)) {
      const result = await callHost(options.service, PERSON, op, args);
      if (!result.ok) throw new Error(result.error);
      return result.value;
    }
    throw new Error(`unknown call ${op}`);
  };

  link.onFrame((frame) => {
    const id = frame['id'];
    const op = frame['op'];
    const args = (frame['args'] ?? {}) as Frame;
    if (typeof op !== 'string' || typeof args !== 'object')
      return answer(id, { ok: false, error: 'bad frame' });
    serve(op, args).then(
      (value) => answer(id, { ok: true, value }),
      (error: unknown) =>
        answer(id, { ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
  });
  link.onClose(() => {
    for (const viewer of viewers.values()) viewer.view.detach();
    viewers.clear();
  });
}
