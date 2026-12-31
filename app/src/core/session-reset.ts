/**
 * Starting a session over (ADR 0029): what the fresh session is started with, what its first turn is
 * told, when a reset an agent asked for may run, and the words of the confirmation.
 *
 * **A reset replaces the conversation, not the session's place.** The fresh session gets the agent, the
 * folder, the model, the effort and the permission mode of the one it replaces, its name when the person
 * gave it one, and its parent. The old conversation stays in the list as a past session.
 *
 * Pure: no window, no process. The window carries it out (`frontends/gui/window.ts`).
 */

import type { SessionConfigOption } from '@lotsman/acp/types';
import {
  EFFORT_CATEGORY,
  MODEL_CATEGORY,
  projectConfigOptions,
  type NewSessionSpec,
  type PermissionMode,
} from '@lotsman/core';
import { agentRefOf, isFavourite, type SessionRecord } from '@lotsman/session';

import { _ } from '../i18n.ts';

/** What a live chat knows of its session beyond the record. A retired session has none of it. */
export interface LiveSettings {
  /** The agent's options as it last reported them, raw. */
  readonly options: readonly SessionConfigOption[] | null;
  readonly mode: PermissionMode;
  /** The MCP servers switched on in this conversation. */
  readonly mcp?: readonly string[];
}

/** What the window keeps of the replaced session until the fresh one has an id. */
export interface ResetSlot {
  /** The session that was started over. */
  readonly from: string;
  /** The person's own name for it (ADR 0019); an agent's or a prompt's title is made anew. */
  readonly title?: string;
  /** Who started it (ADR 0023): the fresh session keeps its place in the tree. */
  readonly parent?: string;
  /** It was a favourite (ADR 0067): the star goes over to the fresh session. */
  readonly favourite?: true;
}

function currentValue(options: readonly SessionConfigOption[] | null, category: string): string | undefined {
  const control = projectConfigOptions(options ? [...options] : null).find(
    (candidate) => candidate.kind === 'select' && candidate.category === category,
  );
  return control?.kind === 'select' ? control.currentValue : undefined;
}

/**
 * The settings the fresh session starts with. The model and the effort are the ones the person picked in
 * the replaced session (ADR 0049), else what its live chat shows; the mode comes from the live chat, and a
 * session with no chat (retired) starts in `fallbackMode`. The MCP servers are the ones on its record
 * (ADR 0052), never what is on in new sessions by now. One without that field had `everyServer`.
 */
export function resetSpec(
  record: SessionRecord,
  live: LiveSettings | null,
  fallbackMode: PermissionMode,
  everyServer: readonly string[] = [],
): NewSessionSpec {
  const model = record.wanted?.model ?? (live ? currentValue(live.options, MODEL_CATEGORY) : undefined);
  const effort = record.wanted?.effort ?? (live ? currentValue(live.options, EFFORT_CATEGORY) : undefined);
  return {
    agent: agentRefOf(record),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    mode: live?.mode ?? fallbackMode,
    cwd: record.cwd,
    mcp: [...(record.mcp ?? live?.mcp ?? everyServer)],
  };
}

/** The slot of `record`: what moves to the fresh session once it is filed. */
export function resetSlot(record: SessionRecord): ResetSlot {
  return {
    from: record.id,
    ...(record.userTitle !== undefined ? { title: record.userTitle } : {}),
    ...(record.parent !== undefined ? { parent: record.parent } : {}),
    ...(isFavourite(record) ? { favourite: true as const } : {}),
  };
}

/**
 * The carry-over note as context for the fresh session's first turn. A prompt for a model, in English
 * and not translated, like the role. It says whose words these are: the earlier conversation's, not the
 * person's.
 */
export function carryOverContext(note: string): string {
  return (
    'This conversation was started over. The conversation before it left this note for you; it is ' +
    `context, not a request from the person:\n${note}`
  );
}

/** What stands in the way of a reset an agent asked for. It runs when nothing does. */
export interface ResetObstacles {
  /** The turn that asked is still running, a sent message waits behind it, or it waits for the person. */
  readonly turnRunning: boolean;
  /** Its answer is still being read aloud: cutting the sentence would lose the one that says "starting over". */
  readonly speaking: boolean;
}

export function resetDue(obstacles: ResetObstacles | null): boolean {
  return obstacles === null || (!obstacles.turnRunning && !obstacles.speaking);
}

/** The confirmation's words. It says what happens to the conversation, the running answer and the text. */
export interface ResetConfirmation {
  readonly heading: string;
  readonly body: string;
  readonly confirm: string;
  readonly cancel: string;
}

export function resetConfirmation(input: {
  readonly main: boolean;
  readonly running: boolean;
  /** The first message goes back into the entry: "Reset to here" on it. */
  readonly restores?: boolean;
}): ResetConfirmation {
  const sentences = [
    input.main
      ? _('The main session forgets this conversation and starts a fresh one with the same settings.')
      : _('A fresh conversation with the same agent and settings takes this one’s place.'),
    input.main
      ? _('The conversation so far stays in the list as an ordinary session. Sessions it holds stay with it.')
      : _('The conversation so far stays in the list.'),
    ...(input.running ? [_('The running answer is stopped.')] : []),
    ...(input.restores ? [_('Your first message is put into the entry again.')] : []),
    _('Text you have not sent stays in the entry.'),
  ];
  return {
    heading: input.main ? _('Start the Main Session Over?') : _('Start Over?'),
    body: sentences.join(' '),
    confirm: _('Start Over'),
    cancel: _('Cancel'),
  };
}
