/**
 * A recorded tool line, taken apart for drawing.
 *
 * Two sources, and the newer one wins where it exists. A line written since issue #43 carries a
 * structured record, folded into `ToolItem.call` by the projection, and its title, status and ACP kind
 * are read from there (`toolRow`). A line older lotsman wrote has only the one string
 * `"<title> — <status>"` (`core/transcript.ts`), and `parseToolLine` reads that back out of the text —
 * the icon then a guess from the title's wording, and the guess is the surface's: it never reaches the
 * record. No `gi://` import, so Node can test both, and the host presenter's fallback with them.
 */

import { _, CUT_OFF, type PermissionView, type ToolCallView } from '@lotsman/core';

export type ToolStatus = 'running' | 'done' | 'failed' | 'cut-off';

export interface ToolLine {
  /**
   * The title the agent sent, or `''` when this line carries only a status.
   *
   * A `tool_call_update` may arrive with a status and no title (`core/transcript.ts` writes
   * `"— completed"`), and that is a real shape rather than a malformed line. It stays empty here: a
   * heading invented here ("Tool call") would put a name on the agent that the agent never sent.
   */
  readonly title: string;
  readonly status: { readonly label: string; readonly tone: ToolStatus } | null;
}

const statuses = (): Record<string, { label: string; tone: ToolStatus }> => ({
  pending: { label: _('Pending'), tone: 'running' },
  in_progress: { label: _('Running'), tone: 'running' },
  completed: { label: _('Done'), tone: 'done' },
  failed: { label: _('Failed'), tone: 'failed' },
  [CUT_OFF]: { label: _('Cut off'), tone: 'cut-off' },
});

export function parseToolLine(summary: string): ToolLine {
  const match = /^(.*?)\s*— (\w+)$/su.exec(summary.trim());
  const status = match?.[2] ? statuses()[match[2]] : undefined;
  if (!match || !status) return { title: summary.trim(), status: null };
  return { title: match[1]?.trim() ?? '', status };
}

/**
 * `text` with the home directory written `~`. Only at a path boundary — `/home/ann` is not a prefix of
 * `/home/anna` — and a no-op without a home, so a surface that does not know it draws the text as sent.
 */
export function shortenHome(text: string, home: string | null | undefined): string {
  if (!home || home === '/') return text;
  const root = home.replace(/\/+$/, '');
  if (root === '') return text;
  const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${escaped}(?=/|$|\\s)`, 'g'), '~');
}

/** Icon names checked against the Adwaita theme with `scripts/probes/icon-names.mjs`. */
const ICONS: readonly (readonly [RegExp, string])[] = [
  [/^(read|open|cat|view)\b/i, 'document-open-symbolic'],
  [/^(edit|write|create|patch|update|modify)\b/i, 'document-edit-symbolic'],
  [/^(delete|remove|rm)\b/i, 'edit-delete-symbolic'],
  [/^(move|rename|mv)\b/i, 'folder-symbolic'],
  [/^(search|find|grep|glob|list)\b/i, 'edit-find-symbolic'],
  [/^(fetch|http|web|download|curl)\b/i, 'network-workgroup-symbolic'],
  [/^(run|exec|execute|bash|shell|\$)/i, 'system-run-symbolic'],
];

/** The icon for a tool nothing above matched, and for a status line that names no tool at all. */
export const TOOL_FALLBACK_ICON = 'system-run-symbolic';

/** The icon for a tool title, or for an ACP `kind` word — the permission dialog has the real one. */
export function toolIcon(text: string): string {
  for (const [pattern, icon] of ICONS) if (pattern.test(text.trim())) return icon;
  return TOOL_FALLBACK_ICON;
}

/**
 * How a host wants one of its own tool calls drawn. `LotsmanChatOptions.toolPresenter` returns it.
 *
 * Title, subtitle and icon only — never the status, which stays the agent's: a host that could
 * restyle a failed call as anything else could hide that it failed.
 */
export interface ToolPresentation {
  readonly title: string;
  readonly subtitle?: string;
  /** A themed icon name. The host's to check exists; a missing one renders as the theme's placeholder. */
  readonly icon?: string;
}

/** The host hook. `null` is "not mine — draw it as lotsman would". */
export type ToolPresenter = (call: ToolCallView) => ToolPresentation | null;

/** What a tool row draws, whichever source it came from. */
export interface ToolRow extends ToolLine {
  readonly subtitle: string | null;
  readonly icon: string;
}

/**
 * The row for one tool item: the host's presentation if it gave a usable one, else the standard line.
 *
 * **Fail-closed the way `modelAllowed` is, with the opposite default.** A presenter that throws or
 * answers something that is not a `ToolPresentation` (no title, an empty one, a field of the wrong
 * type) is treated as if it had not been asked, and the standard line is drawn — because the one
 * outcome a broken host hook must not have is a tool call that vanishes from the transcript, and an
 * empty title would be exactly that. `warn` is told once per failed presentation; `null` is a
 * legitimate answer and is not warned about.
 *
 * A legacy line (`call === null`) never reaches the presenter: there is nothing structured to hand
 * it, and a view rebuilt from the text would be a guess presented as the record.
 */
export function toolRow(
  summary: string,
  call: ToolCallView | null,
  presenter?: ToolPresenter,
  warn: (message: string) => void = () => {},
): ToolRow {
  const line = call === null ? parseToolLine(summary) : lineOfCall(call, summary);
  const standard: ToolRow = {
    ...line,
    title: line.title === '' ? '' : toolHeading(line.title, call?.rawInput),
    subtitle: null,
    icon: iconOf(line.title, call?.kind),
  };
  const own = call === null ? null : presented(call, presenter, warn);
  if (own === null) return standard;
  return {
    title: own.title,
    status: line.status,
    subtitle: own.subtitle ?? null,
    icon: own.icon ?? standard.icon,
  };
}

/** What the host's presenter says about a call, or `null`: it has none, it passes, or its answer is unusable. */
export function presented(
  call: ToolCallView,
  presenter: ToolPresenter | undefined,
  warn: (message: string) => void = () => {},
): ToolPresentation | null {
  if (presenter === undefined) return null;
  // Every field is read exactly once, inside the try, into plain locals; validation and drawing use
  // only those. A getter or Proxy can throw, or answer differently on a second read (valid at the
  // check, empty at the draw), and either would bring back the vanished or blank row this guards.
  let title: unknown;
  let subtitle: unknown;
  let icon: unknown;
  try {
    const answer: unknown = presenter(call);
    if (answer === null) return null;
    if (typeof answer === 'object') {
      ({ title, subtitle, icon } = answer as Record<string, unknown>);
    }
  } catch (error) {
    warn(`the tool presenter threw, so the call is drawn as Lotsman would: ${String(error)}`);
    return null;
  }
  if (
    typeof title !== 'string' ||
    title.trim() === '' ||
    (subtitle !== undefined && typeof subtitle !== 'string') ||
    (icon !== undefined && typeof icon !== 'string')
  ) {
    warn('the tool presenter returned no usable title, so the call is drawn as Lotsman would');
    return null;
  }
  return { title, ...(subtitle ? { subtitle } : {}), ...(icon ? { icon } : {}) };
}

/**
 * The app's own words for a question about its own tool, or `null`. **Only for a call Lotsman held itself**
 * (`PermissionView.hostTool`): any other name is one the agent chose, and could borrow the app's words.
 */
export function wordsOfApp(
  view: PermissionView,
  presenter: ToolPresenter | undefined,
  warn?: (message: string) => void,
): ToolPresentation | null {
  const { hostTool } = view;
  if (hostTool === undefined) return null;
  const { server, tool, input } = hostTool;
  const call = {
    toolCallId: view.toolCallId ?? null,
    kind: view.kind,
    title: view.tool,
    rawInput: input,
    mcp: [{ server, tool, input, source: 'reported' as const }],
  };
  return presented(call, presenter, warn);
}

/**
 * Title and status from the folded record. The text is the fallback only for a call whose record
 * never carried a title — not a shape seen from an agent, but a hand-edited store can have it.
 */
function lineOfCall(call: ToolCallView, summary: string): ToolLine {
  const status = call.status === undefined ? null : (statuses()[call.status] ?? null);
  const title = call.title === undefined ? parseToolLine(summary).title : call.title.trim();
  return { title, status };
}

/** ACP's own `kind` names the icon when it says something; `other` and `think` say nothing about a tool. */
function iconOf(title: string, kind: string | undefined): string {
  if (kind !== undefined && kind !== 'other' && kind !== 'think') return toolIcon(kind);
  return toolIcon(title);
}

/** Longer than this, a row's one line is cut on a wide window too, so its text must be a tap away. */
const LINE_FITS_CHARS = 60;
/** What a closed row holds of a title. A window shows less; more only costs GTK the measuring. */
const LINE_MAX_CHARS = 200;

/**
 * The closed row's one line. A shell call's own `description` says what it is for, and its command is one tap
 * away; without one it is the title. An agent's title can be a whole script, so line breaks become spaces.
 */
export function toolHeading(title: string, rawInput: unknown): string {
  const said = commandOf(rawInput) === null ? undefined : (rawInput as { description?: unknown }).description;
  const flat = (typeof said === 'string' && said.trim() !== '' ? said : title).replace(/\s+/g, ' ').trim();
  return flat.length > LINE_MAX_CHARS ? `${flat.slice(0, LINE_MAX_CHARS - 1)}…` : flat;
}

/** The shell command in a call's input, or `null` when it is not a shell call. */
function commandOf(rawInput: unknown): string | null {
  if (typeof rawInput !== 'object' || rawInput === null) return null;
  const { command } = rawInput as { command?: unknown };
  return typeof command === 'string' && command.trim() !== '' ? command : null;
}

/** What an opened row shows: text, and the language it is written in (`''`: none, so no colours). */
export interface ToolDetail {
  readonly text: string;
  readonly language: string;
}

/**
 * What a tap on a tool row shows, or `null` when the closed line said it all: a chevron that opens the same few
 * words is a control without a use. The input goes before the title, which an agent may have cut.
 */
export function toolDetail(heading: string, title: string, rawInput: unknown): ToolDetail | null {
  const input = toolInputDetail(rawInput);
  // A host presenter's own title is not a cut one: without input there is nothing behind it.
  const text = input ?? (heading === toolHeading(title, rawInput) ? title.trim() : '');
  if (text === heading && text.length <= LINE_FITS_CHARS) return null;
  if (text === '') return null;
  const structured = input !== null && typeof rawInput === 'object' && commandOf(rawInput) === null;
  const language = commandOf(rawInput) !== null ? 'bash' : structured ? 'json' : '';
  return { text, language };
}

/** How much of a call's input a row shows behind its line; the rest is an ellipsis. */
const INPUT_DETAIL_CHARS = 10_000;

/**
 * What a tool row shows when it is opened: the call's own input, as text.
 *
 * A shell call is its `command`, which is what a person wants to read; anything else is the input as
 * the agent sent it, indented. `null` when there is nothing to show — no input, or an empty one — so
 * the row stays a plain line without a chevron.
 */
export function toolInputDetail(rawInput: unknown): string | null {
  if (rawInput === undefined || rawInput === null) return null;
  let text: string;
  if (typeof rawInput === 'string') {
    text = rawInput;
  } else {
    const command = typeof rawInput === 'object' ? (rawInput as { command?: unknown }).command : undefined;
    if (typeof command === 'string') {
      text = command;
    } else {
      try {
        text = JSON.stringify(rawInput, null, 2) ?? '';
      } catch {
        return null;
      }
    }
  }
  text = text.trim();
  if (text === '' || text === '{}' || text === '[]') return null;
  return text.length <= INPUT_DETAIL_CHARS ? text : `${text.slice(0, INPUT_DETAIL_CHARS)}\n…`;
}
