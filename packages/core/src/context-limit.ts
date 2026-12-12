/**
 * The context limit: the point at which an agent compacts its conversation on its own, as a per-agent
 * setting (ADR 0020). Pure, no `gi://`, so both runtimes test it.
 *
 * **Only Claude Code has a knob for it, and it is an environment variable.** Claude Code reads
 * `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (tokens) and compacts as if the window were that large; the window
 * it reports in `usage_update.size` stays the model's. So lotsman writes the variable into the
 * launcher's `env` (`AgentCommand.env`) and reads it back from the command a chat's process was started
 * with — the limit the indicator shows is always the one that process really has, never a newer setting
 * it has not seen. OpenCode keeps its compaction in its own config file, which lotsman does not write.
 *
 * **Why the process environment and not `session/new` `_meta`.** claude-agent-acp also takes a
 * per-session `env` under `_meta.claudeCode.options.env`, but lotsman sends no `_meta` on any session
 * call (guardrail 4 keeps it opaque), and it opens sessions in seven places. The launcher env is the one
 * place every session of the process goes through — new, loaded and resumed alike — and each chat runs
 * its own process (ADR 0015), so "per process" is "per chat".
 */

import type { AgentCommand } from './agents/stdio.ts';
import { CLAUDE_COMMAND } from './agents/claude.ts';
import { _, fmt } from './i18n.ts';
import { shortTokens } from './usage-state.ts';

/** The variable Claude Code reads the auto-compact point from. */
export const CLAUDE_AUTO_COMPACT_ENV = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';

/** Claude Code ignores a value below this; lotsman refuses it rather than store a setting with no effect. */
export const MIN_CONTEXT_LIMIT = 100_000;

/** The presets the settings offer besides "Agent default" and a custom number. */
export const CONTEXT_LIMIT_PRESETS: readonly number[] = [200_000, 400_000];

/** Whether lotsman can set a context limit for this agent at all. */
export function contextLimitSupported(agentId: string): boolean {
  return agentId === CLAUDE_COMMAND.id;
}

/**
 * Why `tokens` cannot be a context limit, or `null` when it can. `window` is the context window the
 * agent last reported, when one is known: a limit above it would never be reached.
 */
export function contextLimitProblem(tokens: number, window: number | null = null): string | null {
  if (!Number.isInteger(tokens) || tokens < MIN_CONTEXT_LIMIT)
    return fmt(_('The limit must be at least {min} tokens.'), { min: shortTokens(MIN_CONTEXT_LIMIT) });
  if (window !== null && tokens > window)
    return fmt(_('The limit must not be larger than the context window ({window} tokens).'), {
      window: shortTokens(window),
    });
  return null;
}

/**
 * `command` with the context limit in its environment, or `command` itself when there is nothing to add
 * (no limit, an agent without the knob). `null` also takes a stale variable out, so turning the setting
 * off really returns to the agent's default.
 */
export function withContextLimit(command: AgentCommand, tokens: number | null): AgentCommand {
  if (!contextLimitSupported(command.id)) return command;
  const env = { ...command.env };
  const had = CLAUDE_AUTO_COMPACT_ENV in env;
  if (tokens === null || contextLimitProblem(tokens) !== null) {
    if (!had) return command;
    delete env[CLAUDE_AUTO_COMPACT_ENV];
  } else {
    if (env[CLAUDE_AUTO_COMPACT_ENV] === String(tokens)) return command;
    env[CLAUDE_AUTO_COMPACT_ENV] = String(tokens);
  }
  return { ...command, env };
}

/**
 * The context limit a process started from `command` runs with, or `null` for the agent's default.
 * `inherited` is the environment lotsman itself runs in: the agent inherits it, so a variable a person
 * exported in their shell is in effect too. The launcher's own `env` wins over it, as in the spawn.
 */
export function contextLimitOf(
  command: AgentCommand | null,
  inherited: Readonly<Record<string, string | undefined>> = {},
): number | null {
  if (command === null || !contextLimitSupported(command.id)) return null;
  const raw = command.env?.[CLAUDE_AUTO_COMPACT_ENV] ?? inherited[CLAUDE_AUTO_COMPACT_ENV];
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const tokens = Number(raw.trim());
  return contextLimitProblem(tokens) === null ? tokens : null;
}

/** A settings value read from a file: a limit, `null` for none, or `undefined` for a malformed one. */
export function parseContextLimit(value: unknown): number | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'number' || contextLimitProblem(value) !== null) return undefined;
  return value;
}

/** One row of the setting: "Agent default", a preset, or "Other" (any value the presets do not hold). */
export interface ContextLimitChoice {
  /** The limit this row stands for; `null` is the agent's default, or an "Other" with no value yet. */
  readonly tokens: number | null;
  readonly title: string;
  /** What "Other" holds now, or what to do to give it a value; `null` for the other rows. */
  readonly subtitle: string | null;
  readonly selected: boolean;
  /** The row a typed value lands in. Choosing it without a value saves nothing: it asks for one. */
  readonly other: boolean;
}

/**
 * The rows the setting offers, the current one selected: the default, the presets, then "Other", which
 * shows a saved value that is no preset — so the dialog always shows what the file holds.
 */
export function contextLimitChoices(current: number | null): readonly ContextLimitChoice[] {
  const presets: (number | null)[] = [null, ...CONTEXT_LIMIT_PRESETS];
  const custom = current !== null && !presets.includes(current) ? current : null;
  return [
    ...presets.map((tokens) => ({
      tokens,
      title:
        tokens === null ? _('Agent default') : fmt(_('{tokens} tokens'), { tokens: shortTokens(tokens) }),
      subtitle: null,
      selected: tokens === current,
      other: false,
    })),
    {
      tokens: custom,
      title: _('Other'),
      subtitle:
        custom === null
          ? _('Type a limit below')
          : fmt(_('{tokens} tokens'), { tokens: shortTokens(custom) }),
      selected: custom !== null,
      other: true,
    },
  ];
}

/**
 * A custom value as typed: thousands with a `k` (`300k`), millions with an `M`, or plain tokens.
 * `undefined` when it is not a number.
 */
export function parseTokenCount(text: string): number | undefined {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*([kKmM]?)\s*$/.exec(text);
  if (!match) return undefined;
  const base = Number(match[1]!.replace(',', '.'));
  const unit = match[2]!.toLowerCase();
  const tokens = unit === 'k' ? base * 1000 : unit === 'm' ? base * 1_000_000 : base;
  return Number.isFinite(tokens) ? Math.round(tokens) : undefined;
}
