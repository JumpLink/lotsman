import { describe, expect, it } from '@gjsify/unit';

import {
  agentStatus,
  composerView,
  offersStop,
  type AgentAttachment,
  type ComposerInput,
  type TurnState,
  workingElapsed,
} from '@lotsman/core';

const ALL: readonly TurnState[] = ['idle', 'thinking', 'waiting-for-you', 'stopped', 'gone'];

const ATTACHED: AgentAttachment = { status: 'attached', name: 'OpenCode 2.0.19' };
const NOTHING: AgentAttachment = { status: 'none' };

/** The inputs of a window that has an agent and a session open — the ordinary case. */
function at(
  state: TurnState,
  attachment: AgentAttachment = ATTACHED,
  sessionId: string | null = 's1',
): ComposerInput {
  return { state, agent: agentStatus(attachment), sessionId };
}

/** The same, through the real projection, so a change in `agentStatus` cannot pass unnoticed. */
function from(state: TurnState, attachment: AgentAttachment, sessionId: string | null = 's1'): ComposerInput {
  return { state, agent: agentStatus(attachment), sessionId };
}

export default async () => {
  await describe('composer-state — the one render decision', async () => {
    await it("covers exactly the plan's five states", async () => {
      // Asserted as a value, not read off the type: a union that grew a sixth state would still compile,
      // and `composerView` would then have a case nothing renders.
      expect([...ALL].sort()).toStrictEqual(
        ['gone', 'idle', 'stopped', 'thinking', 'waiting-for-you'].sort(),
      );
    });

    await describe('with an agent and a session', async () => {
      await it('idle offers a live send and nothing else', async () => {
        const view = composerView(at('idle'));
        expect(view.action).toBe('send');
        expect(view.buttonEnabled).toBe(true);
        expect(view.entryEditable).toBe(true);
        expect(view.reason).toBe('');
        expect(view.status).toBe('');
      });

      await it('stopped offers send again, because the turn is over', async () => {
        const view = composerView(at('stopped'));
        expect(view.action).toBe('send');
        expect(view.buttonEnabled).toBe(true);
      });
    });

    await describe('stop, and where it is not allowed to be', async () => {
      await it('replaces send while the agent works', async () => {
        expect(composerView(at('thinking')).action).toBe('stop');
      });

      await it('stays available while a question is open, so the dialog can be dismissed', async () => {
        // The waiting state is where a person most needs Stop: the turn is not finished and they want
        // it to end. A send button here would be a second prompt behind an unanswered question.
        expect(composerView(at('waiting-for-you')).action).toBe('stop');
        expect(composerView(at('waiting-for-you')).buttonEnabled).toBe(true);
      });

      await it('is offered in no other state', async () => {
        expect(offersStop('idle')).toBe(false);
        expect(offersStop('stopped')).toBe(false);
        expect(offersStop('gone')).toBe(false);
      });

      await it('outranks a missing agent, so a running turn is still cancellable', async () => {
        // The window passes through "turn starting, agent not attached yet" for as long as the
        // handshake takes. A disabled Send there would tell a person with a visible running turn to
        // wait for a button that cannot help.
        const view = composerView(from('thinking', NOTHING, null));
        expect(view.action).toBe('stop');
        expect(view.buttonEnabled).toBe(true);
      });

      await it('outranks a failed agent for the same reason', async () => {
        const view = composerView(
          from('thinking', { status: 'failed', kind: 'start', message: 'no such program' }, null),
        );
        expect(view.action).toBe('stop');
        expect(view.buttonEnabled).toBe(true);
      });
    });

    await describe('send now — Stop with a message waiting', async () => {
      await it('turns Stop into Send now while a message is queued', async () => {
        expect(composerView({ ...at('thinking'), queued: true }).action).toBe('send-now');
        expect(composerView({ ...at('waiting-for-you'), queued: true }).action).toBe('send-now');
        expect(composerView({ ...at('thinking'), queued: true }).buttonEnabled).toBe(true);
      });

      await it('is plain Stop again once the queue is empty', async () => {
        expect(composerView({ ...at('thinking'), queued: false }).action).toBe('stop');
      });

      await it('never appears without a running turn, since an idle queue sends by itself', async () => {
        for (const state of ['idle', 'stopped', 'gone'] as const) {
          expect(composerView({ ...at(state), queued: true }).action).toBe('send');
        }
      });

      await it('still outranks a missing agent', async () => {
        expect(composerView({ ...from('thinking', NOTHING, null), queued: true }).action).toBe('send-now');
      });
    });

    await describe('the status line and the turn note', async () => {
      await it('draws nothing under the entry while a turn runs', async () => {
        expect(composerView(at('thinking')).status).toBe('');
        expect(composerView(at('waiting-for-you')).status).toBe('');
      });

      await it('says a working turn is working, under the newest bubble', async () => {
        const view = composerView(at('thinking'));
        expect(view.turnNote.length).toBeGreaterThan(0);
        expect(view.reason).toBe('');
      });

      await it('says a question is open, which is a different thing from working', async () => {
        const note = composerView(at('waiting-for-you')).turnNote;
        expect(note.length).toBeGreaterThan(0);
        expect(note).not.toBe(composerView(at('thinking')).turnNote);
      });

      await it('has no turn note unless a turn runs', async () => {
        for (const state of ['idle', 'stopped', 'gone'] as const) {
          expect(composerView(at(state)).turnNote).toBe('');
        }
      });

      await it('says a stopped turn was stopped, next to a button that works', async () => {
        expect(composerView(at('stopped')).status.length).toBeGreaterThan(0);
      });

      await it('says nothing when there is nothing happening', async () => {
        expect(composerView(at('idle')).status).toBe('');
      });
    });

    await describe('with no agent started yet', async () => {
      await it('sends, because the first prompt is what starts the agent', async () => {
        // The defect this pins: `none` used to disable Send with a sentence promising that the first
        // prompt starts the agent, so the one message that would have started it could not be sent.
        const view = composerView(from('idle', NOTHING));
        expect(view.action).toBe('send');
        expect(view.buttonEnabled).toBe(true);
        expect(view.reason).toBe('');
      });
    });

    await describe('with a new conversation waiting', async () => {
      await it('sends with no session id, because Send is what creates one', async () => {
        const view = composerView({ ...from('idle', NOTHING, null), startsConversation: true });
        expect(view.buttonEnabled).toBe(true);
        expect(view.reason).toBe('');
      });

      await it('still refuses with no session and nothing waiting', async () => {
        expect(composerView(from('idle', NOTHING, null)).buttonEnabled).toBe(false);
        expect(
          composerView({ ...from('idle', NOTHING, null), startsConversation: false }).buttonEnabled,
        ).toBe(false);
      });

      await it('does not outrank a failed agent', async () => {
        const failed = from('idle', { status: 'failed', kind: 'start', message: 'x' }, null);
        expect(composerView({ ...failed, startsConversation: true }).buttonEnabled).toBe(false);
      });
    });

    await describe('with no agent attached', async () => {
      await it('shows a disabled send that says why', async () => {
        const view = composerView(
          from('idle', { status: 'failed', kind: 'start', message: 'no such program' }),
        );
        expect(view.action).toBe('send');
        expect(view.buttonEnabled).toBe(false);
        expect(view.reason.length).toBeGreaterThan(0);
      });

      await it('still lets a person type, because the text is kept for when one arrives', async () => {
        // Refusing input into a field that is enabled a second later is the surprise, not the help.
        expect(composerView(from('idle', { status: 'attaching' })).entryEditable).toBe(true);
      });

      await it('says the agent is starting, rather than that it is missing', async () => {
        // The two are different facts: a cold `opencode acp` takes seconds to answer `initialize`, and
        // "no agent is attached" during that is a lie a person can act on.
        const view = composerView(from('idle', { status: 'attaching' }));
        expect(view.buttonEnabled).toBe(false);
        expect(view.reason).toContain('Starting the agent');
      });

      await it('asks for the login, without the command of a CLI that an app’s person may not have', async () => {
        const message =
          'attaching to the session failed: the agent wants a human to log in first. Run `lotsman auth`, then try again.';
        const view = composerView(from('idle', { status: 'failed', kind: 'auth', message }));
        expect(view.buttonEnabled).toBe(false);
        expect(view.reason).toBe('The agent wants you to log in first');
      });

      await it('stays usable and says the next message restarts the agent', async () => {
        const view = composerView(from('gone', { status: 'gone', reason: 'exited with code 1' }));
        expect(view.buttonEnabled).toBe(true);
        expect(view.entryEditable).toBe(true);
        expect(view.reason).toBe('');
        expect(view.status.length).toBeGreaterThan(0);
      });
    });

    await describe('with an agent but no session open', async () => {
      await it('disables send, because there is nowhere to send it', async () => {
        // Step 5 spawns the agent on the first prompt, so before anything is started there is no
        // session. A Send that accepted text would be the control-this-window-forbids.
        const view = composerView(at('idle', ATTACHED, null));
        expect(view.action).toBe('send');
        expect(view.buttonEnabled).toBe(false);
        expect(view.reason.length).toBeGreaterThan(0);
      });

      await it('keeps the reason for tooltips but leaves it off the page, which already says it', async () => {
        const view = composerView(at('idle', ATTACHED, null));
        expect(view.reason.length).toBeGreaterThan(0);
        expect(view.reasonOnPage).toBe(true);
        expect(composerView(at('idle', NOTHING)).reasonOnPage).toBe(undefined);
      });

      await it('lets a person type anyway — the text is kept for when a session is chosen', async () => {
        expect(composerView(at('idle', ATTACHED, null)).entryEditable).toBe(true);
      });
    });

    await describe('after the agent exited', async () => {
      await it('stays usable, because a dead process is not a dead session', async () => {
        const view = composerView(at('gone'));
        expect(view.buttonEnabled).toBe(true);
        expect(view.entryEditable).toBe(true);
        expect(view.reason).toBe('');
      });

      await it('still needs a session to send to', async () => {
        expect(composerView(from('gone', { status: 'gone', reason: 'x' }, null)).buttonEnabled).toBe(false);
      });
    });

    await describe('the invariants that make the rules mechanical', async () => {
      const attachments: AgentAttachment[] = [
        NOTHING,
        { status: 'attaching' },
        ATTACHED,
        { status: 'gone', reason: 'exited with code 1' },
        { status: 'failed', kind: 'auth', message: 'run `lotsman auth`' },
      ];

      await it('a sensitive button never carries a reason, and a disabled one always does', async () => {
        // Otherwise the surface shows an explanation for a button that works, or swallows the reason for
        // one that does not. Asserted over the whole cross product, because that is where a new agent
        // shape would land.
        for (const state of ALL) {
          for (const attachment of attachments) {
            for (const sessionId of ['s1', null]) {
              const view = composerView(from(state, attachment, sessionId));
              if (view.buttonEnabled) expect(view.reason).toBe('');
              else expect(view.reason.length).toBeGreaterThan(0);
            }
          }
        }
      });

      await it('keeps the entry editable after the agent exited', async () => {
        for (const attachment of attachments) {
          expect(composerView(from('gone', attachment)).entryEditable).toBe(true);
        }
      });

      await it('never offers both a reason and a status at once — one line, one sentence', async () => {
        // With a dead agent and no session both have something to say, and two sentences under one entry
        // read as two problems when there is one.
        for (const state of ALL) {
          for (const attachment of attachments) {
            for (const sessionId of ['s1', null]) {
              const view = composerView(from(state, attachment, sessionId));
              expect(view.reason === '' || view.status === '').toBe(true);
            }
          }
        }
      });
    });
  });

  await describe('an unavailable agent', async () => {
    await it('turns Send and the entry off and says why, on screen', async () => {
      const view = composerView({ ...at('idle', NOTHING, null), unavailable: 'No agent found.' });
      expect(view.buttonEnabled).toBe(false);
      expect(view.entryEditable).toBe(false);
      expect(view.reason).toBe('No agent found.');
    });

    await it('is not in the way of Stop', async () => {
      const view = composerView({ ...at('thinking'), unavailable: 'No agent found.' });
      expect(view.action).toBe('stop');
      expect(view.buttonEnabled).toBe(true);
    });
  });
  await describe('the page of a subagent', async () => {
    await it('takes no text in any state, and says why', async () => {
      for (const state of ALL)
        for (const canStop of [true, false]) {
          const view = composerView({ ...at(state, NOTHING), subagent: { canStop, canWrite: false } });
          expect(view.entryEditable).toBe(false);
          expect(view.reason).toContain('The agent runs this subagent by itself.');
          expect(view.writeToParent).toBe(true);
          expect(view.action).toBe(state === 'thinking' || state === 'waiting-for-you' ? 'stop' : 'send');
        }
    });

    await it('Stop is on only where its agent offers it; Send never is', async () => {
      expect(
        composerView({ ...at('thinking'), subagent: { canStop: true, canWrite: false } }).buttonEnabled,
      ).toBe(true);
      const off = composerView({ ...at('thinking'), subagent: { canStop: false, canWrite: false } });
      expect(off.buttonEnabled).toBe(false);
      expect(off.reason).toContain('stop the chat it belongs to');
      expect(
        composerView({ ...at('idle'), subagent: { canStop: false, canWrite: false } }).buttonEnabled,
      ).toBe(false);
    });

    await it('one that takes a message is written to like a chat, also while it works', async () => {
      for (const state of ALL) {
        const view = composerView({ ...at(state), subagent: { canStop: true, canWrite: true } });
        expect(view).toStrictEqual(composerView(at(state)));
      }
      const noStop = composerView({ ...at('thinking'), subagent: { canStop: false, canWrite: true } });
      expect([noStop.entryEditable, noStop.buttonEnabled]).toStrictEqual([true, false]);
      expect(noStop.reason).toContain('stop the chat it belongs to');
    });
  });
  await describe('the working clock', async () => {
    await it('counts minutes and seconds, then hours', async () => {
      expect(workingElapsed(0)).toBe('0:00');
      expect(workingElapsed(7_400)).toBe('0:07');
      expect(workingElapsed(750_000)).toBe('12:30');
      expect(workingElapsed(3_723_000)).toBe('1:02:03');
    });

    await it('never runs backwards past zero', async () => {
      expect(workingElapsed(-500)).toBe('0:00');
    });
  });
};
