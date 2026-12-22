/**
 * Set up the ACP adapter of an agent that is installed without it (ADR 0038 point 2): Claude Code with
 * `claude` on PATH but no `claude-agent-acp`, Pi with `pi` but no `pi-acp`. Such an agent is shown, not
 * hidden, and its adapter is installed **only after the person said yes** — this module never asks, the
 * surface does, then calls {@link installAdapter}.
 */

import { _, fmt } from '../i18n.ts';
import { adapterSetupFor } from './host-agents.ts';
import { agentLabel } from './new-chat.ts';
import type { AgentDetection } from './detect.ts';

export interface AdapterOffer {
  readonly id: string;
  readonly label: string;
  /** The command as a person would type it, for the question and for copying when npm is missing. */
  readonly command: string;
}

/** The agents that are installed but lack their adapter, in detection order. */
export function adaptersToInstall(detections: readonly AgentDetection[]): AdapterOffer[] {
  const out: AdapterOffer[] = [];
  for (const detection of detections) {
    const setup = detection.needsAdapter ? adapterSetupFor(detection.id) : null;
    if (setup === null) continue;
    out.push({
      id: detection.id,
      label: agentLabel(detection.id),
      command: npmArgv(setup.packages).join(' '),
    });
  }
  return out;
}

export function npmArgv(packages: readonly string[]): string[] {
  return ['npm', 'install', '--global', ...packages];
}

export type AdapterInstallResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** `elsewhere`: npm succeeded, but the adapter lotsman starts is not the one it changed (update only). */
      readonly kind: 'failed' | 'no-npm' | 'unknown' | 'elsewhere';
      readonly code: number | null;
    };

export interface AdapterInstallOptions {
  /**
   * Runs the final argv and resolves with its exit code; rejects when it cannot start. The caller wraps
   * the npm argv in the person's shell (`shellRunArgv`) — this module stays free of child processes.
   */
  readonly run: (argv: readonly string[]) => Promise<number>;
  readonly sandboxed: boolean;
  /** `shellRunArgv`, injected so a test sees the argv; defaults to running npm as it is / via flatpak-spawn. */
  readonly wrap?: (argv: readonly string[]) => string[];
}

/** 127 is the shell's "command not found": the person's shell has no npm. */
const NOT_FOUND = 127;

/** Install the adapter of `agentId`. Classified by exit code and spawn error code, never by output. */
export async function installAdapter(
  agentId: string,
  options: AdapterInstallOptions,
): Promise<AdapterInstallResult> {
  const setup = adapterSetupFor(agentId);
  if (setup === null) return { ok: false, kind: 'unknown', code: null };
  return runNpmInstall(setup.packages, options);
}

/**
 * `npm install --global <specs>`, classified by exit code and spawn error code. Shared by the install and
 * the update (issue #433), so both succeed and fail the same way.
 */
export async function runNpmInstall(
  specs: readonly string[],
  options: AdapterInstallOptions,
): Promise<AdapterInstallResult> {
  const npm = npmArgv(specs);
  const argv = options.wrap
    ? options.wrap(npm)
    : options.sandboxed
      ? ['flatpak-spawn', '--host', ...npm]
      : npm;
  let code: number;
  try {
    code = await options.run(argv);
  } catch (error) {
    const missing = (error as { code?: unknown }).code === 'ENOENT';
    return { ok: false, kind: missing ? 'no-npm' : 'failed', code: null };
  }
  if (code === 0) return { ok: true };
  return { ok: false, kind: code === NOT_FOUND ? 'no-npm' : 'failed', code };
}

/** The row an agent that needs its adapter gets: next to the startable ones, never one of them. */
export interface AdapterRowView {
  readonly title: string;
  readonly subtitle: string;
  readonly button: string;
}

export function adapterRowView(offer: AdapterOffer): AdapterRowView {
  return { title: offer.label, subtitle: _('Needs its adapter'), button: _('Install…') };
}

/**
 * The question before anything runs. The exact command is part of it, so the person sees what a yes
 * starts; the surface makes Cancel the default and close response.
 */
export interface AdapterQuestionView {
  readonly heading: string;
  readonly body: string;
  readonly command: string;
  readonly cancel: string;
  readonly install: string;
}

export function adapterQuestionView(offer: AdapterOffer): AdapterQuestionView {
  return {
    heading: fmt(_('Install the adapter for {agent}?'), { agent: offer.label }),
    body: fmt(
      _(
        'Lotsman talks to {agent} through an adapter. Lotsman installs it with npm into your own npm ' +
          'packages, with this command:',
      ),
      { agent: offer.label },
    ),
    command: offer.command,
    cancel: _('Cancel'),
    install: _('Install'),
  };
}

/** What the person is told after the run. `command` is there to copy whenever they have to run it themselves. */
export interface AdapterOutcomeView {
  readonly heading: string;
  readonly body: string;
  readonly command: string | null;
  /** The labels of the two buttons when a restart would help (only after a success), else `null`. */
  readonly restart: { readonly now: string; readonly later: string } | null;
}

export function adapterOutcomeView(
  result: AdapterInstallResult,
  offer: Pick<AdapterOffer, 'label' | 'command'>,
): AdapterOutcomeView {
  if (result.ok) {
    return {
      heading: _('Adapter installed'),
      // The agent list is read once at startup; a restart is what makes the new agent startable.
      body: fmt(_('Start Lotsman again to use {agent}.'), { agent: offer.label }),
      command: null,
      restart: { now: _('Restart now'), later: _('Later') },
    };
  }
  if (result.kind === 'no-npm') {
    return {
      heading: _('npm was not found'),
      body: _(
        'Install Node.js with npm, or run this command in a terminal yourself, then start Lotsman again:',
      ),
      command: offer.command,
      restart: null,
    };
  }
  return {
    heading: _('The installation did not finish'),
    body:
      result.code === null
        ? _('npm could not be started. You can run this command in a terminal yourself:')
        : fmt(_('npm ended with exit code {code}. You can run this command in a terminal yourself:'), {
            code: result.code,
          }),
    command: offer.command,
    restart: null,
  };
}
