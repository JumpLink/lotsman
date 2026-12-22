/**
 * What an agent last offered, kept per agent id so a new chat can show its options before the agent
 * exists.
 *
 * **Why: the agent starts on the first message (plan §6), so until then the row had nothing to draw** —
 * and the model and effort a person wants to pick are exactly what they want to set *before* sending.
 * The cache is the agent's last answer to `session/new`, shown again: the values a new session starts
 * with, never what one chat was switched to. It is not a preference and not authority.
 *
 * **A pending choice is applied, never trusted.** What the person picks on a cached row is held in
 * memory, sent with `session/set_config_option` once `session/new` has answered, and only then does the
 * agent's answer become the row (and refresh the cache). A choice the agent no longer offers is dropped
 * without a word: the agent's own value is shown instead, which is the truth.
 *
 * Pure: reading and writing the file is the host's (`ConfigCache`), so this runs on Node and GJS.
 */
import type { SessionConfigOption } from '@lotsman/acp/types';
import { configRequest } from './config-row.ts';
import { findControl, projectConfigOptions } from './config.ts';

/** Where the last options per agent live. The app backs it with a file in the XDG cache dir. */
export interface ConfigCache {
  /** The options last stored for `agentId`, or `null` — never throws. */
  read(agentId: string): SessionConfigOption[] | null;
  /** Store them. A failure is the host's to swallow: a cache that cannot be written is only slower. */
  write(agentId: string, options: readonly SessionConfigOption[]): void;
}

/** The cache as the options probe sees it: what it knows of an entry beyond its options. */
export interface ProbeStore extends ConfigCache {
  /** `null` with no entry; `version: null` when the entry does not say which agent version wrote it. */
  probed(agentId: string): { readonly version: string | null } | null;
  /** Store a probe's answer, an empty one too, so an agent that offers nothing is not asked again. */
  writeProbed(agentId: string, options: readonly SessionConfigOption[], version: string | null): void;
}

/** What the person picked on the cached row: control id → select value id, or a switch's boolean. */
export type ConfigChoices = ReadonlyMap<string, string | boolean>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Whatever a file held, as options — or `null` when it is not a list we could show. */
export function sanitizeCachedOptions(raw: unknown): SessionConfigOption[] | null {
  if (!Array.isArray(raw)) return null;
  const kept = raw.filter(
    (entry): entry is Record<string, unknown> =>
      isRecord(entry) &&
      typeof entry['id'] === 'string' &&
      typeof entry['name'] === 'string' &&
      (entry['type'] === 'select' || entry['type'] === 'boolean'),
  );
  return kept.length === 0 ? null : (kept as unknown as SessionConfigOption[]);
}

/** Whether `value` is something the options still offer for `id`. */
function offered(options: readonly SessionConfigOption[], id: string, value: string | boolean): boolean {
  const control = findControl(projectConfigOptions([...options]), id);
  if (!control) return false;
  if (control.kind === 'switch') return typeof value === 'boolean';
  return typeof value === 'string' && configRequest(control, value) !== null;
}

/** The cached options with the person's choices shown as current. A stale choice is not shown. */
export function withChoices(
  options: readonly SessionConfigOption[],
  choices: ConfigChoices,
): SessionConfigOption[] {
  return options.map((option) => {
    const choice = choices.get(option.id);
    if (choice === undefined || !offered(options, option.id, choice)) return option;
    return { ...option, currentValue: choice } as SessionConfigOption;
  });
}

/**
 * What to send once the agent has answered: the choices it still offers and that differ from what it
 * reports as current. Everything else is dropped silently.
 */
export function choicesToApply(
  fresh: readonly SessionConfigOption[],
  choices: ConfigChoices,
): { id: string; value: string | boolean }[] {
  const out: { id: string; value: string | boolean }[] = [];
  for (const [id, value] of choices) {
    if (!offered(fresh, id, value)) continue;
    const current = fresh.find((option) => option.id === id)?.currentValue;
    if (current === value) continue;
    out.push({ id, value });
  }
  return out;
}
