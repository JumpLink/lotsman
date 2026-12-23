/**
 * What the composer is allowed to do, as data.
 *
 * **This is the composer, minus the widget.** Every question the surface asks — "which button is
 * this, is it sensitive, may I type, what do I tell the person" — is a question about a *state*, and a
 * state is testable on both runtimes while a `Gtk.Button` is testable only on GJS with a display. So
 * the answers live here and `composer.ts` renders them. The window's own rule, that a control which
 * points at nothing is forbidden, becomes mechanical: there is exactly one action, so there is no
 * button that could be shown without a destination.
 *
 * **One action, not four booleans.** An earlier shape of this file answered `canSend`, `showsStop`,
 * `acceptsText` and `status` separately, which puts the "is this a stop or a send" decision on every
 * caller — and two of those four could disagree, producing two buttons. `ComposerView.action` makes
 * that unrepresentable: there is one button, and what it does is one value.
 *
 * **The three inputs are the three things that can block a send, and each of them is somebody else's
 * answer rather than ours.** `state` is the turn machine (`core/turn.ts`), `agent` is the projection
 * of the agent's life (also `core/turn.ts`, so a sentence about a dead agent is written once), and
 * `sessionId` is the session a prompt would go to. The third arrived with plan §7 step 5: the agent is
 * spawned on the *first prompt*, so before anything is started there is no session to prompt, and a
 * Send button that accepted text would be the control-that-points-at-nothing this window's own header
 * forbids. A window with no session open has nothing to send to, and now says so.
 *
 * **A fourth blocker arrived with the host model policy, and it is somebody else's answer too.**
 * `modelBlock` is the embedding host's rule about where its data may travel (`model-policy.ts`),
 * already reduced to a cause and a sentence. It is last of the blockers on purpose: a dead agent or
 * a missing session is the more fundamental problem, and a caption about choosing another model in a
 * window that has no agent would point at a dropdown that is not there.
 *
 * **A running turn's sentence is not the composer's** (person's request, 2026-12-15): the line under
 * the entry made the bar taller while the agent worked, and it said what the transcript already
 * shows. It is `turnNote` now, drawn small and dim under the newest bubble like a typing indicator,
 * and `status` is empty while a turn runs.
 *
 * **`status` is a second line, not a second `reason`.** `reason` explains why a *disabled* control is
 * disabled and is therefore empty exactly when the button works. A running turn is the case where the
 * button works and the person still needs to know what is happening — "Working" is the difference
 * between a window that looks stuck and a window that is busy, and it is invisible in a screenshot
 * unless it is on screen.
 *
 * The states are the plan's (§6) and no others: `idle | thinking | waiting-for-you | stopped | gone`.
 * `gone` is not terminal (issue #274): the session outlives its process, so the composer stays usable and
 * the next prompt restarts the agent and reattaches. Only an agent that can neither load nor resume the
 * session refuses, as a failed attachment, and New chat is the way out then.
 */

import { _ } from './i18n.ts';
import type { ModelBlock } from './model-policy.ts';
import type { AgentStatus } from './turn.ts';

export type TurnState = 'idle' | 'thinking' | 'waiting-for-you' | 'stopped' | 'gone';

/**
 * The single button's behaviour. Its meaning never changes shape. `send-now` is Stop with a message
 * waiting: the press interrupts the turn and the queue sends at once (`send-now.ts`), so there is no
 * second button beside the queue that does the same thing.
 */
export type ComposerAction = 'send' | 'stop' | 'send-now';

/** Everything the composer renders from. See the file header for why each one is somebody else's. */
export interface ComposerInput {
  readonly state: TurnState;
  /** From `agentStatus()` in `core/turn.ts`: whether a prompt has somewhere to go, and what to say. */
  readonly agent: AgentStatus;
  /** The open session — where a prompt would go. `null` while no session is open. */
  readonly sessionId: string | null;
  /**
   * A new conversation is waiting for its first prompt: there is no session id yet, and Send is what
   * makes one. Absent means no.
   */
  readonly startsConversation?: boolean;
  /**
   * Why no prompt can ever be sent from this window (no agent exists at all). Send and the entry are off and
   * this is the caption. Stop still outranks it, though nothing can be running without an agent.
   */
  readonly unavailable?: string;
  /**
   * The host's model rule standing in the way, from `modelBlock()`. `null`/absent for every window
   * that set no `modelPolicy`, which is what keeps this file's behaviour unchanged by default.
   *
   * **Only `cause: 'denied'` blocks here.** `'unknown'` means lotsman has not been told which model
   * would answer, and before the first prompt that is the *normal* state — `session/new` goes out
   * with that prompt (`model-policy.ts`). Blocking on it would make the first message unsendable and
   * the window unusable; the refusal for a genuinely unverifiable model is `AgentSession.#deliver`'s,
   * where the agent has already answered.
   */
  readonly modelBlock?: ModelBlock | null;
  /**
   * A message is queued behind the running turn. Turns Stop into Send now; meaningless when no turn
   * runs, because an idle queue sends by itself. Absent means no.
   */
  readonly queued?: boolean;
  /** The page of a subagent that its agent runs (ADR 0051): writing to it and stopping it are the agent's to offer. */
  readonly subagent?: { readonly canStop: boolean; readonly canWrite: boolean };
}

export interface ComposerView {
  /** What the one button does: `stop` while a turn runs, `send-now` if a message also waits, else `send`. */
  readonly action: ComposerAction;
  /** The button is sensitive. False wherever `reason` has something to say. */
  readonly buttonEnabled: boolean;
  /** The entry accepts typing. */
  readonly entryEditable: boolean;
  /** Why the button is off, or why the entry is off. Shown on screen, not only as a tooltip. */
  readonly reason: string;
  /**
   * `reason` stays in tooltips and the accessible name but is not drawn under the entry. Set where the
   * page above the composer already says the same thing, so the sentence is not shown twice.
   */
  readonly reasonOnPage?: true;
  /** What is happening, when `reason` has nothing to say. Empty where there is nothing to report. */
  readonly status: string;
  /** The running turn's sentence, for under the newest bubble. Empty unless a turn runs. */
  readonly turnNote: string;
  /** Nothing can be written here, but to the chat this subagent belongs to. */
  readonly writeToParent?: true;
}

/** Why nothing can be written to a subagent (ADR 0051), for its entry and for whoever asks over a link. */
export const subagentReadOnly = (): string =>
  _('The agent runs this subagent by itself. You can only read along.');

/** Why a running subagent cannot be stopped by itself either. */
export const subagentNoStop = (): string =>
  _('The agent runs this subagent by itself. To stop it, stop the chat it belongs to.');

/** Nothing to send to yet, because nothing is started yet — but nothing is open either. */
const nothingToSendTo = () => _('No agent is attached to this window yet, so there is nothing to send to.');
/** An agent is one moment away, or a message has nowhere to go. Both block Send; both are said. */
const noSessionOpen = () =>
  _('No session is open, so there is nowhere to send this. Pick one from the list.');

/**
 * The whole render decision, in one function.
 *
 * **`stop` outranks everything.** With a turn running and no agent attached — which is a state the
 * window is in while it is starting one — the button must still be Stop. A person who can see a
 * running turn and a disabled *Send* would be told to wait for a button that will not help. The same
 * argument covers the session: the turn is running, so there is a session, so `sessionId` cannot be
 * `null` here either.
 */
export function composerView(input: ComposerInput): ComposerView {
  const { state, agent } = input;

  if (state === 'thinking' || state === 'waiting-for-you') {
    const { subagent } = input;
    return {
      action: input.queued === true ? 'send-now' : 'stop',
      // Stop stays live while the turn runs. It is the one control that must work with nothing else
      // finished, so nothing may take it away — including a missing agent, which is why this branch
      // does not consult `agent` or `sessionId`.
      // A subagent is the one exception: stopping it alone is its agent's to offer.
      buttonEnabled: subagent?.canStop ?? true,
      entryEditable: subagent?.canWrite ?? true,
      // Not a reason for a sensitive button; the label says "Stop" and the turn note says why.
      reason:
        subagent?.canStop === false
          ? subagentNoStop()
          : subagent?.canWrite === false
            ? subagentReadOnly()
            : '',
      ...(subagent?.canWrite === false ? { writeToParent: true as const } : {}),
      status: '',
      turnNote:
        state === 'thinking'
          ? _('Working — the agent is answering.')
          : _('The agent is waiting for your answer.'),
    };
  }

  const readOnly = input.subagent?.canWrite === false;
  const off = input.unavailable ?? (readOnly ? subagentReadOnly() : undefined);
  if (off) {
    return {
      action: 'send',
      buttonEnabled: false,
      entryEditable: false,
      reason: off,
      status: '',
      turnNote: '',
      ...(readOnly ? { writeToParent: true as const } : {}),
    };
  }

  if (!agent.attached) {
    return {
      action: 'send',
      buttonEnabled: false,
      // Typing is still allowed: the text is kept, so it is there when an agent arrives. Refusing to
      // type into a field that will be enabled a second later is the surprise, not the help.
      entryEditable: true,
      // The agent's own sentence when it has one; the fallback keeps a caller that forgot to say
      // anything from rendering an empty reason under a disabled button.
      reason: agent.note || nothingToSendTo(),
      status: '',
      turnNote: '',
    };
  }

  if (input.sessionId === null && input.startsConversation !== true) {
    return {
      action: 'send',
      buttonEnabled: false,
      entryEditable: true,
      reason: noSessionOpen(),
      // The empty state above the composer already says to pick or start a chat.
      reasonOnPage: true,
      status: '',
      turnNote: '',
    };
  }

  if (input.modelBlock?.cause === 'denied') {
    return {
      action: 'send',
      buttonEnabled: false,
      // Typing stays allowed, for the reason the no-agent branch gives: the draft is kept, and
      // picking an allowed model from the row above makes this branch go away mid-sentence.
      entryEditable: true,
      reason: input.modelBlock.reason,
      status: '',
      turnNote: '',
    };
  }

  if (state === 'gone') {
    return {
      action: 'send',
      buttonEnabled: true,
      entryEditable: true,
      reason: '',
      // The last turn was never answered; the next prompt restarts the agent first.
      status: _('The agent exited. Your next message restarts it.'),
      turnNote: '',
    };
  }

  if (state === 'stopped') {
    return {
      action: 'send',
      buttonEnabled: true,
      entryEditable: true,
      reason: '',
      // The one place a non-empty `status` sits next to a working button, and the reason it is
      // short: nothing is running, the turn ended early, and a person needs to know that their last
      // message was cut off rather than answered.
      status: _('Stopped.'),
      turnNote: '',
    };
  }

  // idle, attached, with a session to send to.
  return {
    action: 'send',
    buttonEnabled: true,
    entryEditable: true,
    reason: '',
    status: agent.sayNote ? agent.note : '',
    turnNote: '',
  };
}

/** Stop (or Send now, its queued form) is offered only where a turn is actually running. */
export function offersStop(state: TurnState): boolean {
  return (
    composerView({
      state,
      agent: { attached: true, note: '' },
      sessionId: 'session',
    }).action !== 'send'
  );
}

/**
 * How long the turn has run, as a clock next to the working bar: `0:07`, `12:30`, `1:02:03`.
 *
 * **A clock rather than motion.** An animated bar keeps GTK's frame clock at 60 frames a second, and
 * every frame walks the whole transcript in the renderer: about 10 ms at 1,750 rows on the phone, so a
 * turn cost 60 % of a core while the agent was only thinking (idle-load probe). A clock that changes
 * once a second draws one frame a second and still says the agent is alive. Digits and colons only,
 * so there is no word to translate and the width stays put with tabular figures.
 */
export function workingElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}
