/**
 * What the staged main page (ADR 0061) shows in each state: German texts, invented sessions. A stage prop
 * for `probes/assistant-layout.ts`, not shipped and not in the catalogue.
 */

/** The nine moments the layout has to carry. `setup` and `no-mic` are the two ways speech can be missing. */
export const SCENES = [
  'rest',
  'listening',
  'thinking',
  'speaking',
  'work',
  'question',
  'setup',
  'no-mic',
  'offline',
] as const;
export type SceneName = (typeof SCENES)[number];

export type SessionState = 'running' | 'waiting' | 'done' | 'unknown';

export interface StagedSession {
  /** Hashed for the avatar's colour, as a real session id is. */
  readonly id: string;
  readonly icon: string;
  readonly name: string;
  readonly state: SessionState;
  readonly word: string;
}

/** What the water in the talk control does. `wait` moves once a second, the two voices follow a level. */
export type Water = 'still' | 'wait' | 'hear' | 'speak' | 'grey';

export interface Scene {
  /** The state in one or two words, under the assistant's name; also what a screen reader is told. */
  readonly status: string;
  /** The person's last words; empty when nothing was said yet. */
  readonly heard: string;
  /** Lotsman's last words. */
  readonly said: string;
  /** Which of the two is the news and stands in large type. */
  readonly large: 'heard' | 'said';
  /** What a tap on the talk control does, in words: the visible label and the accessible name. */
  readonly tap: string;
  readonly water: Water;
  /** The small mark on the control: what the microphone does, or what is missing. */
  readonly mark: { readonly icon: string; readonly tone: 'open' | 'calm' | 'warn' };
  readonly sessions: readonly StagedSession[];
  /** A question of a session, answered by tap or by a closed spoken "ja" or "nein". */
  readonly question?: { readonly session: StagedSession; readonly text: string };
}

const TIDY: StagedSession = {
  id: 'ses_probe_tidy',
  icon: 'starred-symbolic',
  name: 'Fotos sortieren',
  state: 'running',
  word: 'arbeitet seit 4 Min.',
};
const SITE: StagedSession = {
  id: 'ses_probe_site',
  icon: 'applications-engineering-symbolic',
  name: 'Kontaktseite',
  state: 'done',
  word: 'fertig',
};
const TEST: StagedSession = {
  id: 'ses_probe_test',
  icon: 'applications-science-symbolic',
  name: 'Kalender testen',
  state: 'running',
  word: 'arbeitet seit 2 Min.',
};
const TEST_ASKS: StagedSession = { ...TEST, state: 'waiting', word: 'wartet auf dich' };
const asOf = (session: StagedSession): StagedSession => ({
  ...session,
  state: 'unknown',
  word: 'Stand 14:05',
});

const MIC = 'audio-input-microphone-symbolic';

export const SCENE: Record<SceneName, Scene> = {
  rest: {
    status: 'Bereit',
    heard: '',
    said: 'Guten Morgen! Zwei Aufgaben laufen, die Kontaktseite ist fertig.',
    large: 'said',
    tap: 'Tippen und sprechen',
    water: 'still',
    mark: { icon: MIC, tone: 'calm' },
    sessions: [TIDY, TEST, SITE],
  },
  listening: {
    status: 'Ich höre zu',
    heard: 'Wie weit ist die Kontaktseite, und',
    said: 'Guten Morgen! Zwei Aufgaben laufen, die Kontaktseite ist fertig.',
    large: 'heard',
    tap: 'Gespräch beenden',
    water: 'hear',
    mark: { icon: MIC, tone: 'open' },
    sessions: [TIDY, TEST, SITE],
  },
  thinking: {
    status: 'Einen Moment …',
    heard: 'Wie weit ist die Kontaktseite, und was fehlt noch?',
    said: '',
    large: 'heard',
    tap: 'Gespräch beenden',
    water: 'wait',
    mark: { icon: MIC, tone: 'open' },
    sessions: [TIDY, TEST, SITE],
  },
  speaking: {
    status: 'Ich spreche',
    heard: 'Wie weit ist die Kontaktseite, und was fehlt noch?',
    said: 'Die Kontaktseite ist fertig. Es fehlt nur noch dein Blick auf das Formular.',
    large: 'said',
    tap: 'Unterbrechen',
    water: 'speak',
    mark: { icon: MIC, tone: 'open' },
    sessions: [TIDY, TEST, SITE],
  },
  work: {
    status: 'Zwei Aufgaben laufen',
    heard: 'Teste bitte den Kalender.',
    said: 'Läuft. Ich sage dir Bescheid, wenn der Test fertig ist.',
    large: 'said',
    tap: 'Gespräch beenden',
    water: 'wait',
    mark: { icon: MIC, tone: 'open' },
    sessions: [TEST, TIDY, SITE],
  },
  question: {
    status: 'Eine Frage an dich',
    heard: '',
    said: '„Kalender testen“ fragt: Darf ich die Tests starten? Ja oder nein?',
    large: 'said',
    tap: 'Gespräch beenden',
    water: 'hear',
    mark: { icon: MIC, tone: 'open' },
    sessions: [TEST_ASKS, TIDY, SITE],
    question: { session: TEST_ASKS, text: 'Tests starten' },
  },
  setup: {
    status: 'Sprechen einrichten',
    heard: '',
    said: 'Zum Zuhören brauche ich noch ein Sprachmodell. Danach bleibt alles auf diesem Gerät.',
    large: 'said',
    tap: 'Modell laden, 68 MB',
    water: 'grey',
    mark: { icon: 'folder-download-symbolic', tone: 'calm' },
    sessions: [TIDY, TEST, SITE],
  },
  'no-mic': {
    status: 'Kein Mikrofon',
    heard: '',
    said: 'Ich finde kein Mikrofon. Du kannst mir schreiben oder eines anschließen.',
    large: 'said',
    tap: 'Noch einmal suchen',
    water: 'grey',
    mark: { icon: 'microphone-disabled-symbolic', tone: 'warn' },
    sessions: [TIDY, TEST, SITE],
  },
  offline: {
    status: 'Rechner nicht erreichbar',
    heard: '',
    said: 'Ich erreiche deinen Rechner gerade nicht. Ich versuche es weiter.',
    large: 'said',
    tap: 'Jetzt verbinden',
    water: 'grey',
    mark: { icon: 'network-offline-symbolic', tone: 'warn' },
    sessions: [asOf(TIDY), asOf(TEST), asOf(SITE)],
  },
};

/** The same moments in a host app's side panel: one conversation about that app's own things. */
export const PANEL_SCENE: Record<SceneName, Scene> = {
  ...SCENE,
  speaking: {
    ...SCENE.speaking,
    heard: 'Was fehlt noch für dieses Jahr?',
    said: 'Drei Belege haben noch keine Kategorie. Soll ich beim ersten anfangen?',
  },
};
