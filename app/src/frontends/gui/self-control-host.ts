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
import type Gsk from '@girs/gsk-4.0';
import Gtk from '@girs/gtk-4.0';

import type { ConfirmationAction, ConfirmedRun } from '@lotsman/core';

import { buildProfile } from '../../core/build-profile.ts';
import {
  controlInbox,
  type ControlInbox,
  type ControlRequest,
  type ControlResponse,
} from '../../core/control-inbox.ts';
import type { HandedOver } from '../../core/host-relink.ts';
import { takeTurns } from '../../core/host-turns.ts';
import {
  InterruptedJournal,
  readInterruption,
  withRestarted,
  type DeskState,
  type Interruption,
  type LiveWork,
} from '../../core/interrupted.ts';
import type { ListenPaths } from '../../core/paths.ts';
import {
  handleControl,
  performRestart,
  readLastOpen,
  relaunchCommand,
  rememberOpen,
  reopensLastConversation,
  takeResume,
} from '../../core/self-control.ts';
import { APP_ID, APP_VERSION } from './constants.ts';

const CONTROL_POLL_MS = 500;

export interface SelfControlHost {
  readonly inbox: ControlInbox;
  readonly stateDir: string;
  /**
   * What the last copy left unfinished, and the person's words it carried. **Only the copy that builds a
   * window may call it**: a second launch hands over to the running instance and exits, and it must not
   * take the records of turns still running in the first. The first call only; later ones find nothing.
   */
  readonly takeInterruption: () => {
    readonly left: Interruption;
    readonly unsent: string | null;
    /** Everything in `left` is on this copy's record: whoever handed some of it over may forget it. */
    readonly recorded: () => void;
  } | null;
  /**
   * The same while this copy lives on: `listen` ended, and the next one handed over what that cut off. The
   * record has to be in step, because what waited in this window's chats is only there.
   */
  readonly takeAgain: (handed: HandedOver) => Interruption;
  /** The record of what is unfinished now (ADR 0045). */
  readonly journal: InterruptedJournal;
  /** Note the conversation just opened; the development copy reopens it on a plain start. */
  readonly noteOpen: (sessionId: string) => void;
  /** The conversation to open on a plain start, or `null` (always, outside the development profile). */
  readonly lastOpen: () => string | null;
}

/** Every session's unfinished work, what the desk still owes, and the session on screen (ADR 0045). */
export interface Unfinished {
  readonly sessions: readonly LiveWork[];
  readonly desk: DeskState;
  readonly open: string | null;
}

/** Keep the record in step. A failed write is a line in the log: it must stop neither the inbox nor a close. */
export function recordUnfinished(host: SelfControlHost, { sessions, desk, open }: Unfinished): void {
  try {
    host.journal.sync(sessions, desk, open);
  } catch (error) {
    console.log(`lotsman: unfinished work — ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** What the window lets the host do. A picture, the open session, the shared confirmation and a close. */
export interface SelfControlSurface {
  readonly widget: Gtk.Widget;
  openSessionId(): string | null;
  unfinished(): Unfinished;
  /** What is queued or typed and not sent: read into the resume record, dropped once the relaunch started. */
  readonly unsent: { read(): string; drop(): void };
  confirm<T>(action: ConfirmationAction, run: () => T): Promise<ConfirmedRun<T>>;
  /**
   * End this process for a restart: the window's close path (the agent is shut down first), but never
   * kept in the background for running sessions. A close that only hid the window left the old process
   * holding the app id, so the relaunched copy handed over to it and exited, and nothing restarted.
   */
  quit(): void;
  /** The session tools' desk (ADR 0021); absent, a session request is refused. */
  readonly sessions?: (request: ControlRequest) => Promise<ControlResponse>;
}

/** `listens`: the window's chats run in `lotsman listen`; `null` when they run in this process. */
export function selfControlHost(listen: ListenPaths, listens: HandedOver | null): SelfControlHost {
  let taken = false;
  return {
    inbox: controlInbox(listen.stateDir),
    stateDir: listen.stateDir,
    takeInterruption: () => {
      if (taken) return null;
      taken = true;
      const restart = takeResume(listen.stateDir);
      const left = readInterruption(listen.stateDir, {
        turns: listens ? listens.turns : takeTurns(listen.stateDir),
      });
      return {
        left: withRestarted(left, restart?.sessionId ?? null),
        unsent: restart?.unsent ?? null,
        recorded: () => listens?.taken(),
      };
    },
    takeAgain: ({ turns }) => readInterruption(listen.stateDir, { turns, alive: true }),
    journal: new InterruptedJournal(listen.stateDir, APP_VERSION, listens !== null),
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

/** How long a screenshot waits for the window's next frame when its last picture was thrown away. */
const REPAINT_WAIT_MS = 3000;

/**
 * The window as a PNG, base64. Rendered in this process, so it works headless; rejects when nothing can
 * be drawn.
 *
 * **Why it may wait for a frame.** A `Gtk.WidgetPaintable` does not draw the widget: it hands back the
 * render node GTK cached at the last frame. Every `queue_draw` (a streamed reply, a tool card, a label
 * that changed) drops that cache, and only the next frame's paint builds a new one. A request served in
 * that gap found the window mapped, sized and on screen, and still got no node. The gap lasts until the
 * compositor sends the next frame callback, which on a phone redrawing a busy or oversized window is
 * long enough to be hit again and again. So on a miss this waits for the frame clock's `after-paint`,
 * where the node was just rebuilt, and takes the picture there.
 */
export async function windowPngBase64(widget: Gtk.Widget, repaintWaitMs = REPAINT_WAIT_MS): Promise<string> {
  assertDrawable(widget);
  const node = cachedNode(widget) ?? (await nodeAfterNextPaint(widget, repaintWaitMs));
  if (!node)
    throw new Error(
      `The Lotsman window has drawn nothing yet: it did not repaint within ${repaintWaitMs / 1000} s; try again.`,
    );
  const renderer = widget.get_native()?.get_renderer();
  if (!renderer) throw new Error('The Lotsman window cannot be drawn: no renderer.');
  const texture: Gdk.Texture = renderer.render_texture(node, null);
  return GLib.base64_encode(texture.save_to_png_bytes().toArray());
}

/** The honest refusals, a window with no size and one that is not on screen; checked again after a wait. */
function assertDrawable(widget: Gtk.Widget): void {
  if (widget.get_width() <= 0 || widget.get_height() <= 0)
    throw new Error('The Lotsman window has no size yet: it is not shown.');
  // An unmapped window draws nothing: on a phone that is any moment another app is in front or the
  // screen is off or locked. Said as such, so the agent does not take it for a bug.
  if (!widget.get_mapped())
    throw new Error(
      'The Lotsman window is not on screen right now (another app is in front, or the screen is off or locked); try again when it is shown.',
    );
}

/** The node GTK cached at the last frame, or `null` when a `queue_draw` since then dropped it. */
function cachedNode(widget: Gtk.Widget): Gsk.RenderNode | null {
  const snapshot = new Gtk.Snapshot();
  new Gtk.WidgetPaintable({ widget }).snapshot(snapshot, widget.get_width(), widget.get_height());
  return snapshot.to_node();
}

/**
 * Ask for a frame and read the node right after it painted; `null` when no frame brought one within the
 * bound (the compositor sends no frame callbacks, or something drops the node again before each paint ends).
 */
function nodeAfterNextPaint(widget: Gtk.Widget, timeoutMs: number): Promise<Gsk.RenderNode | null> {
  const clock = widget.get_frame_clock();
  if (!clock) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    let timer = 0;
    const handler = clock.connect('after-paint', () => {
      let node: Gsk.RenderNode | null;
      try {
        assertDrawable(widget);
        node = cachedNode(widget);
      } catch (error) {
        settle();
        reject(error);
        return;
      }
      if (node) {
        settle();
        resolve(node);
      }
    });
    const settle = (): void => {
      clock.disconnect(handler);
      if (timer) GLib.source_remove(timer);
      timer = 0;
    };
    timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
      timer = 0;
      settle();
      resolve(null);
      return GLib.SOURCE_REMOVE;
    });
    widget.queue_draw();
  });
}

function spawnDetached(argv: string[]): void {
  Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE);
}

/** Save the resume record, start a new copy and quit this one: what `lotsman_restart` and "Restart now" do. */
export function restartLotsman(host: SelfControlHost, surface: SelfControlSurface): string {
  // The question about this very restart was answered a moment ago: it is not one that gets lost.
  recordUnfinished(host, surface.unfinished());
  return performRestart({
    stateDir: host.stateDir,
    sessionId: surface.openSessionId(),
    version: APP_VERSION,
    now: Date.now,
    unsent: surface.unsent,
    journal: host.journal,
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
    quit: () => surface.quit(),
  });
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
    ...(surface.sessions ? { sessions: surface.sessions } : {}),
    restart: () => restartLotsman(host, surface),
  };
  return GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONTROL_POLL_MS, () => {
    // The same tick keeps the record of unfinished work in step.
    recordUnfinished(host, surface.unfinished());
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
