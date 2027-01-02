/**
 * The native GNOME front-end — entry point.
 *
 * A third surface on the same kernel as `lotsman start` and the MCP server: it builds an `AcpClient`
 * and calls the same `app/src/core` actions, and it renders every sentence about a session from the
 * transcript the core produced. Nothing about ACP, about permissions or about a config option is
 * decided in here.
 *
 * **Its own bundle, not a subcommand of the CLI.** `import Gtk from '@girs/gtk-4.0'` becomes a
 * top-level `gi://Gtk` in the bundle, so folding this into `lotsman.gjs.mjs` would make every
 * `lotsman sessions` in a terminal — including over SSH, where there is no display at all — load GTK
 * and libadwaita and die. Two entry points, one kernel. Verified by the build: `gi://Adw` and
 * `gi://Gtk` appear 0× in the CLI bundle and ≥1× in this one.
 *
 *   build: gjsify workspace lotsman-cli build:app    (→ dist/lotsman-app.gjs.mjs)
 *   run:   gjsify workspace lotsman-cli start:app
 *
 * The shell is `@gjsify/adwaita-app`'s `runAdwaitaApp`, which owns the `runAsync` lifecycle — never
 * the synchronous `run()`, which starves the promise-job queue, so an awaited agent answer never
 * resolves and a spinner turns for ever. That is not a style preference: the CLI already depends on
 * the same lifecycle, and the two surfaces disagreeing about it is a bug with two faces.
 */

// First: a user-prefix Priel must be findable before the optional `gi://Priel` import evaluates.
import './priel-prefix.ts';
import '../../i18n-gettext.ts';
import { _ } from '../../i18n.ts';
import GLib from '@girs/glib-2.0';
import Adw from '@girs/adw-1';
import Gdk from '@girs/gdk-4.0';
import Gtk from '@girs/gtk-4.0';
import { runAdwaitaApp } from '@gjsify/adwaita-app';
import { loadPriel as loadPrielBar, usePriel } from '@lotsman/widget';

import {
  LOCAL_PRINCIPAL,
  createSessionStore,
  createTurnWriter,
  forPrincipal,
  needsNaming,
  withNaming,
  withParent,
  withUserTitle,
  isAgentChild,
  withMcp,
  withReported,
  withAccount,
  withFolder,
  withWanted,
  type AgentSource,
} from '@lotsman/session';

import {
  agentDownload,
  AgentSetup,
  type AgentLook,
  fileConfigCache,
  CLAUDE_COMMAND,
  canHoldOwnMcp,
  signedIn,
  withAccounts,
  holdsOwnMcp,
  BUNDLED_AGENTS,
  linkedDevices,
  DEVTOOLS_DENY_ENV,
  NO_AGENT_MESSAGE,
  chooseAgent,
  currentSandboxFacts,
  devtoolsDenyValue,
  effectiveCatalog,
  gatherPrograms,
  checkIsDue,
  lastChecked,
  type AgentUpdateMode,
  programStamps,
  compareAdapterStamps,
  emptyStateView,
  gatherCwdFacts,
  isLinkedWorktree,
  holdGesture,
  listenSwitch,
  isSandboxed,
  needsPicker,
  noticeView,
  resolveCwd,
  agentLabel,
  type AdapterStamp,
  type NewChatAgent,
  type NewSessionMemory,
  type PermissionMode,
  WindowQuestions,
  envKnob,
  SessionService,
  boundSession,
  storedSubagent,
  remoteBackends,
  callHost,
  callShelf,
  parseLiveEntries,
  endLeftOvers,
  liveAgentGroups,
  lookAtProcessor,
  parseMemoryState,
  PROCESSOR_FINE,
  type SessionOfGroup,
  readLeftOvers,
  recentModels,
  MEMORY_FINE,
  type MemoryWatchState,
  relayTunnel,
  serveHostLink,
  vouchedIn,
  noWindow,
  whichAsync,
  offersModel,
  type CopyReply,
  type CopyRequest,
  type OfferAnswer,
  type SessionOffer,
  type TakeOverHost,
  transcriptHistory,
  type SessionShelf,
  speechNeedsKey,
} from '@lotsman/core';
import { DeviceLooks } from '../../core/device-looks.ts';
import { devicePaths } from '../../core/devices-state.ts';
import { askForTurns, followHost } from '../../core/host-relink.ts';
import {
  connectSessionHost,
  holdHostLock,
  hostSessionOptions,
  linkToHost,
  resumeFor,
} from '../../core/session-host.ts';
import { accountChoicesFor, accountMover } from '../../core/account-state.ts';
import {
  accountCommand,
  accountEntries,
  addAccount,
  removeAccount,
  renameAccount,
  type AccountEditPorts,
} from '../../core/account-edit.ts';
import { nameSession } from '../../core/session-naming.ts';
import {
  ownServersOf,
  resolveContext,
  resolveContextAsync,
  stateRootsOf,
} from '../../core/agent-accounts.ts';
import { askToStart } from './ask-start.ts';
import { offerNeedsYes } from '../../core/session-offer.ts';
import { remoteSource } from '../../core/remote-source.ts';
import { answerArg } from '../../core/answer-dialog.ts';
import {
  stagedChatFolders,
  stagedDisk,
  stagedFileSystems,
  stagedOldFiles,
  stagedWorktrees,
} from '../../core/disk-notice.ts';
import { nearlyFull, readFileSystems, startDiskWatch } from '../../core/disk-watch.ts';
import { lookAtOldFiles, removeOldFiles } from '../../core/old-files.ts';
import {
  lookAtWorktrees,
  measureWorktrees,
  removeWorktree,
  type SessionFolder,
} from '../../core/worktree-desk.ts';
import { incidentStore, parseMemoryReport } from '../../core/memory-cause.ts';
import { stagedLeftOvers, stagedMemory, stagedReport } from '../../core/memory-notice.ts';
import {
  memoryReport,
  memoryTooTight,
  readMemory,
  roomForSession,
  sessionRoom,
  startMemoryWatch,
} from '../../core/memory-watch.ts';
import { restUnwatchedAgents } from '../../core/rest-unwatched.ts';
import { memoryAgents, memorySearchStore, type MemoryAgentChoice } from '../../core/memory-agent.ts';
import { endOnHost } from '../../core/end-agent.ts';
import { keepEndedAgents, readEndedAgents } from '../../core/ended-agents.ts';
import { ensureDir } from '../../core/private-file.ts';
import { migratedPaths } from '../../core/migrate.ts';
import { markSeen, readNotices, writeNotices } from '../../core/notices.ts';
import {
  backupPath,
  desktopMode,
  readSettings,
  saveSettings,
  contextLimitSetting,
  withAgent,
  withContextLimitSetting,
  withDesktopMode,
  defaultFolder,
  folderSetupOf,
  wantsOwnFolder,
  withLastCwd,
  withStartFolder,
  withFolderSetup,
  withOwnFolder,
  withNewChatMemory,
  autoAfterRestart,
  keepsArchivedFolders,
  withArchivedFoldersKept,
  withAutoArchive,
  autoArchiveDays,
  withAutoAfterRestart,
  withPermissionMode,
  withDictationAutoSend,
  withReadAloud,
  conversationPatienceSetting,
  offersFastModel,
  promisedNoticesSetting,
  saysFillerWords,
  withConversationPatience,
  withFastModelOffer,
  withFillerWords,
  withPromisedNotices,
  withMainFace,
  withTextOnly,
  type MainFace,
  dictationAgreed,
  hearingSetting,
  speechSetting,
  withDictationAgreed,
  withHearing,
  withSpeech,
  agentUpdatesSetting,
  memoryAgentSetting,
  namingSetting,
  withAgentUpdates,
  withMemoryAgent,
  withNamingSetting,
  withMainSession,
  withAgentMcp,
  withGlobalMcp,
  DEFAULT_MAIN_SESSION_KEY,
} from '../../core/settings.ts';
import { MAIN_PIN_FILE, vouchedOf, vouchFor } from '../../core/main-session.ts';
import type { ControlRequest } from '../../core/control-inbox.ts';
import { settingsChoicesView } from '../../core/settings-view.ts';
import { runAnswerWindow } from './answer-window.ts';
import { ACCENT, accentCss } from './accent.ts';
import { APP_CSS } from './css.ts';
import { readHooks } from './hooks.ts';
import type { DiskHost } from './disk-page.ts';
import type { MemoryUseHost } from './memory-page.ts';
import type { ProcessorHost } from './processor-page.ts';
import { stagedProcessor } from '../../core/processor-notice.ts';
import { parseAgentSessions, startProcessorWatch } from '../../core/processor-watch.ts';
import { WaitingStarts } from '../../core/waiting-starts.ts';
import { modelPolicyFromHook } from './model-policy-hook.ts';
import { dictationFromHook } from './dictation-hook.ts';
import { installHoldActions, installListenAction } from './hold-actions.ts';
import { realDictation, withHostedHearing } from './dictation-engine.ts';
import { appSpeechFromHook } from './speech-hook.ts';
import { checkSpeechKey, elevenLabsVoices, realSpeech, sayOnce, withHostedSpeech } from './speech-engine.ts';
import { settingsCopyHost, type CopyWindow } from './settings-copy-host.ts';
import { cachedKeyring, storedAccess } from './speech-keyring.ts';
import { loadPriel } from './priel.ts';
import type { AccountsPageActions } from './accounts-page.ts';
import { MainWindow, type FoundAgent } from './window.ts';
import { mcpServersFor, readOnlyMcpServers } from '../../core/own-mcp.ts';
import {
  mergeGlobalMcp,
  readSystemMcp,
  type GlobalMcpEntry,
  resolveGlobalMcp,
  type GlobalMcpServer,
} from '../../core/global-mcp.ts';
import { mcpSecrets } from './mcp-keyring.ts';
import { mcpSwitchesOf, withDefaultsFrom, type McpSwitches } from '../../core/mcp-switches.ts';
import type { OwnServersOfAgent } from './mcp-page.ts';
import type { McpServer } from '@lotsman/acp';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { cpus, hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { answerInbox } from '../../core/answer-inbox.ts';
import { ProgramUpdates } from './program-updates.ts';
import {
  markTold,
  readUpdateRecords,
  saveUpdateRecord,
  updateRecordsFile,
} from '../../core/update-records.ts';
import { shareAgentUse } from '../../core/agent-use.ts';
import { TICK_MS } from '../../core/auto-updates.ts';
import { freeConnection } from '../../core/network.ts';
import { readTries, sharedUpdatesDir } from '../../core/update-lock.ts';
import { autoUpdates, sharedUpdater } from '../../core/update-service.ts';
import {
  adapterVersionsFile,
  configCacheFile,
  listenPaths,
  optionsProbeDir,
  ownFoldersRoot,
} from '../../core/paths.ts';
import { installAcpTrace } from '../../core/acp-trace.ts';
import { installSessionScopes } from '../../core/session-scopes.ts';
import { keptFolders, withKept, type ArchivedFolders } from '../../core/archived-folders.ts';
import type { AutoArchive } from '../../core/auto-archive.ts';
import { FolderKeeper, settleFolders } from '../../core/folder-keeper.ts';
import { OwnFolders, tidyOwnFolders } from '../../core/own-folders.ts';
import { installSessionTmp, sessionFolders } from '../../core/session-tmp.ts';
import { cleanSessionTmp, SessionTmpCleaner } from '../../core/session-tmp-cleaner.ts';
import { FileInbox } from '../../core/file-inbox.ts';
import { questionBook } from '../../core/question-state.ts';
import { windowDevices } from '../../core/window-node.ts';
import { ownSessions, refreshedList } from '../../core/own-sessions.ts';
import { hostedPorts, lazyTakeOverHost, takeOverHost } from '../../core/take-over-source.ts';
import { readAgentState } from '../../core/agent-state-files.ts';
import { detectAuth, oauthLogin, oauthLogout, freshBearer, tokenStoreOver } from '../../core/mcp-oauth.ts';
import { listenForCallback, openInBrowser } from './mcp-login.ts';
import { mcpRequestHost } from './mcp-requests.ts';
import { runRequestHost } from './run-requests.ts';
import { APP_ID, APP_NAME, APP_VERSION } from './constants.ts';
import { windowPages } from './pages.ts';
import { selfControlHost } from './self-control-host.ts';

// Pin GTK 4 before libadwaita pulls it in; keep the import referenced. Without this the import looks
// unused to the linter, and the version pin it documents is the thing that actually matters when
// libadwaita and the `@girs/*` types disagree about a signature.
void Gtk;

/**
 * `--answer <id>`: the answer window instead of the main one (`answer-window.ts`), before anything below
 * migrates paths or resolves an agent the window has no use for.
 */
const answering = answerArg(process.argv.slice(2));
// Priel too: the question scrolls under a finger like the main window's transcript.
if (answering !== null) process.exit(await runAnswerWindow(answering, (await loadPriel()).kit));

/**
 * Read the dev hooks **once**, before the window exists — see `hooks.ts` for why each one has to
 * exist at all, and why a state that only a click can reach is a state nobody has checked.
 */
const hooks = readHooks();

/**
 * The paths — and, on the first run after the rename, the move from the ones lotsman wrote
 * (`core/migrate.ts`). A note per directory that was not already in place, printed like the
 * settings notes below, because a person whose conversations just moved deserves to be told, and a
 * person whose move *failed* deserves to be told more.
 */
const { paths, notes: migrationNotes } = migratedPaths();
for (const note of migrationNotes) console.log(`lotsman: ${note}`);

/**
 * What the settings said about themselves: an unreadable file, or a choice that is not available here.
 * **Carried as values, printed to the terminal for now** — the window shows them in a later slice, and
 * until then a person watching the terminal is the only one who can be told.
 */
const settingsNotes: string[] = [];

/**
 * Which agent this window will start on its first prompt.
 *
 * **Resolved once, here, and handed to the window as an `AgentCommand`.** The alternative — the window
 * reading `LOTSMAN_APP_AGENT` itself — would put an environment lookup and a fallback rule in a widget file,
 * and `hooks.ts` exists precisely so that every environment read happens once at startup and can be
 * reasoned about as a whole. An unknown id prints its line here, where a person watching the terminal
 * will see it, and falls back rather than refusing to start. With no hook the agent is resolved as the CLI
 * resolves it: the saved setting if it is available, else the bundled copy, else the person's own install.
 */
let nothingFound = false;
/** What each agent offered when it last answered: New chat's card and the naming row read it. */
const configCache = fileConfigCache(configCacheFile());
/**
 * The agents on this computer, as an app that embeds the chat finds them too. Without limits: this window is the
 * person's own, and so is what their agent may do.
 */
const setup = new AgentSetup({
  paths,
  limits: 'none',
  setting: () => readSettings(paths.settingsFile).settings.agent,
  accounts: () => readSettings(paths.settingsFile).settings.agentAccounts,
  cache: configCache,
  probeDir: optionsProbeDir(),
  log: (line) => console.log(line),
});
/** How often a window coming to the front looks whether an agent changed on disk (issue #433). */
const ADAPTER_LOOK_MS = 60_000;
/** The programs' versions as last seen, for the look above; refreshed by a change made in the window. */
let seenAdapters: Map<string, AdapterStamp> = new Map();
// No `--version` spawn. Inside a Flatpak this asks the host (up to 5 s per launcher), before the window exists.
const startup = hooks.agent ? setup.found : await setup.look();
const agent = chooseAgent(hooks.agent, () => {
  const { problem } = readSettings(paths.settingsFile);
  if (problem) settingsNotes.push(problem);
  if (startup.note) settingsNotes.push(startup.note);
  if (!startup.agent || hooks.noAgent) {
    nothingFound = true;
    console.log(`lotsman: ${NO_AGENT_MESSAGE}`);
    return null;
  }
  return startup.agent;
});
// `LOTSMAN_APP_NO_AGENT` beats `LOTSMAN_APP_AGENT`: it forces the nothing-found resolution for the empty state.
const noAgent = hooks.noAgent === true || nothingFound;
const emptyView = noAgent ? emptyStateView({ agent: null }) : null;
/** What the first page starts from. The hook has found something here, and shows the page all the same. */
const firstLook: AgentLook = {
  ...startup,
  agent: null,
  agents: [],
  download: startup.download ?? (noAgent ? agentDownload(paths.dataDir) : null),
};

/**
 * The bundled-agent notice, read once: nothing seen yet (or a file that could not be read, which shows it
 * again) and the copy that runs. `LOTSMAN_APP_NOTICE` forces the bundled condition — the copy does not exist
 * outside a Flatpak.
 */
const noticesPath = paths.noticesFile;
const noticesRead = readNotices(noticesPath);
if (noticesRead.problem) console.log(`lotsman: ${noticesRead.problem}`);
const noticeFor = (source: AgentSource) =>
  noticeView(hooks.notice === true ? 'bundled' : source, noticesRead.notices.seen);
const notice = noAgent ? null : noticeFor(agent.source);
for (const note of settingsNotes) console.log(`lotsman: ${note}`);
if (agent.note) console.log(`lotsman: ${agent.note}`);

const sandboxed = isSandboxed(currentSandboxFacts());

const STAND_IN_CHOICES: NewChatAgent[] = [
  { id: 'opencode', source: 'host', label: 'OpenCode' },
  { id: 'claude', source: 'host', label: 'Claude Code' },
];

/**
 * Where a new chat runs. `LOTSMAN_APP_CWD` is the dev hook that pins it (a screenshot must not show a real
 * directory name), `LOTSMAN_CWD` is the same override for a person; `resolveCwd` decides the rest.
 */
const facts = gatherCwdFacts(process.env);
const cwd = resolveCwd({ ...process.env, ...(hooks.cwd ? { LOTSMAN_CWD: hooks.cwd } : {}) }, facts);
const loadStartFolder = (): string | null => readSettings(paths.settingsFile).settings.startFolder ?? null;
const saveStartFolder = (path: string | null): { readonly backup: string | null } =>
  saveSettings(paths.settingsFile, withStartFolder(readSettings(paths.settingsFile).settings, path));
/** What New chat remembered (ADR 0021 stage 1): the agent used last, per agent its model and effort. */
const savedNewChat = readSettings(paths.settingsFile).settings.newChat;
/**
 * Where a new chat starts, looked up for each one, since a folder may be removed while the window runs: the
 * person's last choice that is still there unless a hook or `LOTSMAN_CWD` pins one, else `cwd`, else home.
 */
const pinnedFolder = Boolean(hooks.cwd || process.env['LOTSMAN_CWD']);
function newChatFolder(start: string): string {
  const chosen = pinnedFolder
    ? null
    : defaultFolder(readSettings(paths.settingsFile).settings, facts.exists, isLinkedWorktree);
  return chosen ?? (facts.exists(start) ? start : (facts.home ?? start));
}

/**
 * The host's model rule — **and this app is the host that has none.**
 *
 * `LotsmanChat` takes a `modelPolicy` so that an app embedding it beside data of its own can say where
 * that data may travel (`packages/core/src/model-policy.ts`). lotsman's own window carries nobody's
 * data but the person's own conversation, and the agent's model list is the person's own choice, so
 * the honest value here is `undefined` and the composer behaves exactly as it did before the option
 * existed.
 *
 * `LOTSMAN_APP_MODEL_POLICY` is therefore a dev hook and not a setting: it exists so the blocked state
 * can be photographed and so this file shows what a real host writes — a predicate of its own, over
 * ids it knows, rather than a rule borrowed from a core helper. What the list means is
 * `model-policy-hook.ts`, next door: the empty list has to mean *no policy*, and that case needed a
 * test on both runtimes rather than a comment here.
 */
const modelPolicy = modelPolicyFromHook(hooks.modelPolicy ?? []);

/**
 * The host's speech engine — **and this app ships none**, so the honest value is `undefined` and no
 * Conversation toggle appears. `LOTSMAN_APP_SPEECH` stands in for one for the same reason
 * `LOTSMAN_APP_MODEL_POLICY` stands in for a policy, and what it builds is silent: `speech-hook.ts`.
 */
/**
 * The speech provider (ADR 0022): the local voice unless Preferences names a server. Kept in a variable
 * and read per sentence, so a change applies to the next sentence; the key stays in the keyring. A
 * dev hook's silent engine is never wrapped: a test run must not reach a server.
 */
let speechProvider = speechSetting(readSettings(paths.settingsFile).settings);
const speechKeys = cachedKeyring();
const speechAccess = storedAccess(speechKeys);
/** Who hears (ADR 0069); `null`: this device. Read like `speechProvider`. */
let hearing = hearingSetting(readSettings(paths.settingsFile).settings);
/** The service the person let write down what they dictate. */
let dictates = dictationAgreed(readSettings(paths.settingsFile).settings);
const hookSpeech = appSpeechFromHook(hooks.speech ?? false, hooks.speechVoice);
const speech =
  hookSpeech ??
  withHostedSpeech(await realSpeech(), {
    settings: () => speechProvider,
    access: async ({ provider }) => (speechNeedsKey(provider) ? speechAccess(provider) : null),
  });
/**
 * Push to talk: the real engine (`dictation-engine.ts`: gjsify recognition plus microphone); where the
 * sherpa backend or model is missing the button is offered disabled with the reason in its tooltip. A service
 * that hears (ADR 0069) stands in front of it.
 * `LOTSMAN_APP_DICTATION` swaps in a silent fake (`0`/`false` leaves the real engine).
 */
const dictation = hooks.dictation
  ? dictationFromHook(true)
  : withHostedHearing(await realDictation(), {
      chosen: () => hearing,
      access: speechAccess,
      agreed: () => dictates,
      agree: (vendor) => {
        dictates = vendor;
        try {
          saveSettings(
            paths.settingsFile,
            withDictationAgreed(readSettings(paths.settingsFile).settings, vendor),
          );
        } catch (error) {
          // It holds until Lotsman is closed, and is asked again then.
          console.log(
            `lotsman: could not remember who writes dictations — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
    });

const mcpSecretStore = mcpSecrets();

const ownMcpServers = ownServersOf(paths.settingsFile);

/**
 * The agents here and the servers their own files name, for the folder the last new chat ran in. A session in
 * another folder may have others; its card shows them.
 */
async function readOwnServers(): Promise<OwnServersOfAgent[]> {
  const { agentMcp } = readSettings(paths.settingsFile).settings;
  const folder = cwd === null ? null : newChatFolder(cwd);
  const agents = new Map(setup.found.agents.map(({ id, label }) => [id, label]));
  return [...agents]
    .filter(([id]) => holdsOwnMcp(id))
    .map(([id, label]) => ({
      id,
      label,
      on: agentMcp?.[id] !== false,
      why: !canHoldOwnMcp(id) ? _('Can be switched only with Lotsman’s Pi extension') : null,
      servers: ownMcpServers({ id, title: label, program: id, args: [] }, folder),
    }));
}

// Dev hook only: inert stdio entries, named after `LOTSMAN_APP_MCP`, to show the per-conversation toggles.
// The person's own servers (ADR 0027) join them; a secret header comes from the keyring, and a server
// without its value is left out and named once on the console. Rebuilt after Preferences saves the list,
// so the next chat opened has it (the window reads `mcpServers` per chat through the getter below).
/** The servers packages bring (`$XDG_CONFIG_DIRS/lotsman/mcp-servers.json`); a bad file is named, not applied. */
function systemMcp(): GlobalMcpServer[] {
  const { servers, problems } = readSystemMcp((path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  });
  for (const problem of problems) console.log(`lotsman: system MCP file ignored — ${problem}`);
  return servers;
}

/** Tokens of the servers that sign in with the browser; the keyring is the only place they live. */
const mcpTokens = tokenStoreOver(mcpSecretStore);
/** The soonest moment a sign-in token needs renewing, set while the list is built. */
let renewAt: number | null = null;
let renewTimer: ReturnType<typeof setTimeout> | null = null;

async function buildMcpServers(): Promise<McpServer[]> {
  renewAt = null;
  const merged = mergeGlobalMcp(systemMcp(), readSettings(paths.settingsFile).settings.mcpServers ?? []);
  const global = await resolveGlobalMcp(
    merged.map(({ server }) => server),
    (server, header) => mcpSecretStore.lookup(server, header),
    async (server) => {
      const got = await freshBearer(mcpTokens, server);
      if ('expiresAt' in got && got.expiresAt !== undefined)
        renewAt = renewAt === null ? got.expiresAt : Math.min(renewAt, got.expiresAt);
      return got;
    },
  );
  // A window can stay open longer than a token lives: build the list again just before the soonest runs out,
  // so the next chat is handed a token that still works.
  if (renewTimer) clearTimeout(renewTimer);
  renewTimer = null;
  if (renewAt !== null)
    renewTimer = setTimeout(
      () => void rebuildMcp(),
      Math.max(30_000, Math.min(renewAt - Date.now() - 150_000, 2 ** 30)),
    );
  for (const { name, reason } of global.skipped)
    console.log(`lotsman: MCP server ${name} left out — ${reason}`);
  return mcpServersFor(paths.settingsFile, [
    ...global.servers,
    ...(hooks.mcp ?? []).map((name) => ({ name, command: 'true', args: [], env: [] })),
  ]);
}
let mcpServers = await buildMcpServers();
async function rebuildMcp(): Promise<void> {
  mcpServers = await buildMcpServers();
}

/** The one way the list is read and written: Preferences and an agent's `lotsman_mcp_add` both use it. */
const mcpStore = {
  load: () => readSettings(paths.settingsFile).settings.mcpServers ?? [],
  loadSystem: systemMcp,
  loadAgents: () => readSettings(paths.settingsFile).settings.agentMcp ?? {},
  /** `agents`: the switches over the agents' own servers; absent, they stay. One write for both. */
  save: (servers: readonly GlobalMcpEntry[], agents?: Readonly<Record<string, boolean>>) => {
    const next = withGlobalMcp(readSettings(paths.settingsFile).settings, servers);
    saveSettings(paths.settingsFile, agents ? withAgentMcp(next, agents) : next);
    void rebuildMcp().then(() => mcpDefaultsChanged());
  },
};

/** What the switches on the MCP page say now (ADR 0052). */
function switches(): McpSwitches {
  return mcpSwitchesOf(readSettings(paths.settingsFile).settings, systemMcp());
}
/** The servers a new chat starts with, the dev hook's included. */
function mcpDefaults(): string[] {
  return [...switches().defaults, ...(hooks.mcp ?? [])];
}
/** Set once the window is there: its empty card follows a change made in Preferences. */
let mcpDefaultsChanged = (): void => {};

installAcpTrace(listenPaths().stateDir);
installSessionScopes();
installSessionTmp(listenPaths().stateDir, (line) => console.log(`lotsman: ${line}`));

// Where an agent's `lotsman_run` lands: the window asks the person, then runs the task (run-requests.ts).
const runRequests = runRequestHost(listenPaths(), { argv: process.argv, execPath: process.execPath });

// Questions other devices asked, mirrored into the store by `listen`; an answer goes back through `listen`
// (ADR 0030): the window runs no peer node of its own.
// When no `listen` of this profile runs, the window is the node itself (plan 2.8); `LOTSMAN_DEVICES=0` turns
// that off. The answer then goes straight to the device that asked; otherwise it is filed for `listen`.
const deviceLog = (line: string) => console.log(`lotsman: ${line}`);
// Built once the store and the session host exist, below; until then (and while `listen` hosts) it is `null`.
let windowTakeOver: TakeOverHost | null = null;
// The window, once there is one: a session moved (here or elsewhere), so it reads its list again.
let movedHook: (() => void) | null = null;
// The window that takes sessions other devices offer (ADR 0040); none while no window is open.
let offerHook: ((offer: SessionOffer) => Promise<OfferAnswer>) | null = null;
const takeOffer = async (offer: SessionOffer): Promise<OfferAnswer> =>
  offerHook ? offerHook(offer) : noWindow(hostname());
// The window that asks about copied settings and answers for its keyring (ADR 0070); none while no window is open.
let copyWindow: (CopyWindow & Pick<MainWindow, 'settingsCopied'>) | null = null;
const answerCopy = async (request: CopyRequest): Promise<CopyReply> =>
  copyWindow ? settingsCopy.receive(request) : { refused: noWindow(hostname()).message };
const windowNode = windowDevices({
  stateDir: listenPaths().stateDir,
  questions: questionBook(listenPaths().stateDir, () => new Date()),
  log: deviceLog,
  moved: () => movedHook?.(),
  takeOffer,
  copies: answerCopy,
  // Sessions shown to a device with `view` (ADR 0034): the store and the host are declared below and
  // read per call; "running" comes from the session host, so it holds after the window closed.
  sessions: {
    heads: () => mySessions.heads(),
    tail: (id, window) => mySessions.tail(id, window),
    page: (id, name) => mySessions.page(id, name),
    running: (id) => sessionService.status(id) === 'running',
    agentRuns: (id) => sessionService.runsAgent(id),
  },
  // A device's chat on a session here (plan 4.8): this window's host with the device as the principal,
  // or `listen`'s, which reads the device's rights from its own list (`as-device`).
  // ADR 0040: another device with `move` takes a session over. The ports read the store and the host below.
  takeOver: lazyTakeOverHost(
    () => (remoteHost ? null : windowTakeOver),
    () =>
      remoteHost
        ? _('The sessions of this device run in lotsman listen; take them over there.')
        : _('This device is still starting. Try again in a moment.'),
  ),
  tunnels: (deviceId, link) => {
    if (remoteHost)
      return relayTunnel(link, deviceId, async () => {
        const caller = await connectSessionHost(listenPaths().stateDir);
        if (!caller) throw new Error('lotsman listen is not reachable');
        return caller;
      });
    const own = hostSessionOptions(paths, { store: sessionStore, writer: turnWriter }, () => mcpServers);
    serveHostLink(link, {
      service: sessionService,
      optionsFor: own.optionsFor,
      resume: own.resume,
      info: own.info,
      folders: own.folders,
      worktreeOffer: own.worktreeOffer,
      startFor: own.startFor,
      setParent: own.setParent,
      agentReach: own.agentReach,
      deviceName: own.deviceName,
      takeImage: own.takeImage,
      shelf: ownShelf(),
      // No `start`: this window's person decides, once (plan 4.7).
      askStart: (request) =>
        askToStart(
          request,
          windowNode.peers().find((peer) => peer.id === request.device)?.name ?? request.device,
          own.info().agents.find((agent) => agent.id === request.agent)?.label ?? request.agent,
        ),
      principal: () => windowNode.principalOf(deviceId),
    });
  },
});
const devicesOn = !['0', 'false'].includes(envKnob(process.env, 'DEVICES') ?? '');
const remoteQuestions = {
  read: () => questionBook(listenPaths().stateDir, () => new Date()).read(),
  answer: (id: string, text: string) => {
    const direct = windowNode.answerMirror(id, text);
    // `listen` holds the node: straight through its link, the inbox only when the link fails.
    const linked = windowNode.keeper.state === 'listen' ? listenDevices : null;
    if (!direct && linked) {
      linked.answer(id, text).then(
        (message) => deviceLog(`answer: ${message}`),
        () => answerInbox(listenPaths().stateDir).submit(id, text),
      );
      return;
    }
    if (!direct) return answerInbox(listenPaths().stateDir).submit(id, text);
    direct.then(
      (result) => deviceLog(`answer: ${result.message}`),
      (error: unknown) => deviceLog(`answer: ${error instanceof Error ? error.message : String(error)}`),
    );
  },
};
if (devicesOn) {
  const tickNode = () => void windowNode.tick().catch((error: unknown) => deviceLog(String(error)));
  tickNode();
  GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
    tickNode();
    return GLib.SOURCE_CONTINUE;
  });
}

// This window's own permission requests, published so other devices can answer them too (plan 2.4). What an
// earlier window left open with nobody holding it is closed first.
const windowQuestions = new WindowQuestions({
  questions: questionBook(listenPaths().stateDir, () => new Date()),
});

// Where an agent's `lotsman_mcp_add` lands: asked about like a task, written only after a yes (ADR 0027).
const mcpRequests = mcpRequestHost(listenPaths(), mcpStore);

const hold = holdGesture();
const listen = listenSwitch();

// **One store and one turn writer for the window's lifetime.** Streamed lines are batched by the writer
// (`@lotsman/session` turn-writer.ts says why: a write per chunk saturated the main loop and hung the
// window once a second chat streamed). Every other read or write flushes it first, so the window never
// reads a file that is missing lines it has already drawn.
// GJS has no `Atomics`: while another process holds the store's lock, wait with `usleep` rather than a spin.
const sessionStore = createSessionStore(paths.sessionsFile, {
  lock: { sleep: (ms) => GLib.usleep(ms * 1000) },
});

// The session host of this process (plan session-host): every chat's agent is a hosted session here.
const sessionService = new SessionService({
  subagent: (id) => storedSubagent(sessionStore, turnWriter, boundSession)(id),
  resume: (id) => {
    const stored = resumeFor(
      hostSessionOptions(paths, { store: sessionStore, writer: turnWriter }, () => mcpServers),
    )(id);
    return stored && modelPolicy ? { ...stored, options: { ...stored.options, modelPolicy } } : stored;
  },
});
// One host per profile (plan session-host 3.7): when `lotsman listen` hosts, every chat of this window is
// a viewer there and survives the window; otherwise this process hosts and holds the lock.
const remoteHost = await connectSessionHost(listenPaths().stateDir);
let unfollowHost = (): void => {};
let windowShelf: SessionShelf | undefined;
let windowArchived: ArchivedFolders | undefined;
let windowAging: AutoArchive | undefined;
/** Archiving and deleting where this window holds the sessions itself (ADR 0055): one for it and its devices. */
function ownShelf(): SessionShelf {
  if (windowShelf) return windowShelf;
  const host = hostSessionOptions(paths, { store: sessionStore, writer: turnWriter }, () => mcpServers);
  windowArchived = host.archivedFolders(sessionService);
  windowShelf = host.shelfFor(sessionService, windowArchived);
  windowAging = host.autoArchive(sessionService, windowShelf);
  return windowShelf;
}
const hostLock = remoteHost ? null : holdHostLock(listenPaths().stateDir);
// Whoever hosts the sessions watches the memory (ADR 0050): one decision, not one per process.
const memoryWatch = remoteHost
  ? null
  : startMemoryWatch({
      service: sessionService,
      stateDir: listenPaths().stateDir,
      log: (line) => console.log(`lotsman: ${line}`),
    });
const resting = remoteHost
  ? null
  : restUnwatchedAgents(sessionService, (line) => console.log(`lotsman: ${line}`));
// Whoever hosts the sessions removes what ended ones left (ADR 0057): with the lock, so it is one process.
const tmpFolders = sessionFolders(listenPaths().stateDir, (line) => console.log(`lotsman: ${line}`));
const ownFolders = hostLock ? tmpFolders : null;
const tmpCleaner = ownFolders
  ? cleanSessionTmp({
      folders: ownFolders,
      stateDir: listenPaths().stateDir,
      heads: () => sessionStore.heads(),
      log: (line) => console.log(`lotsman: ${line}`),
    })
  : null;
// Beside the paired devices, wherever the node runs: a picture for one that is away.
const deviceLooks = new DeviceLooks(devicePaths(listenPaths().stateDir).dir);
const memoryState = async (): Promise<MemoryWatchState> => {
  const staged = stagedMemory(hooks.memory);
  if (staged) return staged;
  if (remoteHost) return parseMemoryState(await remoteHost.call('memory'));
  return memoryWatch?.state() ?? MEMORY_FINE;
};
/** The agents a new chat offers, with what each said it has; in a dev run the stand-in. */
const memoryAgentChoices = (): readonly MemoryAgentChoice[] =>
  (!hooks.agent
    ? setup.found.agents
    : hooks.agentChoices
      ? STAND_IN_CHOICES
      : [{ id: agent.command.id, source: 'host' as const, label: agent.command.title }]
  ).map(({ id, source, label }) => ({
    id,
    source,
    label,
    options: configCache.read(id),
  }));
const memoryUse: MemoryUseHost = {
  report: async (ids) => {
    const staged = stagedReport(hooks.memory, ids);
    if (staged) return staged;
    return remoteHost
      ? parseMemoryReport(await remoteHost.call('memory.report'))
      : memoryReport(listenPaths().stateDir, () => sessionService.agentSessions());
  },
  endIdle: async (id) =>
    remoteHost
      ? (await remoteHost.call('memory.rest', { id })) === true
      : (await sessionService.restIdle(id)) > 0,
  leftOvers: async () => stagedLeftOvers(hooks.memory) ?? readLeftOvers(endedAgents()),
  endLeftOvers: async (chosen) => (stagedLeftOvers(hooks.memory) ? 0 : endLeftOvers(chosen, endedAgents())),
};
// The window looks at the processor as well: only it starts sub-sessions, and only it can tell somebody (ADR 0063).
let tellProcessor: () => void = () => {};
/** Agents in `lotsman listen`, as of the last look at it. */
let hostedAgents = 0;
const agentsHere = async (): Promise<readonly SessionOfGroup[]> =>
  remoteHost
    ? // An older `listen` does not know the question; then no session is named.
      parseAgentSessions(await remoteHost.call('agent.sessions').catch(() => []))
    : sessionService.agentSessions();
const processorStaged = stagedProcessor(hooks.processor, []) !== null;
const processorWatch = processorStaged
  ? null
  : startProcessorWatch({
      active: () => (remoteHost ? hostedAgents : liveAgentGroups().length) > 0,
      users: () => lookAtProcessor(10, agentsHere),
      onState: (state) => {
        console.log(
          `lotsman: processor ${state.overloaded ? 'overloaded' : 'fine'}, ${state.users.length} named`,
        );
        tellProcessor();
      },
      log: (line) => console.log(`lotsman: ${line}`),
    });
const waitingStarts = processorWatch
  ? new WaitingStarts({
      overloaded: () => processorWatch.state.overloaded,
      room: () => roomForSession().enough,
      onChange: () => tellProcessor(),
    })
  : null;
const processorHost: ProcessorHost = {
  threads: cpus().length,
  state: (ids) => stagedProcessor(hooks.processor, ids)?.state ?? processorWatch?.state ?? PROCESSOR_FINE,
  waiting: (ids) => stagedProcessor(hooks.processor, ids)?.waiting ?? waitingStarts?.list ?? [],
  look: (ids) => {
    const staged = stagedProcessor(hooks.processor, ids);
    return staged ? Promise.resolve(staged.state.users) : lookAtProcessor(3, agentsHere);
  },
  hold: (about) => waitingStarts?.hold(about) ?? null,
  takeBack: (id) => void waitingStarts?.takeBack(id),
  startNow: (id) => waitingStarts?.startNow(id) ?? false,
  follow: (listener) => (tellProcessor = listener),
};
// The window looks at the disk itself, also when `listen` hosts: the look is one `df`, and only a window can say
// it to somebody (ADR 0057).
let tellDisk: Parameters<DiskHost['follow']>[0] = () => {};
const diskStaged = stagedDisk(hooks.disk);
const diskWatch = diskStaged
  ? null
  : startDiskWatch({
      stateDir: listenPaths().stateDir,
      log: (line) => console.log(`lotsman: ${line}`),
      onNotice: (low) => tellDisk(low),
    });
/** The only place that names them: whatever looks or removes is handed its folders. */
const OLD_FILE_ROOTS = ['/tmp', '/var/tmp'];
/** The temporary folders of sessions that rest, by what this window knows of them now (ADR 0057). */
const restingFolders = (sessions: () => readonly SessionFolder[]): SessionTmpCleaner | null =>
  tmpFolders &&
  new SessionTmpCleaner({
    folders: tmpFolders,
    stateDir: listenPaths().stateDir,
    heads: () => sessionStore.heads(),
    log: (line) => console.log(`lotsman: ${line}`),
    rests: (id) => sessions().some((one) => one.id === id && !one.goesOn),
  });
/** The worktrees Lotsman makes for chats (ADR 0060). */
const chatFolders = new OwnFolders({
  root: ownFoldersRoot(),
  log: (line) => console.log(`lotsman: ${line}`),
  setup: (common) => folderSetupOf(readSettings(paths.settingsFile).settings, common),
});
const folderTidier = hostLock
  ? tidyOwnFolders(
      chatFolders,
      () => sessionStore.heads().map(({ cwd }) => cwd),
      (line) => console.log(`lotsman: ${line}`),
    )
  : null;
const folderKeeper = new FolderKeeper({
  folders: chatFolders,
  log: (line) => console.log(`lotsman: ${line}`),
});
const folderSettler = hostLock
  ? settleFolders(folderKeeper, (line) => console.log(`lotsman: ${line}`))
  : null;
const diskHost: DiskHost = {
  follow: (listener) => {
    tellDisk = listener;
    listener(diskStaged ?? diskWatch?.notice ?? null);
  },
  told: () => diskWatch?.told(),
  fileSystems: async () =>
    diskStaged ? stagedFileSystems(diskStaged) : ((await diskWatch?.look()) ?? readFileSystems()),
  look: async (sessions, signal, onProgress) =>
    diskStaged
      ? { worktrees: stagedWorktrees(sessions), more: false }
      : lookAtWorktrees({ sessions, signal, onProgress, own: chatFolders }),
  measure: async (paths, onSize, signal) =>
    diskStaged
      ? paths.forEach((path, at) => onSize(path, (at + 3) * 217_000_000))
      : measureWorktrees(paths, onSize, signal),
  remove: async (shown, sessions) =>
    diskStaged ? { removed: false, because: [] } : removeWorktree(shown, sessions),
  chatFolders: async (users, signal, onProgress) =>
    diskStaged
      ? stagedChatFolders(users)
      : withKept(await folderKeeper.list(users, signal, onProgress), keptFolders(listenPaths().stateDir)),
  removeChatFolder: async (id, agreed, users, forGood) =>
    diskStaged
      ? { removed: false, stays: ['busy'], ignored: null, toSave: null }
      : folderKeeper.remove(id, { agreed, users, forGood }),
  oldFiles: {
    look: async (sessions, signal, onProgress) =>
      diskStaged
        ? stagedOldFiles()
        : lookAtOldFiles({
            roots: OLD_FILE_ROOTS,
            folders: sessions.map(({ cwd }) => cwd),
            signal,
            onProgress,
          }),
    remove: async (chosen, sessions, onProgress) =>
      diskStaged
        ? { removed: [], stayed: chosen }
        : removeOldFiles(chosen, {
            roots: OLD_FILE_ROOTS,
            folders: () => sessions().map(({ cwd }) => cwd),
            onProgress,
          }),
    resting: async (sessions) =>
      diskStaged
        ? sessions()
            .slice(0, 2)
            .map(({ id }, at) => ({ name: `staged${at}`, sessions: [id], bytes: (2 - at) * 180_000_000 }))
        : ((await restingFolders(sessions)?.resting()) ?? []),
    removeResting: async (name, sessions) =>
      !diskStaged && ((await restingFolders(sessions)?.removeResting(name)) ?? false),
  },
};
// Read each time: whoever runs the sessions, `listen` or this window, writes it.
const endedAgents = (): ReadonlySet<string> => new Set(readEndedAgents(listenPaths().stateDir));
keepEndedAgents(listenPaths().stateDir, (line) => console.log(`lotsman: ${line}`));
if (remoteHost) console.log('lotsman: sessions run in lotsman listen');
// Where an agent's `lotsman_screenshot` / `lotsman_restart` land, and the restart this copy resumes from.
const selfControl = selfControlHost(listenPaths(), remoteHost && (await askForTurns(remoteHost)));
// Other devices' sessions through `listen`'s node over the same link, while it holds the node (ADR 0034 §8).
const listenDevices = remoteHost ? linkedDevices(remoteHost) : null;
// `listen` gets the offers while it holds the node, and hands them to this window. An older one cannot.
listenDevices
  ?.takeOffers(takeOffer)
  .catch((error: unknown) => deviceLog(`offers: ${error instanceof Error ? error.message : String(error)}`));
// An older `listen` does not pass these on; then a copy to this device is refused there with a sentence.
listenDevices
  ?.takeCopies(answerCopy)
  .catch(() => deviceLog('copied settings do not come through this lotsman listen; start it again'));
const remoteDevices = remoteSource(
  {
    state: () => windowNode.keeper.state,
    peers: () => windowNode.peers(),
    fetcher: windowNode.fetcher,
    openTunnel: (device) => windowNode.openTunnel(device),
    sendFile: (device, bytes, offer) => windowNode.sendFile(device, bytes, offer),
    takeOver: (device, request, target) => windowNode.takeOver(device, request, target),
    offers: windowNode.offers,
    copyCall: windowNode.copyCall,
  },
  () => (listenDevices && !remoteHost!.link.closed ? listenDevices : null),
  () => connectSessionHost(listenPaths().stateDir),
);
const settingsCopy = settingsCopyHost({
  stateDir: listenPaths().stateDir,
  here: hostname(),
  read: () => readSettings(paths.settingsFile),
  save: (next) => {
    saveSettings(paths.settingsFile, next);
    speechProvider = speechSetting(next);
    hearing = hearingSetting(next);
    dictates = dictationAgreed(next);
    copyWindow?.settingsCopied(next);
  },
  systemServers: systemMcp,
  agents: {
    find: (id, source) => {
      const installed = setup.found.agents.filter((agent) => agent.id === id);
      const found = installed.find((agent) => agent.source === source) ?? installed[0];
      return found ? { id, source: found.source } : null;
    },
    offers: (id, model) => {
      const options = configCache.read(id);
      return options === null || offersModel(options, model);
    },
  },
  finds: async (command) => (await whichAsync(command)) !== null,
  applied: () => void rebuildMcp().then(() => mcpDefaultsChanged()),
  keys: speechKeys,
  secrets: mcpSecretStore,
  call: remoteDevices.copyCall,
  window: () => copyWindow,
  log: deviceLog,
});
// With `listen` hosting, an open `W…` may be its card of a session no window shows: not stale.
if (!remoteHost) windowQuestions.cancelStale();
const turnWriter = createTurnWriter(sessionStore);
/** What is read again and again of the store, by this window and by paired devices: never a whole pass. */
const mySessions = ownSessions(sessionStore, () => turnWriter.flush());
if (hostLock) {
  ownShelf();
  windowArchived?.start();
  windowAging?.start();
}
windowTakeOver = takeOverHost(
  hostedPorts({
    store: sessionStore,
    service: sessionService,
    flush: () => turnWriter.flush(),
    readState: (agent, cwd, id, account) =>
      readAgentState(agent, cwd, id, stateRootsOf(paths.settingsFile, account)),
    now: () => new Date().toISOString(),
  }),
);

// Priel's touch widgets, if installed. Absent is normal: the app is whole without them.
const priel = await loadPriel();
if (process.env.LOTSMAN_PRIEL_LOG) console.log(`lotsman: ${priel.note}`);

// Priel is optional: without libpriel (or with LOTSMAN_PRIEL=0) the composer keeps gjsify's bar.
usePriel((await loadPrielBar(process.env)).namespace);

// Before any agent starts: they inherit it, and gjsify's devtools bridge then refuses this window,
// the one that asks a person to approve their tool calls (#151, gjsify ADR 0154).
process.env[DEVTOOLS_DENY_ENV] = devtoolsDenyValue(process.env, APP_ID);

/** The app's own accent (#323), above the theme and below a person's own `gtk.css`; follows dark mode. */
function installAccent(): void {
  const display = Gdk.Display.get_default();
  if (!display) return;
  const manager = Adw.StyleManager.get_default();
  const accent = Adw.AccentColor[ACCENT.toUpperCase() as 'TEAL'];
  const provider = new Gtk.CssProvider();
  const load = () =>
    provider.load_from_string(
      accentCss(
        Adw.accent_color_to_rgba(accent).to_string(),
        Adw.accent_color_to_standalone_rgba(accent, manager.get_dark()).to_string(),
      ),
    );
  load();
  manager.connect('notify::dark', load);
  Gtk.StyleContext.add_provider_for_display(display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
}

/** The window on screen, for a probe that wrote an entry to redraw. */
let optionsChanged: () => void = () => {};

setup.onOffered = () => optionsChanged();
// A pinned stand-in is nothing to ask. `LOTSMAN_APP_NO_OPTIONS_PROBE` turns it off.
const probeOff = Boolean(hooks.agent) || hooks.noOptionsProbe === true;
let startupProbed = false;

/** Claude Code is here on the person's own install, or was: only that one can have several accounts. */
const hasClaude = (): boolean =>
  setup.found.agents.some(({ id, source }) => id === CLAUDE_COMMAND.id && source === 'host') ||
  readSettings(paths.settingsFile).settings.agentAccounts !== undefined;
const accountPorts: AccountEditPorts = {
  settingsFile: paths.settingsFile,
  stateDir: listenPaths().stateDir,
  sessions: () => {
    turnWriter.flush();
    return sessionStore.heads().filter((head) => !isAgentChild(head));
  },
};
/** The window whose chats offer the accounts. */
let accountsWindow: MainWindow | null = null;
const accountActions: AccountsPageActions = {
  list: () => accountEntries(accountPorts),
  add: (given) => addAccount(accountPorts, given),
  rename: (id, name) => renameAccount(accountPorts, id, name),
  remove: (id) => removeAccount(accountPorts, id),
  command: (account) => accountCommand(accountPorts, account),
  signedIn: (account) => signedIn(accountCommand(accountPorts, account)),
  onSignedIn: (account) => accountsWindow?.accountSignedIn(CLAUDE_COMMAND.id, account),
  onChanged: () => accountsWindow?.accountsChanged(),
};

/** Once, after the window is drawn: ask the agents whose options are missing or from an older version. */
function startOptionsProbe(): void {
  if (startupProbed || probeOff) return;
  startupProbed = true;
  void setup.probe();
}

/** What the window needs of an agent that came while it was open. */
function foundAgent(): FoundAgent {
  const { agent: first, adapters } = setup.found;
  const { command, source } = first ?? agent;
  const said = noticeFor(source);
  return {
    agent: command,
    agentSource: source,
    newChatAgents: () => setup.newChatAgents(),
    adapterOffers: adapters,
    ...(said ? { notice: said } : {}),
  };
}

/** An adapter was installed or updated from the window: ask that agent again, whatever its entry says. */
function reprobeAgent(id: string): void {
  if (probeOff) return;
  void setup.probe([{ id, source: 'host', label: agentLabel(id) }], { force: true });
}

const updateRecords = updateRecordsFile(listenPaths().stateDir);
const updater = sharedUpdater();
const updateMode = (): AgentUpdateMode => agentUpdatesSetting(readSettings(paths.settingsFile).settings);
/** The agents' versions and updates (ADR 0054), one for the window: its cards and its preferences. */
const updates = new ProgramUpdates({
  gather: (force) =>
    gatherPrograms({
      cacheFile: adapterVersionsFile(),
      bundled: effectiveCatalog(paths.dataDir),
      ...(force ? { force: true } : {}),
      // "Off": nothing is asked of anybody until the person presses "Check now".
      ...(!force && updateMode() === 'off' ? { offline: true } : {}),
    }),
  updater,
  records: () => readUpdateRecords(updateRecords),
  saveRecord: (key, record) => saveUpdateRecord(updateRecords, key, record),
  checkedAt: () => lastChecked(adapterVersionsFile()),
  mode: updateMode,
  saveMode: (mode) =>
    void saveSettings(paths.settingsFile, withAgentUpdates(readSettings(paths.settingsFile).settings, mode)),
  tries: () => readTries(sharedUpdatesDir()),
  markTold: (keys, shown) => markTold(updateRecords, keys, shown),
});
/** Updates by themselves, where the person chose that (ADR 0054). `lotsman listen` runs the same loop. */
const byItself = hooks.agent
  ? null
  : autoUpdates({
      mode: updateMode,
      bundled: effectiveCatalog(paths.dataDir),
      updater,
      freeConnection,
      done: (state, record) => {
        saveUpdateRecord(updateRecords, state.known.key, record);
        updates.updated();
        if (record.outcome === 'updated' && state.known.inChats) updates.changed(state.known.agentId);
      },
      log: (line) => console.log(`lotsman: agent updates — ${line}`),
    });
const agentUse = shareAgentUse(() => sessionService.agentSessions());

const status = await runAdwaitaApp({
  applicationId: APP_ID,
  onStartup: (app) => {
    installHoldActions(app, hold);
    installListenAction(app, listen);
    // A selectable label that takes the focus selects all of its text, and the transcript is made
    // of them: opening a session painted the first message as one selection nobody had made.
    const settings = Gtk.Settings.get_default();
    if (settings) settings.gtkLabelSelectOnFocus = false;
    installAccent();
  },
  css: APP_CSS,
  about: {
    applicationName: APP_NAME,
    applicationIcon: APP_ID,
    developerName: 'JumpLink / Art+Code Studio',
    version: APP_VERSION,
    website: 'https://jumplink.eu/lotsman/',
    license: 'AGPL-3.0-or-later',
    comments: _(
      'Lotsman is an AI assistant for your computer that works with different providers. It answers questions, works on your files and takes care of tasks for you.',
    ),
  },
  // The same read `lotsman sessions` does, principal filter included: two surfaces listing different
  // sessions from one file would make one of them wrong, and nobody could say which.
  createWindow: (app) => {
    const win = new MainWindow(app, {
      hooks,
      sessionService,
      sessionEnded: (id: string) => {
        tmpFolders?.end(id);
        chatFolders.end(id, mySessions.head(id)?.cwd ?? null);
      },
      deviceLooks,
      pages: (window) => windowPages({ window, store: sessionStore, appId: APP_ID }),
      // The sessions the host runs: `listen`'s over the link, else this process's own service.
      ...(remoteHost
        ? {
            hostCancel: (id: string) => void remoteHost.call('cancel', { id }).catch(() => undefined),
            hostEnd: (id: string) => endOnHost((op, args) => remoteHost.call(op, args), id),
            hostVouch: async (request: ControlRequest) =>
              vouchedOf(
                await remoteHost.call('vouch', { request: { id: request.id, proof: request.proof } }),
              ),
          }
        : {
            // A chat a paired device opened here has a token no chat of the window issued.
            hostVouch: async ({ id, proof }: ControlRequest) =>
              vouchedOf(vouchedIn(sessionService, vouchFor, { id, proof })),
          }),
      hostLive: remoteHost
        ? async () => {
            const entries = parseLiveEntries(await remoteHost.call('list'));
            hostedAgents = entries.filter((entry) => entry.agent).length;
            return entries;
          }
        : async () => {
            const result = await callHost(sessionService, { kind: 'person' }, 'list', {});
            return result.ok ? parseLiveEntries(result.value) : [];
          },
      hostRestart: remoteHost
        ? (id, stop) => remoteHost.call('restart', { id, stop })
        : (id, stop) => sessionService.restart(id, stop),
      memoryState,
      memoryUse,
      ...(processorWatch || processorStaged ? { processor: processorHost } : {}),
      // Where there is no `/proc`, nothing could be told of a worktree.
      ...(process.platform === 'linux' ? { disk: diskHost } : {}),
      supervisedMcpServers: () => readOnlyMcpServers(paths.settingsFile),
      memoryAgent: {
        setting: () => memoryAgentSetting(readSettings(paths.settingsFile).settings),
        agents: memoryAgentChoices,
        incidents: () => incidentStore(listenPaths().stateDir).read(),
        searches: memorySearchStore(listenPaths().stateDir),
        report: () => memoryUse.report([]),
        leftOvers: () => memoryUse.leftOvers(),
        folder: () => {
          const folder = join(listenPaths().stateDir, 'memory-search');
          ensureDir(folder);
          return folder;
        },
        room: (state) => sessionRoom(readMemory(), state).enough,
        tooTight: () => memoryTooTight(),
        log: (line) => console.log(`lotsman: ${line}`),
      },
      ...(remoteHost
        ? {
            remoteBackend: remoteBackends(remoteHost),
            watchHostLink: (watcher) => {
              unfollowHost = followHost(remoteHost, () => linkToHost(listenPaths().stateDir), watcher);
            },
          }
        : {}),
      agent: agent.command,
      agentSource: agent.source,
      ...(emptyView?.kind === 'no-agent'
        ? { noAgent: emptyView, firstRun: { setup, look: firstLook, found: foundAgent } }
        : {}),
      ...(notice ? { notice } : {}),
      rememberNotice: (id) => {
        try {
          writeNotices(noticesPath, markSeen(readNotices(noticesPath).notices, id));
        } catch (error) {
          console.log(
            `lotsman: could not remember the notice — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      permissionMode: readSettings(paths.settingsFile).settings.permissionMode ?? 'manual',
      autoAfterRestart: {
        on: () => autoAfterRestart(readSettings(paths.settingsFile).settings),
        switchOn: () => {
          try {
            saveSettings(
              paths.settingsFile,
              withAutoAfterRestart(readSettings(paths.settingsFile).settings, true),
            );
          } catch (error) {
            console.log(
              `lotsman: could not remember Auto after a restart — ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        },
      },
      onPermissionMode: (mode: PermissionMode) => {
        try {
          saveSettings(
            paths.settingsFile,
            withPermissionMode(readSettings(paths.settingsFile).settings, mode),
          );
        } catch (error) {
          console.log(
            `lotsman: could not remember the permission mode — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      newChat: cwd ? { cwd: () => newChatFolder(cwd), home: facts.home } : null,
      ...(savedNewChat ? { newSessionMemory: savedNewChat } : {}),
      onNewSessionMemory: (memory: NewSessionMemory) => {
        try {
          saveSettings(
            paths.settingsFile,
            withNewChatMemory(readSettings(paths.settingsFile).settings, memory),
          );
        } catch (error) {
          console.log(
            `lotsman: could not remember the new chat's settings — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      usedFolders: () => {
        const { lastCwd, earlierCwds = [] } = readSettings(paths.settingsFile).settings;
        return lastCwd === undefined ? earlierCwds : [lastCwd, ...earlierCwds];
      },
      ...(pinnedFolder ? {} : { startFolder: { get: loadStartFolder, keep: saveStartFolder } }),
      onFolderUsed: (used: string) => {
        try {
          saveSettings(paths.settingsFile, withLastCwd(readSettings(paths.settingsFile).settings, used));
        } catch (error) {
          console.log(
            `lotsman: could not remember the folder — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      ownFolder: {
        root: () => chatFolders.root,
        look: (cwd, from) => chatFolders.look(cwd, from),
        make: (cwd, wish, signal) => chatFolders.make(cwd, wish, signal),
        moved: (old, fresh) => chatFolders.joinAs(old, fresh),
        isOwn: (cwd, session) => chatFolders.isOwnOf(cwd, session),
        desk: {
          // An agent makes no worktree on a disk that is nearly full; the person sees the banner (ADR 0057).
          check: async (cwd, wish) =>
            (await nearlyFull(ownFoldersRoot())) ? { why: 'space' } : chatFolders.check(cwd, wish),
          bySession: () => chatFolders.bySession(),
          isAway: (session) => chatFolders.isAway(session),
        },
        setup: ({ common }) => folderSetupOf(readSettings(paths.settingsFile).settings, common) ?? '',
        saveSetup: ({ common }, command) =>
          void saveSettings(
            paths.settingsFile,
            withFolderSetup(readSettings(paths.settingsFile).settings, common, command),
          ),
        goesWithArchive: () =>
          process.platform === 'linux' && !keepsArchivedFolders(readSettings(paths.settingsFile).settings),
        remembered: ({ common }) => wantsOwnFolder(readSettings(paths.settingsFile).settings, common),
        remember: ({ common }, on) => {
          const { settings } = readSettings(paths.settingsFile);
          if (wantsOwnFolder(settings, common) === on) return;
          try {
            saveSettings(paths.settingsFile, withOwnFolder(settings, common, on));
          } catch (error) {
            console.log(
              `lotsman: could not remember the choice of a working folder — ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        },
      },
      ...(modelPolicy ? { modelPolicy } : {}),
      configCache,
      ...(hooks.agent ? {} : { updates }),
      onAdapterChanged: (agentId: string) => {
        seenAdapters = compareAdapterStamps(seenAdapters, programStamps(updates.states ?? [])).seen;
        reprobeAgent(agentId);
      },
      ...(speech.engine ? { speech: speech.engine } : {}),
      ...(speech.setup ? { speechSetup: speech.setup } : {}),
      ...(speech.unavailable ? { speechUnavailable: speech.unavailable } : {}),
      readAloud: readSettings(paths.settingsFile).settings.readAloud === true,
      ...(readSettings(paths.settingsFile).settings.conversationIdleSeconds !== undefined
        ? { conversationIdleSeconds: readSettings(paths.settingsFile).settings.conversationIdleSeconds! }
        : {}),
      ...(readSettings(paths.settingsFile).settings.conversationEndOfTurnMs !== undefined
        ? { conversationEndOfTurnMs: readSettings(paths.settingsFile).settings.conversationEndOfTurnMs! }
        : {}),
      // Read when the microphone opens, not once: a change in the preferences holds from the next
      // time the conversation listens.
      conversationPatience: () => conversationPatienceSetting(readSettings(paths.settingsFile).settings),
      dictationAutoSend: readSettings(paths.settingsFile).settings.dictationAutoSend !== false,
      onDictationAutoSend: (on: boolean) => {
        try {
          saveSettings(
            paths.settingsFile,
            withDictationAutoSend(readSettings(paths.settingsFile).settings, on),
          );
        } catch (error) {
          console.log(
            `lotsman: could not remember sending dictation — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      textOnly: readSettings(paths.settingsFile).settings.textOnly === true,
      onTextOnly: (on: boolean) => {
        try {
          saveSettings(paths.settingsFile, withTextOnly(readSettings(paths.settingsFile).settings, on));
        } catch (error) {
          console.log(
            `lotsman: could not remember text only — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      ...(readSettings(paths.settingsFile).settings.mainFace
        ? { mainFace: readSettings(paths.settingsFile).settings.mainFace! }
        : {}),
      onMainFace: (face: MainFace) => {
        try {
          saveSettings(paths.settingsFile, withMainFace(readSettings(paths.settingsFile).settings, face));
        } catch (error) {
          console.log(
            `lotsman: could not remember how the main session is shown — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      speakPromised: () => promisedNoticesSetting(readSettings(paths.settingsFile).settings).aloud,
      quietHours: () => promisedNoticesSetting(readSettings(paths.settingsFile).settings).quiet,
      fillerWords: () => saysFillerWords(readSettings(paths.settingsFile).settings),
      offerFastModel: () => offersFastModel(readSettings(paths.settingsFile).settings),
      onFastModelRefused: () => {
        try {
          saveSettings(
            paths.settingsFile,
            withFastModelOffer(readSettings(paths.settingsFile).settings, false),
          );
        } catch (error) {
          console.log(
            `lotsman: could not remember keeping the model — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      onReadAloud: (on: boolean) => {
        try {
          saveSettings(paths.settingsFile, withReadAloud(readSettings(paths.settingsFile).settings, on));
        } catch (error) {
          console.log(
            `lotsman: could not remember reading aloud — ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
      dictation,
      hold,
      ...(priel.kit ? { priel: priel.kit } : {}),
      listen,
      get mcpServers() {
        return mcpServers.length > 0 ? mcpServers : undefined;
      },
      mcpDefaults,
      mcpDefaultsKeeper: {
        differ: (toggles) => {
          const { settings } = readSettings(paths.settingsFile);
          return withDefaultsFrom(settings, systemMcp(), toggles) !== settings;
        },
        keep: (toggles) => {
          try {
            const { settings } = readSettings(paths.settingsFile);
            saveSettings(paths.settingsFile, withDefaultsFrom(settings, systemMcp(), toggles));
          } catch (error) {
            console.error(`lotsman: the servers of new chats: ${String(error)}`);
          }
        },
      },
      mcpKnown: () => switches().known,
      ownMcpServers,
      canHoldOwnMcp,
      ...(runRequests ? { runRequests } : {}),
      remoteQuestions,
      // The inbox `listen` or this window's node writes to: one per profile, under its state directory.
      ...(devicesOn
        ? { receivedFiles: new FileInbox(join(listenPaths().stateDir, 'devices', 'inbox')) }
        : {}),
      ...(devicesOn
        ? {
            remoteSessions: {
              peers: () => remoteDevices.peers(),
              fetcher: remoteDevices.fetcher,
              questions: () => remoteQuestions.read(),
              answer: (id: string, text: string) => remoteQuestions.answer(id, text),
              listenHoldsNode: () => remoteDevices.listenHoldsNode(),
              tunnel: (device: string) => remoteDevices.tunnel(device),
              upload: (
                device: string,
                bytes: Uint8Array,
                offer: { name?: string; mime?: string; meta?: unknown },
              ) => remoteDevices.upload(device, bytes, offer),
            },
          }
        : {}),
      windowQuestions,
      mcpRequests,
      selfControl,
      unsentDir: listenPaths().stateDir,
      // **Only when no agent is pinned.** `LOTSMAN_APP_AGENT` means "this agent, for everything in this window"
      // — a fixture record naming `opencode` must be answered by the stand-in, not start a real one.
      // **`LOTSMAN_APP_AGENT_CHOICES` is the one case a pinned stand-in resolves recorded agents**, and it
      // answers every id with the stand-in, so the picker can be photographed without a real second agent.
      ...(hooks.agent && hooks.agentChoices
        ? {
            newChatAgents: withAccounts(
              STAND_IN_CHOICES,
              readSettings(paths.settingsFile).settings.agentAccounts,
            ),
            resolveAgent: async (id: string, source: AgentSource | undefined, account?: string) => ({
              agent: {
                command: { ...agent.command, id, ...(account === undefined ? {} : { account }) },
                source: source ?? 'host',
                version: null,
                isolation: null,
              },
            }),
          }
        : {}),
      // The accounts afresh each time: one added in Preferences is there without a restart (ADR 0056).
      ...(!hooks.agent && setup.found.agents.length > 0
        ? {
            newChatAgents: () => setup.newChatAgents(),
          }
        : {}),
      recentModels: (agentId) => recentModels(sessionStore.heads(), agentId),
      accountsFor: (ref, model) => accountChoicesFor(paths.settingsFile, listenPaths().stateDir, ref, model),
      ...(startup.adapters.length > 0 ? { adapterOffers: startup.adapters } : {}),
      ...(hooks.agent
        ? {}
        : {
            resolveAgent: (id, source, account) => setup.resolve(id, source, account),
          }),
      preferences: {
        ...(hooks.agent ? {} : { updates }),
        ...(!hooks.agent && hasClaude() ? { accounts: accountActions } : {}),
        // The file is read afresh on every open and after every choice, so the rows show the file, not a
        // memory of it. Never a blocking child: with no host answer yet (`detected` null) the PATH walk
        // is all that runs, and inside a Flatpak the host rows say "Checking…" until `detect` answers.
        // Outside a Flatpak there is no host question, so `detect` is `null` and the cheap rows are final.
        load: (detected) => {
          const file = paths.settingsFile;
          const { settings, problem, problemKind } = readSettings(file);
          const context = detected ?? resolveContext(paths, false, false);
          return settingsChoicesView(context.detections, BUNDLED_AGENTS, settings, {
            bundledAvailable: context.bundledAvailable,
            problem,
            problemKind,
            backupPath: backupPath(file),
            hostPending: detected === null && sandboxed,
            homeDir: GLib.get_home_dir(),
          });
        },
        detect: sandboxed
          ? async () => {
              try {
                return await resolveContextAsync(paths);
              } catch {
                // A probe that threw means "no host answer": the cheap rows, now final.
                return resolveContext(paths, false, false);
              }
            }
          : null,
        // A read before each write, so a choice here keeps what the other preferences group saved.
        save: (choice) =>
          saveSettings(paths.settingsFile, withAgent(readSettings(paths.settingsFile).settings, choice)),
        loadMode: () => desktopMode(readSettings(paths.settingsFile).settings),
        saveMode: (mode) =>
          saveSettings(paths.settingsFile, withDesktopMode(readSettings(paths.settingsFile).settings, mode)),
        loadContextLimit: (agentId) =>
          contextLimitSetting(readSettings(paths.settingsFile).settings, agentId),
        saveContextLimit: (agentId, tokens) =>
          saveSettings(
            paths.settingsFile,
            withContextLimitSetting(readSettings(paths.settingsFile).settings, agentId, tokens),
          ),
        loadPatience: () => conversationPatienceSetting(readSettings(paths.settingsFile).settings),
        savePatience: (next) =>
          saveSettings(
            paths.settingsFile,
            withConversationPatience(readSettings(paths.settingsFile).settings, next),
          ),
        loadFillerWords: () => saysFillerWords(readSettings(paths.settingsFile).settings),
        saveFillerWords: (on) =>
          saveSettings(paths.settingsFile, withFillerWords(readSettings(paths.settingsFile).settings, on)),
        loadFastModelOffer: () => offersFastModel(readSettings(paths.settingsFile).settings),
        saveFastModelOffer: (on) =>
          saveSettings(paths.settingsFile, withFastModelOffer(readSettings(paths.settingsFile).settings, on)),
        loadPromised: () => promisedNoticesSetting(readSettings(paths.settingsFile).settings),
        savePromised: (next) =>
          saveSettings(
            paths.settingsFile,
            withPromisedNotices(readSettings(paths.settingsFile).settings, next),
          ),
        loadSpeech: () => speechSetting(readSettings(paths.settingsFile).settings),
        saveSpeech: (next) => {
          const result = saveSettings(
            paths.settingsFile,
            withSpeech(readSettings(paths.settingsFile).settings, next),
          );
          speechProvider = next;
          return result;
        },
        loadHearing: () => hearingSetting(readSettings(paths.settingsFile).settings),
        saveHearing: (next) => {
          const result = saveSettings(
            paths.settingsFile,
            withHearing(readSettings(paths.settingsFile).settings, next),
          );
          hearing = next;
          dictates = dictationAgreed(readSettings(paths.settingsFile).settings);
          return result;
        },
        speechKeys,
        checkSpeechKey: (vendor, use) => checkSpeechKey(vendor, use, speechAccess),
        speechVoices: {
          list: () => elevenLabsVoices(() => speechAccess('elevenlabs')),
          listen: (voice, text, signal) =>
            sayOnce({ provider: 'elevenlabs', voice }, text, () => speechAccess('elevenlabs'), signal),
        },
        loadNaming: () => namingSetting(readSettings(paths.settingsFile).settings),
        saveNaming: (next) =>
          saveSettings(
            paths.settingsFile,
            withNamingSetting(readSettings(paths.settingsFile).settings, next),
          ),
        loadMemoryAgent: () => memoryAgentSetting(readSettings(paths.settingsFile).settings),
        saveMemoryAgent: (next) =>
          saveSettings(paths.settingsFile, withMemoryAgent(readSettings(paths.settingsFile).settings, next)),
        memoryAgents: () => memoryAgents(memoryAgentChoices()),
        // The list New chat shows, with what each agent offered when it last answered.
        namingAgents: () =>
          setup.found.agents.map((agent) => ({
            id: agent.id,
            label: agent.label,
            options: configCache.read(agent.id),
          })),
        devices: {
          manager: windowNode.manager,
          nodeState: () => windowNode.keeper.state,
          look: (id) => deviceLooks.get(id),
          copy: settingsCopy.page,
        },
        mcp: {
          ...mcpStore,
          secrets: mcpSecretStore,
          oauth: {
            detect: (url) => detectAuth(url),
            signedIn: async (name) => (await mcpTokens.load(name).catch(() => null)) !== null,
            signIn: async (name, url) => {
              await oauthLogin(name, url, {
                store: mcpTokens,
                listen: listenForCallback,
                open: openInBrowser,
              });
              await rebuildMcp();
            },
            signOut: async (name) => {
              await oauthLogout(name, mcpTokens);
              await rebuildMcp();
            },
          },
          agentServers: readOwnServers,
        },
        loadAutoAfterRestart: () => autoAfterRestart(readSettings(paths.settingsFile).settings),
        saveAutoAfterRestart: (on) =>
          saveSettings(
            paths.settingsFile,
            withAutoAfterRestart(readSettings(paths.settingsFile).settings, on),
          ),
        loadKeepArchivedFolders: () => keepsArchivedFolders(readSettings(paths.settingsFile).settings),
        saveKeepArchivedFolders: (on) =>
          saveSettings(
            paths.settingsFile,
            withArchivedFoldersKept(readSettings(paths.settingsFile).settings, on),
          ),
        loadAutoArchive: () => autoArchiveDays(readSettings(paths.settingsFile).settings),
        saveAutoArchive: (days) =>
          saveSettings(paths.settingsFile, withAutoArchive(readSettings(paths.settingsFile).settings, days)),
        loadStartFolder,
        saveStartFolder,
        loadFolderSetup: () => readSettings(paths.settingsFile).settings.folderSetup ?? {},
        saveFolderSetup: (common, command) =>
          saveSettings(
            paths.settingsFile,
            withFolderSetup(readSettings(paths.settingsFile).settings, common, command),
          ),
        loadMainSession: () =>
          readSettings(paths.settingsFile).settings.mainSession?.[DEFAULT_MAIN_SESSION_KEY] ?? {},
        saveMainSession: (entry) =>
          saveSettings(
            paths.settingsFile,
            withMainSession(readSettings(paths.settingsFile).settings, DEFAULT_MAIN_SESSION_KEY, entry),
          ),
      },
      // The main session (ADR 0021): the pin in the state directory, its settings read per request.
      mainSession: {
        pinFile: join(listenPaths().stateDir, MAIN_PIN_FILE),
        dataDir: paths.dataDir,
        settings: () => readSettings(paths.settingsFile).settings.mainSession?.[DEFAULT_MAIN_SESSION_KEY],
        scope: () => readSettings(paths.settingsFile).settings.sessionTools ?? 'all',
        agentCalls: () => readSettings(paths.settingsFile).settings.agentCalls,
      },
      // Read whenever an agent process starts, so a saved change reaches the next start (ADR 0020).
      contextLimit: (agentId) => contextLimitSetting(readSettings(paths.settingsFile).settings, agentId),
      createSession: (record) => {
        turnWriter.flush();
        sessionStore.create(record);
      },
      saveWanted: (id, wanted) => {
        turnWriter.flush();
        sessionStore.update(id, (record) => withWanted(record, wanted));
      },
      saveReported: (id, reported) => {
        turnWriter.flush();
        sessionStore.update(id, (record) => withReported(record, reported));
      },
      saveFolder: (id, cwd, news) => {
        turnWriter.flush();
        sessionStore.update(id, (record) => withFolder(record, cwd, news));
      },
      toAccount: accountMover(paths.settingsFile),
      saveAccount: (id, account) => {
        turnWriter.flush();
        sessionStore.update(id, (record) => withAccount(record, account));
      },
      saveMcp: (id, names) => {
        turnWriter.flush();
        sessionStore.update(id, (record) => withMcp(record, names));
      },
      renameSession: (id, title) => {
        turnWriter.flush();
        return sessionStore.update(id, (record) => withUserTitle(record, title));
      },
      // ADR 0039: a session its agent did not name gets a name and an avatar symbol from the naming agent.
      nameSession: (record, sessionModel) =>
        nameSession(record, {
          setting: namingSetting(readSettings(paths.settingsFile).settings),
          // A pinned stand-in agent (tests, `LOTSMAN_APP_AGENT`) names nothing.
          resolve: async (id, source, account) => {
            if (hooks.agent) return null;
            const resolution = await setup.resolve(id, source, account);
            return 'agent' in resolution ? resolution.agent.command : null;
          },
          sessionModel: () => sessionModel,
          log: (line) => console.log(line),
          ...(modelPolicy ? { modelPolicy } : {}),
          tempDir: () => mkdtempSync(join(tmpdir(), 'lotsman-naming-')),
          removeDir: (dir) => rmSync(dir, { recursive: true, force: true }),
        }),
      nameRecord: (id, naming) => {
        turnWriter.flush();
        // A rename or a real agent title that arrived while the job ran wins; the answer is dropped whole,
        // so the icon never comes without the name it was picked for.
        return sessionStore.update(id, (record) =>
          needsNaming(record) ? withNaming(record, naming) : record,
        );
      },
      setParent: (id, parent) => {
        turnWriter.flush();
        sessionStore.update(id, (record) => withParent(record, parent));
      },
      loadSessions: () => refreshedList([], mySessions.heads(), (id) => sessionStore.get(id)),
      listed: mySessions,
      shelf: {
        call: (op, args) =>
          remoteHost ? remoteHost.call(op, args) : callShelf(ownShelf(), { kind: 'person' }, op, args),
        heads: () => {
          turnWriter.flush();
          return sessionStore.heads();
        },
      },
      loadSession: (id) => {
        turnWriter.flush();
        const record = sessionStore.get(id);
        return record && forPrincipal([record], LOCAL_PRINCIPAL)[0];
      },
      appendTurns: (sessionId, entries) => turnWriter.append(sessionId, entries),
      history: transcriptHistory(sessionStore, turnWriter),
      // ADR 0040: "Continue on this device" in the rows of another device's sessions.
      takeOver: {
        run: (device, request, target) => remoteDevices.takeOver(device, request, target),
        stateRoots: (account) => stateRootsOf(paths.settingsFile, account),
        offers: remoteDevices.offers,
        asksBeforeOffered: () => offerNeedsYes(readSettings(paths.settingsFile)),
        rightsOf: (device) =>
          windowNode.manager.list().devices.find((entry) => entry.id === device)?.rights ?? [],
        record: (id) => {
          turnWriter.flush();
          return sessionStore.get(id);
        },
        put: (record) => {
          turnWriter.flush();
          // A session that was moved away once comes back over its old record.
          if (sessionStore.get(record.id)) sessionStore.update(record.id, () => record);
          else sessionStore.create(record);
        },
        unput: (id, previous) => {
          turnWriter.flush();
          if (previous) sessionStore.update(id, () => previous);
          else sessionStore.remove(id);
        },
      },
    });
    optionsChanged = () => win.agentOptionsChanged();
    accountsWindow = win;
    mcpDefaultsChanged = () => win.mcpDefaultsChanged();
    // Low priority: the first frames are drawn before anything is spawned.
    win.connect('map', () => {
      GLib.idle_add(GLib.PRIORITY_LOW, () => {
        startOptionsProbe();
        return GLib.SOURCE_REMOVE;
      });
    });
    // After the window exists and off its first frame: the look runs `--version` of a few programs and may
    // ask for newer ones (at most once a day). A pinned stand-in agent has nothing of the person's to compare.
    if (!hooks.agent) {
      void updates.refresh().then(() => {
        // A program changed outside this window (npm in a terminal, `lotsman agents --update`, an agent's own
        // updater): looked for when the window comes to the front, at most once a minute, by reading the
        // files. A change made in this window refreshes what was seen first (`onAdapterChanged`), so it is
        // not reported a second time.
        seenAdapters = programStamps(updates.states ?? []);
      });
      byItself?.start();
      // A window may stay open for days, and `lotsman listen` may have updated something meanwhile.
      const daily = setInterval(() => {
        if (updateMode() !== 'off' && checkIsDue(adapterVersionsFile())) void updates.refresh();
        else win.showUpdateNews();
      }, TICK_MS);
      win.connect('destroy', () => clearInterval(daily));
      let lastLook = Date.now();
      win.connect('notify::is-active', () => {
        if (!win.isActive || Date.now() - lastLook < ADAPTER_LOOK_MS) return;
        lastLook = Date.now();
        const { changed, seen } = compareAdapterStamps(seenAdapters, programStamps(updates.states ?? []));
        seenAdapters = seen;
        for (const { agentId, at } of changed) win.adapterChanged(agentId, at);
        if (changed.length > 0) void updates.refresh();
      });
    }
    const mine = () => win.sessionsMoved();
    movedHook = mine;
    const takes = (offer: SessionOffer) => win.takeOffered(offer);
    offerHook = takes;
    copyWindow = win;
    // The node outlives the window: a later `s.moved` must not reach a window that is gone.
    win.connect('close-request', () => {
      if (movedHook === mine) movedHook = null;
      if (offerHook === takes) offerHook = null;
      if (copyWindow === win) copyWindow = null;
      settingsCopy.close();
      return false;
    });
    return win;
  },
});

// Lines still waiting for their batch; the window is gone, so a failure can only be logged.
try {
  turnWriter.flush();
} catch (error) {
  console.log(`lotsman: transcript write — ${error instanceof Error ? error.message : String(error)}`);
}

// The app ended without crashing. A quit (Ctrl+Q, the app menu) skips the window's close-request; what it
// cut off is offered on the next start instead of going on by itself (ADR 0045). After a restart the
// record is closed already and this changes nothing.
try {
  selfControl.journal.end('quit');
} catch (error) {
  console.log(`lotsman: unfinished work — ${error instanceof Error ? error.message : String(error)}`);
}
await setup.stop();
byItself?.stop();
agentUse.close();
resting?.close();
tmpCleaner?.close();
folderTidier?.close();
folderSettler?.close();
windowArchived?.close();
windowAging?.close();
memoryWatch?.close();
// What a window did not end (it closed with nothing running, so it shut no chat down) ends here.
await sessionService.close();
hostLock?.release();
unfollowHost();
remoteHost?.link.close();
await windowNode.dispose();
process.exit(status);
