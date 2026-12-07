/**
 * The window's half of `lotsman_screenshot` and `lotsman_restart` (ADR 0014): what it takes from the control
 * inbox, how it draws itself to a PNG, and how it starts the next copy.
 *
 * **Nothing here presses, types or approves.** The surface a window hands in has no such member, which is
 * the self-approval rule made structural: this file cannot be extended to drive the widgets without first
 * widening `SelfControlSurface`, and that is a visible change in review.
 */

import type Gdk from '@girs/gdk-4.0';
import Gio from '@girs/gio-2.0';
import GLib from '@girs/glib-2.0';
import Gtk from '@girs/gtk-4.0';

import type { ConfirmationAction, ConfirmedRun } from '@lotsman/core';

import { buildProfile } from '../../core/build-profile.ts';
import { controlInbox, type ControlInbox } from '../../core/control-inbox.ts';
import type { ListenPaths } from '../../core/paths.ts';
import {
  handleControl,
  performRestart,
  readLastOpen,
  relaunchCommand,
  rememberOpen,
  reopensLastConversation,
  resumeOnce,
  TurnMarker,
  type Resume,
} from '../../core/self-control.ts';
import { APP_ID, APP_VERSION } from './constants.ts';

const CONTROL_POLL_MS = 500;

export interface SelfControlHost {
  readonly inbox: ControlInbox;
  readonly stateDir: string;
  /** The restart or interrupted turn this copy continues, or `null`; read on the first window only. */
  readonly takeResume: () => Resume | null;
  /** The running turn's marker; the window clears it on a clean close. */
  readonly marker: TurnMarker;
  /** Note the conversation just opened; the development copy reopens it on a plain start. */
  readonly noteOpen: (sessionId: string) => void;
  /** The conversation to open on a plain start, or `null` (always, outside the development profile). */
  readonly lastOpen: () => string | null;
}

/** What the window lets the host do. A picture, the open session, the shared confirmation and a close. */
export interface SelfControlSurface {
  readonly widget: Gtk.Widget;
  openSessionId(): string | null;
  /** The session whose turn is running, or `null`: what the interrupted-turn marker names. */
  turnSessionId(): string | null;
  /** What is queued or typed and not sent: read into the resume record, dropped once the relaunch started. */
  readonly unsent: { read(): string; drop(): void };
  confirm<T>(action: ConfirmationAction, run: () => T): Promise<ConfirmedRun<T>>;
  /** Close the window the way the close button does (the agent is shut down first). */
  close(): void;
}

export function selfControlHost(listen: ListenPaths): SelfControlHost {
  return {
    inbox: controlInbox(listen.stateDir),
    stateDir: listen.stateDir,
    takeResume: resumeOnce(listen.stateDir),
    marker: new TurnMarker(listen.stateDir, APP_VERSION),
    noteOpen: (sessionId) => {
      if (!reopensLastConversation(buildProfile)) return;
      try {
        rememberOpen(listen.stateDir, sessionId);
      } catch (error) {
        console.log(
          `lotsman: last open conversation — ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
    lastOpen: () => (reopensLastConversation(buildProfile) ? readLastOpen(listen.stateDir) : null),
  };
}

/** The window as a PNG, base64. Rendered in this process, so it works headless; throws when nothing can be drawn. */
export function windowPngBase64(widget: Gtk.Widget): string {
  const width = widget.get_width();
  const height = widget.get_height();
  if (width <= 0 || height <= 0) throw new Error('The Lotsman window has no size yet: it is not shown.');
  // An unmapped window draws nothing: on a phone that is any moment another app is in front or the
  // screen is off or locked. Said as such, so the agent does not take it for a bug.
  if (!widget.get_mapped())
    throw new Error(
      'The Lotsman window is not on screen right now (another app is in front, or the screen is off or locked); try again when it is shown.',
    );
  const paintable = new Gtk.WidgetPaintable({ widget });
  const snapshot = new Gtk.Snapshot();
  paintable.snapshot(snapshot, width, height);
  const node = snapshot.to_node();
  if (!node) throw new Error('The Lotsman window has drawn nothing yet.');
  const renderer = widget.get_native()?.get_renderer();
  if (!renderer) throw new Error('The Lotsman window cannot be drawn: no renderer.');
  const texture: Gdk.Texture = renderer.render_texture(node, null);
  return GLib.base64_encode(texture.save_to_png_bytes().toArray());
}

function spawnDetached(argv: string[]): void {
  Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
}

/** Start serving the inbox; returns the GLib source id so the window can remove it on close. */
export function serveSelfControl(host: SelfControlHost, surface: SelfControlSurface): number {
  const deps = {
    profile: buildProfile,
    version: APP_VERSION,
    screenshot: () => windowPngBase64(surface.widget),
    confirm: <T>(action: ConfirmationAction, run: () => T) => surface.confirm(action, run),
    respond: (id: string, response: Parameters<ControlInbox['respond']>[1]) =>
      host.inbox.respond(id, response),
    restart: () =>
      performRestart({
        stateDir: host.stateDir,
        sessionId: surface.openSessionId(),
        version: APP_VERSION,
        now: Date.now,
        unsent: surface.unsent,
        relaunch: () => {
          const command = relaunchCommand({
            argv: process.argv,
            execPath: process.execPath,
            pid: process.pid,
            env: process.env,
            appId: APP_ID,
            systemdRun: GLib.find_program_in_path('systemd-run') !== null,
          });
          if (!command) throw new Error('Lotsman cannot find its own entry point to start again.');
          spawnDetached(command);
        },
        quit: () => surface.close(),
      }),
  };
  return GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONTROL_POLL_MS, () => {
    // The same tick keeps the interrupted-turn marker in step; a failed write must not stop the inbox.
    try {
      host.marker.sync(surface.turnSessionId());
    } catch (error) {
      console.log(`lotsman: turn marker — ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const request of host.inbox.take()) {
      void handleControl(request, deps).catch((error: unknown) =>
        console.log(
          `lotsman: control request failed — ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    }
    return GLib.SOURCE_CONTINUE;
  });
}
