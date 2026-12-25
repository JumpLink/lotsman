/**
 * One call table for every caller of the session host (plan session-host 3.3).
 *
 * A window, a paired device (plan 4.5, 4.8) and an agent through its session tools (4.9) reach a live
 * session through the same calls; what differs is the **principal**, and the only place that reads it
 * is `mayCall`. Every call is checked when it arrives (guardrail 1): a link or a token says who asks,
 * never what they may do.
 *
 * - `person`: a window of this machine. Everything.
 * - `device`: a paired device, with the rights this device gave it (ADR 0030). `view` reads; `start`
 *   drives (prompt, cancel, start, stop); a card needs `grant` (permission) or `reply` (an ask).
 * - `session`: an agent through its token. The desk (`SessionDesk`) decides its reach; here it may
 *   never answer a permission card (ADR 0014: no self-approval), whatever else it holds.
 *
 * No `gi://`.
 */

import type { DeviceRight } from '../devices.ts';
import { RewindInProgressError } from '../rewind.ts';
import { subagentNoStop, subagentReadOnly } from '../composer-state.ts';
import type { HostedSession } from './hosted-session.ts';
import { runsAgent, statusOf, type LiveStatus, type SessionService } from './session-service.ts';

export type Principal =
  | { readonly kind: 'person' }
  | { readonly kind: 'device'; readonly id: string; readonly rights: readonly DeviceRight[] }
  | { readonly kind: 'session'; readonly id: string }
  /**
   * An agent on a paired device (ADR 0035 §3): at most what its device may do here, minus what only a
   * person does (answer a card, stop a session, change a model, start one). Its device's rights are
   * read on every call, like a device's.
   */
  | {
      readonly kind: 'agent';
      readonly device: string;
      readonly session: string;
      readonly rights: readonly DeviceRight[];
    };

export const HOST_OPS = ['list', 'prompt', 'cancel', 'stop', 'restart', 'answer'] as const;
export type HostOp = (typeof HOST_OPS)[number];

export function isHostOp(value: unknown): value is HostOp {
  return typeof value === 'string' && (HOST_OPS as readonly string[]).includes(value);
}

/**
 * What `mayCall` checks: a host op, or what a viewer does on a link (`host-server.ts`): `read` follows a
 * session (attach, its events), `config` changes its model, mode or option, `resume` starts the agent of a
 * stored session that no host runs yet. `archive` (and back) and `delete` are the shelf's (`session-shelf.ts`).
 */
export type CheckOp = HostOp | 'read' | 'config' | 'resume' | 'start' | 'archive' | 'delete';

/** What a card is, for the rights check: a tool permission or a question to the person. */
export type CardKind = 'permission' | 'ask';

export type Decision = { readonly ok: true } | { readonly ok: false; readonly why: string };

const OK: Decision = { ok: true };

/** Whether `principal` may make call `op` (on a card of `card` for `answer`). Pure. */
export function mayCall(principal: Principal, op: CheckOp, card?: CardKind): Decision {
  if (principal.kind === 'person') return OK;
  if (principal.kind === 'session') {
    if (op === 'answer' && card !== 'ask') return { ok: false, why: 'an agent never answers a permission' };
    if (op === 'answer') return { ok: false, why: 'only the person answers a question' };
    if (op === 'restart') return { ok: false, why: 'only the person restarts an agent' };
    if (op === 'archive' || op === 'delete')
      return { ok: false, why: 'only the person archives or deletes a session' };
    return OK;
  }
  if (principal.kind === 'agent') {
    if (op === 'answer') return { ok: false, why: 'an agent never answers a card' };
    if (
      op === 'stop' ||
      op === 'restart' ||
      op === 'config' ||
      op === 'start' ||
      op === 'archive' ||
      op === 'delete'
    )
      return { ok: false, why: 'an agent on another device may not do that here' };
  }
  const has = (right: DeviceRight): boolean => principal.rights.includes(right);
  switch (op) {
    case 'list':
    case 'read':
      return has('view') ? OK : { ok: false, why: 'this device may not view sessions here' };
    case 'prompt':
    case 'cancel':
    case 'stop':
    case 'restart':
    case 'config':
    case 'resume':
    case 'start':
    case 'archive':
    case 'delete':
      return has('start') ? OK : { ok: false, why: 'this device may not drive sessions here' };
    case 'answer': {
      const right: DeviceRight = card === 'ask' ? 'reply' : 'grant';
      if (!has(right))
        return { ok: false, why: `this device may not ${right === 'grant' ? 'grant' : 'reply'} here` };
      return has('view') ? OK : { ok: false, why: 'this device may not view sessions here' };
    }
  }
}

export interface LiveEntry {
  readonly id: string;
  readonly status: LiveStatus;
  readonly viewers: number;
  readonly cards: readonly string[];
  /** An agent process of its own runs, so it can be restarted. Absent: none, or an older host. */
  readonly agent?: true;
  /** What that agent runs in the background, by name. Absent: nothing. */
  readonly tasks?: readonly string[];
}

export type CallResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

const fail = (error: string): CallResult => ({ ok: false, error });
const done = (value: unknown): CallResult => ({ ok: true, value });

/** Each open chat looks whether its own worktree is still there: Lotsman or somebody else may have removed it. */
export function lookAtOwnFolders(service: SessionService): void {
  for (const { controller } of service.all)
    (controller as { readonly lookAtOwnFolder?: () => void }).lookAtOwnFolder?.();
}

/**
 * Serve one call. `args` is what came off the wire and is checked here, not trusted. A `session`
 * principal's reach (its subtree) is the desk's: a session call reaches this table through the desk only.
 */
export async function callHost(
  service: SessionService,
  principal: Principal,
  op: HostOp,
  args: Readonly<Record<string, unknown>>,
): Promise<CallResult> {
  if (op === 'list') {
    const allowed = mayCall(principal, op);
    if (!allowed.ok) return fail(allowed.why);
    const live: LiveEntry[] = [];
    lookAtOwnFolders(service);
    for (const hosted of service.all) {
      const id = hosted.controller.snapshot.sessionId;
      if (!id) continue;
      const tasks = hosted.runningTasks;
      live.push({
        id,
        status: statusOf(hosted),
        viewers: hosted.viewers,
        cards: hosted.openCards,
        ...(runsAgent(hosted) ? { agent: true as const } : {}),
        ...(tasks.length > 0 ? { tasks } : {}),
      });
    }
    return done(live);
  }
  const id = args['id'];
  if (typeof id !== 'string' || id === '') return fail('no session id');
  const hosted = service.find(id);
  if (!hosted) return fail(`session ${id} is not live here`);
  switch (op) {
    case 'prompt':
      return prompt(service, hosted, principal, args);
    case 'cancel': {
      const allowed = mayCall(principal, op);
      if (!allowed.ok) return fail(allowed.why);
      if (!hosted.controller.turnRunning) return done(false);
      if (hosted.controller.snapshot.subagent?.canStop === false) return fail(subagentNoStop());
      hosted.controller.stop();
      return done(true);
    }
    case 'stop': {
      const allowed = mayCall(principal, op);
      if (!allowed.ok) return fail(allowed.why);
      const { subagent } = hosted.controller.snapshot;
      if (subagent) {
        // Its session is its parent's work: stopping it is all there is to end.
        if (hosted.controller.turnRunning && !subagent.canStop) return fail(subagentNoStop());
        hosted.controller.stop();
        return done(true);
      }
      await service.end(id);
      return done(true);
    }
    case 'restart': {
      const allowed = mayCall(principal, op);
      if (!allowed.ok) return fail(allowed.why);
      return done(await service.restart(id, args['stop'] === true));
    }
    case 'answer':
      return answer(hosted, principal, args);
  }
}

function prompt(
  service: SessionService,
  hosted: HostedSession,
  principal: Principal,
  args: Readonly<Record<string, unknown>>,
): CallResult {
  const allowed = mayCall(principal, 'prompt');
  if (!allowed.ok) return fail(allowed.why);
  const text = args['text'];
  if (typeof text !== 'string' || text.trim() === '') return fail('no text');
  const { subagent } = hosted.controller.snapshot;
  if (subagent) {
    if (!subagent.canWrite) return fail(subagentReadOnly());
    // An agent writes to the session that runs it, which knows what the subagent is for.
    if (principal.kind === 'agent' || principal.kind === 'session')
      return fail('write to the session it belongs to');
    const wake = service.wakes(hosted) ? mayCall(principal, 'resume') : allowed;
    if (!wake.ok) return fail(wake.why);
  }
  if (hosted.controller.turnRunning) return fail('a turn is running; cancel it or wait');
  if (hosted.controller.snapshot.rewinding) return fail(new RewindInProgressError().message);
  // Not awaited: the turn's progress reaches every viewer as events; the call only says it went out.
  void hosted.controller.prompt(text);
  return done('sent');
}

function answer(
  hosted: HostedSession,
  principal: Principal,
  args: Readonly<Record<string, unknown>>,
): CallResult {
  const question = args['question'];
  const option = args['option'];
  if (typeof question !== 'string') return fail('no question id');
  const card = hosted.card(question);
  if (!card) return fail('that question is no longer open');
  const allowed = mayCall(principal, 'answer', 'permission');
  if (!allowed.ok) return fail(allowed.why);
  if (
    option !== null &&
    (typeof option !== 'string' || !card.view.options.some((o) => o.optionId === option))
  )
    return fail('not one of the agent’s options');
  if (principal.kind === 'device' && typeof option === 'string') {
    // A remote yes is `allow_once` (ADR 0030, 0034 §4): an "always" is never carried across a device.
    const kind = card.view.options.find((o) => o.optionId === option)?.kind;
    if (kind === 'allow_always' || kind === 'reject_always')
      return fail('a device answers once, never always');
  }
  return done(hosted.answer(question, option as string | null));
}

/**
 * A `list` answer as it came off a link: entries that do not have the shape are dropped, not trusted.
 * A window reads it to mark the sessions its host runs (a new window over `listen`'s host).
 */
export function parseLiveEntries(value: unknown): LiveEntry[] {
  if (!Array.isArray(value)) return [];
  const out: LiveEntry[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const v = item as Record<string, unknown>;
    const status = v['status'];
    if (typeof v['id'] !== 'string' || v['id'] === '') continue;
    if (status !== 'idle' && status !== 'running' && status !== 'waiting' && status !== 'failed') continue;
    const texts = (list: unknown): string[] =>
      Array.isArray(list) ? list.filter((one): one is string => typeof one === 'string') : [];
    const tasks = texts(v['tasks']);
    out.push({
      id: v['id'],
      status,
      viewers: typeof v['viewers'] === 'number' ? v['viewers'] : 0,
      cards: texts(v['cards']),
      ...(v['agent'] === true ? { agent: true as const } : {}),
      ...(tasks.length > 0 ? { tasks } : {}),
    });
  }
  return out;
}

/** The marks a session list shows for live sessions: a turn runs, or a card waits for the person. */
export function liveActivity(entries: readonly LiveEntry[]): Map<string, 'running' | 'waiting'> {
  const marks = new Map<string, 'running' | 'waiting'>();
  for (const entry of entries)
    if (entry.status === 'running' || entry.status === 'waiting') marks.set(entry.id, entry.status);
  return marks;
}
