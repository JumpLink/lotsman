/**
 * A read the agent asks for outside its working folder, turned into a question for the person.
 *
 * **Why this exists.** An agent such as `claude-agent-acp` reads its own memory under
 * `~/.claude/projects/…`, which is not in the working folder, and asks for it with `fs/read_text_file`
 * although lotsman announced no such capability. Guardrail 3 refused it, silently, and the tool showed
 * "Failed" with nothing a person could do about it. The refusal stays the default; what changes is that
 * lotsman can *ask* (`AgentSession`, `ClientGate.readTextFile`), and a yes serves exactly that file.
 *
 * **This file decides only what is a candidate and what is read.** Whether to ask is never decided
 * here: it is always asked — also in Auto mode, also against a host's rules — because a file outside the
 * folder is not an action lotsman's mode may wave through. A path inside the folder, a path that is
 * relative, missing, not a regular file or too large is a plain refusal, as before. **Writes have no
 * counterpart**: `fs/write_text_file` stays refused.
 */
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';

import type { ReadTextFileRequest, RequestPermissionRequest } from '@lotsman/acp/types';

import { _ } from './i18n.ts';

/** More than this is not a file a person would read through a card; it is refused, not truncated. */
export const OUTSIDE_READ_MAX_BYTES = 2 * 1024 * 1024;

export const OUTSIDE_ALLOW_ONCE = 'allow-once';
export const OUTSIDE_ALLOW_ALWAYS = 'allow-always';
export const OUTSIDE_REJECT_ONCE = 'reject-once';

/** The real file and its directory — the unit "Always in this chat" covers. Null: refuse as before. */
export function outsideCandidate(path: unknown, cwd: string | null): { file: string; dir: string } | null {
  if (typeof path !== 'string' || !isAbsolute(path) || cwd === null) return null;
  try {
    // Real paths on both sides, so a symlink inside the folder pointing out is outside, and `..` cannot hide it.
    const file = realpathSync(path);
    const root = realpathSync(cwd);
    const rel = relative(root, file);
    const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
    if (inside) return null;
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > OUTSIDE_READ_MAX_BYTES) return null;
    return { file, dir: dirname(file) };
  } catch {
    return null;
  }
}

/** The file's text, or the `line`/`limit` slice of it (ACP: `line` is 1-based). */
export function readTextSlice(file: string, request: Pick<ReadTextFileRequest, 'line' | 'limit'>): string {
  const text = readFileSync(file, 'utf8');
  const line = typeof request.line === 'number' && request.line > 1 ? request.line - 1 : 0;
  const limit = typeof request.limit === 'number' && request.limit > 0 ? request.limit : null;
  if (line === 0 && limit === null) return text;
  const lines = text.split('\n');
  return lines.slice(line, limit === null ? undefined : line + limit).join('\n');
}

/**
 * The question the person sees: an ordinary permission request, so the desk, the card, the transcript
 * line and the fail-closed rules are the ones every other question uses. Three options, no
 * `reject_always`; the ids are lotsman's own because the agent offered none.
 */
export function outsideReadRequest(sessionId: string, file: string): RequestPermissionRequest {
  return {
    sessionId,
    toolCall: {
      toolCallId: `lotsman-read:${file}`,
      status: 'pending',
      title: _('Read outside the working folder'),
      kind: 'read',
      locations: [{ path: file }],
    },
    options: [
      { optionId: OUTSIDE_ALLOW_ONCE, name: _('Allow'), kind: 'allow_once' },
      { optionId: OUTSIDE_ALLOW_ALWAYS, name: _('Always in this chat'), kind: 'allow_always' },
      { optionId: OUTSIDE_REJECT_ONCE, name: _('Decline'), kind: 'reject_once' },
    ],
  };
}
