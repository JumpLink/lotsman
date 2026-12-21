/**
 * Restart and resume, as pure rules (ADR 0014). No `gi://`, no process of its own: the window supplies the
 * facts and the two effects (start the new instance, close this one), and a test supplies fakes.
 *
 * **Why the new instance is started by a wrapper that waits.** Lotsman is a `GApplication`: a second copy
 * with the same id, started while the first still owns the bus name, hands its activation to the first and
 * exits. So the new copy must start only after the old one is gone, and the old one cannot do that itself
 * once it has exited. A tiny `sh` loop waits for the old pid (a bounded number of looks) and then `exec`s
 * the app.
 *
 * **Why it is detached.** The old process quits, and the new one must not go with it:
 * - on a normal desktop, `systemd-run --user --scope` puts the new copy in a scope of its own, so it is not
 *   part of the old copy's cgroup or of the terminal it was started from; without systemd, `setsid` alone
 *   still gives it a session of its own;
 * - in a Flatpak the sandbox dies with its first process, so the relaunch goes through
 *   `flatpak-spawn --host flatpak run <id>` (the manifest already grants `org.freedesktop.Flatpak`).
 */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import type { ConfirmationAction, ConfirmedRun } from '@lotsman/core';

import { _, fmt } from '../i18n.ts';
import type { BuildProfile } from './build-profile.ts';
import type { ControlRequest, ControlResponse } from './control-inbox.ts';
import { ensureDir, writePrivateFile } from './private-file.ts';

/** How many 0.2 s looks the wrapper makes before it starts the new copy regardless (20 s). */
const EXIT_WAIT_LOOKS = 100;

/** A resume record older than this is ignored: it belongs to a restart that never finished. */
export const RESUME_MAX_AGE_MS = 120_000;

/** Whether the person is asked before a restart. The default profile asks; a development build does not. */
export function restartNeedsConfirmation(profile: BuildProfile): boolean {
  return profile !== 'development';
}

/**
 * The one automatic turn the agent gets after a restart. English and untranslated, like a tool
 * description: the model reads it. It is the person's message in the transcript, so it says what it is.
 */
export function resumeText(version: string): string {
  return `Lotsman restarted, version ${version}.`;
}

interface RelaunchFacts {
  /** `process.argv`: the entry script is the second element. */
  readonly argv: readonly string[];
  readonly execPath: string;
  /** The old process; the wrapper waits for it to go. */
  readonly pid: number;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** This build's app id (`.Devel` under the development profile). */
  readonly appId: string;
  /** Whether `systemd-run` is on the PATH (never true in a Flatpak). */
  readonly systemdRun: boolean;
  readonly exists?: (path: string) => boolean;
}

const WAIT_PID = `i=0; while [ $i -lt ${EXIT_WAIT_LOOKS} ] && kill -0 "$1" 2>/dev/null; do sleep 0.2; i=$((i+1)); done; shift; exec "$@"`;
const WAIT_FLATPAK = `i=0; while [ $i -lt ${EXIT_WAIT_LOOKS} ] && flatpak ps --columns=application 2>/dev/null | grep -qx "$1"; do sleep 0.2; i=$((i+1)); done; exec flatpak run "$1"`;

const SCOPE_OR_PLAIN =
  'if systemd-run --user --scope --quiet true 2>/dev/null; then exec systemd-run --user --scope --quiet ' +
  '--collect --description="Lotsman (restarted)" "$@"; fi; exec "$@"';

/** How many directories above the bundle are searched for the project's `node_modules/.bin/gjsify`. */
const LAUNCHER_LOOKS = 3;

/**
 * The project's gjsify launcher above a bundle, or `null` (an installed build has none). **Why it matters:**
 * the old process's environment is what the wrapper inherits, and its `GI_TYPELIB_PATH` /
 * `LD_LIBRARY_PATH` were computed when it started. A native package installed since (a speech engine,
 * say) would be missing from the new copy; `gjsify run` scans `node_modules` again.
 */
function projectLauncher(entry: string, exists: (path: string) => boolean): string | null {
  let dir = dirname(entry);
  for (let look = 0; look < LAUNCHER_LOOKS; look++) {
    const candidate = join(dir, 'node_modules', '.bin', 'gjsify');
    if (exists(candidate)) return candidate;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/**
 * What starts this very app: the entry that is running now — through the project's `gjsify run` when the
 * bundle sits in a checkout, else with its interpreter when it is a `.mjs`. `--exec` makes `gjsify run`
 * replace itself with gjs once the env is set, so no CLI process stays resident beside the new copy (a Node
 * parent held ~120 MB on a phone); a CLI that cannot exec (running on GJS) supervises as before.
 */
function selfCommand(facts: RelaunchFacts): string[] | null {
  const exists = facts.exists ?? existsSync;
  const entry = facts.argv[1];
  if (!entry || !exists(entry)) return null;
  if (!/[.]m?js$/.test(entry)) return [entry];
  const launcher = projectLauncher(entry, exists);
  if (launcher) return [launcher, 'run', '--exec', entry];
  const interpreter = basename(facts.execPath);
  const isGjs = interpreter === 'gjs' || interpreter === 'gjs-console';
  return [facts.execPath, ...(isGjs ? ['-m'] : []), entry];
}

/** The command that starts the new copy once this one is gone; `null` where this app cannot be found. */
export function relaunchCommand(facts: RelaunchFacts): string[] | null {
  if (facts.env['FLATPAK_ID']) {
    return ['flatpak-spawn', '--host', 'setsid', 'sh', '-c', WAIT_FLATPAK, 'sh', facts.appId];
  }
  const self = selfCommand(facts);
  if (!self) return null;
  const wrapper = ['setsid', 'sh', '-c', WAIT_PID, 'sh', String(facts.pid), ...self];
  if (!facts.systemdRun) return wrapper;
  // `systemd-run` exists on the PATH but may have no user manager to talk to (a private session bus, a
  // container): probe once, and fall back to the plain `setsid` start rather than losing the app.
  return ['sh', '-c', SCOPE_OR_PLAIN, 'sh', ...wrapper];
}

// ─── the resume record ────────────────────────────────────────────────────────────────────────

interface ResumeRecord {
  /** The conversation that was open, or `null` when none was (nothing to resume then). */
  readonly sessionId: string | null;
  /** The version that asked for the restart, or that was running the interrupted turn. */
  readonly from: string;
  /** Epoch ms. */
  readonly at: number;
  /** What the person had queued or typed and not sent, put back into the entry, never sent. */
  readonly unsent?: string;
  /** The interrupted turn was itself the automatic continuation: it is not continued again. */
  readonly continued?: boolean;
  /** `lotsman listen` ran the interrupted turn, not the window: `listen` continues it (`host-turns.ts`). */
  readonly inListen?: boolean;
}

/**
 * Why this copy resumes a conversation: a `lotsman_restart`, or a turn that was still running when the last
 * copy ended without closing (a crash, a kill, the phone going down).
 */
type ResumeReason = 'restart' | 'interrupted';

export type Resume = ResumeRecord & { readonly reason: ResumeReason };

/**
 * An interrupted turn older than this is not continued. A day covers a phone that went down overnight; past
 * that the checkout, the branch and the person's plans have likely moved on, and an agent picking up
 * unprompted would surprise more than help.
 */
export const INTERRUPTED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function resumeFile(stateDir: string): string {
  return join(stateDir, 'restart-resume.json');
}

export function writeResume(stateDir: string, record: ResumeRecord): void {
  ensureDir(dirname(resumeFile(stateDir)));
  writePrivateFile(resumeFile(stateDir), `${JSON.stringify(record)}\n`, 'resume');
}

/** Read and delete the record: a resume happens once. A stale or malformed one is dropped. */
export function takeResume(stateDir: string, now: number = Date.now()): ResumeRecord | null {
  return takeRecord(resumeFile(stateDir), now, RESUME_MAX_AGE_MS);
}

/** Read and delete a record file; `null` for none, a stale one or a malformed one. */
function takeRecord(file: string, now: number, maxAge: number): ResumeRecord | null {
  if (!existsSync(file)) return null;
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } finally {
    rmSync(file, { force: true });
  }
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== 'object' || value === null) return null;
    const { sessionId, from, at, unsent, continued, inListen } = value as Record<string, unknown>;
    if ((typeof sessionId !== 'string' && sessionId !== null) || typeof from !== 'string') return null;
    if (typeof at !== 'number') return null;
    const words = typeof unsent === 'string' && unsent !== '' ? { unsent } : {};
    // Too old to act on, but the person's unsent words are still theirs: they come back, nothing reopens.
    if (now - at > maxAge) return 'unsent' in words ? { sessionId: null, from, at, ...words } : null;
    return {
      sessionId,
      from,
      at,
      ...words,
      ...(continued === true ? { continued: true } : {}),
      ...(inListen === true ? { inListen: true } : {}),
    };
  } catch {
    return null;
  }
}

// ─── the interrupted turn ─────────────────────────────────────────────────────────────────────

/**
 * The marker a running turn leaves: which conversation and since when, never what was asked. A clean close
 * and the end of the turn remove it; a copy that dies keeps it, and the next start continues that session.
 * **A scope, not a grant** (guardrail 1): it names what to reopen, and every call after it is checked again.
 */
export function turnMarkerFile(stateDir: string): string {
  return join(stateDir, 'turn-running.json');
}

/** Keeps the marker in step with the window, writing only when the running session changes. */
export class TurnMarker {
  readonly #stateDir: string;
  readonly #version: string;
  readonly #inListen: boolean;
  #current: string | null = null;
  #continuation: string | null = null;

  /** `inListen`: the window's chats run in `lotsman listen`. */
  constructor(stateDir: string, version: string, inListen = false) {
    this.#stateDir = stateDir;
    this.#version = version;
    this.#inListen = inListen;
  }

  /** The session whose turn is running now, or `null` when none is. */
  sync(sessionId: string | null, now: number = Date.now()): void {
    // A marker that vanished under a running turn is written again: a second copy started by the
    // launcher, or anyone else, may have taken it.
    if (sessionId === this.#current && (sessionId === null || existsSync(turnMarkerFile(this.#stateDir))))
      return;
    this.#current = sessionId;
    if (sessionId === null) {
      this.#continuation = null;
      rmSync(turnMarkerFile(this.#stateDir), { force: true });
      return;
    }
    ensureDir(this.#stateDir);
    const record: ResumeRecord = {
      sessionId,
      from: this.#version,
      at: now,
      ...(sessionId === this.#continuation ? { continued: true } : {}),
      ...(this.#inListen ? { inListen: true } : {}),
    };
    writePrivateFile(turnMarkerFile(this.#stateDir), `${JSON.stringify(record)}\n`, 'turn');
  }

  /**
   * The next turn in `sessionId` is the automatic continuation of an interrupted one. If that one dies too,
   * the next start does not continue it again: a turn that crashes the app every time would otherwise
   * prompt the agent on every start.
   */
  continuing(sessionId: string): void {
    this.#continuation = sessionId;
  }

  /** A clean close: whatever ran, the person ended it. */
  clear(): void {
    this.sync(null);
  }
}

/**
 * `takeAnyResume`, deferred to the first call and remembered. **Only the copy that builds a window may
 * take the records**: a second launch hands over to the running instance and exits, and taking them at
 * process start let that short-lived copy delete the marker of a turn still running in the first.
 */
export function resumeOnce(
  stateDir: string,
  take: (stateDir: string) => Resume | null = takeAnyResume,
): () => Resume | null {
  let taken: { readonly resume: Resume | null } | null = null;
  return () => (taken ??= { resume: take(stateDir) }).resume;
}

/**
 * What this copy resumes, taken once at start. **Both files are always taken**, so a leftover marker never
 * fires later; a restart record wins, because a restart is the newer, deliberate ending.
 *
 * `inListen`: this window's chats run in `lotsman listen`. A turn that ran there is not the window's to
 * continue: it is still running, has ended, or was continued by `listen` itself.
 */
export function takeAnyResume(stateDir: string, now: number = Date.now(), inListen = false): Resume | null {
  const restart = takeResume(stateDir, now);
  const interrupted = takeRecord(turnMarkerFile(stateDir), now, INTERRUPTED_MAX_AGE_MS);
  if (restart?.sessionId) return { ...restart, reason: 'restart' };
  // A stale restart record still carries the unsent words; they ride along with whatever else is found.
  const unsent = restart?.unsent ? { unsent: restart.unsent } : {};
  if (interrupted?.sessionId && !interrupted.continued && !(inListen && interrupted.inListen))
    return { ...interrupted, ...unsent, reason: 'interrupted' };
  // Nothing to continue: a restart without a conversation, or only its unsent words.
  return restart ? { ...restart, reason: 'restart' } : null;
}

/** Whether the person is asked before an interrupted turn is continued. Same rule as the restart. */
export function resumeNeedsConfirmation(profile: BuildProfile, reason: ResumeReason): boolean {
  return reason === 'interrupted' && restartNeedsConfirmation(profile);
}

// ─── the last open conversation (development profile only) ────────────────────────────────────

/**
 * Whether a plain start opens the conversation that was open last. Only the development copy does: it is
 * restarted many times while testing, and going back to the list each time costs a tap the agent driving
 * the test cannot make. The installed app starts on the list, as the person left it.
 */
export function reopensLastConversation(profile: BuildProfile): boolean {
  return profile === 'development';
}

export function lastOpenFile(stateDir: string): string {
  return join(stateDir, 'last-open.json');
}

/** Remember which conversation is open. Only its id, never its text. */
export function rememberOpen(stateDir: string, sessionId: string): void {
  writePrivateFile(lastOpenFile(stateDir), `${JSON.stringify({ sessionId })}\n`, 'last-open');
}

/** The conversation open last, or `null` for none or a malformed file. Read, not taken: it stays. */
export function readLastOpen(stateDir: string): string | null {
  try {
    const value: unknown = JSON.parse(readFileSync(lastOpenFile(stateDir), 'utf8'));
    if (typeof value !== 'object' || value === null) return null;
    const { sessionId } = value as Record<string, unknown>;
    return typeof sessionId === 'string' && sessionId !== '' ? sessionId : null;
  } catch {
    return null;
  }
}

/** The automatic turn after an interruption. It is the person's message in the transcript, so it is translated. */
export function interruptedText(version: string): string {
  return fmt(
    _(
      'Lotsman was started again after it ended while you were working (version {version}). Your last turn did not finish; continue where you left off.',
    ),
    { version },
  );
}

/** What the person is asked before an interrupted turn is continued (default profile). */
export function resumeAction(version: string): ConfirmationAction {
  return {
    kind: 'resume-interrupted',
    summary: _('Continue the conversation that was interrupted when Lotsman last ended.'),
    details: [{ label: _('Version now'), value: version }],
  };
}

// ─── the orchestration ────────────────────────────────────────────────────────────────────────

interface RestartDeps {
  readonly stateDir: string;
  readonly sessionId: string | null;
  readonly version: string;
  readonly now: () => number;
  /**
   * What is queued or typed and not sent. Read into the record, then dropped once the new copy is on
   * its way: a queue left full is drained into the agent being shut down, and that message is lost.
   */
  readonly unsent?: { read(): string; drop(): void };
  /** Start the new copy, detached. Throws when it cannot. */
  readonly relaunch: () => void;
  /** End this copy, the way a close does (the agent is shut down first). */
  readonly quit: () => void;
}

/**
 * Save the resume record, start the new copy, then quit. In that order: a relaunch that fails leaves this
 * copy running and the record removed, so nothing later "resumes" a restart that did not happen.
 */
export function performRestart(deps: RestartDeps): string {
  const unsent = deps.unsent?.read() ?? '';
  writeResume(deps.stateDir, {
    sessionId: deps.sessionId,
    from: deps.version,
    at: deps.now(),
    ...(unsent ? { unsent } : {}),
  });
  try {
    deps.relaunch();
  } catch (error) {
    rmSync(resumeFile(deps.stateDir), { force: true });
    throw error;
  }
  deps.unsent?.drop();
  deps.quit();
  return `Restarting Lotsman (version ${deps.version}).`;
}

/** What the person is asked before a restart in the default build: one sentence and the version it comes back as. */
export function restartAction(version: string): ConfirmationAction {
  return {
    kind: 'restart-lotsman',
    summary: _('Restart Lotsman. The conversation continues afterwards.'),
    details: [{ label: _('Version now'), value: version }],
  };
}

export interface ControlDeps {
  readonly profile: BuildProfile;
  readonly version: string;
  /** A PNG of the main window, base64; throws (or rejects) when there is nothing to draw. */
  readonly screenshot: () => string | Promise<string>;
  /** `performRestart` over the real effects. */
  readonly restart: () => string;
  /** The window's shared confirmation (`LotsmanChat.confirm`): runs `run` only after a yes. */
  readonly confirm: <T>(action: ConfirmationAction, run: () => T) => Promise<ConfirmedRun<T>>;
  readonly respond: (id: string, response: ControlResponse) => void;
  /**
   * The session kinds (ADR 0021), served by the window's `SessionDesk`, which checks the token, the reach
   * rule and the limits. Absent: every session request is refused.
   */
  readonly sessions?: (request: ControlRequest) => Promise<ControlResponse>;
}

/**
 * Serve one request from the agent. **The kinds of `CONTROL_KINDS`, nothing else**: the match is closed, so a
 * new kind that presses or approves anything is a compile error here and a rule broken in the ADR.
 */
export async function handleControl(request: ControlRequest, deps: ControlDeps): Promise<void> {
  switch (request.kind) {
    case 'screenshot':
      try {
        deps.respond(request.id, {
          ok: true,
          text: _('A screenshot of the Lotsman window.'),
          png: await deps.screenshot(),
        });
      } catch (error) {
        deps.respond(request.id, { ok: false, text: error instanceof Error ? error.message : String(error) });
      }
      return;
    case 'restart':
      if (!restartNeedsConfirmation(deps.profile)) {
        deps.restart();
        return;
      }
      await deps.confirm(restartAction(deps.version), deps.restart);
      return;
    case 'session_start':
    case 'session_send':
    case 'session_read':
    case 'sessions_list':
    case 'session_stop':
    case 'session_reset':
    case 'person_ask':
    case 'session_ask':
      deps.respond(
        request.id,
        deps.sessions
          ? await deps.sessions(request)
          : { ok: false, text: 'Refused: no main session holds the session tools in this Lotsman.' },
      );
      return;
    default: {
      const never: never = request.kind;
      throw new Error(`unknown control kind ${String(never)}`);
    }
  }
}
