/**
 * The agent's slash commands (`/compact`, `/review`, …), as data the composer can offer.
 *
 * **The agent announces them, lotsman runs none of them.** ACP's `available_commands_update` lists what
 * the agent understands, and the protocol's way to run one is a prompt whose text starts with
 * `/name`. So picking a command here produces nothing but the text of a prompt; whatever `/compact`
 * means is the agent's to decide, and the turn that follows is an ordinary turn. ADR 0018.
 *
 * **The list is the agent's, sanitised, never extended.** An entry without a usable name is dropped,
 * a name seen twice keeps the first, and nothing is added that the agent did not send: a command the
 * agent runs without announcing it can still be typed, it is just not suggested.
 *
 * Pure, like `composer-menu.ts`: the widget draws the suggestions and the menu, this file decides
 * what is in them and what a tap does, and Node can test every case.
 */
import type { AvailableCommand } from '@lotsman/acp/types';

/** One command, as the composer shows it. */
export interface SlashCommand {
  /** Without the slash: `compact`, `mcp:server:prompt`. */
  readonly name: string;
  /** The agent's own one-liner, `''` when it sent none. */
  readonly description: string;
  /**
   * What the agent says the command takes (`input.hint`), or `null` when it takes nothing. A command
   * with a hint is put into the entry for the person to finish; one without is sent at once.
   */
  readonly hint: string | null;
}

/** What a tap on a command does: put `text` into the entry, or send it as the prompt. */
export interface CommandPick {
  readonly text: string;
  readonly sends: boolean;
}

/**
 * The one empty list. Shared, so "still nothing" compares equal by identity and a rebind that changes
 * nothing tells the surface nothing.
 */
export const NO_COMMANDS: readonly SlashCommand[] = Object.freeze([]);

/** How many suggestions the strip above the entry shows: more is a list to scroll on a phone. */
export const SUGGESTION_LIMIT = 6;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The announced list as commands. A name with whitespace in it could not be typed as one word after
 * the slash, so it is dropped, which is also what the ACP schema says a name must be.
 */
export function slashCommandsOf(raw: readonly AvailableCommand[] | unknown): SlashCommand[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SlashCommand[] = [];
  for (const entry of raw as unknown[]) {
    if (!isRecord(entry)) continue;
    const name = typeof entry['name'] === 'string' ? entry['name'].replace(/^\//, '') : '';
    if (name === '' || /\s/.test(name) || seen.has(name)) continue;
    seen.add(name);
    const description = typeof entry['description'] === 'string' ? entry['description'].trim() : '';
    const input = entry['input'];
    const hint = isRecord(input) && typeof input['hint'] === 'string' ? input['hint'].trim() : '';
    out.push({ name, description, hint: hint === '' ? null : hint });
  }
  return out;
}

/**
 * The command name being typed, or `null` when the entry is not a command in the making.
 *
 * Only a slash in the **first** column counts, and only until the first space: `/comp` is a query,
 * `/compact now` is a command with its argument, and `see /etc` or a path like `/home/x` is a
 * sentence. A path is told apart by its second slash.
 */
export function slashQuery(text: string): string | null {
  if (!text.startsWith('/')) return null;
  const rest = text.slice(1);
  if (/[\s/]/.test(rest)) return null;
  return rest.toLowerCase();
}

/**
 * The commands that match `query`, best first. A name that starts with the query beats one that
 * starts with it after a `:` (a skill's plugin prefix), which beats one that contains it, which beats
 * a match in the description only. Equal ranks keep the agent's order, which is the order it chose.
 */
export function matchCommands(commands: readonly SlashCommand[], query: string): SlashCommand[] {
  const q = query.trim().toLowerCase().replace(/^\//, '');
  if (q === '') return [...commands];
  const ranked: { command: SlashCommand; rank: number; index: number }[] = [];
  commands.forEach((command, index) => {
    const name = command.name.toLowerCase();
    const rank = name.startsWith(q)
      ? 0
      : name.split(':').some((part) => part.startsWith(q))
        ? 1
        : name.includes(q)
          ? 2
          : command.description.toLowerCase().includes(q)
            ? 3
            : -1;
    if (rank >= 0) ranked.push({ command, rank, index });
  });
  ranked.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return ranked.map((entry) => entry.command);
}

/**
 * What the strip above the entry offers for the entry's text: nothing unless a command is being
 * typed, and nothing once the text **is** a command name exactly and no other starts with it, so a
 * finished `/compact` does not keep a one-row strip over the entry.
 */
export function commandSuggestions(commands: readonly SlashCommand[], text: string): SlashCommand[] {
  const query = slashQuery(text);
  if (query === null || commands.length === 0) return [];
  const matches = matchCommands(commands, query);
  if (matches.length === 1 && matches[0]?.name.toLowerCase() === query) return [];
  return matches.slice(0, SUGGESTION_LIMIT);
}

/**
 * Where a picked command goes, given the entry's text and where it was picked.
 *
 * - **From the strip** the entry holds the `/query` being typed, so the command replaces it.
 * - **From the menu** the entry may hold a message in progress. An empty entry or a `/query` is
 *   replaced like the strip does; anything else is kept, with `/name ` put in front and nothing sent,
 *   so a tap in a list never throws away words a person wrote.
 * - **`canSend` false** (no agent, a refusal on screen) never sends: the command goes into the entry
 *   for later, which the rules above already make lossless.
 */
export function placeCommand(
  command: SlashCommand,
  draft: string,
  from: 'strip' | 'menu',
  canSend: boolean,
): CommandPick {
  const pick = pickCommand(command);
  const keepsDraft = from === 'menu' && draft.trim() !== '' && slashQuery(draft) === null;
  if (keepsDraft) return { text: `/${command.name} ${draft.trimStart()}`, sends: false };
  return canSend ? pick : { text: pick.text, sends: false };
}

/**
 * The command Enter or Tab completes to while the strip shows: the first suggestion, but **only when
 * the typed name is not itself a command**, so `/compact` sends `/compact` even if `/compact-x` exists.
 */
export function completionFor(commands: readonly SlashCommand[], text: string): SlashCommand | null {
  const query = slashQuery(text);
  if (query === null || commands.some((command) => command.name.toLowerCase() === query)) return null;
  return commandSuggestions(commands, text)[0] ?? null;
}

/** A tap on `command`: a hint means the person has more to type, no hint means it can run. */
export function pickCommand(command: SlashCommand): CommandPick {
  return command.hint === null
    ? { text: `/${command.name}`, sends: true }
    : { text: `/${command.name} `, sends: false };
}

/**
 * The last list each agent announced, shared by every chat of one window.
 *
 * **Why: a conversation that was opened, not prompted, has no agent yet** (plan §6), so it has heard no
 * announcement — and `/compact` is wanted exactly in an old, long conversation before anything is sent.
 * The list an agent last announced is what it will most likely announce again, so it is offered until
 * this session's own announcement replaces it. In memory only: it is a hint for the first tap, and
 * every command it offers is still only a prompt the agent may refuse.
 */
export class CommandMemory {
  readonly #byKey = new Map<string, readonly SlashCommand[]>();

  /** Keyed by agent and folder, since a list carries the project's own skills. */
  remember(agentId: string, cwd: string, commands: readonly SlashCommand[]): void {
    this.#byKey.set(memoryKey(agentId, cwd), commands);
  }

  /** `NO_COMMANDS` itself when nothing was announced, so a caller can compare by identity. */
  recall(agentId: string, cwd: string): readonly SlashCommand[] {
    return this.#byKey.get(memoryKey(agentId, cwd)) ?? NO_COMMANDS;
  }
}

const memoryKey = (agentId: string, cwd: string): string => `${agentId}\0${cwd}`;
