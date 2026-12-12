/**
 * The power-key hold over push to talk: down, up, cancel, and the orderings a shell can produce.
 * A recording target stands in for the surface; nothing records or plays sound.
 */

import { describe, expect, it } from '@gjsify/unit';
import { holdGesture, pushToTalk, type PcmAudio, type Recorder, type Transcriber } from '@lotsman/core';

function target() {
  const calls: string[] = [];
  return {
    calls,
    press: () => void calls.push('press'),
    release: () => void calls.push('release'),
    cancel: () => void calls.push('cancel'),
  };
}

export default async function run(): Promise<void> {
  await describe('the hold gesture', async () => {
    await it('presses on down and releases on up', async () => {
      const g = holdGesture();
      const t = target();
      g.attach(t);
      g.hold(true, false);
      expect(g.held).toBe(true);
      g.hold(false, false);
      expect(g.held).toBe(false);
      expect(t.calls.join()).toBe('press,release');
    });

    await it('ignores a duplicate down and a duplicate up', async () => {
      const g = holdGesture();
      const t = target();
      g.attach(t);
      g.hold(true, false);
      g.hold(true, false);
      g.hold(false, false);
      g.hold(false, false);
      expect(t.calls.join()).toBe('press,release');
    });

    await it('ignores an up with no down', async () => {
      const g = holdGesture();
      const t = target();
      g.attach(t);
      g.hold(false, false);
      expect(t.calls.length).toBe(0);
    });

    await it('cancels a running hold, and a later up does nothing', async () => {
      const g = holdGesture();
      const t = target();
      g.attach(t);
      g.hold(true, false);
      g.cancel();
      g.hold(false, false);
      expect(t.calls.join()).toBe('press,cancel');
      expect(g.held).toBe(false);
    });

    await it('ignores a cancel after the up and a cancel with no hold', async () => {
      const g = holdGesture();
      const t = target();
      g.attach(t);
      g.cancel();
      g.hold(true, false);
      g.hold(false, false);
      g.cancel();
      expect(t.calls.join()).toBe('press,release');
    });

    await it('starts a fresh hold after a finished one', async () => {
      const g = holdGesture();
      const t = target();
      g.attach(t);
      g.hold(true, false);
      g.cancel();
      g.hold(true, false);
      g.hold(false, false);
      expect(t.calls.join()).toBe('press,cancel,press,release');
    });

    await it('replays a hold that began before the surface attached', async () => {
      const g = holdGesture();
      g.hold(true, false);
      const t = target();
      g.attach(t);
      expect(t.calls.join()).toBe('press');
      g.hold(false, false);
      expect(t.calls.join()).toBe('press,release');
    });

    await it('drops a hold released or cancelled before the surface attached', async () => {
      const g = holdGesture();
      g.hold(true, false);
      g.hold(false, false);
      g.hold(true, false);
      g.cancel();
      const t = target();
      g.attach(t);
      expect(t.calls.length).toBe(0);
    });

    await it('remembers locked for the hold it began with, and only while held', async () => {
      const g = holdGesture();
      g.attach(target());
      expect(g.locked).toBe(false);
      g.hold(true, true);
      expect(g.locked).toBe(true);
      g.hold(true, false);
      expect(g.locked).toBe(true);
      g.hold(false, false);
      expect(g.locked).toBe(false);
    });

    await it('drives push to talk: the text is handed over, never sent, and a cancel inserts nothing', async () => {
      const audio: PcmAudio = { samples: new Float32Array(8000), sampleRate: 16000 };
      const recorder: Recorder = { start: async () => {}, stop: async () => audio, cancel: () => {} };
      const transcriber: Transcriber = {
        availability: async () => ({ kind: 'ready', local: true }),
        transcribe: async () => ({ text: 'hallo', language: 'de-DE', engine: 'fake' }),
      };
      const got: string[] = [];
      const ptt = pushToTalk({ recorder, transcriber, voice: 'local-only', onText: (t) => got.push(t) });
      await ptt.refresh();
      const g = holdGesture();
      let released: Promise<void> = Promise.resolve();
      g.attach({
        press: () => ptt.press(),
        release: () => (released = ptt.release()),
        cancel: () => ptt.cancel(),
      });

      g.hold(true, true);
      g.cancel();
      expect(ptt.state.kind).toBe('cancelled');
      expect(got.length).toBe(0);

      g.hold(true, true);
      g.hold(false, true);
      await released;
      expect(got.join()).toBe('hallo');
    });
  });
}
