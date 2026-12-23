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

import { _ } from '../i18n.ts';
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
  /** The version that asked for the restart. */
  readonly from: string;
  /** Epoch ms. */
  readonly at: number;
  /** What the person had queued or typed and not sent, put back into the entry, never sent. */
  readonly unsent?: string;
}

export function resumeFile(stateDir: string): string {
  return join(stateDir, 'restart-resume.json');
}

export function writeResume(stateDir: string, record: ResumeRecord): void {
  ensureDir(dirname(resumeFile(stateDir)));
  writePrivateFile(resumeFile(stateDir), `${JSON.stringify(record)}\n`, 'resume');
}

/** Read and delete the record: a resume happens once. A stale or malformed one is dropped. */
export function takeResume(stateDir: string, now: number = Date.now()): ResumeRecord | null {
  const file = resumeFile(stateDir);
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
    const { sessionId, from, at, unsent } = value as Record<string, unknown>;
    if ((typeof sessionId !== 'string' && sessionId !== null) || typeof from !== 'string') return null;
    if (typeof at !== 'number') return null;
    const words = typeof unsent === 'string' && unsent !== '' ? { unsent } : {};
    // Too old to act on, but the person's unsent words are still theirs: they come back, nothing reopens.
    if (now - at > RESUME_MAX_AGE_MS)
      return 'unsent' in words ? { sessionId: null, from, at, ...words } : null;
    return { sessionId, from, at, ...words };
  } catch {
    return null;
  }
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
  /** The record of every session's unfinished work (ADR 0045): closed as a restart, reopened if none happens. */
  readonly journal: { end(by: 'restart'): void; resume(): void };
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
  // Before the agents are shut down: their turns end with this copy, and those are the ones to continue.
  deps.journal.end('restart');
  try {
    deps.relaunch();
  } catch (error) {
    deps.journal.resume();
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
    summary: _('Restart Lotsman. Sessions that are working continue afterwards.'),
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
