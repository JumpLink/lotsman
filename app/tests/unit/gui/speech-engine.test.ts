/** Engine selection: the real `@gjsify/speech-synthesis` when it has a voice, else a reason. Silent fakes only. */
import { describe, expect, it } from '@gjsify/unit';

import { realSpeech, type SynthesisModule } from '../../../src/frontends/gui/speech-engine.ts';
import { FakeVoiceSetup, appSpeechFromHook } from '../../../src/frontends/gui/speech-hook.ts';

function fakeModule(voices: number, withSetup = false): SynthesisModule {
  return {
    speechSynthesis: {
      speak() {},
      cancel() {},
      speaking: false,
      getVoices: () => Array.from({ length: voices }, () => ({})),
    },
    SpeechSynthesisUtterance: class {
      constructor(readonly text: string) {}
    },
    ...(withSetup ? { voiceSetup: new FakeVoiceSetup(0) } : {}),
  };
}

export default async () => {
  await describe('realSpeech', async () => {
    await it('is unavailable with a reason when the package is missing', async () => {
      const result = await realSpeech(async () => {
        throw new Error('Cannot find module');
      });
      expect(result.engine).toBe(undefined);
      expect(typeof result.unavailable).toBe('string');
    });

    await it('is unavailable when the engine lists no voice', async () => {
      const result = await realSpeech(async () => fakeModule(0));
      expect(result.engine).toBe(undefined);
      expect(typeof result.unavailable).toBe('string');
    });

    await it('uses the engine when it lists a voice', async () => {
      const result = await realSpeech(async () => fakeModule(1));
      expect(result.engine).not.toBe(undefined);
      expect(result.engine!.utterance('Hallo').text).toBe('Hallo');
    });

    await it("passes the engine's own voice setup on", async () => {
      const result = await realSpeech(async () => fakeModule(0, true));
      expect(result.setup).not.toBe(undefined);
      expect(result.unavailable).toBe(undefined);
    });
  });

  await describe('appSpeechFromHook', async () => {
    await it('offers nothing when off', async () => {
      expect(appSpeechFromHook(false, undefined)).toBe(undefined);
    });
    await it('offers the toggle insensitive for "unavailable"', async () => {
      const result = appSpeechFromHook(false, 'unavailable');
      expect(result?.engine).toBe(undefined);
      expect(typeof result?.unavailable).toBe('string');
    });
    await it('needs a fake download for "download"', async () => {
      const result = appSpeechFromHook(false, 'download');
      expect(result?.setup instanceof FakeVoiceSetup).toBe(true);
      const availability = await result!.setup!.availability();
      expect(availability.kind).toBe('needs-voice');
    });
  });
};
