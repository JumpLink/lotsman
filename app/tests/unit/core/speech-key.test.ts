/** Getting a key (ADR 0069): what it must be allowed to do, and what a vendor's answer says about it. */
import { describe, expect, it } from '@gjsify/unit';
import { elevenLabsProblem, KEY_CHECKS, KEY_PAGES, keyNeeds, keyVerdict } from '@lotsman/core';

const HEARING = { hearing: true, voice: false };
const VOICE = { hearing: false, voice: true };
const BOTH = { hearing: true, voice: true };

export default async () => {
  await describe('a key for a speech service', async () => {
    await it('is made on a page without anything of the person in its address', async () => {
      for (const address of [...Object.values(KEY_PAGES), ...Object.values(KEY_CHECKS)]) {
        const url = new URL(address);
        expect(url.protocol).toBe('https:');
        expect(url.username + url.password + url.hash).toBe('');
        expect(/project|org|workspace/i.test(url.pathname + url.search)).toBe(false);
      }
    });

    await it('is asked for what is chosen and no more', async () => {
      expect(/Speech to text/.test(keyNeeds('elbic', HEARING))).toBe(true);
      expect(/no permissions/.test(keyNeeds('mistral', BOTH))).toBe(true);
      const named = (use: typeof BOTH) =>
        ['Speech to Text', 'Text to Speech', 'Voices'].filter((one) =>
          keyNeeds('elevenlabs', use).includes(one),
        );
      expect(named(HEARING)).toStrictEqual(['Speech to Text']);
      expect(named(VOICE)).toStrictEqual(['Text to Speech', 'Voices']);
      expect(named(BOTH)).toStrictEqual(['Speech to Text', 'Text to Speech', 'Voices']);
    });

    await it('is good when the service only refuses it the list', async () => {
      const elbic = '{"error":"x","error_code":"PERMISSION_DENIED","code":403}';
      expect(keyVerdict('elbic', HEARING, 403, elbic)).toBe('works');
      const old = '{"detail":{"status":"missing_permissions"}}';
      const now = '{"detail":{"code":"insufficient_permissions","type":"authorization_error"}}';
      expect(keyVerdict('elevenlabs', HEARING, 401, old)).toBe('works');
      expect(keyVerdict('elevenlabs', HEARING, 403, now)).toBe('works');
      // Choosing a voice needs the list.
      expect(keyVerdict('elevenlabs', VOICE, 401, old)).toBe('no-voices');
      expect(keyVerdict('elevenlabs', BOTH, 403, now)).toBe('no-voices');
      expect(/does not allow/.test(elevenLabsProblem(403, now).message)).toBe(true);
    });

    await it('is refused only when the service does not know it', async () => {
      const unknown = '{"error":"Invalid API key","error_code":"UNAUTHORIZED","code":401}';
      for (const vendor of ['elbic', 'mistral', 'elevenlabs'] as const) {
        expect(keyVerdict(vendor, HEARING, 200)).toBe('works');
        expect(keyVerdict(vendor, HEARING, 401, unknown)).toBe('refused');
        expect(keyVerdict(vendor, HEARING, 403)).toBe('refused');
        // Nothing is known about the key then.
        for (const status of [404, 429, 500, 503])
          expect(keyVerdict(vendor, HEARING, status)).toBe('unreachable');
      }
    });
  });
};
