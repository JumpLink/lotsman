/**
 * The settings a new conversation starts with, as one plain value — ADR 0021 stage 1.
 *
 * **One value for every way a session is started.** The empty chat's settings card draws it, the
 * person changes it there, and the main session's `lotsman_session_start` (ADR 0021 stage 2) will take
 * exactly this shape as its argument, so a start the main session proposes fills in the same card a
 * person's own New chat shows. `validateNewSessionSpec` is the door a tool argument comes through;
 * `defaultNewSessionSpec` is what the card starts on.
 *
 * **Model and effort are value ids, not control ids.** The agent names its controls (`model`,
 * `thought_level`, …) and those ids differ between agents, so the spec says *which value* and the
 * agent's own `category` says *which control* (`specChoices`). That keeps the value provider-neutral:
 * nothing in it names a provider, and a launcher whose options carry no such category is told so
 * (`unofferedWanted`) rather than guessed at.
 *
 * **Remembered per agent, never as authority.** `NewSessionMemory` keeps the last agent a new chat
 * used and, per agent, the model and effort the person picked. It is a preference in `settings.json`,
 * the same tier as `lastCwd`; the permission mode keeps its own setting and is not stored here, and
 * nothing in it is a grant (guardrail 1): an Auto mode is still asked of the person on the card.
 *
 * Pure: no file, no process, no `gi://`. Runs on GJS and Node.
 */
import type { SessionConfigOption } from '@lotsman/acp/types';

import { MODEL_CATEGORY, projectConfigOptions, type ConfigControl } from './config.ts';
import { EFFORT_CATEGORY, type ComposerPage, type ComposerSettings } from './composer-menu.ts';
import { _, fmt } from './i18n.ts';
import { FIRST_ACCOUNT } from './agents/accounts.ts';
import { findNewChatAgent, type NewChatAgent } from './agents/new-chat.ts';
import type { ResolvedSource } from './agents/resolve.ts';
import type { ShortLived } from './cwd.ts';
import { isBranchName, isStartPoint, type OwnFolderWish } from './disk/own-folder.ts';
import { parsePermissionMode, type PermissionMode } from './permission-mode.ts';

/** Which launcher a new session runs on. `source` is optional: a tool caller may name only the id. */
export interface NewSessionAgent {
  readonly id: string;
  readonly source?: ResolvedSource;
  /** One of the agent's further accounts (ADR 0056). Absent: the agent's own login. */
  readonly account?: string;
}

/** What a new session starts with. The argument of the future `lotsman_session_start`. */
export interface NewSessionSpec {
  readonly agent: NewSessionAgent;
  /** A model value id the agent offers; absent: the agent's own default. */
  readonly model?: string;
  /** An effort value id the agent offers; absent: the agent's own default. */
  readonly effort?: string;
  readonly mode: PermissionMode;
  /** An absolute path to an existing folder. */
  readonly cwd: string;
  readonly title?: string;
  /**
   * The names of the MCP servers this session starts with, out of the person's list (ADR 0052). Absent: the
   * ones that are on in new sessions.
   */
  readonly mcp?: readonly string[];
  /** It gets a git worktree of its own, made from the repository `cwd` is in (ADR 0060). */
  readonly worktree?: OwnFolderWish;
  /** Every act needs a person (`supervised.ts`). Set by Lotsman only; no agent's request can name it. */
  readonly supervised?: true;
}

/** The two agent options a spec names. Either may be absent: then the agent's default stands. */
export interface WantedOptions {
  readonly model?: string;
  readonly effort?: string;
}

/** What New chat remembers: the agent it used last, and per agent the model and effort picked. */
export interface NewSessionMemory {
  readonly agent?: { readonly id: string; readonly source: ResolvedSource; readonly account?: string };
  readonly byAgent?: Readonly<Record<string, WantedOptions>>;
}

export const EMPTY_NEW_SESSION_MEMORY: NewSessionMemory = {};

/** Launcher ids, as `settings.ts` accepts them. */
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
/** A value id is the agent's own string; this only keeps a stored file from growing without bound. */
const MAX_VALUE_LENGTH = 200;
const MAX_TITLE_LENGTH = 200;
const SPEC_KEYS: ReadonlySet<string> = new Set([
  'agent',
  'account',
  'model',
  'effort',
  'mode',
  'cwd',
  'title',
  'mcp',
  'worktree',
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isValueId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim() !== '' && value.length <= MAX_VALUE_LENGTH;

function wantedOf(raw: Record<string, unknown>): WantedOptions | string {
  const out: { model?: string; effort?: string } = {};
  for (const key of Object.keys(raw)) {
    if (key !== 'model' && key !== 'effort') return `unknown field "${key}"`;
    const value = raw[key];
    if (!isValueId(value)) return `"${key}" must be a non-empty value id`;
    out[key] = value;
  }
  return out;
}

/** `true`, or an object with a `branch` and a `from`; `null`: none is wanted. */
function worktreeOf(raw: unknown): OwnFolderWish | null | string {
  if (raw === undefined || raw === false) return null;
  if (raw === true) return { branch: null };
  if (!isRecord(raw)) return '"worktree" must be true, or an object with "branch" and "from"';
  for (const key of Object.keys(raw))
    if (key !== 'branch' && key !== 'from') return `unknown field "worktree.${key}"`;
  const { branch, from } = raw;
  if (branch !== undefined && (typeof branch !== 'string' || !isBranchName(branch)))
    return '"worktree.branch" must be the name of a new branch';
  if (from !== undefined && (typeof from !== 'string' || !isStartPoint(from)))
    return '"worktree.from" must be a branch, a tag, a commit or HEAD';
  return { branch: branch ?? null, ...(from === undefined ? {} : { from }) };
}

/**
 * The memory in a settings file, or a problem sentence. `undefined`/`null` is no memory. Strict like
 * the rest of `settings.json`: an unknown key is a problem, never silently carried along.
 */
export function parseNewSessionMemory(raw: unknown): NewSessionMemory | string {
  if (raw === undefined || raw === null) return EMPTY_NEW_SESSION_MEMORY;
  if (!isRecord(raw)) return '"newChat" must be an object';
  for (const key of Object.keys(raw)) {
    if (key !== 'agent' && key !== 'byAgent') return `unknown field "newChat.${key}"`;
  }
  let agent: NewSessionMemory['agent'];
  if (raw['agent'] !== undefined) {
    const value = raw['agent'];
    if (
      !isRecord(value) ||
      Object.keys(value).some((key) => key !== 'id' && key !== 'source' && key !== 'account')
    )
      return '"newChat.agent" must be an object with an id and a source';
    const { id, source, account } = value;
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) return '"newChat.agent.id" must be a launcher id';
    if (source !== 'host' && source !== 'bundled')
      return '"newChat.agent.source" must be "host" or "bundled"';
    if (account !== undefined && (typeof account !== 'string' || !ID_PATTERN.test(account)))
      return '"newChat.agent.account" must be an account id';
    agent = { id, source, ...(account === undefined ? {} : { account }) };
  }
  const byAgent: Record<string, WantedOptions> = {};
  if (raw['byAgent'] !== undefined) {
    const value = raw['byAgent'];
    if (!isRecord(value)) return '"newChat.byAgent" must be an object of agent ids';
    for (const [id, entry] of Object.entries(value)) {
      if (!ID_PATTERN.test(id)) return `"newChat.byAgent" key "${id}" is not a launcher id`;
      if (!isRecord(entry)) return `"newChat.byAgent.${id}" must be an object`;
      const wanted = wantedOf(entry);
      if (typeof wanted === 'string') return `"newChat.byAgent.${id}": ${wanted}`;
      byAgent[id] = wanted;
    }
  }
  return {
    ...(agent ? { agent } : {}),
    ...(Object.keys(byAgent).length > 0 ? { byAgent } : {}),
  };
}

/** The memory after a new session started with `spec`. An agent's entry is replaced, not merged. */
export function rememberNewSession(memory: NewSessionMemory, spec: NewSessionSpec): NewSessionMemory {
  const wanted: WantedOptions = {
    ...(spec.model !== undefined ? { model: spec.model } : {}),
    ...(spec.effort !== undefined ? { effort: spec.effort } : {}),
  };
  const byAgent: Record<string, WantedOptions> = { ...memory.byAgent };
  if (Object.keys(wanted).length > 0) byAgent[spec.agent.id] = wanted;
  else delete byAgent[spec.agent.id];
  return {
    ...(spec.agent.source
      ? {
          agent: {
            id: spec.agent.id,
            source: spec.agent.source,
            ...(spec.agent.account === undefined ? {} : { account: spec.agent.account }),
          },
        }
      : memory.agent
        ? { agent: memory.agent }
        : {}),
    ...(Object.keys(byAgent).length > 0 ? { byAgent } : {}),
  };
}

/** An entry of the picker as a spec names it. */
export function chosenAgent(entry: NewChatAgent): NewSessionAgent & { readonly source: ResolvedSource } {
  const { id, source, account } = entry;
  return { id, source, ...(account === undefined ? {} : { account }) };
}

/** The model and effort remembered for one agent; empty when none were. */
export function rememberedFor(memory: NewSessionMemory, agentId: string): WantedOptions {
  return memory.byAgent?.[agentId] ?? {};
}

/** The index in `agents` a new chat starts on: the remembered agent while it is still offered, else 0. */
export function defaultAgentIndex(agents: readonly NewChatAgent[], memory: NewSessionMemory): number {
  const last = memory.agent;
  if (!last) return 0;
  const found = findNewChatAgent(agents, last);
  if (found >= 0) return found;
  // The same launcher without the account (it was taken out of the settings) is still the person's choice.
  const sameId = agents.findIndex((entry) => entry.id === last.id);
  return sameId >= 0 ? sameId : 0;
}

/**
 * What the card starts on: the remembered agent (if offered), its remembered model and effort, the
 * host's default mode and folder. `null` when no agent is offered at all.
 */
export function defaultNewSessionSpec(input: {
  readonly agents: readonly NewChatAgent[];
  readonly memory: NewSessionMemory;
  readonly mode: PermissionMode;
  readonly cwd: string;
}): NewSessionSpec | null {
  const chosen = input.agents[defaultAgentIndex(input.agents, input.memory)];
  if (!chosen) return null;
  return {
    agent: chosenAgent(chosen),
    ...rememberedFor(input.memory, chosen.id),
    mode: input.mode,
    cwd: input.cwd,
  };
}

/** One of the person's MCP servers, as a start is checked against it: its name and its default. */
export interface McpOffer {
  readonly name: string;
  /** On in new sessions. */
  readonly on: boolean;
}

export type SpecValidation =
  | { readonly ok: true; readonly spec: NewSessionSpec }
  | { readonly ok: false; readonly problems: readonly string[] };

/** What a spec is checked against: the launchers on this machine and the defaults for what it omits. */
export interface SpecContext {
  /** Every launcher `lotsman agents` lists as available; a spec naming another is refused. */
  readonly agents: readonly NewChatAgent[];
  readonly defaultMode: PermissionMode;
  readonly defaultCwd: string;
  /** Whether a folder exists. Injected so the rule is testable without a filesystem. */
  readonly exists: (path: string) => boolean;
  /** The person's MCP servers a new chat here can have, and whether each is on without a word (ADR 0052). */
  readonly mcpServers?: readonly McpOffer[];
}

/**
 * A spec from untrusted input (a tool argument, a file), checked and completed — or every problem
 * with it, in English for the caller. **Nothing unknown widens anything**: an unknown key, an unknown
 * mode or an agent that is not installed is a problem, never a fallback, so a typo cannot start a
 * session somewhere the caller did not mean.
 */
export function validateNewSessionSpec(raw: unknown, context: SpecContext): SpecValidation {
  if (!isRecord(raw)) return { ok: false, problems: ['the settings must be an object'] };
  const problems: string[] = [];
  for (const key of Object.keys(raw)) {
    if (!SPEC_KEYS.has(key)) problems.push(`unknown field "${key}"`);
  }

  // Named beside the agent, as a tool does, so that the agent stays a plain id there.
  const rawAccount = raw['account'];
  let account: string | undefined;
  if (rawAccount !== undefined && (typeof rawAccount !== 'string' || !ID_PATTERN.test(rawAccount)))
    problems.push('"account" must be an account id');
  else if (rawAccount !== FIRST_ACCOUNT) account = rawAccount;

  let agent: NewChatAgent | undefined;
  const rawAgent = raw['agent'];
  const agentId = typeof rawAgent === 'string' ? rawAgent : isRecord(rawAgent) ? rawAgent['id'] : undefined;
  const agentSource = isRecord(rawAgent) ? rawAgent['source'] : undefined;
  if (typeof agentId !== 'string' || !ID_PATTERN.test(agentId)) {
    problems.push('"agent" must name a launcher, such as "opencode" or "claude"');
  } else if (agentSource !== undefined && agentSource !== 'host' && agentSource !== 'bundled') {
    problems.push('"agent.source" must be "host" or "bundled"');
  } else {
    const copies = context.agents.filter(
      (entry) => entry.id === agentId && (agentSource === undefined || entry.source === agentSource),
    );
    agent = copies.find((entry) => entry.account === account);
    if (!agent && copies.length > 0) {
      const names = copies.map((entry) => entry.account ?? FIRST_ACCOUNT).join(', ');
      problems.push(`agent "${agentId}" has no account "${account}" here (it has: ${names})`);
    } else if (!agent) {
      const offered = [...new Set(context.agents.map((entry) => entry.id))].join(', ') || 'none';
      problems.push(`agent "${agentId}" is not available here (available: ${offered})`);
    }
  }

  for (const key of ['model', 'effort'] as const) {
    const value = raw[key];
    if (value !== undefined && !isValueId(value)) problems.push(`"${key}" must be a non-empty value id`);
  }

  let mode = context.defaultMode;
  if (raw['mode'] !== undefined) {
    const parsed = parsePermissionMode(raw['mode']);
    if (parsed === null) problems.push('"mode" must be "manual" or "auto"');
    else mode = parsed;
  }

  let cwd = context.defaultCwd;
  if (raw['cwd'] !== undefined) {
    const value = raw['cwd'];
    if (typeof value !== 'string' || !value.startsWith('/')) problems.push('"cwd" must be an absolute path');
    else if (!context.exists(value)) problems.push(`the folder "${value}" does not exist`);
    else cwd = value;
  }

  const title = raw['title'];
  if (title !== undefined && (typeof title !== 'string' || title.length > MAX_TITLE_LENGTH))
    problems.push(`"title" must be text of at most ${MAX_TITLE_LENGTH} characters`);

  let mcp: string[] | null = null;
  const rawMcp = raw['mcp'];
  if (rawMcp !== undefined) {
    if (!isRecord(rawMcp)) problems.push('"mcp" must map server names to true or false');
    else {
      const offers = context.mcpServers ?? [];
      const on = new Set(offers.filter((offer) => offer.on).map((offer) => offer.name));
      for (const [name, wish] of Object.entries(rawMcp)) {
        if (typeof wish !== 'boolean') problems.push(`"mcp.${name}" must be true or false`);
        else if (!offers.some((offer) => offer.name === name)) {
          const names = offers.map((offer) => offer.name).join(', ') || 'none';
          problems.push(`there is no MCP server "${name}" here (there are: ${names})`);
        } else if (wish) on.add(name);
        else on.delete(name);
      }
      mcp = [...on];
    }
  }

  const worktree = worktreeOf(raw['worktree']);
  if (typeof worktree === 'string') problems.push(worktree);
  // The default folder is the person's last one: nothing a caller would name as its repository.
  else if (worktree !== null && raw['cwd'] === undefined)
    problems.push('"worktree" needs "cwd", which says the repository');

  if (problems.length > 0 || !agent) return { ok: false, problems };
  return {
    ok: true,
    spec: {
      agent: chosenAgent(agent),
      ...(typeof raw['model'] === 'string' ? { model: raw['model'] } : {}),
      ...(typeof raw['effort'] === 'string' ? { effort: raw['effort'] } : {}),
      mode,
      cwd,
      ...(typeof title === 'string' && title.trim() !== '' ? { title: title.trim() } : {}),
      ...(mcp !== null ? { mcp } : {}),
      ...(typeof worktree === 'object' && worktree !== null ? { worktree } : {}),
    },
  };
}

const FIELD_CATEGORY = { model: MODEL_CATEGORY, effort: EFFORT_CATEGORY } as const;

/** The control the agent itself put in the category of `field`, or `null`. */
export function controlFor(
  controls: readonly ConfigControl[],
  field: keyof WantedOptions,
): ConfigControl | null {
  return controls.find((control) => control.category === FIELD_CATEGORY[field]) ?? null;
}

/** Lower case, letters and digits only: "Fable 5.2", "fable-5-2" and "FABLE_5_2" are one key. */
const loose = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** One value an agent offers, as a tool lists it: the id to send and the name the agent shows. */
export interface OfferedValue {
  readonly id: string;
  readonly name: string;
}

/**
 * The value id `control` offers for `wish`, or `null`. **A wish is matched, not only compared**: a
 * caller (a model naming its own model, a person typing) says "claude-fable-5-2" or "Fable 5.2" where
 * the agent's id is `fable`. In order, the first rule with exactly one hit wins:
 *
 * 1. the id itself; 2. the id or the name, ignoring case; 3. the id or the name, ignoring case and
 * punctuation; 4. for a model only: what follows a separator in the wish is an offered id or name
 * (ignoring case and punctuation, at least three characters), so a provider prefix ("claude-",
 * "openrouter/") does not hide the value.
 *
 * A rule with two hits is ambiguous and decides nothing; a later rule never overrides an earlier hit. No
 * rule guesses a near miss: "fable-5-3" is not "Fable 5.2", and an effort "xhigh" or "extra-high" is not
 * "high" — an effort has no provider prefix, so rule 4 would only ever turn one level into another.
 */
export function resolveOffered(control: ConfigControl | null, wish: string): string | null {
  if (control === null || control.kind !== 'select') return null;
  const values = control.values;
  const lower = wish.toLowerCase();
  const key = loose(wish);
  // What follows each separator: "openrouter/claude-fable" gives "claudefable" and "fable".
  const tails = [...wish.matchAll(/[^\p{L}\p{N}]+(?=[\p{L}\p{N}])/gu)].map((sep) =>
    loose(wish.slice(sep.index + sep[0].length)),
  );
  const rules: ((entry: (typeof values)[number]) => boolean)[] = [
    (entry) => entry.value === wish,
    (entry) => entry.value.toLowerCase() === lower || entry.name.toLowerCase() === lower,
    (entry) => key !== '' && (loose(entry.value) === key || loose(entry.name) === key),
    (entry) =>
      control.category === 'model' &&
      [loose(entry.value), loose(entry.name)].some((name) => name.length >= 3 && tails.includes(name)),
  ];
  for (const rule of rules) {
    const hits = new Set(values.filter(rule).map((entry) => entry.value));
    if (hits.size === 1) return [...hits][0]!;
    if (hits.size > 1) return null;
  }
  return null;
}

/** What the agent offers for `field` in `options`, or `null` when it has no such control. */
export function offeredValues(
  options: readonly SessionConfigOption[] | null,
  field: keyof WantedOptions,
): OfferedValue[] | null {
  const control = controlFor(projectConfigOptions(options ? [...options] : null), field);
  if (control === null || control.kind !== 'select') return null;
  return control.values.map((entry) => ({ id: entry.value, name: entry.name }));
}

/**
 * `wanted` with each wish replaced by the value id the options offer for it (`resolveOffered`). A wish
 * that matches nothing is kept as it was, so `unofferedWanted` still names it; with no options at all
 * nothing changes.
 */
export function resolveWanted(
  options: readonly SessionConfigOption[] | null,
  wanted: WantedOptions,
): WantedOptions {
  const controls = projectConfigOptions(options ? [...options] : null);
  const out: { model?: string; effort?: string } = { ...wanted };
  for (const field of ['model', 'effort'] as const) {
    const value = wanted[field];
    if (value === undefined) continue;
    const resolved = resolveOffered(controlFor(controls, field), value);
    if (resolved !== null) out[field] = resolved;
  }
  return out;
}

const offers = (control: ConfigControl | null, value: string): boolean =>
  resolveOffered(control, value) !== null;

/**
 * The wanted model and effort as pending choices (control id → value id) against `options`, the
 * agent's answer or its cached one, each wish matched by `resolveOffered`. A wish the options do not
 * offer is left out: it is reported by `unofferedWanted`, never sent.
 */
export function specChoices(
  options: readonly SessionConfigOption[] | null,
  wanted: WantedOptions,
): Map<string, string> {
  const controls = projectConfigOptions(options ? [...options] : null);
  const out = new Map<string, string>();
  for (const field of ['model', 'effort'] as const) {
    const value = wanted[field];
    if (value === undefined) continue;
    const control = controlFor(controls, field);
    const resolved = resolveOffered(control, value);
    if (control && resolved !== null) out.set(control.id, resolved);
  }
  return out;
}

/** A wish the agent's answer does not satisfy: no such control, or no such value on it. */
export interface UnofferedWish {
  readonly field: keyof WantedOptions;
  readonly value: string;
}

export function unofferedWanted(
  options: readonly SessionConfigOption[] | null,
  wanted: WantedOptions,
): UnofferedWish[] {
  const controls = projectConfigOptions(options ? [...options] : null);
  const out: UnofferedWish[] = [];
  for (const field of ['model', 'effort'] as const) {
    const value = wanted[field];
    if (value !== undefined && !offers(controlFor(controls, field), value)) out.push({ field, value });
  }
  return out;
}

/**
 * What the person wants, read back off choices keyed by control id: the model and effort among them,
 * by the categories `options` give those ids. Choices for any other control are not part of a spec.
 */
export function wantedFromChoices(
  options: readonly SessionConfigOption[] | null,
  choices: ReadonlyMap<string, string | boolean>,
  base: WantedOptions = {},
): WantedOptions {
  const controls = projectConfigOptions(options ? [...options] : null);
  const out: { model?: string; effort?: string } = { ...base };
  for (const field of ['model', 'effort'] as const) {
    const control = controlFor(controls, field);
    const value = control ? choices.get(control.id) : undefined;
    if (typeof value === 'string') out[field] = value;
  }
  return out;
}

// ─── the card on the empty chat ────────────────────────────────────────────────────────────────

/** One row of the new-chat card under the agent row. `page` rows open the composer's own sheet. */
export type NewChatCardRow =
  | {
      readonly kind: 'page';
      readonly page: ComposerPage;
      readonly title: string;
      readonly value: string | null;
    }
  | { readonly kind: 'pending'; readonly title: string; readonly value: string }
  | {
      readonly kind: 'folder';
      readonly title: string;
      /** The last part of the path: what a person knows the folder by. */
      readonly name: string;
      readonly value: string;
    };

export interface NewChatCard {
  readonly rows: readonly NewChatCardRow[];
  /** One sentence for a screen reader and for speech: what the chat will start with. */
  readonly summary: string;
}

const shortLivedLine = (why: ShortLived): string =>
  why === 'worktree'
    ? _('A git worktree. If it is removed, this chat loses its folder.')
    : _('A temporary folder. If it is cleaned up, this chat loses its folder.');

/** `path` as `displayCwd` gives it, by its last part. */
export function folderName(path: string): string {
  if (path === '~') return _('Home folder');
  const plain = path.replace(/\/+$/, '');
  return plain.slice(plain.lastIndexOf('/') + 1) || path;
}

/**
 * The card's rows, **from the composer's own settings sheet** (`composerSettings`): model, effort,
 * permissions and "more" are the rows the narrow composer lists, and each opens the same page. What
 * the card adds is the row for an agent that has never answered (its options are not known before it
 * runs, ADR 0021 stage 1) and the folder.
 */
export function newChatCard(input: {
  readonly settings: ComposerSettings;
  readonly agentLabel: string;
  /** `null`: not worth a row, because the agent reads no files (`limits`). */
  readonly folder: string | null;
  /** Why the folder may not last (`shortLived`), said under it. */
  readonly shortLived?: ShortLived | null;
}): NewChatCard {
  const rows: NewChatCardRow[] = [];
  const pages = input.settings.rows;
  // First: whoever overlooks it has an agent at work in the wrong project (ADR 0068).
  if (input.folder !== null) {
    const lasts = input.shortLived ? shortLivedLine(input.shortLived) : null;
    rows.push({
      kind: 'folder',
      title: _('Folder'),
      name: folderName(input.folder),
      value: lasts === null ? input.folder : `${input.folder}\n${lasts}`,
    });
  }
  if (!pages.some((row) => row.page === 'model' || row.page === 'more')) {
    rows.push({
      kind: 'pending',
      title: _('Model and effort'),
      value: _('Offered once this agent has answered for the first time'),
    });
  }
  for (const row of pages) rows.push({ kind: 'page', page: row.page, title: row.title, value: row.value });
  const parts = [input.agentLabel];
  for (const row of pages) {
    if (row.value === null) continue;
    parts.push(row.page === 'model' ? row.value : `${row.title}: ${row.value}`);
  }
  if (input.folder !== null) parts.push(fmt(_('in {folder}'), { folder: input.folder }));
  return { rows, summary: parts.join(', ') };
}
