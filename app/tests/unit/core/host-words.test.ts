/**
 * What a person reads in an app that embeds the chat (ADR 0062) does not name Lotsman: they have never heard of it, and
 * may not have its command either. Read from the catalogue's template, which CI keeps in step with the sources.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { adapterOutcomeView, claudeSignInHint, failureNotice, piSignInHint } from '@lotsman/core';

/** Where the texts of an embedded chat are. What only Lotsman's own window shows is not in here. */
const IN_A_HOST = [
  /^packages\/widget\/src\//,
  /^packages\/core\/src\/(login|custom|limits)\//,
  /^packages\/core\/src\/agents\/(adapter-setup|claude|pi|server)\.ts/,
  /^packages\/core\/src\/(config-row|failure|first-run|limit-notice|model-policy|onboarding|turn|turn-failure)\.ts/,
];

interface Text {
  readonly at: readonly string[];
  readonly text: string;
}

function textsOf(template: string): Text[] {
  return template.split('\n\n').map((block) => ({
    at: [...block.matchAll(/^#: (.*)$/gm)].flatMap(([, refs]) => refs!.split(' ')),
    text: [...block.matchAll(/^(?:msgid(?:_plural)? )?"(.*)"$/gm)].map(([, part]) => part).join(''),
  }));
}

export default async () => {
  await describe('words in an app that embeds the chat', async () => {
    // The tests run in `app/`.
    const pot = join(process.cwd(), '..', 'packages', 'widget', 'po', 'lotsman.pot');

    await it('name no Lotsman, neither the app nor its command', () => {
      const texts = textsOf(readFileSync(pot, 'utf8'));
      const seen = texts.filter(({ at }) => at.some((ref) => IN_A_HOST.some((file) => file.test(ref))));
      expect(seen.length).toBeGreaterThan(300);
      expect(seen.filter(({ text }) => /lotsman/i.test(text)).map(({ text }) => text)).toStrictEqual([]);
    });

    await it('name the agent’s own login, and what to start again', () => {
      expect(claudeSignInHint()).toContain('`claude auth login`');
      expect(piSignInHint()).toContain('`pi auth login <id>`');
      expect(failureNotice('auth', { id: 'opencode' })?.command).toBe('opencode auth login');
      const done = adapterOutcomeView({ ok: true }, { label: 'Claude Code', command: 'npm' });
      expect(done.body).toBe('Start the app again to use Claude Code.');
    });
  });
};
