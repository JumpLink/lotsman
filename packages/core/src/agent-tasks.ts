/**
 * The agent's work that outlives what the transcript shows as running: its background jobs and its
 * subagents. Pure folds, no `gi://`, so both runtimes test them (ADR 0016).
 *
 * **Two sources, one list.**
 *
 * - **Background jobs** come from the AIR `asyncTasks` updates (`@lotsman/acp`'s `air.ts`). A
 *   `run_in_background` command is `completed` as a tool call the moment it detaches; these updates are
 *   the only sign that it still runs, and they keep arriving after the prompt turn has ended.
 * - **Subagents** come two ways. With AIR's `nativeSubagentSessions` each one is a child session,
 *   announced with `subagent_spawned` and ended with `subagent_state_update`; a background one runs on
 *   after the turn. An agent without that extension shows a subagent only as its Agent/Task tool call,
 *   `in_progress` until it returns, recognised by its ACP fields — `kind: think` and a `rawInput` that
 *   names a prompt — never by `_meta` (guardrail 4). When both arrive for one subagent, the delegation's
 *   prompt joins them into one row.
 *
 * A list rather than a count, because "2 tasks running" a person cannot expand is a number nobody can
 * act on; a fold rather than a store, because `AgentSession` owns where the list lives.
 */

import type { AsyncTaskUpdate, SubagentUpdate } from '@lotsman/acp/air';
import type { SessionUpdate } from '@lotsman/acp/types';

import { _, _n, fmt } from './i18n.ts';

/**
 * `script`: a command in the background. `watcher`: a command whose output wakes the agent. `turn`: the
 * agent works without a prompt. `background`: any other work it announced (a workflow, a new type).
 */
export type AgentTaskKind = 'background' | 'script' | 'watcher' | 'turn' | 'subagent';

/** The adapter's task types this version has words for; anything else is `background`. */
const KIND_OF_TYPE: Readonly<Record<string, AgentTaskKind>> = {
  shell: 'script',
  bash: 'script',
  local_bash: 'script',
  monitor: 'watcher',
  turn: 'turn',
};

/** `paused` is still under way; `completed`, `failed` and `stopped` are over. */
export type AgentTaskState = 'running' | 'paused' | 'completed' | 'failed' | 'stopped';

export interface TaskOwner {
  readonly sessionId: string;
  readonly taskId: string;
  readonly name: string;
}

export interface AgentTask {
  /** Unique within one session's list: the agent's task id, or `tool:` + the tool call id. */
  readonly id: string;
  readonly kind: AgentTaskKind;
  /** The agent's own name for the work, shown as sent. */
  readonly title: string;
  /** The most recent thing the agent said about it (a summary, a tool name), or `null`. */
  readonly lastStep: string | null;
  readonly state: AgentTaskState;
  /** ISO time lotsman first heard of it. */
  readonly startedAt: string;
  /** ISO time it ended, `null` while it runs. */
  readonly endedAt: string | null;
  /** The agent takes a stop for this one task. */
  readonly canStop?: true;
  /** A stop was asked for and the end has not arrived. */
  readonly stopping?: true;
  /** The child session a subagent runs in, when the agent announced one. */
  readonly childSessionId?: string;
  /** Whose work it is when a subagent started it: the ids the agent knows it by, and the subagent's name. */
  readonly owner?: TaskOwner;
  /** The delegation's prompt, which joins a subagent's tool call and its child session into one row. */
  readonly prompt?: string;
}

/** How many finished tasks a list keeps: enough to see what just ended, never a growing log. */
export const FINISHED_TASKS_KEPT = 10;

export function isTaskOver(state: AgentTaskState): boolean {
  return state === 'completed' || state === 'failed' || state === 'stopped';
}

/** The id a subagent tool call gets in the list, apart from the agent's own task ids. */
function subagentId(toolCallId: string): string {
  return `tool:${toolCallId}`;
}

/** The id a child session's subagent gets when no tool call of it is in the list. */
function childId(sessionId: string): string {
  return `child:${sessionId}`;
}

/** A row that came from a tool call: the turn that made the call owns it. */
function fromCall(task: AgentTask): boolean {
  return task.id.startsWith('tool:');
}

/** The prompt of a delegation's raw input, or `null`. */
function promptOf(rawInput: unknown): string | null {
  if (typeof rawInput !== 'object' || rawInput === null) return null;
  const prompt = (rawInput as Record<string, unknown>)['prompt'];
  return typeof prompt === 'string' && prompt.trim() !== '' ? prompt : null;
}

/** Drops the oldest finished tasks past {@link FINISHED_TASKS_KEPT}; running ones always stay. */
function bounded(tasks: readonly AgentTask[]): readonly AgentTask[] {
  const finished = tasks.filter((task) => isTaskOver(task.state));
  const excess = finished.length - FINISHED_TASKS_KEPT;
  if (excess <= 0) return tasks;
  const dropped = new Set(finished.slice(0, excess));
  return tasks.filter((task) => !dropped.has(task));
}

function replace(
  tasks: readonly AgentTask[],
  id: string,
  change: (task: AgentTask) => AgentTask,
): readonly AgentTask[] {
  return tasks.map((task) => (task.id === id ? change(task) : task));
}

function ended(task: AgentTask, state: AgentTaskState, now: () => string): AgentTask {
  return { ...task, state, endedAt: isTaskOver(state) ? (task.endedAt ?? now()) : null };
}

/**
 * A subagent's own script or watcher, in the words of its parent's list (ADR 0016): two sessions may use
 * one task id, so it gets the child's in front.
 */
export function ofChild(
  update: AsyncTaskUpdate,
  sessionId: string,
  name: string,
): [AsyncTaskUpdate, TaskOwner] {
  const taskId = update.asyncTaskId;
  return [
    { ...update, asyncTaskId: `${sessionId}/${taskId}` },
    { sessionId, taskId, name },
  ];
}

/** `child`'s tasks, heard before its parent was known, moved into the parent's list. */
export function adoptTasks(
  parent: readonly AgentTask[],
  child: readonly AgentTask[],
  sessionId: string,
  name: string,
): readonly AgentTask[] {
  if (child.length === 0) return parent;
  return bounded([
    ...parent,
    ...child.map((task) => ({
      ...task,
      id: `${sessionId}/${task.id}`,
      owner: { sessionId, taskId: task.id, name },
    })),
  ]);
}

/**
 * One async-task update folded into the list. A spawn or a state for a task the list never saw is taken
 * as its start; a progress beat for one is ignored. A task that is over stays over.
 */
export function foldAsyncTask(
  tasks: readonly AgentTask[],
  update: AsyncTaskUpdate,
  now: () => string,
  owner?: TaskOwner,
): readonly AgentTask[] {
  const id = update.asyncTaskId;
  const known = tasks.find((task) => task.id === id);
  switch (update.sessionUpdate) {
    case 'async_task_spawned': {
      if (known) return replace(tasks, id, (task) => ({ ...task, title: update.name }));
      const lastStep =
        update.description !== null && update.description !== update.name ? update.description : null;
      return bounded([
        ...tasks,
        {
          id,
          kind: (update.taskType !== null && KIND_OF_TYPE[update.taskType]) || 'background',
          title: update.name,
          lastStep,
          state: 'running',
          startedAt: now(),
          endedAt: null,
          ...(update.canStop ? { canStop: true as const } : {}),
          ...(owner ? { owner } : {}),
        },
      ]);
    }
    case 'async_task_progress': {
      const step = update.summary ?? update.lastToolName ?? update.description;
      // The adapter never sends progress before the spawn; an unknown id is one the list already let go
      // of (past the finished cap), and starting it again would bring an ended task back as running.
      if (!known || isTaskOver(known.state) || step === null) return tasks;
      return replace(tasks, id, (task) => ({ ...task, lastStep: step }));
    }
    case 'async_task_state_update': {
      if (!known) {
        const task: AgentTask = {
          id,
          kind: 'background',
          title: owner?.taskId ?? id,
          lastStep: update.summary,
          state: 'running',
          startedAt: now(),
          endedAt: null,
          ...(owner ? { owner } : {}),
        };
        return bounded([...tasks, ended(task, update.state, now)]);
      }
      if (isTaskOver(known.state)) return tasks;
      return bounded(
        replace(tasks, id, (task) =>
          ended({ ...task, lastStep: update.summary ?? task.lastStep }, update.state, now),
        ),
      );
    }
  }
}

/**
 * Whether a tool call launches a subagent: `kind: think` with a `rawInput` that carries the subagent's
 * prompt. `think` alone is not enough (a compaction is `think` too); the prompt is what a delegation has.
 */
function launchesSubagent(kind: unknown, rawInput: unknown): boolean {
  if (kind !== 'think' || typeof rawInput !== 'object' || rawInput === null) return false;
  const input = rawInput as Record<string, unknown>;
  return (
    typeof input['subagent_type'] === 'string' ||
    (typeof input['prompt'] === 'string' && typeof input['description'] === 'string')
  );
}

/** A delegation the agent sent to the background: its call completes at once, so it is not a running task. */
function inBackground(rawInput: unknown): boolean {
  return (
    typeof rawInput === 'object' &&
    rawInput !== null &&
    (rawInput as Record<string, unknown>)['run_in_background'] === true
  );
}

/**
 * What is known about one tool call so far, merged across its updates. **The adapter splits a call's
 * fields over several updates** (measured on `claude-agent-acp` 0.114): the streamed `tool_call` carries
 * `kind` with an empty `rawInput`, and the refinement that carries the full `rawInput` leaves out the
 * unchanged `kind`. Neither update alone says "subagent".
 */
export interface CallFacts {
  readonly kind: unknown;
  readonly rawInput: unknown;
  /** The call's title as last sent. */
  readonly title?: string;
}

/** `prev` with the fields `update` carries laid over it; `null` for an update that is not a tool call. */
export function mergeCallFacts(prev: CallFacts | undefined, update: SessionUpdate): CallFacts | null {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return null;
  const title = update.title || prev?.title;
  return {
    kind: update.kind ?? prev?.kind,
    rawInput: update.rawInput ?? prev?.rawInput,
    ...(title ? { title } : {}),
  };
}

/**
 * The one command that runs now, or `null`. **Exactly one call may be open.** Measured with two: the first
 * went to the background and the second, still waiting its turn, was dropped. And only a command whose
 * input is complete: before that the agent is still writing it, and would be cut off instead.
 */
export function onlyCommand(calls: ReadonlyMap<string, CallFacts> | undefined): string | null {
  if (calls?.size !== 1) return null;
  const [[id, { kind, rawInput }]] = [...calls] as [[string, CallFacts]];
  const command = (rawInput as { command?: unknown } | null | undefined)?.command;
  return kind === 'execute' && typeof command === 'string' && command !== '' ? id : null;
}

/**
 * A `tool_call`/`tool_call_update` folded into the list: a subagent call starts a task, its updates move
 * it. Every other update returns the list unchanged (the same array, so a caller can skip a redraw).
 */
export function foldToolCall(
  tasks: readonly AgentTask[],
  update: SessionUpdate,
  now: () => string,
  facts: CallFacts | null = mergeCallFacts(undefined, update),
): readonly AgentTask[] {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return tasks;
  const id = subagentId(update.toolCallId);
  const known = tasks.find((task) => task.id === id);
  const status = update.status;
  const state: AgentTaskState | null =
    status === 'completed'
      ? 'completed'
      : status === 'failed'
        ? 'failed'
        : status === undefined
          ? null
          : 'running';
  if (!known) {
    if (!facts || !launchesSubagent(facts.kind, facts.rawInput) || inBackground(facts.rawInput)) return tasks;
    if (state !== null && isTaskOver(state)) return tasks;
    const prompt = promptOf(facts.rawInput);
    // The same subagent, already listed from its child session: one row, not two.
    if (prompt !== null && tasks.some((task) => !fromCall(task) && task.prompt === prompt)) return tasks;
    const title =
      typeof update.title === 'string' && update.title.trim() !== '' ? update.title : _('Subagent');
    return bounded([
      ...tasks,
      {
        id,
        kind: 'subagent',
        title,
        lastStep: null,
        state: 'running',
        startedAt: now(),
        endedAt: null,
        ...(prompt !== null ? { prompt } : {}),
      },
    ]);
  }
  if (isTaskOver(known.state)) return tasks;
  const title = typeof update.title === 'string' && update.title.trim() !== '' ? update.title : known.title;
  if (state === null && title === known.title) return tasks;
  return bounded(replace(tasks, id, (task) => ended({ ...task, title }, state ?? task.state, now)));
}

/** AIR's terminal subagent states in the list's words: a cancel and a lost child are both a stop. */
function subagentState(state: string): AgentTaskState {
  return state === 'completed' ? 'completed' : state === 'failed' ? 'failed' : 'stopped';
}

/**
 * A child-session announcement or end folded into the list of the child's parent. A spawn whose prompt
 * matches a running subagent call takes that row over (one subagent, one row); otherwise it starts a row
 * of its own. A state update ends the child's row; one for a child the list does not hold is ignored.
 */
export function foldSubagent(
  tasks: readonly AgentTask[],
  update: SubagentUpdate,
  now: () => string,
): readonly AgentTask[] {
  const child = update.subagentSessionId;
  const known = tasks.find((task) => task.childSessionId === child);
  if (update.sessionUpdate === 'subagent_state_update') {
    if (!known || isTaskOver(known.state)) return tasks;
    return bounded(replace(tasks, known.id, (task) => ended(task, subagentState(update.state), now)));
  }
  if (known) {
    if (!isTaskOver(known.state)) return tasks;
    // A new generation of a child the list saw end: it runs again.
    return replace(tasks, known.id, (task) => ({ ...task, state: 'running', endedAt: null }));
  }
  const call =
    update.prompt === null
      ? undefined
      : tasks.find(
          (task) =>
            fromCall(task) &&
            !isTaskOver(task.state) &&
            task.childSessionId === undefined &&
            task.prompt === update.prompt,
        );
  if (call) return replace(tasks, call.id, (task) => ({ ...task, childSessionId: child }));
  const lastStep = update.task !== null && update.task !== update.name ? update.task : null;
  return bounded([
    ...tasks,
    {
      id: childId(child),
      kind: 'subagent',
      title: update.name,
      lastStep,
      state: 'running',
      startedAt: now(),
      endedAt: null,
      childSessionId: child,
      ...(update.prompt !== null ? { prompt: update.prompt } : {}),
    },
  ]);
}

/** A child session's latest step (the title of the tool call it is on) on its row. */
export function foldChildStep(
  tasks: readonly AgentTask[],
  childSessionId: string,
  step: string,
): readonly AgentTask[] {
  const known = tasks.find((task) => task.childSessionId === childSessionId);
  if (!known || isTaskOver(known.state) || known.lastStep === step) return tasks;
  return replace(tasks, known.id, (task) => ({ ...task, lastStep: step }));
}

/**
 * The end of a prompt turn: the subagent rows that came from the turn's own tool calls are stopped
 * (their calls belong to the turn, and an unanswered one would spin for ever). A subagent announced as
 * a child session is not: a background one runs on after the turn, and its own state update ends it.
 */
export function endTurn(tasks: readonly AgentTask[], now: () => string): readonly AgentTask[] {
  if (!tasks.some((task) => !isTaskOver(task.state) && fromCall(task))) return tasks;
  return bounded(
    tasks.map((task) => (!isTaskOver(task.state) && fromCall(task) ? ended(task, 'stopped', now) : task)),
  );
}

/** A stop for `id` was asked for (`stopping`), or refused. */
export function markStopping(
  tasks: readonly AgentTask[],
  id: string,
  stopping: boolean,
): readonly AgentTask[] {
  const known = tasks.find((task) => task.id === id);
  if (!known || isTaskOver(known.state) || (known.stopping === true) === stopping) return tasks;
  return replace(tasks, id, ({ stopping: _was, ...task }) => (stopping ? { ...task, stopping: true } : task));
}

/** Whether anything in the list still runs. */
export function hasRunningTask(tasks: readonly AgentTask[]): boolean {
  return tasks.some((task) => !isTaskOver(task.state));
}

/**
 * Every task of `kind` still under way, marked `stopped`; `null` means every kind.
 *
 * A turn's end closes its subagents (their calls belong to the turn, and an unanswered one would
 * otherwise spin forever); the agent's process ending closes everything, since nothing it ran survives.
 */
export function stopRunning(
  tasks: readonly AgentTask[],
  kind: AgentTaskKind | null,
  now: () => string,
): readonly AgentTask[] {
  if (!tasks.some((task) => !isTaskOver(task.state) && (kind === null || task.kind === kind))) return tasks;
  return bounded(
    tasks.map((task) =>
      !isTaskOver(task.state) && (kind === null || task.kind === kind) ? ended(task, 'stopped', now) : task,
    ),
  );
}

/** What the strip draws. Decided here, so a surface only renders. */
export interface AgentTasksView {
  /** The tasks still under way, oldest first. */
  readonly running: readonly AgentTask[];
  /** Show the strip: something runs. A list of finished tasks alone is history, not a strip. */
  readonly visible: boolean;
  /** What the one task is, "2 tasks running" for several, `''` when nothing runs. */
  readonly summary: string;
}

export const NO_TASKS: AgentTasksView = { running: [], visible: false, summary: '' };

export function agentTasksView(tasks: readonly AgentTask[]): AgentTasksView {
  const running = tasks.filter((task) => !isTaskOver(task.state));
  if (running.length === 0) return NO_TASKS;
  const active = running.filter((task) => task.state === 'running').length;
  return {
    running,
    visible: true,
    // Counted are the tasks that run; a paused one is listed, not counted as running.
    summary:
      running.length === 1
        ? fmt(_('{state}: {title}'), { state: taskStateLabel(running[0]!), title: running[0]!.title })
        : fmt(_n('{count} task running', '{count} tasks running', active), { count: active }),
  };
}

/**
 * The icon for one task's state: a still one, never a spinner.
 *
 * **A background task can run for hours, and anything that moves while it does redraws the window at
 * 60 frames a second.** Each frame costs the renderer a walk over the whole transcript, about 10 ms
 * with 1,750 rows on the phone, so the strip's spinner alone held one core at about 60 % while
 * nothing else happened (`app/tests/probes/idle-load.ts`). The summary and the caption already say
 * "running"; motion was the one signal that cost anything.
 */
export function taskIcon(task: AgentTask): string {
  if (task.state === 'paused') return 'media-playback-pause-symbolic';
  if (task.kind === 'watcher') return 'view-reveal-symbolic';
  return task.kind === 'script' ? 'utilities-terminal-symbolic' : 'system-run-symbolic';
}

/** How long a task has run, coarse: a surface may draw it anew once a minute, and nothing moves between. */
export function taskElapsed(from: string, to: string | number, t: (msgid: string) => string = _): string {
  const minutes = Math.floor(((typeof to === 'number' ? to : Date.parse(to)) - Date.parse(from)) / 60_000);
  // A device's clock may run behind the host's; a task never ran for less than nothing.
  if (!(minutes >= 1)) return elapsedUnder(t);
  const hours = Math.floor(minutes / 60);
  return hours === 0 ? elapsedMinutes(t, minutes) : elapsedHours(t, hours, minutes % 60);
}

const elapsedUnder = (_: (msgid: string) => string): string => _('< 1 min');
const elapsedMinutes = (_: (msgid: string) => string, m: number): string => fmt(_('{m} min'), { m });
const elapsedHours = (_: (msgid: string) => string, h: number, m: number): string =>
  fmt(_('{h} h {m} min'), { h, m });

/** A row's second line: what it is doing, for how long, and the last thing the agent said about it. */
export function taskCaption(task: AgentTask, now: number): string {
  return [taskStateLabel(task), taskElapsed(task.startedAt, now), task.owner?.name, task.lastStep]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(' · ');
}

/** The words for one task's state, for a row's caption and its accessible label. */
export function taskStateLabel(task: AgentTask): string {
  switch (task.state) {
    case 'running':
      if (task.stopping) return _('Stopping');
      switch (task.kind) {
        case 'subagent':
          return _('Subagent running');
        case 'watcher':
          return _('Watching');
        case 'script':
          return _('Script running');
        case 'turn':
          return _('The agent continues by itself');
        default:
          return _('Running in the background');
      }
    case 'paused':
      return _('Paused');
    case 'completed':
      return _('Done');
    case 'failed':
      return _('Failed');
    case 'stopped':
      return _('Stopped');
  }
}
