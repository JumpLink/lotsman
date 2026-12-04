/**
 * How one chat answers `session/request_permission`: ask every time, or allow what is safe to allow.
 *
 * **This is lotsman's control, and it is only about lotsman's answers.** The agent's own `mode` option
 * (Claude's default / acceptEdits / plan, opencode's build / plan) decides what the *agent* asks about
 * in the first place; this decides what lotsman does with a question that reached it. The two sit in
 * one menu under one button (`composer-menu.ts`), so there is never a second "mode" to look for, and
 * lotsman never writes the agent's option on its own: a "bypass" the agent offers stays a choice the
 * person makes in the agent's own list.
 *
 * **Per chat, in memory.** A session is a scope, not a permission (guardrail 1): the mode is never part
 * of a session record. Only the *default for a new chat* is remembered, in the app's settings.
 *
 * **`auto` is narrow on purpose.** It answers `allow_once` and nothing wider — never an `*_always`
 * option, never a reject — for kinds that read or edit, and it asks about everything it cannot place
 * (`execute`, `delete`, `other`, a kind the schema does not name) and about every tool the host
 * confirms itself (`host-tools.ts` runs first). Each answer is a transcript line (`turn.ts`).
 */
import { _ } from './i18n.ts';
import type { PermissionView } from './permission.ts';

export type PermissionMode = 'manual' | 'auto';

export const DEFAULT_PERMISSION_MODE: PermissionMode = 'manual';

export const PERMISSION_MODES: readonly PermissionMode[] = ['manual', 'auto'];

/** A stored or typed value as a mode, or `null` — unknown words never widen anything. */
export function parsePermissionMode(raw: unknown): PermissionMode | null {
  return raw === 'manual' || raw === 'auto' ? raw : null;
}

/** What the picker shows for a mode. Functions, so the language is read when the menu opens. */
export function permissionModeName(mode: PermissionMode): string {
  return mode === 'auto' ? _('Auto') : _('Manual');
}

export function permissionModeDescription(mode: PermissionMode): string {
  return mode === 'auto'
    ? _('Allows reading and editing once, asks about the rest.')
    : _('Asks before every action.');
}

/** Kinds `auto` may answer. Everything else — and anything unknown — is asked. */
const AUTO_KINDS: ReadonlySet<string> = new Set(['read', 'search', 'fetch', 'think', 'edit', 'move']);

/**
 * The option id `auto` answers with, or `null` when the person must be asked.
 *
 * Only an `allow_once` the agent itself offered: there is no id to invent, and "always" is a promise a
 * person makes with their own hand.
 */
export function autoAllowOption(view: PermissionView): string | null {
  if (!AUTO_KINDS.has(view.kind)) return null;
  return view.options.find((option) => option.kind === 'allow_once')?.optionId ?? null;
}
