/** The microphone button and conversation view mapping: states in, mode out, no widget. */

import { describe, expect, it } from '@gjsify/unit';
import { conversationView, micView, type HandsFreeState, type PushToTalkState } from '@lotsman/core';

const idle: PushToTalkState = { kind: 'idle' };
const view = (dictation: PushToTalkState, conversation: HandsFreeState | null, pressed = false) =>
  micView({ dictation, conversation, pressed });

export default async function run(): Promise<void> {
  await describe('microphone button mode', async () => {
    await it('is pressed the moment the button is down and nothing else is going on', async () => {
      expect(view(idle, null, true).mode).toBe('pressed');
      expect(view(idle, null, false).mode).toBe('idle');
    });

    await it('a hold is dictation, a conversation has its own mode, icon and label', async () => {
      const hold = view({ kind: 'recording' }, null);
      const talk = view(idle, { kind: 'listening', partial: '' });
      expect(hold.mode).toBe('hold');
      expect(talk.mode).toBe('conversation');
      expect(hold.icon === talk.icon).toBe(false);
      expect(hold.label === talk.label).toBe(false);
    });

    await it('speaking shows the speaker, not the microphone; working is neutral', async () => {
      const speaking = view(idle, { kind: 'speaking' });
      expect(speaking.mode).toBe('speaking');
      expect(speaking.icon).toBe('audio-speakers-symbolic');
      expect(view({ kind: 'transcribing' }, null).mode).toBe('busy');
      expect(view(idle, { kind: 'installing' }).mode).toBe('busy');
    });

    await it('every mode has a different accessible label', async () => {
      const labels = [
        view(idle, null),
        view(idle, null, true),
        view({ kind: 'recording' }, null),
        view(idle, { kind: 'listening', partial: '' }),
        view(idle, { kind: 'speaking' }),
        view({ kind: 'transcribing' }, null),
      ].map((v) => v.label);
      expect(new Set(labels).size).toBe(labels.length);
    });
  });

  await describe('conversation view', async () => {
    await it('has no view outside a conversation', async () => {
      expect(conversationView({ kind: 'idle' }, false)).toBe(null);
      expect(conversationView({ kind: 'ended', reason: 'tap' }, false)).toBe(null);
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

    await it('shows what is being said as the status', async () => {
      expect(conversationView({ kind: 'listening', partial: 'hallo' }, false)?.status).toBe('hallo');
    });
  });
}
