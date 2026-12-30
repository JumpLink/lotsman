/**
 * What a failure to start an agent *is*, and what the window says about it.
 *
 * **Why this file exists, and why it is not a paragraph in `agent-session.ts`.** Plan §6 names two
 * failures that are not "the agent went away": an **auth trap** (the agent wants a human to log in
 * first, and the remedy is `lotsman auth` in a terminal this window does not have) and a **reattach
 * refusal** (the agent offers neither `session/load` nor `session/resume`, so an existing
 * conversation cannot be reopened — trap 2). Both arrive at the **window** as one exception and one
 * sentence, and without a kind the surface cannot tell "this person must run a command in a terminal"
 * from "this program is not on PATH", so both collapse into the composer's caption and neither gets
 * the attention the plan asks for. Deciding which is which is a decision, and every other decision in
 * this app lives in `core/` where it can be read by a test that needs no display.
 *
 * **The classification is read on the GUI's path, not on every one.** The controller calls it where it
 * turns a caught error into an `AgentAttachment` (`agent-session.ts`'s `#reportFailure`), which is the
 * one place every failure passes through in this surface. The CLI does not classify: it prints the
 * sentence `withAuthHint` built and has no attachment to hang a kind on, which is the right amount of
 * machinery for a line of stderr. So "both arrive as one exception" is a statement about the GUI.
 *
 * **One kind per consequence for a person, which is why there are this many.**
 *
 * - `auth` — the only failure with a **command to run somewhere else**. It gets a dialog, and the
 *   dialog names `lotsman auth` and says why a window cannot do it instead (plan §6: "A window has no
 *   terminal to inherit … inventing an in-window login would be storing a credential this project
 *   deliberately has no safe place for").
 * - `model` — **the same wire error, arrived at after a turn started.** See the section on
 *   `FailureContext` below; this is the kind that issue <https://github.com/JumpLink/lotsman/issues/2>
 *   is about.
 * - `denied` — **the one failure that never reached the wire.** The embedding host's `modelPolicy`
 *   refuses the model this prompt would have gone to, so `AgentSession` threw instead of sending
 *   (`model-policy.ts`). Same remedy as `model`, same live agent, and a dialog because the composer's
 *   caption cannot carry the case where lotsman could not even name the model.
 * - `unsupported` — the agent ran and refused. Nothing a person can do to this session on this agent,
 *   and the window would otherwise show an empty transcript with no explanation, which plan §6 calls
 *   out by name ("shown as a refusal, not as an empty transcript"). It gets a dialog too, because the
 *   caption under the entry is not enough for a window whose transcript is empty.
 * - `folder` — the session's folder is not there, so no agent was started. The person can put it back and
 *   send again, so Send stays usable and the sentence stands under the entry. **No dialog.**
 * - `start` — the agent never got going: a bad command, a handshake timeout, an unknown protocol
 *   version. The composer's caption already says it, it is not permanent, and a modal the person must
 *   dismiss before they can read the log is noise. **No dialog.**
 *
 * ## Why `'auth'` and `'model'` are told apart structurally, and never by wording
 *
 * Measured 2026-10-02 against `opencode acp` 2.0.19 with **no login**: the anonymous default model
 * `opencode/fledge-alpha-free` is geo-blocked from Germany (HTTP 403), and opencode reports any
 * provider 403 on `session/prompt` as JSON-RPC `-32000 "Authentication required: provider
 * authentication required"`. That is the **same error class and the same code** as the real login trap
 * at `session/new`/`session/load`. Before this kind existed, lotsman showed the auth dialog on that path
 * — naming `lotsman auth`, which does not help anybody: logging in is not what is wrong. Upstream
 * record: issue #2.
 *
 * So the split cannot be made from the message (a reword away) and cannot be made from the code (the
 * codes are identical). What survives is a fact lotsman already tracks: **had a prompt gone out?**
 * `AgentSession.#promptSent` is that fact, and it is passed in as `FailureContext.promptSent`. It is a
 * **required** parameter rather than an optional one, so a new call site cannot silently classify a
 * mid-turn refusal as a login trap by omitting it.
 *
 * **And honestly: this is a better question than a perfect one.** A login that genuinely expires
 * *between* two turns also arrives as `-32000` after a prompt was sent, and it lands here too. That is
 * why the `'model'` notice names **both** remedies in provider-neutral words and why its button offers
 * the one lotsman can actually perform — changing a model through the protocol. Saying so in the dialog
 * rather than in a comment is the point: a person who really has lost their login is told about
 * `lotsman auth`, and a person whose free model is blocked from their country is told to pick another
 * one, and neither is told something false.
 *
 * **A refusal before the prompt went out is not written to the transcript**: no turn ran, so an entry would
 * be a fabricated event. **A refusal of a sent prompt is** (`turn-failure.ts`): the agent answered, with an
 * error, and a banner alone was lost with the hidden chat that held it.
 */

import { homedir } from 'node:os';

import { displayCwd } from './cwd.ts';
import { dayAndMonth } from './day.ts';
import { _, _n, fmt } from './i18n.ts';
import { isAuthRequired, RpcError, UnsupportedCapabilityError } from '@lotsman/acp';

import { AgentExitError, AgentOutOfMemoryError } from './agents/stdio.ts';
import { installCommandFor, signInTextFor } from './agents/host-agents.ts';
import { ownFolderProblemText, type OwnFolderProblem } from './disk/own-folder.ts';
import { ModelDeniedError } from './model-policy.ts';
import type { AgentAttachment } from './turn.ts';

/** What sort of "this did not work" this is. The names are lotsman's, not the protocol's. */
export type FailureKind =
  | 'auth'
  | 'model'
  | 'quota'
  | 'rate-limit'
  | 'denied'
  | 'unsupported'
  | 'not-installed'
  | 'runtime'
  | 'arch'
  | 'key'
  | 'memory'
  | 'folder'
  | 'start';

/** The oldest Node the Node-based adapters (`claude-agent-acp`, `pi-acp`) run on. */
export const MIN_NODE_MAJOR = 22;

/** The major version out of `node --version` output (`v24.1.0`), or `null` when it is not one. */
export function parseNodeMajor(output: string | null): number | null {
  const match = /^v?(\d+)\./.exec((output ?? '').trim());
  return match ? Number(match[1]) : null;
}

/**
 * The one fact about the turn that decides between `auth` and `model`.
 *
 * **Required, not optional.** The whole of issue #2 was a call site that could not tell these two
 * apart; an optional `promptSent` would put that back for every future caller, since omitting it is
 * legal TypeScript and lands on `'auth'` — the advice that does not help. Making it required means the
 * compiler asks the question at each call site, and `agent-session.ts`'s `#promptSent` is the only
 * honest answer.
 */
export interface FailureContext {
  /** Whether `session/prompt` has already gone out for this turn. `AgentSession.#promptSent`. */
  readonly promptSent: boolean;
  /**
   * Node's major version on this machine, for an adapter that is a Node script: `null` when Node was
   * not found, `undefined` when the question does not apply or was not asked. A fact gathered by the
   * caller, never read out of the agent's output.
   */
  readonly nodeMajor?: number | null;
}

/** The error and its `cause` chain, outermost first. `AcpClient` wraps a process end as "did not finish". */
export function causeChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  for (let next = error; next !== undefined && next !== null && chain.length < 6;) {
    chain.push(next);
    next = typeof next === 'object' ? (next as { cause?: unknown }).cause : undefined;
  }
  return chain;
}

/** The end by memory behind `error`, or `null`. By class: a killed process has no words of its own. */
export function outOfMemoryOf(error: unknown): AgentOutOfMemoryError | null {
  return (
    causeChain(error).find((link): link is AgentOutOfMemoryError => link instanceof AgentOutOfMemoryError) ??
    null
  );
}

function errnoCode(error: unknown): string | undefined {
  for (const link of causeChain(error)) {
    if (typeof link !== 'object' || link === null) continue;
    const code = (link as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

/**
 * The provider answered 401: an RPC error whose `data` carries `statusCode` or `status` 401. A number a
 * provider set, matched like a code. **Not measured against a real agent yet** — it is the shape the
 * common HTTP clients put there; a mismatch falls through to the older kinds, never to a wrong one.
 */
export function isKeyRejected(error: unknown): boolean {
  if (!(error instanceof RpcError)) return false;
  const data = error.data;
  if (typeof data !== 'object' || data === null) return false;
  const record = data as { statusCode?: unknown; status?: unknown };
  return record.statusCode === 401 || record.status === 401;
}

/**
 * The error `withAuthHint` throws, so the kind survives the hint.
 *
 * **A class rather than a marker in the message, because the kind is load-bearing.** `withAuthHint`
 * has to replace ACP's `-32000 auth_required` with a sentence a person can act on, and a sentence is
 * not a classification: two failures can both read "attaching to the session failed" and need
 * opposite answers. The wrapper keeps the cause (so the original error is still inspectable) and this
 * type is what `failureKind` matches on.
 *
 * It extends `Error` rather than being a plain object so `describe(error)` and every existing
 * `catch` behave exactly as they do for any other throw.
 */
export class AuthRequiredError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'AuthRequiredError';
  }
}

/**
 * What is wrong and what helps, in one place: the entry of the chat, a line in its transcript and the
 * sidebar all say it. `what`: a stored session, or a chat that has no session yet.
 */
export function missingFolderText(
  cwd: string,
  what: 'session' | 'new' = 'session',
  home: string | null = homedir(),
): string {
  const folder = displayCwd(cwd, home);
  return what === 'new'
    ? fmt(_('The folder {folder} is not there, so no agent was started. Choose another folder.'), { folder })
    : fmt(
        _(
          'The folder {folder} is no longer there, so the agent was not started. The chat can go on once there is a folder again.',
        ),
        { folder },
      );
}

/** The session's folder is not there. Thrown before any process exists. */
export class MissingFolderError extends Error {
  readonly cwd: string;

  /** `reason`: why its saved state could not be brought back. */
  constructor(cwd: string, what: 'session' | 'new' = 'session', reason?: string) {
    super(reason ?? missingFolderText(cwd, what));
    this.name = 'MissingFolderError';
    this.cwd = cwd;
  }
}

/** The chat's own working folder could not be made (ADR 0060). Thrown before any process exists. */
export class OwnFolderError extends Error {
  readonly problem: OwnFolderProblem;

  constructor(problem: OwnFolderProblem) {
    super(ownFolderProblemText(problem));
    this.problem = problem;
    this.name = 'OwnFolderError';
  }
}

/**
 * The provider says the account is out of credit: opencode answers `-32603` with
 * `data.errorName: "provider.quota"` ("Upstream request failed: Insufficient account funds", measured on
 * 2.0.22 with a logged-in Zen account that had no balance). The name is a field the agent set for exactly
 * this, so it is matched like a code and never like a sentence. It is the one case where the login
 * *worked*: the provider knew the account and refused it for money, so `lotsman auth` would not help.
 */
export function isQuotaExhausted(error: unknown): boolean {
  if (!(error instanceof RpcError)) return false;
  const data = error.data;
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as { errorName?: unknown }).errorName === 'provider.quota'
  );
}

/** Wire types a provider sets on a rate limit. Matched like codes, never like sentences. */
const RATE_LIMIT_TYPES = new Set(['rate_limit_error', 'rate_limit', 'provider.rate_limit']);

/** ACP's "Quota exceeded". Claude's adapter answers it when the plan refused the turn, with `resetsAt`. */
const QUOTA_EXCEEDED = -32003;

/** Names for a plan's allowance being used up, as opposed to too many requests at once (opencode, measured). */
const USAGE_LIMIT_NAMES = new Set(['provider.go-limit']);

/**
 * What opencode's free service answers when it refuses somebody without an account. It names no time. **It is not
 * always a limit that was used up**: measured on 2026-12-25 with 2.1.4, a free model answers without an account,
 * and refuses the very first message with this name when opencode's own tools are all denied, as `limits` does.
 */
const FREE_LIMIT = 'provider.free-limit';

/** From here on a wait is an allowance that has to renew, not a burst that has to pass. */
const USAGE_LIMIT_SECONDS = 3600;

export interface RateLimit {
  readonly retryAfterSeconds: number | null;
  /** The plan's allowance is used up, rather than a short limit on requests. */
  readonly usage: boolean;
  /** It is the limit of the free models, all of them together. */
  readonly free?: true;
}

/** The record `data` is, one level into `error` too (the shape `{type:'error', error:{type}}` nests it). */
function dataRecords(error: RpcError): Record<string, unknown>[] {
  const data = error.data;
  if (typeof data !== 'object' || data === null) return [];
  const nested = (data as { error?: unknown }).error;
  return typeof nested === 'object' && nested !== null
    ? [data as Record<string, unknown>, nested as Record<string, unknown>]
    : [data as Record<string, unknown>];
}

/**
 * A provider rate limit, by the type the provider set (`rate_limit_error`) or HTTP status 429.
 * `retryAfterSeconds` is the provider's `retry_after`, opencode's `retryAfterMs` or the time until Claude's
 * `resetsAt`, for display only: lotsman never schedules anything from it. `null` when the provider gave none.
 * Returns `null` for anything else.
 */
export function rateLimitOf(error: unknown, nowMs: number = Date.now()): RateLimit | null {
  for (const link of causeChain(error)) {
    if (!(link instanceof RpcError)) continue;
    const records = dataRecords(link);
    const named = (names: ReadonlySet<string>) =>
      records.some((data) =>
        [data['type'], data['errorName'], data['errorKind']].some((name) => names.has(String(name))),
      );
    const usage = named(USAGE_LIMIT_NAMES) || link.code === QUOTA_EXCEEDED;
    const free = named(new Set([FREE_LIMIT]));
    const limited =
      usage ||
      free ||
      named(RATE_LIMIT_TYPES) ||
      records.some((data) => data['status'] === 429 || data['statusCode'] === 429);
    if (!limited) continue;
    const after =
      records.map((data) => retryAfterOf(data, nowMs)).find((seconds) => seconds !== null) ?? null;
    if (free) return { retryAfterSeconds: after, usage: false, free };
    return { retryAfterSeconds: after, usage: usage || (after ?? 0) >= USAGE_LIMIT_SECONDS };
  }
  return null;
}

/**
 * The provider's own refusal, by the name the agent gives it. Measured: a model that is gone is
 * `provider.invalid-request`, which is also a dozen other things, so only a caller that knows more (a free
 * model is in use) can say something better than "an error".
 */
export function isProviderError(error: unknown): boolean {
  return (
    error instanceof RpcError &&
    dataRecords(error).some((data) => String(data['errorName'] ?? '').startsWith('provider.'))
  );
}

function retryAfterOf(data: Record<string, unknown>, nowMs: number): number | null {
  const resets = typeof data['resetsAt'] === 'string' ? Date.parse(data['resetsAt']) : NaN;
  const ms = Number.isNaN(resets) ? data['retryAfterMs'] : resets - nowMs;
  const after = typeof ms === 'number' ? ms / 1000 : (data['retry_after'] ?? data['retryAfter']);
  return typeof after === 'number' && Number.isFinite(after) && after > 0 ? after : null;
}

const DAY_SECONDS = 86_400;

/** "3 h 42 min", "12 min", "under a minute": a duration to read, rounded up to the minute. */
function durationText(seconds: number): string {
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes >= 60) {
    const rest = minutes % 60;
    return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
  }
  return `${minutes} min`;
}

/**
 * When a rate limit ends, as a sentence. **Display only**: nothing waits on it and nothing retries
 * because of it. Without a `retry_after` the sentence says the provider named no time.
 */
export function rateLimitSentence(retryAfterSeconds: number | null, nowMs: number): string {
  if (retryAfterSeconds === null) {
    return _('The provider did not say when the limit ends.');
  }
  const end = new Date(nowMs + retryAfterSeconds * 1000);
  // Two days on, hours are arithmetic for the reader: "in about 15 days", and which day that is.
  if (retryAfterSeconds >= 2 * DAY_SECONDS) {
    const days = Math.round(retryAfterSeconds / DAY_SECONDS);
    return fmt(
      _n('The limit ends in {days} day ({date}).', 'The limit ends in {days} days ({date}).', days),
      {
        days,
        date: dayAndMonth(end),
      },
    );
  }
  const clock = `${String(end.getHours()).padStart(2, '0')}:${String(end.getMinutes()).padStart(2, '0')}`;
  return fmt(_('The limit ends in about {duration} (around {time}).'), {
    duration: durationText(retryAfterSeconds),
    time: clock,
  });
}

/**
 * The one classification, and the only place an error is asked which kind of failure it is.
 *
 * **Every branch matches on the error's own type or on the turn state, never on its text.** Matching a
 * message would make the whole decision hostage to wording: an agent is free to put "auth" in an
 * unrelated error, and a future reword of lotsman's own sentence would silently stop being recognised.
 * `isAuthRequired` is the protocol's own predicate (`RpcError` with `-32000`) and
 * `UnsupportedCapabilityError` is the class `AcpClient.reattach` rejects with (trap 2) — both are facts
 * about the wire, not about prose.
 *
 * **The auth branches read the turn state as well, and that is the fix for issue #2.** `isAuthRequired`
 * alone cannot separate the two: `opencode acp` 2.0.19 answers a geo-blocked provider 403 on
 * `session/prompt` with the same `-32000` it answers the real login trap with. A prompt having gone out
 * is the structural difference — before it, the agent was never asked to do anything and a refusal can
 * only be about the login; after it, the likeliest cause is the model, and the remedy lotsman can
 * perform is a different model. The header says why the notice names both remedies anyway.
 *
 * `AuthRequiredError` is checked first because it is what `withAuthHint` leaves behind: it is the
 * same failure as the raw `RpcError` and must not be classified as `start`.
 */
export function failureKind(error: unknown, context: FailureContext): FailureKind {
  // First, because it is the one failure that never reached the wire: lotsman itself refused to send,
  // so no branch below it can have anything to say about it. Ordering it first keeps that true even
  // if a host's policy throws something that happens to look like an `RpcError` further down.
  if (error instanceof ModelDeniedError) return 'denied';
  if (error instanceof MissingFolderError || error instanceof OwnFolderError) return 'folder';
  if (outOfMemoryOf(error) !== null) return 'memory';
  if (isQuotaExhausted(error)) return 'quota';
  if (rateLimitOf(error) !== null) return 'rate-limit';
  // The process never started: ENOENT is "no such program", ENOEXEC/EBADARCH is a binary for another CPU.
  const code = errnoCode(error);
  if (code === 'ENOENT') return 'not-installed';
  if (code === 'ENOEXEC' || code === 'EBADARCH') return 'arch';
  // It started and ended before it spoke. 127 is a shell's "command not found": the adapter's
  // `#!/usr/bin/env node` line found no Node. An old Node is a fact the caller gathered.
  const exit = causeChain(error).find((link): link is AgentExitError => link instanceof AgentExitError);
  if (exit !== undefined && !context.promptSent) {
    if (exit.exitCode === 127) return 'runtime';
    const major = context.nodeMajor;
    if (major !== undefined && (major === null || major < MIN_NODE_MAJOR)) return 'runtime';
  }
  if (isKeyRejected(error)) return 'key';
  if (error instanceof AuthRequiredError) return context.promptSent ? 'model' : 'auth';
  if (isAuthRequired(error)) return context.promptSent ? 'model' : 'auth';
  if (error instanceof UnsupportedCapabilityError) return 'unsupported';
  return 'start';
}

/** What a dialog would say. Two fixed English sentences and a heading — no `Intl`, no agent text. */
export interface FailureNotice {
  readonly heading: string;
  readonly body: string;
  /**
   * The command to run, when there is one.
   *
   * **Only the auth failure has one, and that is the point of the field.** lotsman stores no
   * credential (`AGENTS.md` § Privacy: there is no `secret` tier and adding one needs a reason), so
   * the only honest remedy it can name is the command a person runs themselves. An empty string is
   * never returned: a caller that has nothing to run gets `null` and shows no command line.
   *
   * `null` for `'model'` **on purpose**, and the notice's own body says why: it names a login as
   * one of two remedies rather than as the one. `FailureDialog` renders `command` as a bolded "Run this
   * in a terminal" call to action, which is the wrong shape for a sentence whose other half is a button
   * this window *can* press.
   */
  readonly command: string | null;
  /**
   * What this dialog offers to do, if anything. `null` for the three kinds that owe nothing but a
   * sentence. `failureAction` turns it into the action a surface may actually offer — the notice says
   * *what* could help, the action says whether the window is in a state to do it.
   */
  readonly action: FailureAction | null;
}

/**
 * The one action a failure dialog can offer.
 *
 * **A closed union with one member, and that is not a placeholder.** It exists so the *widget* never
 * has to know what a failure was in order to know what a button does: `FailureDialog` is handed an
 * action name and a callback, and the decision of which name is lotsman's (`failureNotice`) and whether
 * it is available is core's (`failureAction`). A second member is added when a second failure earns a
 * second remedy, and adding it will break the widget's exhaustive handling rather than silently leaving
 * a button that does nothing.
 */
export type FailureAction = 'choose-model' | 'login' | 'sign-in';

/**
 * Whether the dialog's action is available at all.
 *
 * **`modelChoice` is a fact about the agent, not about the failure.** The button opens the config row's
 * model dropdown, and an agent that reports no model option has no such dropdown — so the button would
 * be the "control that points at nothing" this window exists to avoid. The sentence is still worth
 * showing without it: it explains why the turn failed, and its second remedy needs no button.
 */
export interface FailureActionContext {
  readonly modelChoice: boolean;
  /**
   * The window can log in itself: the agent is one whose own login API lotsman drives (opencode), and its
   * login server can be reached from here (`whyNoLoginServer`). Without it the `auth` dialog names the
   * agent's own command.
   */
  readonly login: boolean;
  /**
   * The window can start the agent's own login (`windowCanSignIn`, ADR 0031). Wins over `login`, because
   * an agent with its own login command has no login server for the dialog to drive.
   */
  readonly signIn?: boolean;
}

/**
 * The action this dialog may offer, or `null` for a Close-only dialog.
 *
 * **Separate from `failureNotice` on purpose, because the two answers come from different places.**
 * What *could* help is a property of the failure and belongs with its sentence; whether this window can
 * do it is a property of what the agent reported and belongs to the surface. Folding them together
 * would mean `failureNotice` had to know about config rows, and the "which failure is this" question
 * would stop being answerable without a surface.
 */
export function failureAction(notice: FailureNotice, context: FailureActionContext): FailureAction | null {
  if (notice.action === 'choose-model') return context.modelChoice ? 'choose-model' : null;
  if (notice.action === 'login') {
    if (context.signIn === true) return 'sign-in';
    return context.login ? 'login' : null;
  }
  return null;
}

/** The command `AGENTS.md` § "Trap 1" already tells a person to run. Named here so it is named once. */
export const AUTH_COMMAND = 'lotsman auth';

/**
 * The dialog this failure still owes, or `null` if it owes none.
 *
 * **`shown` is the failure the surface has already put up, compared by identity** — and that is the
 * whole fix for the dialog that comes back. A surface receives a *new* snapshot on every state move
 * and an attachment that stays `failed` until the next attach, so the only guard that works is "have
 * I shown *this* failure", not "is a dialog up right now": a dismissed dialog closes itself, and the
 * next emit would open it again. Identity is the right key because `AgentSession` builds a **new**
 * attachment object per failure (`#setAttachment`), so a genuinely new failure is a new object and is
 * still shown — which "have I ever shown a failure" would get wrong in the other direction.
 *
 * **Why it is a function and not three lines in `window.ts`.** The rule has a shape that only shows
 * up under test: a dismissal, a session switch and a second failure all ask the same question, and the
 * two plausible guards disagree about the third. A widget cannot be asked any of it without a display.
 */
export function failureToShow(
  attachment: AgentAttachment,
  shown: AgentAttachment | null,
  agent?: { readonly id: string },
): FailureNotice | null {
  if (attachment === shown) return null;
  if (attachment.status !== 'failed') return null;
  // A rate limit or a model refusal is a banner over the composer (`limit-notice.ts`), not a modal.
  if (attachment.kind === 'rate-limit' || attachment.kind === 'model') return null;
  return failureNotice(attachment.kind, agent);
}

/**
 * Whether a still-open dialog is now stale and must be taken down.
 *
 * **The other half of `failureToShow`, and it is the half that was missing.** A dialog is modal, so a
 * window whose agent has since attached, or which has switched to another session, would otherwise
 * keep a sentence about a failure that is no longer the state of anything on screen — and, worse,
 * would still be swallowing the close button and the sidebar. `stale = shown !== attachment` is the
 * whole rule: the shown failure *is* the current state, or it is not.
 *
 * `true` for `shown === null` too, so a caller may write
 * `if (staleDialog(shown, attachment)) this.#failures.close();` without first asking whether anything
 * is up — `close()` is already a no-op when nothing is.
 */
export function staleDialog(shown: AgentAttachment | null, attachment: AgentAttachment): boolean {
  return shown !== attachment;
}

/**
 * The dialog a failure deserves, or `null` for none.
 *
 * **`null` for `start` is the interesting half.** A bad command or a handshake timeout is worth a
 * caption and worth a line in the log, and it is over in a moment; a modal over the transcript says
 * "something is wrong" without saying anything the caption does not, and it has to be dismissed
 * before the person can get on with the window. The two permanent failures are different: one needs a
 * command run in a terminal, and the other leaves a window with nothing in it and no explanation. The
 * third is `'model'`, which needs a person to pick something different and says so.
 *
 * **Every string is fixed English and every one is lotsman's own.** The failure may have arrived with
 * agent text in it, and none of it goes in here — the same reason every label in the permission dialog
 * passes `useMarkup: false`. `AGENTS.md` fixes the house rule: fixed English, no `Intl`. Note that the
 * `'model'` body names the provider but never a model id and never an agent's own words: lotsman does not
 * own the model and cannot know which of its limits bit.
 */
export function failureNotice(kind: FailureKind, agent?: { readonly id: string }): FailureNotice | null {
  switch (kind) {
    case 'auth':
      return {
        heading: _('The agent wants you to log in first'),
        body: _(
          'It cannot answer a prompt until somebody has logged in. Everything else keeps working; ' +
            'the prompt on screen was not sent.',
        ),
        // The agent's own command, for a window that cannot log in itself. Not `lotsman auth`: whoever sits in
        // an app that embeds the chat may not have it, and a Flatpak puts it on nobody's PATH.
        command: agent ? signInTextFor(agent.id) : null,
        action: 'login',
      };
    case 'model':
      return {
        heading: _('The provider refused the request'),
        // **Both remedies, in provider-neutral words, and neither of them asserted.** The causes are
        // indistinguishable on this path: a provider without a login, a login that expired, a region block
        // and a model the account does not allow all arrive as the same `-32000` with an empty `data`
        // (measured with opencode 2.7.0, issue #598: every 401 and 403), so the sentence names them and does
        // not pick one. "The model refused" stood here and read like a fault of the model. The advice to log
        // in that used to stand alone here was *wrong* for the case it was written for (issue #2), and
        // dropping it entirely would be wrong for the case that remains; so it stays, as one half of a
        // sentence, and the button is the half lotsman can actually perform.
        body: _(
          'It may need a new login, not offer this model to your account or region, or limit the rate of ' +
            'requests. Choose another model, or log in again.',
        ),
        // `null`, not a command: see `FailureNotice.command`. This dialog's remedy is a button.
        command: null,
        action: 'choose-model',
      };
    case 'denied':
      return {
        heading: _('This model is not allowed here'),
        // **A notice rather than `null`, and the composer is the reason.** `composerView` draws
        // `reason || status` and never an attached agent's `note` (`composer.ts`), so for the
        // `'unknown'` cause — the one the composer deliberately does **not** block on, because the
        // first prompt precedes any knowledge of the model — a `null` notice would make the refusal
        // silent: a prompt that went nowhere, and no sentence anywhere on screen. The words name no
        // model id and no host app, for `MODEL_DENIED_REASON`'s reason.
        body: _(
          'The app this chat is part of does not allow its data to be sent to this model, so the ' +
            'prompt was not sent. Choose another model from the list and send it again.',
        ),
        // `null`: there is no command, because nothing outside this window is wrong. The remedy is
        // the dropdown, so it is the button.
        command: null,
        action: 'choose-model',
      };
    case 'quota':
      return {
        heading: _('The provider account has no credit'),
        // Fixed words, no agent text. The login worked, so no command is named: the remedies are a free
        // model (the button) or topping up the account at the provider, which lotsman cannot do.
        body: _(
          'You are logged in, but the provider refused this request because the account has no credit. ' +
            'Choose a model that is free, or add credit at the provider.',
        ),
        command: null,
        action: 'choose-model',
      };
    case 'rate-limit':
      return {
        heading: _('The provider is limiting requests'),
        body: _(
          'This is temporary. Wait until the limit ends, or choose another model for the next message.',
        ),
        command: null,
        action: 'choose-model',
      };
    case 'unsupported':
      return {
        heading: _('This agent cannot reopen this session'),
        body: _(
          'It advertises neither session/load nor session/resume, so it cannot be attached to a ' +
            'conversation that already exists. Start a new chat to continue; the ' +
            'conversation is not shown as an empty transcript.',
        ),
        command: null,
        action: null,
      };
    case 'not-installed': {
      const install = agent ? installCommandFor(agent.id) : null;
      return {
        heading: _('The agent is not installed'),
        body: _('The agent program was not found on this computer, so nothing was started.'),
        command: install,
        action: null,
      };
    }
    case 'runtime':
      return {
        heading: _('Node.js is missing or too old'),
        body: fmt(
          _(
            'This agent runs on Node.js {version} or newer. Install or update Node.js, then start a new chat.',
          ),
          { version: MIN_NODE_MAJOR },
        ),
        command: null,
        action: null,
      };
    case 'arch':
      return {
        heading: _('The agent is built for another processor'),
        body: _(
          'The program cannot run on this computer, for example an x86-64 build on an arm64 device. ' +
            'Install the build for this machine (uname -m names it) and try again.',
        ),
        command: null,
        action: null,
      };
    case 'key':
      return {
        heading: _('The API key was refused'),
        body: _(
          'The provider rejected the API key this agent uses. Check the key in the environment the agent ' +
            'starts in, or sign in again, then send the prompt again.',
        ),
        command: null,
        action: 'login',
      };
    // The caption under the entry names it, and the next message starts the agent again.
    case 'memory':
    case 'folder':
    case 'start':
      return null;
  }
}
