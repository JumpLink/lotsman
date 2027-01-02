/**
 * What a person chose, kept between runs: which agent to start, and how `lotsman listen` puts a question
 * on the desktop (`channel.desktop.mode`).
 *
 * **No secret can live here, by construction.** `parseSettings` is an allowlist — `version`, `agent`
 * (an `id` and a `source`) and `channel.desktop.mode` — so a `token`, `apiKey` or `password` is rejected as an
 * unknown field (and named as secret-looking, so the message says why). lotsman stores no credential
 * (AGENTS.md § Privacy); a setting is a preference, and the file is `derived`: choosing again
 * recreates it.
 *
 * **A bad file never stops startup.** `readSettings` returns the defaults plus a `problem` the caller
 * reports; only a write that fails throws, because that one is a person's explicit action.
 *
 * **A file lotsman could not read is never destroyed by a save.** `readSettings` also says what kind of
 * problem it was, and `saveDecision` turns that into one of three answers: write, move the old file to
 * `settings.json.bak` first, or refuse (a newer lotsman wrote it, or it could not be read at all — in both
 * cases lotsman does not know what is in it). `saveSettings` is the one writer that applies it.
 *
 * `AgentChoice` names a launcher id *and* a source, so "the bundled opencode" and "my opencode" are two
 * different choices: they keep separate logins and histories (`core/agents/isolation.ts`). The choice
 * itself, and `describeChoice`, are in `@lotsman/core` with the resolution that reads them; this file is
 * only the file it is kept in.
 */

import type { AgentCallLimits } from './agent-calls.ts';
import { chmodSync, readFileSync, renameSync } from 'node:fs';

import {
  AGENT_UPDATE_MODES,
  DEFAULT_AGENT_UPDATES,
  type AgentUpdateMode,
  CHANNEL_NAMES,
  MIN_CONTEXT_LIMIT,
  parseAgentAccounts,
  parseContextLimit,
  parseNewSessionMemory,
  parsePermissionMode,
  isSetupCommand,
  isSpeechProvider,
  LOCAL_SPEECH,
  DEFAULT_PATIENCE,
  isPatience,
  type Patience,
  type AgentAccounts,
  type AgentChoice,
  isHearingVendor,
  type HearingSettings,
  type HearingVendor,
  type SpeechProviderSettings,
  type ChannelName,
  type NewSessionMemory,
  type PermissionMode,
  DEFAULT_NAMING,
  parseNamingSetting,
  type NamingSetting,
} from '@lotsman/core';

import { writePrivateFile } from './private-file.ts';
import { DEFAULT_MEMORY_AGENT, parseMemoryAgent, type MemoryAgentSetting } from './memory-agent.ts';
import { parseGlobalMcp, type GlobalMcpEntry } from './global-mcp.ts';
import { DEFAULT_QUIET_HOURS, isQuietHours, type QuietHours } from './voice-notices.ts';

/**
 * How the desktop channel asks: `notification` (a notification whose buttons answer or open the dialog)
 * or `dialog` (the answer window opens as soon as a question arrives). `listen` reads it per question, so
 * a change needs no restart.
 */
export type DesktopMode = 'notification' | 'dialog';

export const DESKTOP_MODES: readonly DesktopMode[] = ['notification', 'dialog'];

export const DEFAULT_DESKTOP_MODE: DesktopMode = 'notification';

export interface ChannelSettings {
  readonly desktop: { readonly mode: DesktopMode };
  /** Which channels `listen` asks on. Absent: the desktop only. Read at start, so a change needs a restart. */
  readonly active?: readonly ChannelName[];
}

export const DEFAULT_ACTIVE_CHANNELS: readonly ChannelName[] = ['desktop'];

export interface Settings {
  readonly version: 1;
  readonly agent: AgentChoice | null;
  /** Absent: every channel on its default. */
  readonly channel?: ChannelSettings;
  /** Whether sessions get Lotsman's own tool server (`lotsman mcp`, ADR 0011). Absent: on. */
  readonly ownMcp?: boolean;
  /**
   * Whether an agent's sessions also start the servers from its own files, by agent id (ADR 0052 point 8).
   * Absent: they do. Not `ownMcp`, which is Lotsman's own server.
   */
  readonly agentMcp?: Readonly<Record<string, boolean>>;
  /** The person's own MCP servers, for every agent (ADR 0027). Credentials are in the keyring, never here. */
  readonly mcpServers?: readonly GlobalMcpEntry[];
  /**
   * The folder the person last chose for a new chat; a preference, not a secret. One an agent or the main
   * session named is never kept here. Absent: the usual resolution.
   */
  readonly lastCwd?: string;
  /** Where every new chat starts, when the person named one folder for it (ADR 0068). Absent: `lastCwd`. */
  readonly startFolder?: string;
  /** Those chosen before it, the newest first: where a new chat starts when `lastCwd` is gone. */
  readonly earlierCwds?: readonly string[];
  /**
   * Repositories, by their git folder, whose last new chat got a worktree of its own (ADR 0060): there the switch
   * in New Chat starts switched on.
   */
  readonly ownFolders?: readonly string[];
  /**
   * The setup command for a new worktree, by the repository's git folder (ADR 0060, point 17). **Typed by the person,
   * in New Chat or Preferences**: no tool, no paired device and no file of a repository gets here, and the session host
   * reads it only from this file.
   */
  readonly folderSetup?: Readonly<Record<string, string>>;
  /**
   * The worktree of an archived chat stays (ADR 0060, point 11). Absent: an hour after the archive its state is saved
   * and it is removed.
   */
  readonly keepArchivedFolders?: boolean;
  /**
   * After how many days untouched a chat goes into the archive by itself (ADR 0067), one of `AUTO_ARCHIVE_DAYS`.
   * Absent: `AUTO_ARCHIVE_DEFAULT`.
   */
  readonly autoArchiveDays?: AutoArchiveDays;
  /** How a new chat answers permission questions: the last choice, never a per-session grant. Absent: `manual`. */
  readonly permissionMode?: PermissionMode;
  /**
   * After a restart, sessions that ran in Auto go on in Auto without a question (ADR 0045). Only the person
   * switches it on: no tool, no action on the session bus and no paired device. Absent: they are asked.
   */
  readonly autoAfterRestart?: boolean;
  /** Whether the agent's answers are read aloud (ADR 0010 stage 1). Absent: off. */
  readonly readAloud?: boolean;
  /** The answers of a conversation are written, not spoken (ADR 0061, point 2.4). Absent: spoken. */
  readonly textOnly?: boolean;
  /** How the main session was shown last: its page for talking, or its text (ADR 0061, point 7). Absent: the page. */
  readonly mainFace?: MainFace;
  /**
   * Say once, after a conversation, what became of a session it left working (ADR 0061, point 2.2). Absent: a
   * notification only.
   */
  readonly speakPromised?: boolean;
  /** Offer a faster model when a conversation starts on a slow one (ADR 0069, point 9). Absent: it is offered. */
  readonly offerFastModel?: boolean;
  /** Short phrases while a conversation waits for the agent (ADR 0061, point 1.3). Absent: they are said. */
  readonly fillerWords?: boolean;
  /** When that is never said aloud, in whole hours. Absent: 22 to 7. */
  readonly quietHours?: QuietHours;
  /**
   * Whether a dictation is sent by itself after a short grace period (ADR 0010, point 9), or put
   * into the entry for review (`false`). Absent: sent.
   */
  readonly dictationAutoSend?: boolean;
  /** Silence in a conversation (agent idle, nothing queued) before it ends; 0 = never. Absent: 30. */
  readonly conversationIdleSeconds?: number;
  /**
   * The silence at which the recogniser ends one utterance, in ms; below 1200 is raised to 1200.
   * Absent: what `conversationPatience` says. The turn ends later, after that patience's grace.
   */
  readonly conversationEndOfTurnMs?: number;
  /** How long a conversation waits before it sends what was said (ADR 0010). Absent: `normal`. */
  readonly conversationPatience?: Patience;
  /**
   * The context limit per agent id, in tokens (ADR 0020): where the agent compacts on its own. Read
   * whenever an agent process starts. Absent, or an agent not named: the agent's default.
   */
  readonly contextLimits?: Readonly<Record<string, number>>;
  /**
   * Which engine reads answers aloud (ADR 0022): a server instead of the local voice. Absent: the local
   * voice. The API key a hosted provider needs is in the keyring, never here.
   */
  readonly speech?: SpeechProviderSettings;
  /** Who hears a conversation (ADR 0069); absent: this device. */
  readonly hearing?: HearingSettings;
  /**
   * What New chat starts on (ADR 0021 stage 1): the agent used last and, per agent, the model and
   * effort picked. A preference like `lastCwd`, never a grant. Absent: the default agent, its defaults.
   */
  readonly newChat?: NewSessionMemory;
  /**
   * The main session per profile id (ADR 0021 point 1); `default` when no profile applies. The desk
   * reads `roots`, `maxChildren` and `askBeforeStart`; `cwd` is its working folder. A preference, never a
   * grant: a root only spares the person a question on a start that is Manual anyway, and only while
   * `askBeforeStart` is on. Absent: no roots, two children, no question before a start.
   */
  readonly mainSession?: Readonly<Record<string, MainSessionSettings>>;
  /**
   * Agents talking to agents (ADR 0035 §5): `open` lets agents reach sessions outside their own
   * subtree; the rest are the loop limits. Absent keys take `DEFAULT_AGENT_CALLS`. Display and limits
   * only: never a grant (guardrail 1).
   */
  readonly agentCalls?: Partial<AgentCallLimits>;
  /** Which agent names a session its own agent did not name (ADR 0039). Absent: `DEFAULT_NAMING`. */
  readonly naming?: NamingSetting;
  /** The agent that looks for the cause of low memory (ADR 0053). Absent: `DEFAULT_MEMORY_AGENT`. */
  readonly memoryAgent?: MemoryAgentSetting;
  /** What Lotsman does about newer versions of the agents (ADR 0054). Absent: `DEFAULT_AGENT_UPDATES`. */
  readonly agentUpdates?: AgentUpdateMode;
  /**
   * Further accounts of an agent by agent id and account id (ADR 0056): a name and the agent's folder for it,
   * never a credential. Absent: every agent has its own login only.
   */
  readonly agentAccounts?: AgentAccounts;
  /**
   * Which sessions get the session tools (ADR 0023): `all` (every session, each with its own token),
   * `main` (only the main session, as ADR 0021 had it) or `off`. Absent: `all`.
   */
  readonly sessionTools?: SessionToolsScope;
}

export type SessionToolsScope = 'all' | 'main' | 'off';

export interface MainSessionSettings {
  readonly cwd?: string;
  readonly roots?: readonly string[];
  readonly maxChildren?: number;
  /** How deep the session tree may grow below a root session (ADR 0023). Absent: two levels. */
  readonly maxDepth?: number;
  /** Ask the person before the main session starts a session (ADR 0021, amendment 2026-12-09). Absent: no. */
  readonly askBeforeStart?: boolean;
}

/** The profile key `mainSession` uses when the window has no profile. */
export const DEFAULT_MAIN_SESSION_KEY = 'default';

export const SETTINGS_VERSION = 1;

export const DEFAULT_SETTINGS: Settings = { version: SETTINGS_VERSION, agent: null };

/**
 * What was wrong with a settings file. `newer-version`: a higher `version` number, so a newer lotsman wrote
 * it. `unreadable`: the file exists and could not be read. `invalid`: anything else — bad JSON, an unknown
 * or secret-looking key, a malformed choice, a version that is not a number above this one.
 */
export type SettingsProblemKind = 'newer-version' | 'invalid' | 'unreadable';

export type ParsedSettings =
  | { readonly settings: Settings }
  | { readonly problem: string; readonly kind: SettingsProblemKind };

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
const SECRET_LOOKING = /token|secret|password|passwd|credential|auth|api[-_]?key|key/i;

function unknownField(path: string, key: string): string {
  return SECRET_LOOKING.test(key)
    ? `unknown field "${path}${key}" — settings hold no credential, so a secret-looking field is never accepted`
    : `unknown field "${path}${key}"`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The settings in a file's text. Pure: a clear `problem` for anything this version does not know —
 * invalid JSON, an unknown version, an unknown field — never a throw.
 */
export function parseSettings(raw: string): ParsedSettings {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    return {
      problem: `not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
      kind: 'invalid',
    };
  }
  if (!isRecord(value)) return { problem: 'not a settings object', kind: 'invalid' };
  // A newer lotsman may also have added keys, so the kind is decided by the version alone; the message
  // still names whichever problem comes first.
  const version = value['version'];
  const kind: SettingsProblemKind =
    typeof version === 'number' && version > SETTINGS_VERSION ? 'newer-version' : 'invalid';
  for (const key of Object.keys(value)) {
    if (
      key !== 'version' &&
      key !== 'agent' &&
      key !== 'channel' &&
      key !== 'ownMcp' &&
      key !== 'agentMcp' &&
      key !== 'mcpServers' &&
      key !== 'lastCwd' &&
      key !== 'startFolder' &&
      key !== 'earlierCwds' &&
      key !== 'ownFolders' &&
      key !== 'folderSetup' &&
      key !== 'permissionMode' &&
      key !== 'autoAfterRestart' &&
      key !== 'keepArchivedFolders' &&
      key !== 'autoArchiveDays' &&
      key !== 'readAloud' &&
      key !== 'textOnly' &&
      key !== 'mainFace' &&
      key !== 'speakPromised' &&
      key !== 'offerFastModel' &&
      key !== 'fillerWords' &&
      key !== 'quietHours' &&
      key !== 'dictationAutoSend' &&
      // Written through 2026-12-09 (the voice button's remembered mode). Still accepted, so an
      // older file stays valid, and read by nothing: the button always starts as the microphone,
      // because "hands-free" now means a conversation runs, and the app must not listen at start.
      key !== 'voiceMode' &&
      key !== 'conversationIdleSeconds' &&
      key !== 'conversationEndOfTurnMs' &&
      key !== 'conversationPatience' &&
      key !== 'contextLimits' &&
      key !== 'speech' &&
      key !== 'hearing' &&
      key !== 'newChat' &&
      key !== 'mainSession' &&
      key !== 'agentCalls' &&
      key !== 'sessionTools' &&
      key !== 'naming' &&
      key !== 'memoryAgent' &&
      key !== 'agentUpdates' &&
      key !== 'agentAccounts'
    )
      return { problem: unknownField('', key), kind };
  }
  if (version !== SETTINGS_VERSION) {
    return {
      problem: `settings version ${JSON.stringify(version)} is not known (this Lotsman reads version ${SETTINGS_VERSION})`,
      kind,
    };
  }
  const channel = parseChannel(value['channel']);
  if (typeof channel === 'string') return { problem: channel, kind };
  const ownMcp = value['ownMcp'];
  if (ownMcp !== undefined && typeof ownMcp !== 'boolean')
    return { problem: '"ownMcp" must be true or false', kind };
  const agentMcp = value['agentMcp'];
  if (agentMcp !== undefined && !isSwitches(agentMcp))
    return { problem: '"agentMcp" must map agent ids to true or false', kind };
  const globalMcp = parseGlobalMcp(value['mcpServers'], true);
  if (typeof globalMcp === 'string') return { problem: globalMcp, kind };
  const lastCwd = value['lastCwd'];
  if (lastCwd !== undefined && (typeof lastCwd !== 'string' || !lastCwd.startsWith('/')))
    return { problem: '"lastCwd" must be an absolute path', kind };
  const startFolder = value['startFolder'];
  if (startFolder !== undefined && (typeof startFolder !== 'string' || !startFolder.startsWith('/')))
    return { problem: '"startFolder" must be an absolute path', kind };
  const earlierCwds = value['earlierCwds'];
  if (earlierCwds !== undefined && !isFolderList(earlierCwds))
    return { problem: '"earlierCwds" must be a list of absolute paths', kind };
  const ownFolders = value['ownFolders'];
  if (ownFolders !== undefined && !isFolderList(ownFolders))
    return { problem: '"ownFolders" must be a list of absolute paths', kind };
  const folderSetup = value['folderSetup'];
  if (folderSetup !== undefined && !isFolderSetup(folderSetup))
    return { problem: '"folderSetup" must map absolute paths to a command in one line', kind };
  const dictationAutoSend = value['dictationAutoSend'];
  if (dictationAutoSend !== undefined && typeof dictationAutoSend !== 'boolean')
    return { problem: '"dictationAutoSend" must be true or false', kind };
  const keepArchivedFolders = value['keepArchivedFolders'];
  if (keepArchivedFolders !== undefined && typeof keepArchivedFolders !== 'boolean')
    return { problem: '"keepArchivedFolders" must be true or false', kind };
  const autoArchiveDays = value['autoArchiveDays'];
  if (autoArchiveDays !== undefined && !isAutoArchiveDays(autoArchiveDays))
    return { problem: `"autoArchiveDays" must be one of: ${AUTO_ARCHIVE_DAYS.join(', ')}`, kind };
  const autoAfterRestart = value['autoAfterRestart'];
  if (autoAfterRestart !== undefined && typeof autoAfterRestart !== 'boolean')
    return { problem: '"autoAfterRestart" must be true or false', kind };
  const readAloud = value['readAloud'];
  if (readAloud !== undefined && typeof readAloud !== 'boolean')
    return { problem: '"readAloud" must be true or false', kind };
  const textOnly = value['textOnly'];
  if (textOnly !== undefined && typeof textOnly !== 'boolean')
    return { problem: '"textOnly" must be true or false', kind };
  const mainFace = value['mainFace'];
  if (mainFace !== undefined && mainFace !== 'talk' && mainFace !== 'text')
    return { problem: '"mainFace" must be "talk" or "text"', kind };
  const speakPromised = value['speakPromised'];
  if (speakPromised !== undefined && typeof speakPromised !== 'boolean')
    return { problem: '"speakPromised" must be true or false', kind };
  const offerFastModel = value['offerFastModel'];
  if (offerFastModel !== undefined && typeof offerFastModel !== 'boolean')
    return { problem: '"offerFastModel" must be true or false', kind };
  const fillerWords = value['fillerWords'];
  if (fillerWords !== undefined && typeof fillerWords !== 'boolean')
    return { problem: '"fillerWords" must be true or false', kind };
  const quietHours = value['quietHours'];
  if (quietHours !== undefined && !isQuietHours(quietHours))
    return { problem: '"quietHours" must be {"from": hour, "to": hour}, each 0 to 23', kind };
  const idle = value['conversationIdleSeconds'];
  if (idle !== undefined && (typeof idle !== 'number' || !Number.isFinite(idle) || idle < 0))
    return { problem: '"conversationIdleSeconds" must be a number of seconds, 0 or more', kind };
  const endOfTurn = value['conversationEndOfTurnMs'];
  if (
    endOfTurn !== undefined &&
    (typeof endOfTurn !== 'number' || !Number.isFinite(endOfTurn) || endOfTurn < 0)
  )
    return { problem: '"conversationEndOfTurnMs" must be a number of milliseconds', kind };
  const patience = value['conversationPatience'];
  if (patience !== undefined && !isPatience(patience))
    return { problem: '"conversationPatience" must be "short", "normal" or "long"', kind };
  const contextLimits = parseContextLimits(value['contextLimits']);
  if (typeof contextLimits === 'string') return { problem: contextLimits, kind };
  const speech = parseSpeech(value['speech']);
  if (typeof speech === 'string') return { problem: speech, kind };
  const hearing = parseHearing(value['hearing']);
  if (typeof hearing === 'string') return { problem: hearing, kind };
  const newChat = parseNewSessionMemory(value['newChat']);
  if (typeof newChat === 'string') return { problem: newChat, kind };
  const mainSession = parseMainSession(value['mainSession']);
  if (typeof mainSession === 'string') return { problem: mainSession, kind };
  const agentCalls = parseAgentCalls(value['agentCalls']);
  if (typeof agentCalls === 'string') return { problem: agentCalls, kind };
  const naming = value['naming'] === undefined ? undefined : parseNamingSetting(value['naming']);
  if (typeof naming === 'string') return { problem: naming, kind };
  const memoryAgent = value['memoryAgent'] === undefined ? undefined : parseMemoryAgent(value['memoryAgent']);
  if (typeof memoryAgent === 'string') return { problem: memoryAgent, kind };
  const agentUpdates = AGENT_UPDATE_MODES.find((mode) => mode === value['agentUpdates']);
  if (value['agentUpdates'] !== undefined && agentUpdates === undefined)
    return { problem: '"agentUpdates" must be "off", "tell" or "auto"', kind };
  const agentAccounts = parseAgentAccounts(value['agentAccounts']);
  if (typeof agentAccounts === 'string') return { problem: agentAccounts, kind };
  const sessionTools = value['sessionTools'];
  if (
    sessionTools !== undefined &&
    sessionTools !== 'all' &&
    sessionTools !== 'main' &&
    sessionTools !== 'off'
  )
    return { problem: '"sessionTools" must be "all", "main" or "off"', kind };
  const rawMode = value['permissionMode'];
  const permissionMode = parsePermissionMode(rawMode);
  if (rawMode !== undefined && permissionMode === null)
    return { problem: '"permissionMode" must be "manual" or "auto"', kind };
  const withChannel = (agent: AgentChoice | null): ParsedSettings => ({
    settings: {
      version: SETTINGS_VERSION,
      agent,
      ...(channel ? { channel } : {}),
      ...(ownMcp !== undefined ? { ownMcp } : {}),
      ...(agentMcp ? { agentMcp } : {}),
      ...(globalMcp ? { mcpServers: globalMcp } : {}),
      ...(typeof lastCwd === 'string' ? { lastCwd } : {}),
      ...(typeof startFolder === 'string' ? { startFolder } : {}),
      ...(earlierCwds?.length ? { earlierCwds } : {}),
      ...(ownFolders?.length ? { ownFolders } : {}),
      ...(folderSetup && Object.keys(folderSetup).length > 0 ? { folderSetup } : {}),
      ...(permissionMode ? { permissionMode } : {}),
      ...(autoAfterRestart !== undefined ? { autoAfterRestart } : {}),
      ...(keepArchivedFolders !== undefined ? { keepArchivedFolders } : {}),
      ...(autoArchiveDays !== undefined ? { autoArchiveDays } : {}),
      ...(readAloud !== undefined ? { readAloud } : {}),
      ...(textOnly !== undefined ? { textOnly } : {}),
      ...(mainFace !== undefined ? { mainFace } : {}),
      ...(speakPromised !== undefined ? { speakPromised } : {}),
      ...(offerFastModel !== undefined ? { offerFastModel } : {}),
      ...(fillerWords !== undefined ? { fillerWords } : {}),
      ...(quietHours !== undefined ? { quietHours } : {}),
      ...(dictationAutoSend !== undefined ? { dictationAutoSend } : {}),
      ...(idle !== undefined ? { conversationIdleSeconds: idle } : {}),
      ...(endOfTurn !== undefined ? { conversationEndOfTurnMs: endOfTurn } : {}),
      ...(patience !== undefined ? { conversationPatience: patience } : {}),
      ...(contextLimits ? { contextLimits } : {}),
      ...(speech ? { speech } : {}),
      ...(hearing ? { hearing } : {}),
      ...(newChat.agent || newChat.byAgent ? { newChat } : {}),
      ...(mainSession ? { mainSession } : {}),
      ...(agentCalls ? { agentCalls } : {}),
      ...(sessionTools !== undefined ? { sessionTools } : {}),
      ...(naming ? { naming } : {}),
      ...(memoryAgent ? { memoryAgent } : {}),
      ...(agentUpdates ? { agentUpdates } : {}),
      ...(agentAccounts ? { agentAccounts } : {}),
    },
  });
  const agent = value['agent'];
  if (agent === undefined || agent === null) return withChannel(null);
  if (!isRecord(agent)) {
    return { problem: '"agent" must be an object with an id and a source, or null', kind };
  }
  for (const key of Object.keys(agent)) {
    if (key !== 'id' && key !== 'source') return { problem: unknownField('agent.', key), kind };
  }
  const { id, source } = agent;
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    return { problem: '"agent.id" must be a launcher id such as "opencode" or "claude"', kind };
  }
  if (source !== 'host' && source !== 'bundled') {
    return { problem: '"agent.source" must be "host" or "bundled"', kind };
  }
  return withChannel({ id, source });
}

/** `contextLimits`: launcher ids to a limit each lotsman accepts (`parseContextLimit`). */
function parseContextLimits(value: unknown): Readonly<Record<string, number>> | null | string {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return '"contextLimits" must be an object of agent ids to token counts';
  const limits: Record<string, number> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!ID_PATTERN.test(id)) return `"contextLimits" key "${id}" is not a launcher id`;
    const tokens = parseContextLimit(raw);
    if (tokens === undefined || tokens === null)
      return `"contextLimits.${id}" must be a whole number of tokens, at least ${MIN_CONTEXT_LIMIT}`;
    limits[id] = tokens;
  }
  return Object.keys(limits).length > 0 ? limits : null;
}

/** `agentCalls` (ADR 0035 §5): a switch and two whole-number limits, 1 or more. */
function parseAgentCalls(value: unknown): Partial<AgentCallLimits> | null | string {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return '"agentCalls" must be an object';
  const out: { -readonly [K in keyof AgentCallLimits]?: AgentCallLimits[K] } = {};
  for (const [key, raw] of Object.entries(value)) {
    if (key === 'open') {
      if (typeof raw !== 'boolean') return '"agentCalls.open" must be true or false';
      out.open = raw;
    } else if (key === 'maxQueued') {
      // Dropped 2026-12-18: what waits is one message with no limit. An old settings file still loads.
    } else if (key === 'maxHops' || key === 'maxSendsPerMinute') {
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1)
        return `"agentCalls.${key}" must be a whole number, 1 or more`;
      out[key] = raw;
    } else return unknownField('agentCalls.', key);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** `mainSession`: per profile id, a folder, roots (absolute paths) and a child limit. */
function parseMainSession(value: unknown): Readonly<Record<string, MainSessionSettings>> | null | string {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return '"mainSession" must be an object of profile ids';
  const out: Record<string, MainSessionSettings> = {};
  for (const [id, raw] of Object.entries(value)) {
    if (!ID_PATTERN.test(id)) return `"mainSession" key "${id}" is not a profile id`;
    if (!isRecord(raw)) return `"mainSession.${id}" must be an object`;
    for (const key of Object.keys(raw)) {
      if (
        key !== 'cwd' &&
        key !== 'roots' &&
        key !== 'maxChildren' &&
        key !== 'maxDepth' &&
        key !== 'askBeforeStart'
      )
        return unknownField(`mainSession.${id}.`, key);
    }
    const { cwd, roots, maxChildren, maxDepth, askBeforeStart } = raw;
    if (
      maxDepth !== undefined &&
      (typeof maxDepth !== 'number' || !Number.isInteger(maxDepth) || maxDepth < 1)
    )
      return `"mainSession.${id}.maxDepth" must be a whole number, 1 or more`;
    if (askBeforeStart !== undefined && typeof askBeforeStart !== 'boolean')
      return `"mainSession.${id}.askBeforeStart" must be true or false`;
    if (cwd !== undefined && (typeof cwd !== 'string' || !cwd.startsWith('/')))
      return `"mainSession.${id}.cwd" must be an absolute path`;
    if (
      roots !== undefined &&
      (!Array.isArray(roots) || roots.some((root) => typeof root !== 'string' || !root.startsWith('/')))
    )
      return `"mainSession.${id}.roots" must be a list of absolute paths`;
    if (
      maxChildren !== undefined &&
      (typeof maxChildren !== 'number' || !Number.isInteger(maxChildren) || maxChildren < 0)
    )
      return `"mainSession.${id}.maxChildren" must be a whole number, 0 or more`;
    out[id] = {
      ...(typeof cwd === 'string' ? { cwd } : {}),
      ...(Array.isArray(roots) ? { roots: roots as string[] } : {}),
      ...(typeof maxChildren === 'number' ? { maxChildren } : {}),
      ...(typeof maxDepth === 'number' ? { maxDepth } : {}),
      ...(typeof askBeforeStart === 'boolean' ? { askBeforeStart } : {}),
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}

/** `speech`: a provider and its plain-text fields. A key field is unknown, so it is refused as secret-looking. */
function parseSpeech(value: unknown): SpeechProviderSettings | null | string {
  if (value === undefined || value === null) return null;
  if (!isRecord(value)) return '"speech" must be an object with a provider';
  for (const key of Object.keys(value)) {
    if (!['provider', 'url', 'voice', 'voiceName', 'model'].includes(key))
      return unknownField('speech.', key);
  }
  const { provider, url, voice, voiceName, model } = value;
  if (!isSpeechProvider(provider))
    return '"speech.provider" must be "local", "elevenlabs", "pocket" or "mistral"';
  for (const [name, field] of [
    ['url', url],
    ['voice', voice],
    ['voiceName', voiceName],
    ['model', model],
  ] as const) {
    if (field !== undefined && typeof field !== 'string') return `"speech.${name}" must be text`;
  }
  return {
    provider,
    ...(typeof url === 'string' && url !== '' ? { url } : {}),
    ...(typeof voice === 'string' && voice !== '' ? { voice } : {}),
    ...(typeof voiceName === 'string' && voiceName !== '' ? { voiceName } : {}),
    ...(typeof model === 'string' && model !== '' ? { model } : {}),
  };
}

/**
 * Written while the messenger existed (through 2026-12-20): `channel.messenger` and `messenger` in
 * `channel.active` are still accepted and dropped, so an older file stays valid — a file that fails to
 * parse is read as the defaults, and the next save would replace everything in it. Like `voiceMode`, they
 * are read by nothing.
 */
const LEGACY_CHANNEL_NAMES = ['messenger'];

/**
 * `channel` as it may appear in the file: absent, or an object with any of `desktop: {mode}` and `active`
 * (and the dropped `messenger`). A string is the problem.
 */
function parseChannel(channel: unknown): ChannelSettings | null | string {
  if (channel === undefined || channel === null) return null;
  if (!isRecord(channel)) return '"channel" must be an object';
  for (const key of Object.keys(channel)) {
    if (key !== 'desktop' && key !== 'active' && key !== 'messenger') return unknownField('channel.', key);
  }
  let mode: DesktopMode | undefined;
  const desktop = channel['desktop'];
  if (desktop !== undefined && desktop !== null) {
    if (!isRecord(desktop)) return '"channel.desktop" must be an object';
    for (const key of Object.keys(desktop)) {
      if (key !== 'mode') return unknownField('channel.desktop.', key);
    }
    const value = desktop['mode'];
    if (value !== undefined) {
      if (!DESKTOP_MODES.includes(value as DesktopMode)) {
        return `"channel.desktop.mode" must be one of ${DESKTOP_MODES.map((m) => `"${m}"`).join(', ')}`;
      }
      mode = value as DesktopMode;
    }
  }
  let active: ChannelName[] | undefined;
  const rawActive = channel['active'];
  if (rawActive !== undefined && rawActive !== null) {
    const valid =
      Array.isArray(rawActive) &&
      rawActive.every(
        (name) =>
          CHANNEL_NAMES.includes(name as ChannelName) || LEGACY_CHANNEL_NAMES.includes(name as string),
      );
    if (!valid) {
      return `"channel.active" must be a list of ${CHANNEL_NAMES.map((n) => `"${n}"`).join(', ')}`;
    }
    // A list that named only the dropped channel is as if it named none: the desktop, as by default.
    const kept = [...new Set(rawActive as string[])].filter((name): name is ChannelName =>
      CHANNEL_NAMES.includes(name as ChannelName),
    );
    active = kept.length > 0 ? kept : undefined;
  }
  if (mode === undefined && active === undefined) return null;
  return {
    desktop: { mode: mode ?? DEFAULT_DESKTOP_MODE },
    ...(active ? { active } : {}),
  };
}

/** The desktop mode a settings value means: its own, else the default. */
export function desktopMode(settings: Settings): DesktopMode {
  return settings.channel?.desktop.mode ?? DEFAULT_DESKTOP_MODE;
}

/**
 * `settings` with one part replaced and everything else kept — what both writers (the agent choice and the
 * desktop mode) save, so choosing one never resets the other.
 */
export function withAgent(settings: Settings, agent: AgentChoice | null): Settings {
  return { ...settings, agent };
}

function isSwitches(value: unknown): value is Record<string, boolean> {
  return isRecord(value) && Object.values(value).every((on) => typeof on === 'boolean');
}

/** `settings` with the switches over the agents' own servers replaced; one that is on is not written. */
export function withAgentMcp(settings: Settings, switches: Readonly<Record<string, boolean>>): Settings {
  const { agentMcp: _old, ...rest } = settings;
  const off = Object.fromEntries(Object.entries(switches).filter(([, on]) => !on));
  return Object.keys(off).length > 0 ? { ...rest, agentMcp: off } : rest;
}

/** `settings` with the global MCP server list replaced; empty removes the key. */
export function withGlobalMcp(settings: Settings, servers: readonly GlobalMcpEntry[]): Settings {
  const { mcpServers: _old, ...rest } = settings;
  return servers.length > 0 ? { ...rest, mcpServers: servers } : rest;
}

export function withPermissionMode(settings: Settings, permissionMode: PermissionMode): Settings {
  return { ...settings, permissionMode };
}

export function withDictationAutoSend(settings: Settings, dictationAutoSend: boolean): Settings {
  return { ...settings, dictationAutoSend };
}

export function withReadAloud(settings: Settings, readAloud: boolean): Settings {
  return { ...settings, readAloud };
}

export function withTextOnly(settings: Settings, textOnly: boolean): Settings {
  return { ...settings, textOnly };
}

export type MainFace = 'talk' | 'text';

export function withMainFace(settings: Settings, mainFace: MainFace): Settings {
  return { ...settings, mainFace };
}

/** What Preferences shows of the notices after a conversation. */
export interface PromisedNotices {
  readonly aloud: boolean;
  readonly quiet: QuietHours;
}

export function promisedNoticesSetting(settings: Settings): PromisedNotices {
  return { aloud: settings.speakPromised === true, quiet: settings.quietHours ?? DEFAULT_QUIET_HOURS };
}

export function withPromisedNotices(settings: Settings, { aloud, quiet }: PromisedNotices): Settings {
  return { ...settings, speakPromised: aloud, quietHours: quiet };
}

export const offersFastModel = (settings: Settings): boolean => settings.offerFastModel !== false;

export function withFastModelOffer(settings: Settings, offerFastModel: boolean): Settings {
  return { ...settings, offerFastModel };
}

export const saysFillerWords = (settings: Settings): boolean => settings.fillerWords !== false;

export function withFillerWords(settings: Settings, fillerWords: boolean): Settings {
  return { ...settings, fillerWords };
}

/** The patience a conversation runs with: the saved one, or the default. */
export function conversationPatienceSetting(settings: Settings): Patience {
  return settings.conversationPatience ?? DEFAULT_PATIENCE;
}

export function withConversationPatience(settings: Settings, conversationPatience: Patience): Settings {
  return { ...settings, conversationPatience };
}

/** `settings` with one agent's context limit set, or removed by `null` (the agent's default again). */
export function withContextLimitSetting(
  settings: Settings,
  agentId: string,
  tokens: number | null,
): Settings {
  const { [agentId]: _old, ...rest } = settings.contextLimits ?? {};
  const contextLimits = tokens === null ? rest : { ...rest, [agentId]: tokens };
  const { contextLimits: _dropped, ...others } = settings;
  return Object.keys(contextLimits).length > 0 ? { ...others, contextLimits } : others;
}

/** The context limit saved for an agent, `null` for its default. */
export function contextLimitSetting(settings: Settings, agentId: string): number | null {
  return settings.contextLimits?.[agentId] ?? null;
}

/** `hearing`: a provider and whether it may write dictations, and nothing else: a credential belongs in the keyring. */
function parseHearing(value: unknown): HearingSettings | string | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) return '"hearing" must be an object with a provider';
  const unknown = Object.keys(value).find((key) => key !== 'provider' && key !== 'dictation');
  if (unknown !== undefined) return unknownField('hearing.', unknown);
  const { provider, dictation } = value;
  if (dictation !== undefined && typeof dictation !== 'boolean')
    return '"hearing.dictation" must be true or false';
  if (provider === 'local') return undefined;
  return isHearingVendor(provider)
    ? { provider, ...(dictation ? { dictation } : {}) }
    : '"hearing.provider" must be "local", "elbic", "mistral" or "elevenlabs"';
}

/** Who hears, a conversation and what is dictated; `null`: this device. */
export function hearingSetting(settings: Settings): HearingVendor | null {
  return settings.hearing?.provider ?? null;
}

/** Another service than before: it is asked about again at the first dictation. */
export function withHearing(settings: Settings, provider: HearingVendor | null): Settings {
  const { hearing: old, ...others } = settings;
  if (provider === null) return others;
  return { ...others, hearing: old?.provider === provider ? old : { provider } };
}

/** The service the person let write down what they dictate; `null`: none yet. */
export function dictationAgreed(settings: Settings): HearingVendor | null {
  return settings.hearing?.dictation ? settings.hearing.provider : null;
}

/** `provider` may write dictations, as long as it is the one chosen. */
export function withDictationAgreed(settings: Settings, provider: HearingVendor): Settings {
  return settings.hearing?.provider === provider
    ? { ...settings, hearing: { provider, dictation: true } }
    : settings;
}

/** The speech provider setting; the local voice when none is saved. */
export function speechSetting(settings: Settings): SpeechProviderSettings {
  return settings.speech ?? LOCAL_SPEECH;
}

/** `settings` with a speech provider; the local voice with no other field removes the entry. */
export function withSpeech(settings: Settings, speech: SpeechProviderSettings): Settings {
  const { speech: _old, ...others } = settings;
  const plain = speech.provider === 'local' && !speech.url && !speech.voice && !speech.model;
  return plain ? others : { ...others, speech };
}

/** Who looks for the cause of low memory (ADR 0053), and when. */
export function memoryAgentSetting(settings: Settings): MemoryAgentSetting {
  return settings.memoryAgent ?? DEFAULT_MEMORY_AGENT;
}

/** `settings` with that choice. */
export function withMemoryAgent(settings: Settings, memoryAgent: MemoryAgentSetting): Settings {
  return { ...settings, memoryAgent };
}

/** What Lotsman does about newer versions of the agents; `auto` is the person's standing yes (ADR 0054). */
export function agentUpdatesSetting(settings: Settings): AgentUpdateMode {
  return settings.agentUpdates ?? DEFAULT_AGENT_UPDATES;
}

/** `settings` with that choice. */
export function withAgentUpdates(settings: Settings, agentUpdates: AgentUpdateMode): Settings {
  return { ...settings, agentUpdates };
}

/** Who names a session its agent did not name (ADR 0039); the session's own agent when none is saved. */
export function namingSetting(settings: Settings): NamingSetting {
  return settings.naming ?? DEFAULT_NAMING;
}

/** `settings` with a naming choice; the default removes the entry, an empty model is dropped. */
export function withNamingSetting(settings: Settings, naming: NamingSetting): Settings {
  const { naming: _old, ...others } = settings;
  if (naming.agent === 'session') return others;
  const model = 'model' in naming ? naming.model?.trim() : undefined;
  return { ...others, naming: model ? { agent: naming.agent, model } : { agent: naming.agent } };
}

export function withNewChatMemory(settings: Settings, newChat: NewSessionMemory): Settings {
  const { newChat: _old, ...rest } = settings;
  return newChat.agent || newChat.byAgent ? { ...rest, newChat } : rest;
}

/** `settings` with one profile's main-session entry replaced; an empty entry removes it. */
export function withMainSession(settings: Settings, profile: string, entry: MainSessionSettings): Settings {
  const { [profile]: _old, ...rest } = settings.mainSession ?? {};
  const kept = Object.keys(entry).length > 0 ? { ...rest, [profile]: entry } : rest;
  const { mainSession: _dropped, ...others } = settings;
  return Object.keys(kept).length > 0 ? { ...others, mainSession: kept } : others;
}

const EARLIER_CWDS = 5;
const OWN_FOLDERS_KEPT = 100;

const isFolderList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((path) => typeof path === 'string' && path.startsWith('/'));

export function withLastCwd(settings: Settings, lastCwd: string): Settings {
  const before = [settings.lastCwd, ...(settings.earlierCwds ?? [])];
  const earlierCwds = [...new Set(before)]
    .filter((path): path is string => path !== undefined && path !== lastCwd)
    .slice(0, EARLIER_CWDS);
  const { earlierCwds: _old, ...rest } = settings;
  return { ...rest, lastCwd, ...(earlierCwds.length > 0 ? { earlierCwds } : {}) };
}

const isFolderSetup = (value: unknown): value is Record<string, string> =>
  isRecord(value) &&
  Object.entries(value).every(([path, command]) => path.startsWith('/') && isSetupCommand(command));

/** The setup command of the repository `common`, or `null`. */
export function folderSetupOf(settings: Settings, common: string): string | null {
  const all = settings.folderSetup ?? {};
  return Object.hasOwn(all, common) ? all[common]! : null;
}

/** An empty `command` takes it away. Throws for one that could not be read back. */
export function withFolderSetup(settings: Settings, common: string, command: string): Settings {
  const { folderSetup: { [common]: _old, ...others } = {}, ...rest } = settings;
  const wanted = command.trim();
  if (wanted !== '' && !isSetupCommand(wanted)) throw new Error(_('This command is too long.'));
  const folderSetup = wanted === '' ? others : { ...others, [common]: wanted };
  return { ...rest, ...(Object.keys(folderSetup).length > 0 ? { folderSetup } : {}) };
}

/** Whether the last new chat in the repository `common` got a worktree of its own. */
export const wantsOwnFolder = (settings: Settings, common: string): boolean =>
  settings.ownFolders?.includes(common) === true;

export function withOwnFolder(settings: Settings, common: string, on: boolean): Settings {
  const { ownFolders: before = [], ...rest } = settings;
  const others = before.filter((one) => one !== common);
  const ownFolders = on ? [common, ...others].slice(0, OWN_FOLDERS_KEPT) : others;
  return { ...rest, ...(ownFolders.length > 0 ? { ownFolders } : {}) };
}

/** The one folder every new chat starts in, `null` for the one used last. */
export function withStartFolder(settings: Settings, startFolder: string | null): Settings {
  const { startFolder: _old, ...rest } = settings;
  return startFolder === null ? rest : { ...rest, startFolder };
}

/**
 * The folder a new chat starts in: the one the person named for all, else the newest of their own choices, while it
 * is there. One they named may be a worktree; one that was only used last may not, it belongs to one piece of work.
 */
export function defaultFolder(
  settings: Settings,
  exists: (path: string) => boolean,
  isWorktree: (path: string) => boolean,
): string | null {
  const { startFolder, lastCwd, earlierCwds = [] } = settings;
  if (startFolder !== undefined && exists(startFolder)) return startFolder;
  return [lastCwd, ...earlierCwds].find((path) => path && exists(path) && !isWorktree(path)) ?? null;
}

/** Whether sessions that ran in Auto go on in it after a restart without a question. */
export function autoAfterRestart(settings: Settings): boolean {
  return settings.autoAfterRestart === true;
}

/** `settings` with that choice; off is the absence of the key. */
export function withAutoAfterRestart(settings: Settings, on: boolean): Settings {
  const { autoAfterRestart: _old, ...rest } = settings;
  return on ? { ...rest, autoAfterRestart: true } : rest;
}

/** Whether the worktrees of archived chats stay. */
export const keepsArchivedFolders = (settings: Settings): boolean => settings.keepArchivedFolders === true;

/** `settings` with that choice; removing them is the absence of the key. */
export function withArchivedFoldersKept(settings: Settings, on: boolean): Settings {
  const { keepArchivedFolders: _old, ...rest } = settings;
  return on ? { ...rest, keepArchivedFolders: true } : rest;
}

/** The choices, in days; 0 is never. */
export const AUTO_ARCHIVE_DAYS = [0, 3, 7, 14, 30] as const;
export type AutoArchiveDays = (typeof AUTO_ARCHIVE_DAYS)[number];
export const AUTO_ARCHIVE_DEFAULT: AutoArchiveDays = 7;
const isAutoArchiveDays = (value: unknown): value is AutoArchiveDays =>
  (AUTO_ARCHIVE_DAYS as readonly unknown[]).includes(value);

export const autoArchiveDays = (settings: Settings): AutoArchiveDays =>
  settings.autoArchiveDays ?? AUTO_ARCHIVE_DEFAULT;

/** `settings` with that choice; the usual one is the absence of the key. */
export function withAutoArchive(settings: Settings, days: AutoArchiveDays): Settings {
  const { autoArchiveDays: _old, ...rest } = settings;
  return days === AUTO_ARCHIVE_DEFAULT ? rest : { ...rest, autoArchiveDays: days };
}

export function withDesktopMode(settings: Settings, mode: DesktopMode): Settings {
  return { ...settings, channel: { ...settings.channel, desktop: { mode } } };
}

/** The channels `listen` asks on: the settings' own list, else the desktop alone. */
export function activeChannels(settings: Settings): readonly ChannelName[] {
  return settings.channel?.active ?? DEFAULT_ACTIVE_CHANNELS;
}

/**
 * `<id>`, `<id>:host`, `<id>:bundled` — the spelling `lotsman agents --use` takes. A bare id means the
 * person's own install. `none` clears the choice (the GUI calls that Automatic). `known` limits the ids a person may *write*; the
 * file itself may still name an id this build lacks, and that is reported at resolution, not here.
 */
export function parseChoiceSpec(
  spec: string,
  known: readonly string[],
): { readonly choice: AgentChoice | null } | { readonly problem: string } {
  const text = spec.trim();
  if (text === 'none') return { choice: null };
  const [id = '', source = 'host', ...rest] = text.split(':');
  if (rest.length > 0 || (source !== 'host' && source !== 'bundled')) {
    return { problem: `"${spec}" is not <id>, <id>:host or <id>:bundled` };
  }
  if (!known.includes(id)) {
    return { problem: `"${id}" is not an agent launcher — try one of: ${known.join(', ')}` };
  }
  return { choice: { id, source } };
}

export interface SettingsRead {
  readonly settings: Settings;
  /** Why the file was not used, or `null`. Defaults stand in whenever this is set. */
  readonly problem: string | null;
  /** What kind of problem, or `null` exactly when `problem` is. */
  readonly problemKind: SettingsProblemKind | null;
}

/** The settings at `path`. A missing file is the defaults with no problem; a bad one is the defaults and a problem. */
export function readSettings(path: string): SettingsRead {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { settings: DEFAULT_SETTINGS, problem: null, problemKind: null };
    return {
      settings: DEFAULT_SETTINGS,
      problem: `${path} could not be read (${error instanceof Error ? error.message : String(error)}) — using defaults`,
      problemKind: 'unreadable',
    };
  }
  const parsed = parseSettings(raw);
  if ('problem' in parsed) {
    return {
      settings: DEFAULT_SETTINGS,
      problem: `${path}: ${parsed.problem} — using defaults`,
      problemKind: parsed.kind,
    };
  }
  return { settings: parsed.settings, problem: null, problemKind: null };
}

export type SaveDecision = 'write' | 'backup-then-write' | 'refuse';

/**
 * What a save may do to the file it finds, from what `readSettings` said about it. Pure, and the whole of
 * the rule: no problem → write; a file lotsman read but did not accept → keep a copy, then write; a file it
 * does not understand (written by a newer lotsman) or could not read → leave it alone.
 */
export function saveDecision(kind: SettingsProblemKind | null): SaveDecision {
  if (kind === null) return 'write';
  return kind === 'invalid' ? 'backup-then-write' : 'refuse';
}

/** Where the old file goes: next to it, `.bak` appended. */
export function backupPath(path: string): string {
  return `${path}.bak`;
}

/**
 * Save a choice the way `saveDecision` says. Returns where the old file was moved, or `null` when there was
 * nothing to move; throws when the decision is to refuse, naming why. The `.bak` is `0600` and replaces an
 * older one — one generation, so a repeated mistake cannot grow a pile of copies.
 */
export function saveSettings(path: string, settings: Settings): { readonly backup: string | null } {
  const read = readSettings(path);
  const decision = saveDecision(read.problemKind);
  if (decision === 'refuse') {
    throw new Error(`${read.problem ?? path} — not overwriting it`);
  }
  let backup: string | null = null;
  if (decision === 'backup-then-write') {
    backup = backupPath(path);
    renameSync(path, backup);
    chmodSync(backup, 0o600);
  }
  writeSettings(path, settings);
  return { backup };
}

/**
 * Write the settings: a sibling temp file, fsync, rename — the session store's recipe, so a crash leaves
 * the old file or the new one. File `0600`, a directory lotsman creates `0700`. An existing directory is
 * left alone: `LOTSMAN_SETTINGS_FILE` may point into a shared one, and narrowing its mode is not ours to do.
 */
export function writeSettings(path: string, settings: Settings): void {
  writePrivateFile(path, `${JSON.stringify(settings, null, 2)}\n`, 'settings');
}
