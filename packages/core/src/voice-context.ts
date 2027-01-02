/**
 * What the agent is told, per turn, while a hands-free conversation is on (ADR 0010, point 2).
 *
 * It is sent in front of the person's words in `session/prompt` and never recorded as their message,
 * and it does not touch the agent's own mode option (ADR 0013): a conversation is a surface, not a mode.
 * It is for the agent, so it is English; the agent answers in the language the person speaks.
 */

import { ELEVENLABS_TAGS, voiceTagContext, VOXTRAL_TAGS, type VoiceTags } from './voice-tags.ts';

export const VOICE_TURN_CONTEXT = [
  'This message was spoken aloud and your reply will be read aloud by a voice.',
  'Answer in the language the person speaks, in plain spoken sentences.',
  'Begin with the answer itself and keep it to one or two short sentences; say more only when asked to.',
  'Use no markdown, no lists, no tables and no code in the reply: say the point instead of showing it.',
  'Before work that takes a while, say in one short sentence what you are about to do (for example "Ich prüfe das kurz."), then do it.',
  'Files, commands and results stay on screen; mention them only briefly.',
].join(' ');

/** What the agent is told for a voice that knows `tags`; `null` for one that only reads. */
export const voiceTurnContext = (tags: VoiceTags | null): string =>
  tags ? `${VOICE_TURN_CONTEXT} ${voiceTagContext(tags)}` : VOICE_TURN_CONTEXT;

const EVERY_CONTEXT = [ELEVENLABS_TAGS, VOXTRAL_TAGS, null].map(voiceTurnContext);

/**
 * The voice context in what a paired device sends with a message, in this computer's own words: a device says which
 * of them holds, and cannot add a sentence of its own. `null`: none, or one of another version of Lotsman.
 */
export const voiceContextIn = (context: unknown): string | null =>
  typeof context === 'string' ? (EVERY_CONTEXT.find((one) => context.includes(one)) ?? null) : null;

/** `text` with the voice context in front of it when a conversation is on. */
export function withVoiceContext(on: boolean, text: string): string {
  return on ? `${VOICE_TURN_CONTEXT}\n\n${text}` : text;
}
