/**
 * The few words that are commands and not messages (ADR 0061, point 3): "Stopp" and "Warte". Lotsman
 * acts on them itself, at once and without the agent.
 *
 * **Only as the whole utterance.** "Stopp" is a command, "Stopp den Testlauf" is a message about a test
 * run. Fillers around the word do not change that ("Warte mal kurz", "Stopp bitte").
 *
 * **When both are said, it is the milder one**: "Halt, warte mal" waits, it does not end a turn.
 *
 * What a command does is the host's affair (`HandsFreeOptions.onCommand`); when one counts, and that
 * Lotsman's own voice never gives one, is `hands-free.ts`.
 *
 * Pure: no `gi://`, no clock.
 */

import { echoTokens, isEchoWhileSpeaking } from './echo-net.ts';
import { turnEnd, type TurnLanguage } from './turn-end.ts';

/** `stop`: be silent, or end the turn that runs. `wait`: be silent and give the person time. */
export type VoiceCommand = 'stop' | 'wait';

interface CommandWords {
  readonly stop: ReadonlySet<string>;
  readonly wait: ReadonlySet<string>;
  /** May stand beside a command word and mean nothing by themselves. */
  readonly fillers: ReadonlySet<string>;
  /** First words of a correction; more must follow. */
  readonly corrections: readonly (readonly string[])[];
}

const words = (list: string): ReadonlySet<string> => new Set(list.split(' '));

const COMMANDS: Readonly<Record<TurnLanguage, CommandWords>> = {
  de: {
    stop: words('stopp stop halt ruhe'),
    wait: words('warte moment sekunde augenblick'),
    fillers: words('bitte mal kurz jetzt noch eben einen eine nen ne kleinen'),
    corrections: [['nein'], ['nee'], ['halt'], ['ich', 'meinte'], ['ich', 'meine']],
  },
  en: {
    stop: words('stop quiet'),
    wait: words('wait hold moment second'),
    fillers: words('please now just a one on'),
    corrections: [['no'], ['i', 'meant'], ['i', 'mean']],
  },
};

const DEFAULT_LANGUAGES: readonly TurnLanguage[] = ['de', 'en'];
/** "Warte bitte noch einen Moment". */
const COMMAND_MAX_WORDS = 5;

/** The command `text` is as a whole, or `null` when it is something to send. */
export function voiceCommand(
  text: string,
  languages: readonly TurnLanguage[] = DEFAULT_LANGUAGES,
): VoiceCommand | null {
  const said = echoTokens(text);
  if (said.length === 0 || said.length > COMMAND_MAX_WORDS) return null;
  for (const language of languages) {
    const { stop, wait, fillers } = COMMANDS[language];
    if (!said.every((word) => stop.has(word) || wait.has(word) || fillers.has(word))) continue;
    if (said.some((word) => wait.has(word))) return 'wait';
    if (said.some((word) => stop.has(word))) return 'stop';
  }
  return null;
}

/**
 * Whether one of the command words in `text` was just said by Lotsman itself: then a microphone that
 * hears it may be hearing the voice. Asked per word, so "Im Moment laufen drei" leaves "Stopp" usable.
 * Part of a longer spoken word counts too: a recogniser makes "stopp" of "gestoppt".
 */
export function commandWasSpoken(text: string, spoken: readonly string[]): boolean {
  const said = spoken.flatMap(echoTokens);
  const commands = Object.values(COMMANDS);
  return echoTokens(text)
    .filter((word) => commands.some(({ stop, wait }) => stop.has(word) || wait.has(word)))
    .some((word) => said.some((other) => other.includes(word) || (other.length > 3 && word.includes(other))));
}

/**
 * The command somebody said over the voice, or `null`. The recogniser's text then starts with what the
 * echo canceller left of Lotsman's words, so only its end is the person: a command counts when all
 * before it repeats the voice, and the voice said none of its words itself.
 */
export function commandOverVoice(
  heard: string,
  spoken: readonly string[],
  languages: readonly TurnLanguage[] = DEFAULT_LANGUAGES,
): VoiceCommand | null {
  const raw = heard.split(/\s+/).filter((word) => word !== '');
  for (let length = Math.min(COMMAND_MAX_WORDS, raw.length); length > 0; length--) {
    const end = raw.slice(-length).join(' ');
    const command = voiceCommand(end, languages);
    if (command === null || commandWasSpoken(end, spoken)) continue;
    if (length === raw.length || isEchoWhileSpeaking(raw.slice(0, -length).join(' '), spoken)) return command;
  }
  return null;
}

/** The longest sound that can be `text` alone; a longer one has more words, not recognised yet. */
export function commandSoundMs(text: string): number {
  return 400 + 350 * echoTokens(text).length;
}

/**
 * Whether an utterance corrects what was said before ("Nein, die andere Sitzung"), so that it goes to
 * the agent now and not after the running turn. A bare answer ("Nein danke") corrects nothing.
 */
export function isCorrection(text: string, languages: readonly TurnLanguage[] = DEFAULT_LANGUAGES): boolean {
  const said = echoTokens(text);
  if (voiceCommand(text, languages) !== null || turnEnd(text, languages) === 'answer') return false;
  return languages.some((language) =>
    COMMANDS[language].corrections.some(
      (start) => said.length > start.length && start.every((word, index) => said[index] === word),
    ),
  );
}
