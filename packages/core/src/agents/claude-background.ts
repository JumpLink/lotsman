/**
 * "Send now" while Claude runs a script: the script goes on in the background (ADR 0037, point 9).
 *
 * **What is missing upstream.** Claude Code moves a running foreground command to the background when a
 * message arrives with priority `now`, and `claude-agent-acp` can send one: `ClaudeAcpAgent.steer` takes
 * `{ interrupt: true }`. Only its `/goal` control passes it; `_session/steering` has no way to ask for it.
 *
 * **What this does about it.** A few lines loaded into the adapter's process as it starts. They wrap that
 * one method, so a steering request that names a command's call in lotsman's own `_meta.lotsman.background`
 * passes `interrupt`, and they add `_meta.lotsman.background: true` to the `initialize` answer, so lotsman
 * knows that they took hold. Nothing on disk is changed, and nothing of Claude Code is touched.
 *
 * **Only for a command that has started.** A message with priority `now` drops one that has not: measured
 * 0.1 to 0.6 s after its input was complete, and later while a permission check ran. The ACP wire says
 * nothing between the input and the result, but the adapter hears `task_started` from Claude Code, about 3 s
 * into the command, and keeps it in `liveBackgroundTasks`. Without that entry the message is steered plainly.
 * The answer carries `_meta.lotsman.background: true` only when the interrupt was used. It is decided when
 * the adapter reads it, right before it sends, not when the request comes in.
 *
 * **When the adapter looks different they do nothing**: another file layout, a renamed class, a `steer`
 * that knows no `interrupt`. The answer then lacks the capability, and lotsman steers the plain way.
 *
 * **Why `NODE_OPTIONS` with a `data:` URL.** It needs no file the host could not see from inside a
 * Flatpak, no path to the adapter and no other program to start; the environment already reaches it
 * everywhere (`AgentCommand.env`). The first thing the lines do is take themselves out of it again:
 * measured, a command the agent runs sees no `NODE_OPTIONS`. Node below 18.19 would refuse to start with
 * it, and the adapter needs 22 anyway.
 *
 * **The same lines let a subagent be stopped** (ADR 0051). The adapter answers `session/cancel` for a
 * subagent's id only in the form of ACP's draft, which no client gets that also asks for JetBrains' extension,
 * and only that one has background commands. `cancelChildSession` is wrapped to stop the subagent's task as it
 * does there (`Query.stopTask`); `_meta.lotsman.stopSubagent: true` says that it took hold. The two do not
 * depend on each other: an adapter that changed in one place loses only that one.
 *
 * Off with `LOTSMAN_CLAUDE_BACKGROUND=0` (or `false`). To be removed when the adapter offers it by itself.
 */

import { Buffer } from 'node:buffer';

import { envKnob } from '../env.ts';
import { CLAUDE_COMMAND } from './claude.ts';
import type { AgentCommand } from './stdio.ts';

const MARK = '--import=data:text/javascript;lotsman-background;base64,';

/** Runs inside the adapter's Node. Never throws: a failure here must not cost the person their agent. */
const PATCH = String.raw`
import { realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
const env = process.env;
const rest = (env.NODE_OPTIONS ?? '').split(' ').filter((o) => o && !o.startsWith('${MARK}')).join(' ');
if (rest) env.NODE_OPTIONS = rest;
else delete env.NODE_OPTIONS;
try {
  const dist = dirname(realpathSync(process.argv[1]));
  const { ClaudeAcpAgent } = await import(pathToFileURL(join(dist, 'v1', 'acp-agent.js')).href);
  const agent = ClaudeAcpAgent.prototype;
  const { initialize, steer, cancelChildSession } = agent;
  const own = {};
  if (typeof steer === 'function' && /\boptions\.interrupt\b/.test(steer)) {
    agent.steer = async function (params, options) {
      const call = params?._meta?.lotsman?.background;
      if (typeof call !== 'string') return steer.call(this, params, options);
      let used = false;
      const runs = () => {
        try {
          return [...this.sessions[params.sessionId].liveBackgroundTasks.values()].some(
            (task) =>
              task.parentToolUseId === call && task.taskType === 'local_bash' &&
              task.backgrounded === false && !task.isSubagent && !task.endedPerLevel,
          );
        } catch {
          return false;
        }
      };
      const answer = await steer.call(this, params, {
        ...options,
        get interrupt() {
          return options?.interrupt || (used = runs());
        },
      });
      return used ? { ...answer, _meta: { ...answer?._meta, lotsman: { background: true } } } : answer;
    };
    own.background = true;
  }
  if (
    typeof cancelChildSession === 'function' && /\bnativeSubagentRuntime\b[^]*\bstopTask\b/.test(cancelChildSession)
  ) {
    const running = (sessions, id) => {
      try {
        for (const session of Object.values(sessions))
          for (const [task, child] of session.nativeSubagentRuntime?.children ?? [])
            if (child.sessionId === id && child.announced && child.terminalState === undefined)
              return () => session.query.stopTask(task);
      } catch {}
      return null;
    };
    agent.cancelChildSession = async function (id) {
      if (await cancelChildSession.call(this, id)) return true;
      const stop = running(this.sessions, id);
      await stop?.();
      return stop !== null;
    };
    own.stopSubagent = true;
  }
  if (typeof initialize === 'function' && Object.keys(own).length > 0) {
    agent.initialize = async function (...args) {
      const answer = await initialize.apply(this, args);
      return { ...answer, _meta: { ...answer._meta, lotsman: own } };
    };
  }
} catch {}
`;

/** `command` with the lines above in its environment, for Claude; every other agent's stays as it is. */
export function withClaudeBackground(
  command: AgentCommand,
  inherited: Readonly<Record<string, string | undefined>> = {},
): AgentCommand {
  if (command.id !== CLAUDE_COMMAND.id) return command;
  const knob = envKnob(inherited, 'CLAUDE_BACKGROUND');
  if (knob === '0' || knob === 'false') return command;
  const before = command.env?.['NODE_OPTIONS'] ?? inherited['NODE_OPTIONS'] ?? '';
  const option = `${MARK}${Buffer.from(PATCH).toString('base64')}`;
  return { ...command, env: { ...command.env, NODE_OPTIONS: `${before} ${option}`.trim() } };
}
