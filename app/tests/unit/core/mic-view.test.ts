/** The push-to-talk button mapping: dictation state in, mode out, no widget. */

import { describe, expect, it } from '@gjsify/unit';
import { conversationView, micView, type PushToTalkState } from '@lotsman/core';

const idle: PushToTalkState = { kind: 'idle' };
const view = (dictation: PushToTalkState) => micView({ dictation });

export default async function run(): Promise<void> {
  await describe('microphone button mode', async () => {
    await it('idle, hold and busy are the only modes: no undecided gesture to guess', async () => {
      expect(view(idle).mode).toBe('idle');
      expect(view({ kind: 'recording', held: true }).mode).toBe('hold');
      // A press that may still be a tap looks like the button at rest.
      expect(JSON.stringify(view({ kind: 'recording', held: false }))).toBe(JSON.stringify(view(idle)));
      expect(view({ kind: 'transcribing' }).mode).toBe('busy');
      expect(view({ kind: 'installing' }).mode).toBe('busy');
    });

    await it('a hold has its own icon and label, different from idle', async () => {
      const hold = view({ kind: 'recording', held: true });
      const atRest = view(idle);
      expect(hold.icon === atRest.icon).toBe(false);
      expect(hold.label === atRest.label).toBe(false);
    });

    await it('every mode has a different accessible label', async () => {
      const labels = [
        view(idle),
        view({ kind: 'recording', held: true }),
        view({ kind: 'transcribing' }),
      ].map((v) => v.label);
      expect(new Set(labels).size).toBe(labels.length);
    });
  });

  await describe('conversation view', async () => {
    await it('says so as long as a service hears', async () => {
      const line = (partial: string, busy = false) =>
        conversationView({ kind: 'listening', partial }, busy, 'ElevenLabs')?.status;
      expect(line('')).toBe('ElevenLabs listens…');
      expect(line('Mach das')).toBe('☁ Mach das');
      expect(line('', true)).toBe('☁ Thinking… keep talking.');
      expect(conversationView({ kind: 'listening', partial: 'Mach' }, false)?.status).toBe('Mach');
    });
    await it('has no view outside a conversation', async () => {
      expect(conversationView({ kind: 'idle' }, false)).toBe(null);
      expect(conversationView({ kind: 'ended', reason: 'tap' }, false)).toBe(null);
    });

    await it('is there at once while the conversation starts, calm and without a level', async () => {
      const starting = conversationView({ kind: 'starting' }, false);
      expect(starting?.phase).toBe('preparing');
      expect(starting?.showLevel).toBe(false);
      expect((starting?.status ?? '') !== '').toBe(true);
    });

    await it('does not say it listens, or to speak, over a capture that delivered nothing', async () => {
      const reopening = conversationView({ kind: 'starting', reopening: true }, false);
      expect(reopening?.phase).toBe('preparing');
      expect(reopening?.showLevel).toBe(false);
      expect(reopening?.status).toBe('No sound. Opening again…');
    });

    await it('listening, thinking while the agent works, speaking without a level', async () => {
      expect(conversationView({ kind: 'listening', partial: '' }, false)?.phase).toBe('listening');
      expect(conversationView({ kind: 'listening', partial: '' }, true)?.phase).toBe('thinking');
      expect(conversationView({ kind: 'listening', partial: '' }, true)?.showLevel).toBe(true);
      const speaking = conversationView({ kind: 'speaking' }, true);
      expect(speaking?.phase).toBe('speaking');
      expect(speaking?.showLevel).toBe(false);
    });

    await it('shows the ending warning only while the state carries one', async () => {
      const warned = conversationView({ kind: 'listening', partial: '', endsIn: 4 }, false);
      expect(warned?.endsIn).toBe(4);
      expect(conversationView({ kind: 'listening', partial: '' }, false)?.endsIn).toBe(undefined);
    });

    await it('every fixed line fits the one-line slot of a 360 px entry', async () => {
      // The slot is the entry's placeholder: one line between two buttons, no room to wrap.
      const lines = [
        conversationView({ kind: 'starting' }, false),
        conversationView({ kind: 'starting', reopening: true }, false),
        conversationView({ kind: 'installing' }, false),
        conversationView({ kind: 'installing', percent: 100 }, false),
        conversationView({ kind: 'listening', partial: '' }, false),
        conversationView({ kind: 'listening', partial: '' }, true),
        conversationView({ kind: 'listening', partial: '', endsIn: 5 }, false),
        conversationView({ kind: 'speaking' }, true),
      ];
      for (const line of lines) {
        expect((line?.status ?? '').length > 0).toBe(true);
        expect((line?.status ?? '').length <= 30).toBe(true);
      }
    });

    await it('shows what is being said as the status', async () => {
      expect(conversationView({ kind: 'listening', partial: 'hallo' }, false)?.status).toBe('hallo');
    });
  });
}
