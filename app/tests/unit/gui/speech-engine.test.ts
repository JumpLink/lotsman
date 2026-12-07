/** Engine selection: the real `@gjsify/speech-synthesis` when it has a voice, else a reason. Silent fakes only. */
import { describe, expect, it } from '@gjsify/unit';

import {
  gjsifyVoiceSetup,
  realSpeech,
  type SynthesisModule,
  type SynthesisPackage,
} from '../../../src/frontends/gui/speech-engine.ts';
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

interface PackageState {
  helper?: boolean;
  local?: string;
  spiel?: boolean;
  installOk?: boolean;
}

function fakePackage(state: PackageState): SynthesisPackage & { installs: number } {
  const pkg = {
    installs: 0,
    findSherpaHelper: () => (state.helper ? '/fake/gjsify-sherpa-tts' : null),
    synthesisModelAvailability: () => state.local ?? 'downloadable',
    installSynthesisModel: async (options: {
      onProgress?: (p: { received: number; total: number }) => void;
      signal?: AbortSignal;
    }) => {
      pkg.installs += 1;
      options.onProgress?.({ received: 50, total: 100 });
      return state.installOk ?? true;
    },
    hasSpeechSynthesisBackend: async () => state.spiel ?? false,
    describeSpeechSynthesisBackend: async () => 'none (absent): no libspiel',
    DEFAULT_SYNTHESIS_MODEL: 'piper-fake',
    SYNTHESIS_MODELS: [{ id: 'piper-fake', voiceName: 'Fake', files: [{ bytes: 60 }, { bytes: 40 }] }],
  };
  return pkg;
}

export default async () => {
  await describe('gjsifyVoiceSetup', async () => {
    await it('is ready with the helper and the local voice, without asking Spiel', async () => {
      let asked = false;
      const pkg = fakePackage({ helper: true, local: 'available' });
      pkg.hasSpeechSynthesisBackend = async () => {
        asked = true;
        return false;
      };
      expect((await gjsifyVoiceSetup(pkg).availability()).kind).toBe('ready');
      expect(asked).toBe(false);
    });

    await it('is ready through Spiel without a local voice', async () => {
      const setup = gjsifyVoiceSetup(fakePackage({ helper: false, spiel: true }));
      expect((await setup.availability()).kind).toBe('ready');
    });

    await it('names the one download the local voice needs', async () => {
      const availability = await gjsifyVoiceSetup(fakePackage({ helper: true })).availability();
      expect(availability.kind).toBe('needs-voice');
      if (availability.kind === 'needs-voice') {
        expect(availability.voice).toBe('Fake');
        expect(availability.bytes).toBe(100);
      }
    });

    await it("is unavailable with the package's reason without helper and Spiel", async () => {
      const availability = await gjsifyVoiceSetup(fakePackage({ helper: false })).availability();
      expect(availability.kind).toBe('unavailable');
      if (availability.kind === 'unavailable') expect(availability.reason).toBe('none (absent): no libspiel');
    });

    await it('reports progress and rejects a failed download', async () => {
      const seen: Array<{ done: number; total: number | null }> = [];
      const ok = fakePackage({ helper: true });
      await gjsifyVoiceSetup(ok).install((p) => seen.push(p));
      expect(seen[0]).toStrictEqual({ done: 50, total: 100 });
      let failed = false;
      await gjsifyVoiceSetup(fakePackage({ helper: true, installOk: false }))
        .install(() => {})
        .catch(() => (failed = true));
      expect(failed).toBe(true);
    });

    await it('rejects with an AbortError when the signal aborted', async () => {
      const abort = new AbortController();
      abort.abort();
      let name = '';
      await gjsifyVoiceSetup(fakePackage({ helper: true, installOk: false }))
        .install(() => {}, abort.signal)
        .catch((error: Error) => (name = error.name));
      expect(name).toBe('AbortError');
    });
  });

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
