/**
 * The composer's voice button as a state machine (ADR 0010, the microphone button, point 7): a tap
 * switches to the hands-free conversation and starts it, a tap ends it, and only push to talk is
 * held. The ports are fakes; no widget, no microphone.
 */

import { describe, expect, it } from '@gjsify/unit';
import { TAP_MAX_MS, VoiceButton } from '@lotsman/core';

function harness(
  offer: { talk?: boolean; conversation?: boolean; cancel?: boolean; downloading?: () => boolean } = {},
) {
  const log: string[] = [];
  let active = false;
  const button = new VoiceButton({
    ...(offer.talk === false
      ? {}
      : {
          talk: {
            press: () => void log.push('press'),
            release: () => void log.push('release'),
            ...(offer.cancel === false ? {} : { cancel: () => void log.push('cancel') }),
            ...(offer.downloading ? { downloading: offer.downloading } : {}),
          },
        }),
    ...(offer.conversation === false
      ? {}
      : {
          conversation: {
            active: () => active,
            toggle: () => {
              active = !active;
              log.push(active ? 'start' : 'end');
            },
          },
        }),
  });
  return {
    button,
    log,
    active: () => active,
    /** The conversation ended by itself (silence, Esc, an error). */
    endElsewhere: () => {
      active = false;
    },
  };
}

const same = (actual: unknown, expected: unknown) =>
  expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));

export default async function run(): Promise<void> {
  await describe('the voice button', async () => {
    await it('starts as the microphone, whatever happened before: nothing listens unasked', async () => {
      const { button, log } = harness();
      expect(button.face).toBe('talk');
      expect(button.holds).toBe(true);
      expect(button.switches).toBe(true);
      same(log, []);
    });

    await it('a tap from push to talk starts the conversation and drops its own recording', async () => {
      const { button, log, active } = harness();
      button.pressed();
      // Capture starts in the press, before anything is known about its length.
      same(log, ['press']);
      button.released(TAP_MAX_MS - 1);
      same(log, ['press', 'cancel', 'start']);
      expect(active()).toBe(true);
      expect(button.face).toBe('conversation');
    });

    await it('a tap that started a model download neither cancels it nor switches', async () => {
      let downloading = false;
      const { button, log, active } = harness({ downloading: () => downloading });
      button.pressed();
      // The press began the download (or its question) instead of a recording.
      downloading = true;
      button.released(TAP_MAX_MS - 1);
      same(log, ['press', 'release']);
      expect(active()).toBe(false);
      expect(button.face).toBe('talk');
      // A press taken away during the download leaves it alone too.
      button.pressed();
      button.cancelled();
      same(log, ['press', 'release', 'press']);
      // Once it is there, a tap switches again.
      downloading = false;
      button.pressed();
      button.released(40);
      same(log, ['press', 'release', 'press', 'press', 'cancel', 'start']);
    });

    await it('the next tap ends the conversation and the microphone is back', async () => {
      const { button, log } = harness();
      button.pressed();
      button.released(40);
      log.length = 0;
      button.pressed();
      // Nothing records while a conversation is on.
      same(log, []);
      button.released(40);
      same(log, ['end']);
      expect(button.face).toBe('talk');
    });

    await it('a hold in push to talk records and transcribes, and switches nothing', async () => {
      const { button, log, active } = harness();
      button.pressed();
      button.released(TAP_MAX_MS);
      same(log, ['press', 'release']);
      expect(active()).toBe(false);
      expect(button.face).toBe('talk');
    });

    await it('a hold while a conversation is on ends it on release, like a tap', async () => {
      const { button, log } = harness();
      button.activated();
      log.length = 0;
      button.pressed();
      expect(button.face).toBe('conversation');
      button.released(3000);
      same(log, ['end']);
    });

    await it('a conversation that ended under the finger stays ended at the release', async () => {
      const { button, log, active, endElsewhere } = harness();
      button.activated();
      log.length = 0;
      button.pressed();
      endElsewhere();
      // The button does not change under the finger.
      expect(button.face).toBe('conversation');
      button.released(40);
      same(log, []);
      expect(active()).toBe(false);
      expect(button.face).toBe('talk');
    });

    await it('a press that is taken away keeps nothing and switches nothing', async () => {
      const { button, log, active } = harness();
      button.pressed();
      button.cancelled();
      same(log, ['press', 'cancel']);
      expect(active()).toBe(false);
      button.released(40);
      same(log, ['press', 'cancel']);
    });

    await it('a hold that is taken away is reported as interrupted where the host listens for it', async () => {
      const log: string[] = [];
      const button = new VoiceButton({
        talk: {
          press: () => void log.push('press'),
          release: () => void log.push('release'),
          cancel: () => void log.push('cancel'),
          interrupted: () => void log.push('interrupted'),
        },
      });
      button.pressed();
      button.cancelled();
      same(log, ['press', 'interrupted']);
      // A tap is still the person's own doing: dropped through `cancel`, never as an interruption.
      button.pressed();
      button.released(40);
      same(log, ['press', 'interrupted', 'press', 'cancel']);
    });

    await it('the keyboard does what a tap does', async () => {
      const { button, log } = harness();
      button.activated();
      button.activated();
      same(log, ['start', 'end']);
    });

    await it('the sheet switch sets the same state, and setting what already is does nothing', async () => {
      const { button, log, active, endElsewhere } = harness();
      button.setConversation(true);
      button.setConversation(true);
      same(log, ['start']);
      expect(button.face).toBe('conversation');
      button.setConversation(false);
      button.setConversation(false);
      same(log, ['start', 'end']);
      // Started by the button, ended by the switch, and the other way round.
      button.pressed();
      button.released(40);
      expect(active()).toBe(true);
      button.setConversation(false);
      expect(active()).toBe(false);
      expect(button.face).toBe('talk');
      // A conversation that ended by itself: the mirror row reporting "off" toggles nothing.
      button.setConversation(true);
      endElsewhere();
      log.length = 0;
      button.setConversation(false);
      same(log, []);
    });

    await it('push to talk alone: a tap only drops its recording', async () => {
      const { button, log } = harness({ conversation: false });
      expect(button.switches).toBe(false);
      button.pressed();
      button.released(40);
      same(log, ['press', 'cancel']);
      expect(button.face).toBe('talk');
    });

    await it('without a cancel port a tap is a release, which the recorder treats as nothing', async () => {
      const { button, log } = harness({ cancel: false, conversation: false });
      button.pressed();
      button.released(40);
      same(log, ['press', 'release']);
    });

    await it('the conversation alone is a plain tap button', async () => {
      const { button, log } = harness({ talk: false });
      expect(button.holds).toBe(false);
      expect(button.face).toBe('conversation');
      button.activated();
      same(log, ['start']);
    });

    await it('nothing offered: no button', async () => {
      const { button } = harness({ talk: false, conversation: false });
      expect(button.offered).toBe(false);
      expect(button.face).toBe(null);
      button.pressed();
      expect(button.pressing).toBe(false);
    });
  });
}
