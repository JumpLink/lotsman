/**
 * `@lotsman/core` — lotsman without a surface.
 *
 * Layer 2, between the protocol (`@lotsman/acp`) and whatever is rendering: which agent to start
 * and how to start it, the session a prompt turn runs in, the view models a chat is drawn from,
 * and the provider login. The CLI, the Adwaita window and an embedded widget are three consumers
 * of the same code, which is the whole reason this package exists — see
 * [ADR 0001](../../../docs/adr/0001-lotsman-as-an-embeddable-widget.md).
 *
 * **Nothing here knows a toolkit.** No `gi://`, no yargs, no widget: the pieces that need a
 * decision take it as an argument. Paths arrive as a `LotsmanPaths`, the agent choice as an
 * `AgentChoice`, the permission answer as a `ClientGate`. That is what lets a host put lotsman's
 * conversation in its own data directory, and what keeps every file in here testable on Node as
 * well as on GJS.
 *
 * **One door, and it is this file.** The package exports `.` only, so what a consumer may reach is
 * a decision made here rather than a side effect of the directory layout. An export added below is
 * a promise to the widget and to any host; an internal helper stays internal.
 */

// ── Translation ─────────────────────────────────────────────────────────────────────────────────
// The library's own gettext domain and the four call sites every string in here goes through. The
// translator is registered by `@lotsman/widget` (or by lotsman's app), because core must stay importable
// on Node where GJS's `gettext` module does not exist — ADR 0005.
export {
  LOTSMAN_TEXT_DOMAIN,
  _,
  _n,
  _p,
  N_,
  fmt,
  libraryTranslator,
  hasLibraryTranslator,
  setLibraryTranslator,
  type LibraryTranslator,
} from './i18n.ts';

// ── Where lotsman keeps things ────────────────────────────────────────────────────────────────────
// The shape, and the layout a host gets. The app's own XDG/`LOTSMAN_*` resolver stays in the app,
// and `envKnob` is how both sides read a knob under its new name and its old one.
export { envKnob } from './env.ts';
export { base64ToBytes, bytesToBase64 } from './bytes-base64.ts';
// A window lists its own devtools bus name so the agents it starts cannot drive it (#151).
export { DEVTOOLS_DENY_ENV, devtoolsDenyValue, ownDevtoolsBusName } from './devtools-deny.ts';
export { lotsmanPathsUnder, type LotsmanPaths } from './paths.ts';

// ── Which agent, and where its private HOME goes ─────────────────────────────────────────────────
export { describeChoice, type AgentChoice, type AgentChoiceSource } from './agents/choice.ts';
export {
  BUNDLED_AGENTS,
  BUNDLED_CATALOG,
  BUILT_IN_PREFIX,
  BUNDLED_PREFIX,
  bundledProgram,
  isBundledPath,
  parseBundledCatalog,
  type BundledAgent,
  type BundledArch,
  type BundledCatalog,
  type BundledDist,
} from './agents/catalog.ts';
export { builtInAgentModule, flatpakAgentModule, type FlatpakAgentModule } from './agents/flatpak-module.ts';
export {
  detectAgents,
  parseVersionOutput,
  resolveAgent,
  type AgentDetection,
  type AgentFacts,
  type AgentSource,
  type Resolution,
} from './agents/detect.ts';
export {
  chooseAgent,
  STAND_IN_AGENT_ID,
  standInCommand,
  standInScriptPath,
  STAND_IN_SCRIPT,
  type DevAgentChoice,
} from './agents/dev-agent.ts';
export {
  agentDownload,
  AgentInstallError,
  distFor,
  effectiveCatalog,
  installAgent,
  installedEntry,
  installedPath,
  installRoot,
  isInstalled,
  type AgentDownload,
  type InstallFailure,
  type InstallOptions,
} from './agents/install.ts';
export { isolationDirs, isolationEnv, prepareIsolation, type IsolationDirs } from './agents/isolation.ts';
export { DEFAULT_AGENT, findLauncher, launcherIds, LAUNCHERS, requireLauncher } from './agents/launcher.ts';
export { OPENCODE_COMMAND, OPENCODE_LOGIN } from './agents/opencode.ts';
export {
  CLAUDE_COMMAND,
  CLAUDE_INSTALL_COMMAND,
  claudeSignInHint,
  CLAUDE_SIGN_IN_PROGRAM,
} from './agents/claude.ts';
export {
  MCP_SERVERS_ENV,
  PI_COMMAND,
  PI_INSTALL_COMMAND,
  piMcpServers,
  piSignInHint,
  withMcpEnv,
  type PiMcpServer,
} from './agents/pi.ts';
export {
  canHoldOwnMcp,
  holdsOwnMcp,
  markedAgent,
  mcpFixedAtStart,
  mcpHoldOf,
  namesFor,
  onlyTheList,
  OWN_MCP_AGENTS,
  ownMcpMark,
  PI_OWN_MCP_ENV,
  withMcpHold,
  type KnownMcp,
  type McpHold,
} from './agents/own-mcp.ts';
export {
  claudeFolderMcp,
  claudeMcp,
  opencodeMcp,
  ownMcpServers,
  parseJsonc,
  piHasExtension,
  serverEntries,
  type AgentMcpEntry,
} from './agents/own-mcp-files.ts';
export {
  adapterSetupFor,
  installCommandFor,
  needsNode,
  signInHintFor,
  type AdapterSetup,
} from './agents/host-agents.ts';
export {
  adapterOutcomeView,
  adapterQuestionView,
  adapterRowView,
  adaptersToInstall,
  installAdapter,
  type AdapterInstallOptions,
  type AdapterInstallResult,
  type AdapterOffer,
  type AdapterOutcomeView,
  type AdapterQuestionView,
  type AdapterRowView,
} from './agents/adapter-setup.ts';
export {
  adapterPackageFor,
  installedPackageVersion,
  isNewerVersion,
  LATEST_CHECK_INTERVAL_MS,
  latestAdapterVersions,
  compareAdapterStamps,
  staleAdapterNotice,
  type StaleAdapterView,
  type AdapterVersionStamp,
  type LatestVersionsCache,
  type LatestVersionsDeps,
  type KnownReleases,
  type Release,
} from './agents/adapter-update.ts';
export {
  checkIsDue,
  hasOwnAgeRule,
  lastChecked,
  registryOf,
  releasesFor,
  releasesOf,
  versionInAnswer,
} from './agents/latest-versions.ts';
export {
  AGENT_UPDATE_MODES,
  agedRelease,
  comesByItself,
  DEFAULT_AGENT_UPDATES,
  duePlan,
  offeredUpdates,
  UPDATE_INTERVAL_MS,
  type AgentUpdateMode,
  type TriedVersion,
} from './agents/auto-update.ts';
export {
  classifyInstall,
  KNOWN_PROGRAMS,
  knownProgramName,
  type InstallOwner,
  type KnownProgram,
  type ProgramFacts,
  type ProgramInstall,
} from './agents/program-install.ts';
export {
  chatUpdates,
  selectPrograms,
  MIN_RELEASE_AGE_MS,
  unattendedPlan,
  updatePlan,
  versionIn,
  versionSource,
  wayBack,
  type ProgramState,
  type UpdateCommand,
  type UpdatePlan,
  type VersionSource,
} from './agents/program-update.ts';
export {
  gatherPrograms,
  packageBehind,
  programStamps,
  programVersion,
  shimTarget,
  type AdapterStamp,
  type ProgramLookup,
} from './agents/program-probe.ts';
export {
  runAlone,
  runBack,
  runUpdate,
  type AloneResult,
  type BackResult,
  type CommandRunner,
  type UpdateResult,
} from './agents/update-run.ts';
export {
  checkAnswers,
  programUpdater,
  shellRunner,
  type NotBegun,
  type ProgramUpdater,
  type UpdateRun,
} from './agents/program-updater.ts';
export {
  agentUpdateNote,
  aloneRecord,
  backOutcomeView,
  ownerLine,
  programLabel,
  programRowView,
  untoldUpdates,
  updateModeView,
  onlyByButton,
  recordLine,
  updateOfferView,
  updateOutcomeView,
  updateQuestionView,
  updateRecord,
  type UntoldView,
  type UpdateOutcomeView,
  type UpdateQuestionView,
  type UpdateRecord,
} from './agents/program-view.ts';
export { runAdapterInstall, type AdapterInstallDeps, type AdapterInstallRun } from './agents/adapter-run.ts';
export {
  runSignIn,
  signedIn,
  signInCommandFor,
  windowCanSignIn,
  type RunSignInDeps,
  type SignInOptions,
  type SignInResult,
  type SignInRun,
} from './agents/sign-in.ts';
export {
  gatherAgentFacts,
  folderGone,
  makeFolder,
  isLinkedWorktree,
  shortLivedFolder,
  gatherNodeMajor,
  gatherAgentFactsAsync,
  gatherCwdFacts,
  gatherResolveContext,
  gatherResolveContextAsync,
} from './agents/probe.ts';
export {
  bundledCommand,
  describeResolved,
  NO_AGENT_MESSAGE,
  resolveDefault,
  resolveDefaultWithNote,
  resolveRecorded,
  sameCommand,
  type DefaultResolution,
  type RecordedResolution,
  type ResolveContext,
  type ResolvedAgent,
  type ResolvedSource,
} from './agents/resolve.ts';
export {
  agentLabel,
  findNewChatAgent,
  needsPicker,
  agentsNow,
  newChatAgents,
  newChatLabel,
  withAccounts,
  withoutAccounts,
  type NewChatAgent,
  type NewChatAgents,
} from './agents/new-chat.ts';
export {
  FIRST_ACCOUNT,
  accountEnv,
  accountFolder,
  accountsOf,
  agentKey,
  agentOfKey,
  onAccount,
  parseAgentAccounts,
  type AgentAccount,
  type AgentAccounts,
} from './agents/accounts.ts';
export {
  chosenAgent,
  defaultAgentIndex,
  defaultNewSessionSpec,
  EMPTY_NEW_SESSION_MEMORY,
  folderName,
  newChatCard,
  parseNewSessionMemory,
  rememberedFor,
  rememberNewSession,
  offeredValues,
  resolveOffered,
  controlFor,
  resolveWanted,
  specChoices,
  unofferedWanted,
  validateNewSessionSpec,
  wantedFromChoices,
  type NewChatCard,
  type NewChatCardRow,
  type NewSessionAgent,
  type NewSessionMemory,
  type McpOffer,
  type NewSessionSpec,
  type OfferedValue,
  type SpecContext,
  type SpecValidation,
  type UnofferedWish,
  type WantedOptions,
} from './new-session.ts';
export {
  applyWanted,
  boundSession,
  reportedIn,
  unofferedSentence,
  offersModel,
  waitingRow,
  wantedFieldOf,
  type WantedField,
} from './wanted-options.ts';
export {
  currentSandboxFacts,
  FLATPAK_SPAWN,
  hostCwdArgv,
  hostProbeArgv,
  isSandboxed,
  runsOnHost,
  shellPathArgv,
  shellRunArgv,
  toHostCommand,
  type SandboxFacts,
} from './agents/sandbox.ts';
export { flatpakApp, insideForm, outsideForm, serversFor, type FlatpakApp } from './agents/flatpak-self.ts';
export {
  nextAgentScope,
  outOfMemoryIn,
  ownUnit,
  parseScopeEnd,
  scopedCommand,
  scopeOrPlain,
  scopesWork,
  setSessionScopes,
  strictScopeArgv,
  userUnitFrom,
  type AgentScope,
  type LimitedScope,
  type ScopeSettings,
} from './agents/scope.ts';
export {
  hasOwnTmp,
  inSessionTmp,
  SESSION_TMP_ENV,
  SESSION_TMP_RULE,
  setSessionTmp,
  withSessionTmp,
  type SessionTmp,
  type SessionTmpFolder,
} from './agents/session-tmp.ts';
export {
  AGENT_GROUP_ENV,
  cgroupMemory,
  cgroupOf,
  groupsFromProc,
  liveAgentGroups,
  measureAgents,
  onAgentEnd,
  onAgentStart,
  trackAgent,
  type AgentGroup,
} from './agents/agent-group.ts';
export {
  agentsAreTheCause,
  groupBytes,
  memoryMarks,
  memoryReadingFrom,
  MemoryStages,
  STAGE,
  stageOf,
  type GroupMemory,
  type MemoryMarks,
  type MemoryReading,
  type Stage,
} from './memory/stages.ts';
export { PAGES_LOOK_MS, PagesFirst } from './memory/pages-first.ts';
export {
  MEMORY_FINE,
  MemoryWatchdog,
  parseMemoryState,
  type MemoryWatchPorts,
  type MemoryWatchState,
  type WatchedGroup,
} from './memory/watchdog.ts';
export {
  mainCause,
  parseMemorySnapshot,
  processesFrom,
  PROGRAMS_KEPT,
  programName,
  programsOf,
  sharesFrom,
  snapshotOf,
  withShares,
  worthSharing,
  type MemoryCause,
  type MemorySnapshot,
  type ProcessMemory,
  type ProgramMemory,
  type SessionMemory,
} from './memory/cause.ts';
export { parseMemoryCause } from './memory/cause.ts';
export { lookAtMemory, type MemoryLookOptions, type SessionOfGroup } from './memory/look.ts';
export { endLeftOvers, leftOversFrom, readLeftOvers, type LeftOver } from './memory/leftovers.ts';
export {
  busyShare,
  overloadedNow,
  ProcessorLoad,
  processorPressureFrom,
  processorTimeFrom,
  waitsForMinutes,
  type ProcessorPressure,
  type ProcessorTime,
} from './processor/load.ts';
export { busyUnits, processorUsers, type ProcessorUser, type UnitUse } from './processor/use.ts';
export { lookAtProcessor } from './processor/look.ts';
export {
  PROCESSOR_FINE,
  ProcessorWatch,
  type ProcessorState,
  type ProcessorWatchPorts,
} from './processor/watch.ts';
export {
  DISK_STAGE,
  diskMarks,
  diskStageOf,
  DiskStages,
  diskText,
  diskToTell,
  fileSystemsFrom,
  parseTold,
  stillTold,
  withTold,
  type DiskPlace,
  type DiskRole,
  type DiskStage,
  type FileSystem,
  type LowDisk,
  type ToldDisks,
} from './disk/space.ts';
export {
  isInside,
  keptBecause,
  pathPatterns,
  pathsInUse,
  QUIET_MS,
  repositoryName,
  sizesFrom,
  worktreesFrom,
  worktreeStateFrom,
  type KeptReason,
  type ListedWorktree,
  type RepositoryWorktrees,
  type Worktree,
  type WorktreeSession,
  type WorktreeState,
  REBUILT as REBUILT_FOLDERS,
} from './disk/worktrees.ts';
export {
  folderTitle,
  isBranchName,
  isOwnFolderId,
  isStartPoint,
  hasNoChat,
  neverUsed,
  OWN_FOLDER_LOCK,
  ownBranchName,
  ownFolderElsewhere,
  ownFolderGoesLine,
  ownFolderLine,
  ownFolderMade,
  ownFolderName,
  ownFolderNoteFrom,
  ownFolderOfferFrom,
  ownFolderProblemText,
  ownFolderReach,
  UNUSED_MS,
  type DeletedChat,
  type OwnFolderNote,
  type OwnFolderOffer,
  type OwnFolderProblem,
  type OwnFolderWish,
} from './disk/own-folder.ts';
export {
  chooseCopies,
  copiesLine,
  isSetupCommand,
  MOST_COPY_LIST,
  notFetchedLine,
  plainOutput,
  SETUP_LIMIT_MS,
  setupLine,
  setupNote,
  setupWorked,
  type CopiedFile,
  type CopyChoice,
  type FolderLine,
  type SetupEnd,
} from './disk/folder-ready.ts';
export {
  COMMITS_SCRIPT,
  FOLDER_PATH_MOST,
  folderEndedAt,
  folderKeptBecause,
  folderLookFrom,
  inUseFrom,
  isAllPushed,
  isFolderName,
  isGoodRoot,
  isSafeCheckout,
  LEAVING,
  LOOK_SCRIPT,
  REMOVE_SCRIPT,
  REPOSITORY_SCRIPT,
  repositoryFrom,
  usePattern,
  USE_SCRIPT,
  type FolderKept,
  type FolderLook,
  type FolderOwners,
  type InUse,
  type Repository,
} from './disk/session-folders.ts';
export {
  isPlainName,
  OLD_LIST_SCRIPT,
  OLD_LOOK_SCRIPT,
  OLD_REMOVE_SCRIPT,
  OLD_USE_SCRIPT,
  oldFamilies,
  oldKeptBecause,
  oldLeftFrom,
  oldLooksFrom,
  oldNamesFrom,
  oldUseFrom,
  type OldFamily,
  type OldFile,
  type OldKept,
  type OldLook,
  type OldNames,
  type OldRoot,
  type OldUse,
} from './disk/old-files.ts';
export {
  DELETE_SCRIPT,
  folderStateFrom,
  folderStaysText,
  FORGET_SCRIPT,
  MOST_SAVED_BYTES,
  NotRestoredError,
  notRestoredText,
  OWN_TREE,
  RESTORE_SCRIPT,
  restoredFrom,
  SAVE_SCRIPT,
  WHOSE_SCRIPT,
  SAVED_REF,
  savedSummary,
  type FolderState,
  type FolderStays,
  type IgnoredFiles,
  type NotRestored,
  type RestoreAnswer,
  type SavedState,
} from './disk/saved-folder.ts';
export {
  NotRemadeError,
  REMAKE_SCRIPT,
  remadeFrom,
  type LostFolderView,
  type NotRemade,
} from './disk/lost-folder.ts';
export {
  AGED_FILES_MS,
  archivedFolderText,
  atStakeText,
  folderOver,
  ignoredText,
  isDue,
  keepFolderLabel,
  OVER_TIMES,
  parseArchivedFolder,
  parseAtStake,
  removeAnywayLabel,
  sessionOver,
  waitOn,
  type ArchivedFolderView,
  type FolderAtStake,
  type FolderWait,
  type Over,
  type OverTimes,
} from './disk/over-folder.ts';
export { diskNotice, fileSystemName, keptTexts, refusedText } from './disk/words.ts';
export { canSupervise } from './supervised.ts';
export { sessionMeta, type SessionMeta } from './session-meta.ts';
export { memoryText, memTotalFrom, sessionLimits, type SessionLimits } from './agents/session-limits.ts';
export { adoptShellPath, mergePath, readShellPath } from './agents/shell-path.ts';
export {
  AgentExitError,
  AgentOutOfMemoryError,
  needsWindowsShell,
  parseHostProbeOutput,
  plainFilesEnv,
  probeAccepts,
  resolveSpawnCommand,
  StdioChannel,
  stdioTransport,
  which,
  whichAsync,
  type AgentCommand,
  type StdioChannelOptions,
} from './agents/stdio.ts';
export {
  displayCwd,
  inLinkedWorktree,
  resolveCwd,
  shortLived,
  type CwdFacts,
  type ShortLived,
} from './cwd.ts';

// ── Starting an agent, and one prompt turn ───────────────────────────────────────────────────────
export {
  openAgent,
  setAgentStartGate,
  runTurn,
  withAuthHint,
  type AgentHandle,
  type OpenAgentOptions,
  type TurnOptions,
} from './run.ts';
export type { McpServer } from '@lotsman/acp';

// ── Headless jobs: input in, a typed value out (ADR 0004) ───────────────────────────────────────
export {
  JOB_TIMEOUT_MS,
  JobError,
  jobPrompt,
  runJob,
  type JobErrorKind,
  type JobLogEntry,
  type JobOptions,
  type JobResult,
} from './job.ts';
export {
  AgentSession,
  type AgentSessionEvents,
  type AgentSessionOptions,
  type MadeFolder,
  type ReturnedFolder,
  type SavedFolderHost,
  type NewChatRef,
  type ResolveAgent,
  type AgentProcess,
  type AgentSnapshot,
  type BoundSession,
  type SubagentPage,
  type SubagentPrompt,
  type SubagentSession,
  type SubagentStop,
} from './agent-session.ts';
export { TwinUpdates, childUpdate, type UpdateChannel } from './twin-updates.ts';
export { ChildChat, storedSubagent, type StoredSubagent } from './host/child-chat.ts';
export { ownAgentSession, type ChatBackend, type ChatBackendFactory } from './host/chat-backend.ts';
export { HostedSession, type HostedView, type ViewerEvents } from './host/hosted-session.ts';
export {
  runsAgent,
  SessionService,
  statusOf,
  works,
  type LiveStatus,
  type RestartOutcome,
  type SessionServiceOptions,
} from './host/session-service.ts';
export {
  SHELF_OPS,
  SessionShelf,
  callShelf,
  isShelfOp,
  parseArchived,
  parseDeleted,
  parseDeleteAnswers,
  type AgedNews,
  type AgentCopies,
  type ArchiveOutcome,
  type DeleteAnswer,
  type DeleteOutcome,
  type ShelfFolders,
  type ShelfOp,
  type ShelfPorts,
} from './host/session-shelf.ts';
export { agedSessions, countedSince, lookAt, parseAgeClock, type AgeClock } from './host/aged-sessions.ts';
export { agentCopies, type AgentCopiesPorts } from './host/agent-copies.ts';
export {
  HOST_OPS,
  callHost,
  lookAtOwnFolders,
  liveActivity,
  parseLiveEntries,
  isHostOp,
  mayCall,
  type CallResult,
  type CardKind,
  type CheckOp,
  type Decision,
  type HostOp,
  type LiveEntry,
  type Principal,
} from './host/host-calls.ts';
export {
  FrameSocket,
  LinkCaller,
  MAX_FRAME_BYTES,
  connectLink,
  listenLink,
  newHostToken,
  readHostFile,
  removeHostFile,
  writeHostFile,
  type Frame,
  type FrameLink,
  type HostAddress,
  type LinkServer,
} from './host/local-link.ts';
export {
  backendState,
  deviceCard,
  parseHostInfo,
  serveHostLink,
  vouchedIn,
  type HostInfo,
  type HostServerOptions,
  type StartRequest,
} from './host/host-server.ts';
export { parseFolderAnswer, type HostFolderOffer, type RemoteFolderOffer } from './host/worktree-offer.ts';
export {
  TUNNEL_TOPIC,
  TunnelLink,
  parseTunnelFrame,
  pipeLinks,
  pipedTunnel,
  relayTunnel,
  type TunnelFrame,
} from './host/tunnel.ts';
export { DeviceTunnels, type DeviceTunnelsOptions, type TunnelChannel } from './host/device-tunnels.ts';
export {
  DEVICE_OPS,
  callDevices,
  isDeviceOp,
  linkedDevices,
  parseDevicePeers,
  type DeviceDesk,
  type DeviceOp,
  type FileOffer,
  LINK_FILE_MAX_BYTES,
  type DevicePeer,
  type LinkedDevices,
} from './host/device-desk.ts';
export {
  CHAT_BACKEND_GETTERS,
  CHAT_BACKEND_METHODS,
  RemoteBackend,
  type StartParent,
  asChatBackend,
  remoteBackends,
  specOf,
  startOnDevice,
  talkOnDevice,
  type DeviceTalk,
  type HostSessionSpec,
} from './host/remote-backend.ts';
export {
  decideInterrupt,
  installInterruptHandler,
  type InterruptAction,
  type InterruptHandle,
  type InterruptHooks,
  type InterruptState,
} from './interrupt.ts';
export {
  conversationRecord,
  titleFromPrompt,
  unsavedMessage,
  type ConversationInput,
} from './conversation.ts';

// ── The login an agent asks for, and the login lotsman can arrange ────────────────────────────────
export {
  arrangeAuth,
  authPlan,
  describeAuthMethod,
  describeAuthMethods,
  loginCommandFor,
  type AuthArrangement,
  type AuthHooks,
  type AuthPlan,
} from './auth.ts';
export {
  SERVER_KILL_GRACE_MS,
  SERVER_START_TIMEOUT_MS,
  serverCommand,
  startServer,
  whyNoLoginServer,
  type OpencodeServer,
} from './agents/server.ts';
export {
  classifyStatus,
  createLoginApi,
  LoginApiError,
  type HttpResponse,
  type LoginApiErrorKind,
  type LoginApiOptions,
  type OpencodeLogin,
  type Send,
} from './login/api.ts';
export {
  answersFor,
  EXPIRY_GRACE_MS,
  MAX_POLL_FAILURES,
  POLL_MS,
  runLogin,
  type LoginApi,
  type LoginHooks,
  type LoginMode,
  type LoginPrompt,
  type LoginResult,
  type OAuthAttempt,
  type OAuthStatus,
} from './login/flow.ts';
export {
  LoginController,
  type LoginControllerDeps,
  type LoginSession,
  type LoginState,
} from './login/controller.ts';
export {
  KEY_METHOD_ID,
  LOGIN_POLICY,
  parseIntegrations,
  parseLoginPolicy,
  type LoginField,
  type LoginFieldCondition,
  type LoginFieldOption,
  type LoginMethod,
  type LoginPolicy,
  type LoginProvider,
} from './login/providers.ts';
export {
  loginUnavailableReason,
  openLoginSession,
  openSettingsSession,
  probeConnections,
} from './login/session.ts';
export {
  connectionFacts,
  onboardingView,
  type ConnectionFacts,
  type OnboardingInput,
  type OnboardingPath,
  type OnboardingView,
} from './onboarding.ts';

// ── Custom providers: lotsman's own opencode config file, read back over the login server ──────────
export {
  CUSTOM_PRESETS,
  LOCAL_MODEL_HINT,
  MIN_CONTEXT_TOKENS,
  checkEndpoint,
  contextWarning,
  hostReach,
  reachPrivacyNote,
  type CustomPreset,
  type EndpointCheck,
  type EndpointReach,
} from './custom/endpoint.ts';
export {
  LOCK_STALE_MS,
  OPENAI_COMPATIBLE_PACKAGE,
  ProvidersFileBusyError,
  customProvidersEnv,
  customProvidersFile,
  customProvidersFileOf,
  documentProviderIds,
  parseProvidersDocument,
  providerEntry,
  providerIdProblem,
  readProvidersDocument,
  updateProvidersDocument,
  withProvider,
  withoutProvider,
  writeProvidersDocument,
  type CustomModel,
  type CustomProvider,
  type ProvidersDocument,
} from './custom/file.ts';
export {
  MODELS_TIMEOUT_MS,
  RELOAD_TIMEOUT_MS,
  createProviderApi,
  parseConfiguredProviders,
  parseIdList,
  parseModelList,
  probeModels,
  type ConfiguredProvider,
  type FetchLike,
  type ProviderApi,
  type WaitHooks,
} from './custom/api.ts';
export {
  RESERVED_PROVIDER_IDS,
  parseModelSpecs,
  planCustomProvider,
  planWithListedModels,
  type CustomProviderFacts,
  type CustomProviderInput,
  type CustomProviderPlan,
  type ListedPlan,
  type ModelLister,
} from './custom/plan.ts';
export {
  FREE_MODELS_DENIED_NOTE,
  FREE_MODELS_PRIVACY_NOTE,
  HOST_READ_ONLY_REASON,
  NOT_LOTSMAN_COPY_REASON,
  PROVIDER_PRIVACY_NOTE,
  ProviderSettingsController,
  type AddOutcome,
  type ConnectedRow,
  type CustomRow,
  type ProviderSettingsDeps,
  type ProviderSettingsState,
  type ProviderSettingsView,
  type SettingsFiles,
  type SettingsSession,
} from './custom/settings.ts';

// ── What a turn is doing, and what went wrong ────────────────────────────────────────────────────
export {
  agentExitedEntry,
  AGENT_REFUSED_PREFIX,
  AGENT_EXITED_PREFIX,
  agentName,
  agentStatus,
  isEchoOf,
  isOnScreen,
  leavesRunningTurn,
  permissionDecisionEntry,
  permissionDecisionNote,
  transition,
  type AgentAttachment,
  type AgentStatus,
  type CancelledBy,
  type TurnEvent,
} from './turn.ts';
export {
  AUTH_COMMAND,
  AuthRequiredError,
  MissingFolderError,
  OwnFolderError,
  missingFolderText,
  failureAction,
  failureKind,
  outOfMemoryOf,
  isKeyRejected,
  MIN_NODE_MAJOR,
  parseNodeMajor,
  failureNotice,
  failureToShow,
  isProviderError,
  isQuotaExhausted,
  rateLimitOf,
  rateLimitSentence,
  staleDialog,
  type FailureAction,
  type FailureActionContext,
  type FailureContext,
  type FailureKind,
  type FailureNotice,
} from './failure.ts';
export { dayAndMonth } from './day.ts';
export {
  agentReason,
  DECLINED_TURN_TEXT,
  EMPTY_TURN_TEXT,
  continueAfterMemory,
  stoppedForMemory,
  failureText,
  foldLastMessage,
  isSilentTurn,
  noticeOnRecord,
  pictureCount,
  linksIn,
  picturesToResend,
  sentAfter,
  startsTurn,
  turnFailureEntry,
  type SentMessage,
  type LastMessage,
} from './turn-failure.ts';
export { endsInFailure, endsUnanswered } from '@lotsman/session';
export {
  deliveryEntry,
  deliveryLabel,
  goesAlong,
  isCommandText,
  sendable,
  sentTogether,
  unansweredAtEnd,
  undelivered,
  waitingToGoOn,
  type DeliveryState,
  type Undelivered,
} from './delivery.ts';
export {
  createFolderLabel,
  folderLine,
  folderNote,
  folderFixedText,
  loadsElsewhere,
  newsOfChange,
  type FolderFixed,
  folderBackLabel,
  missingFolderBody,
  missingFolderTitle,
  type MissingFolder,
  type SavedFolderView,
} from './restore-folder.ts';
export {
  accountChoices,
  accountStates,
  accountConsequence,
  accountEntry,
  accountNamed,
  accountToGoOnWith,
  allowanceLine,
  continueAfterLimit,
  endedTasksNote,
  endTasksQuestion,
  goOnWithLabel,
  onAccountRef,
  type AccountChoice,
  type AccountMove,
} from './change-account.ts';
export {
  accountNameProblem,
  accountSlug,
  folderForAccount,
  newAccountId,
  withClaudeAccounts,
} from './agents/account-edit.ts';
export { usageSections, type UsageSection } from './account-usage.ts';
export {
  freeModelNotice,
  withoutFreeModels,
  isLimitNoticeKind,
  limitNotice,
  limitNoticeDue,
  type LimitNotice,
  type LimitNoticeKind,
} from './limit-notice.ts';

// ── Confirming an action Lotsman itself takes (ADR 0011, point 3) ───────────────────────────────
export {
  CONFIRMATION_HOST_TYPE,
  ConfirmationBook,
  WINDOW_SCOPE,
  confirmThen,
  confirmationAge,
  confirmationForCard,
  confirmationStatusText,
  expiryText,
  readConfirmReply,
  type ConfirmAnswerResult,
  type Confirmation,
  type ConfirmationAction,
  type ConfirmationBookOptions,
  type ProposeOptions,
  type ConfirmationDetail,
  type ConfirmationOutcome,
  type ConfirmationStatus,
  type ConfirmedRun,
  type ExpiryReason,
} from './confirmation.ts';

// ── Answering the agent's permission request ─────────────────────────────────────────────────────
export {
  agentNames,
  answerFor,
  changesText,
  changeText,
  decideFromView,
  escapeMnemonic,
  initialFocusResponseId,
  isKnownOptionKind,
  lacksChange,
  optionLabel,
  orderOptions,
  PermissionDesk,
  permissionView,
  usableOptions,
  type NotAnsweredReason,
  type PermissionChange,
  type PermissionDecision,
  type PermissionQuestion,
  type PermissionView,
} from './permission.ts';
export { chunkToText, describe, terminalGate, type Terminal, type TerminalGateOptions } from './policy.ts';
// The host's two rules about a tool call: one it confirms itself, and an always-allow that lives one
// session. Absent `hostTools` is lotsman's own behaviour unchanged.
export {
  HOST_CONFIRM_NO_ONCE_NOTE,
  SessionGrants,
  hostConfirmDecision,
  hostConfirmed,
  hostToolProblems,
  matchesTool,
  narrowestAllow,
  narrowestReject,
  scopedOptions,
  sessionAnswer,
  toolGate,
  toolRefOf,
  type AlwaysAllowScope,
  type HostToolMatch,
  type HostToolPolicy,
  type ToolGate,
  type ToolRef,
} from './host-tools.ts';

// ── A host's limits: every agent with the host's tools and nothing else (ADR 0062) ───────────────
export {
  atLeast,
  heldServers,
  limitProblem,
  notHostOnlyText,
  LIMITS_MEASURED,
  LimitsError,
  type HostLimits,
  type LimitFacts,
} from './limits/host-limits.ts';
export { limitedCommand, limitOptions } from './limits/agent-limits.ts';
export {
  limitProblemOf,
  offeredUnderLimits,
  type LimitLookup,
  type NotOffered,
  type OfferedAgents,
} from './limits/offered.ts';
export { HostToolRelay, RELAY_REFUSED, RelayLink, type RelayCall, type RelayGate } from './limits/relay.ts';
export { relayRequest, RELAY_ONCE, relayToolRef } from './limits/relay-question.ts';
export { ownRuntime, stubCommand } from './limits/relay-stub.ts';

// ── The view models a chat is drawn from ─────────────────────────────────────────────────────────
export {
  composerView,
  offersStop,
  subagentNoStop,
  subagentReadOnly,
  type ComposerAction,
  type ComposerInput,
  type ComposerView,
  type TurnState,
  workingElapsed,
} from './composer-state.ts';
export { SILENCE_MS, TurnSilence, silenceNote } from './turn-silence.ts';
export {
  configValue,
  currentLabel,
  findControl,
  MODEL_CATEGORY,
  projectConfigOptions,
  type ConfigControl,
  type ConfigSelectControl,
  type ConfigSwitchControl,
  type ConfigValue,
} from './config.ts';
export {
  applyConfigUpdate,
  configAfterSet,
  configRequest,
  configSwitchRequest,
  configRowInput,
  configSelection,
  emptyConfigRow,
  isConfigChange,
  isSwitchChange,
  modelControl,
  parseConfigOptionSpec,
  REFUSED,
  type ConfigRowControl,
  type ConfigRowSwitch,
  type ConfigRowInput,
  type ConfigRowView,
  type ConfigSelection,
} from './config-row.ts';
export {
  freeMark,
  MODEL_GROUP_FOLDED_ABOVE,
  modelCount,
  modelList,
  modelListTopTitle,
  MODELS_SHOWN_FIRST,
  moreModels,
  modelSpoken,
  modelSubtitle,
  RECENT_MODELS_SHOWN,
  recentModels,
  searchModels,
  type ModelGroup,
  type ModelList,
  type ModelRow,
} from './model-list.ts';
export { outsideCandidate, outsideReadRequest, readTextSlice } from './outside-read.ts';
export {
  autoAllowOption,
  DEFAULT_PERMISSION_MODE,
  parsePermissionMode,
  PERMISSION_MODES,
  permissionModeDescription,
  permissionModeName,
  type PermissionMode,
} from './permission-mode.ts';
export {
  sanitizeCachedOptions,
  withChoices,
  type ConfigCache,
  type ConfigChoices,
  type ProbeStore,
} from './config-cache.ts';
export { fileConfigCache } from './config-cache-file.ts';
export { accountsFromSettings } from './agents/accounts-file.ts';
export { fileNewSessionMemory, type NewSessionMemoryStore } from './new-session-file.ts';
export {
  AgentSetup,
  type AgentChatOptions,
  type AgentLook,
  type AgentSetupOptions,
  type LimitsChoice,
} from './agent-setup.ts';
export { firstRunView, firstRunFailure, type FirstRunState, type FirstRunView } from './first-run.ts';
export {
  agentVersionKey,
  needsProbe,
  optionsProber,
  probeAgentOptions,
  PROBE_TIMEOUT_MS,
  refreshAgentOptions,
  type OptionsProbe,
  type OptionsProber,
  type OptionsSweep,
  type VersionLookup,
  type ProbeOutcome,
  withThrowawayAgent,
  type ThrowawayAgent,
} from './options-probe.ts';
export { agentVersion, packageVersionOf } from './agents/agent-version.ts';
export {
  agentModeBadge,
  accountRow,
  COMPOSER_PAGES,
  composerMenu,
  composerSettings,
  currentName,
  distinctDetail,
  modeButton,
  valueText,
  EFFORT_CATEGORY,
  NO_COMPOSER_MENU,
  type ComposerMenu,
  type ComposerMore,
  type ComposerPage,
  type ComposerSettings,
  type ComposerSettingsRow,
  type ModeButton,
  type ComposerToolRow,
} from './composer-menu.ts';
export {
  CommandMemory,
  commandSuggestions,
  completionFor,
  NO_COMMANDS,
  placeCommand,
  matchCommands,
  pickCommand,
  slashCommandsOf,
  slashQuery,
  SUGGESTION_LIMIT,
  type CommandPick,
  type SlashCommand,
} from './slash-commands.ts';
export {
  NO_MCP_TOGGLES,
  activeMcpServers,
  mcpServerNames,
  mcpTogglesView,
  mcpTitle,
  ownMcpTitle,
  resumePending,
  toggleMcpServer,
  type McpOn,
  type McpToggle,
  type McpTogglesView,
  type OwnMcpToggle,
} from './mcp-toggles.ts';
export {
  FREE_MODEL_WARNING,
  FREE_MODELS_WITHOUT_SUFFIX,
  freeModelFirst,
  freeModelWarningDue,
  isFreeModel,
} from './free-models.ts';
export {
  AVATAR_GLYPHS,
  DEFAULT_NAMING,
  NAMED_TITLE_MAX,
  NAMING_INPUT_MAX,
  NAMING_SCHEMA,
  isAvatarGlyph,
  namingPrompt,
  parseNaming,
  parseNamingSetting,
  type AvatarGlyph,
  type Naming,
  type NamingInput,
  type NamingSetting,
} from './naming.ts';
export {
  CHUNK_CHARS,
  METHOD_CONFIRM,
  METHOD_FETCH,
  METHOD_RELEASE,
  METHOD_ROUND,
  METHOD_TAKE,
  ROUND_WAIT_MS,
  TICKET_MS,
  TOPIC_MOVED,
  TakeOverServer,
  parseTakeOverPayload,
  remoteTakeOverSource,
  type TakeOverCall,
  type TakeOverHost,
  type TakeOverPayload,
  type TakeOverServerOptions,
  type TicketEvent,
} from './questions/take-over-link.ts';
export {
  METHOD_OFFER,
  OFFER_TAKE_MS,
  OfferRelay,
  OfferSender,
  moveRightsProblem,
  noWindow,
  offerTooOld,
  serveOffer,
  startRightProblem,
  type OfferAnswer,
  type OfferOutcome,
  type OfferSenderOptions,
  type OfferSource,
  type SessionOffer,
} from './questions/offer-link.ts';
export {
  COPY_MAX,
  COPY_METHODS,
  copyRelay,
  copyTooOld,
  isCopyMethod,
  parseCopyReply,
  serveCopy,
  type CopyCall,
  type CopyMethod,
  type CopyRelay,
  type CopyReply,
  type CopyRequest,
} from './questions/copy-link.ts';

export {
  AGENT_STATE_MAX,
  agentStateDir,
  agentStateName,
  claudeProblem,
  exportAgentState,
  importAgentState,
  stateAgentOf,
  stateTooLarge,
  unreadableLine,
  type StateAgent,
  type StateResult,
} from './agent-state.ts';

export { ClaudeFile, lineOf, parseRewindMark, type ClaudeChoice, type RewindMark } from './claude-file.ts';

export {
  HANDOFF_REPORT_MAX,
  deviceLabel,
  handoffPrompt,
  takeOver,
  takeOverNote,
  TakeOverUnconfirmed,
  type TakeOverRequest,
  type TakeOverResult,
  type TakeOverSource,
  type TakeOverTarget,
  type TakeOverTransfer,
} from './take-over.ts';
// What a host will let a prompt reach. Absent `modelPolicy` is lotsman's own behaviour unchanged.
export {
  allowedModelValues,
  allowOnlyProviders,
  denyFreeHostedModels,
  freeModelInUse,
  modelInUse,
  FREE_MODELS_NOT_USED,
  MODEL_DENIED_REASON,
  MODEL_NEEDS_PROVIDER_REASON,
  MODEL_UNKNOWN_REASON,
  freeModelsAllowed,
  modelAllowed,
  modelBlock,
  modelPolicyUnder,
  ModelDeniedError,
  providerOffered,
  type ModelBlock,
  type ModelDecision,
  type ModelPolicy,
} from './model-policy.ts';
export {
  cameBackEntry,
  fitsInputCap,
  mcpCallsOf,
  modelSwapEntry,
  noticeEntry,
  toTranscript,
} from './transcript.ts';
export {
  FINISHED_TASKS_KEPT,
  NO_TASKS,
  agentTasksView,
  childStep,
  endTurn,
  foldAsyncTask,
  foldChildStep,
  foldSubagent,
  foldToolCall,
  hasRunningTask,
  mergeCallFacts,
  isTaskOver,
  stopRunning,
  taskCaption,
  taskElapsed,
  taskIcon,
  markStopping,
  taskStateLabel,
  type AgentTask,
  type AgentTaskKind,
  type AgentTaskState,
  type CallFacts,
  type AgentTasksView,
  type TaskOwner,
} from './agent-tasks.ts';
export {
  TASK_LINE_STAYS_MS,
  TASK_SHOWN_AFTER_MS,
  TaskStripPace,
  type PacedTasks,
} from './task-strip-pace.ts';
export type { HostRecord, McpCall, ToolCallRecord } from '@lotsman/session';
export {
  CUT_OFF,
  toTranscriptItems,
  TranscriptProjection,
  type AgentItem,
  type DisclosureItem,
  type HostItem,
  type SystemItem,
  type ThoughtItem,
  type ToolCallView,
  type ToolItem,
  type TranscriptItem,
  type UserItem,
} from './transcript-items.ts';
export { describeUsage, formatCost, formatUsageNumber, USAGE_PREFIX } from './usage.ts';
export {
  CLAUDE_RATE_LIMIT_KEY,
  CONTEXT_FREE_WARNING,
  effectiveContextSize,
  foldUsage,
  LIMIT_WARNING_UTILIZATION,
  LimitMemory,
  foldLimits,
  NO_LIMITS,
  NO_SESSION_USAGE,
  NO_USAGE,
  NO_USAGE_VIEW,
  resetPhrase,
  shortCost,
  shortTokens,
  usageView,
  type LimitStatus,
  type UsageLimit,
  type UsageOverage,
  type UsageRow,
  type UsageSeverity,
  type SessionUsage,
  type UsageLimits,
  type UsageState,
  type UsageView,
} from './usage-state.ts';
export {
  OPENCODE_GO_PROVIDER,
  CLAUDE_PROVIDER,
  isOpenCodeWhy,
  openCodeWhyText,
  parseQuotaReport,
  quotaBlockFor,
  quotaBlocks,
  quotaBlockText,
  quotaFromLimits,
  quotaFromOpenCode,
  quotaFromRefusal,
  quotaFromStatus,
  quotaProviderOf,
  quotaView,
  WITHOUT_END_MS,
  type OpenCodeLimits,
  saysNoFigures,
  type OpenCodeWhy,
  type QuotaBlock,
  type QuotaNews,
  type QuotaProviderView,
  type QuotaReport,
  type QuotaSource,
  type QuotaState,
  type QuotaWindow,
  type QuotaWindowView,
} from './quota.ts';
export {
  CLAUDE_AUTO_COMPACT_ENV,
  CONTEXT_LIMIT_PRESETS,
  contextLimitChoices,
  contextLimitOf,
  contextLimitProblem,
  contextLimitSupported,
  MIN_CONTEXT_LIMIT,
  parseContextLimit,
  parseTokenCount,
  withContextLimit,
  type ContextLimitChoice,
} from './context-limit.ts';
export {
  checkFragment,
  FRAGMENT_BYTES_MAX,
  fragmentFormat,
  fragmentProblems,
  fragmentText,
  readFragment,
  type Fragment,
  type FragmentCheck,
} from './fragment/fragment.ts';
export {
  answeredIn,
  answerText,
  checkedAnswer,
  FragmentAnsweredError,
  readAnswer,
  type FragmentAnswers,
} from './fragment/answer.ts';
export {
  FragmentCalls,
  type FragmentCallsOptions,
  type FragmentPages,
  type ShowTool,
} from './fragment/calls.ts';
export {
  PAGE_INLINE_BYTES,
  PAGE_MAX_BYTES,
  pageFileProblem,
  pageName,
  readPageFile,
  type PageSource,
} from './fragment/page.ts';
export { figureColumns } from './fragment/figures-grid.ts';
export {
  barRange,
  CHART_COLORS,
  CHART_SURFACE,
  chartNumber,
  lineScale,
  placedLabels,
  chartPortion,
  shownValue,
  type ChartType,
  type ChartScale,
} from './fragment/chart.ts';
export {
  PAGE_SAY_MAX,
  PageDesk,
  type ChatPages,
  pageFileName,
  withPageWords,
  type CardPage,
  type OpenedPage,
  type PageCalls,
  type PageListener,
  type PagePorts,
  type PageState,
} from './fragment/page-desk.ts';
export { pageFolders, showTool, type ShowToolOptions } from './fragment/show-tool.ts';
export {
  firstDay,
  FORM_TEXT_MAX,
  shownFieldValue,
  startValue,
  steppedValue,
  SWITCH_OFF,
  SWITCH_ON,
  typedValue,
  type FormBlock,
  type FormField,
} from './fragment/form.ts';
export { calculate, readFormula, type Expression } from './fragment/expression.ts';
export {
  nearestStep,
  shownAmount,
  shownSlider,
  sliderResults,
  startOf,
  touchIntent,
  type Slider,
  type SlidersBlock,
} from './fragment/sliders.ts';
export {
  BLOCK_KIND_NAMES,
  blockKinds,
  chartTable,
  isLive,
  isBlockKind,
  progressValue,
  type BlockKind,
  type LiveBlock,
  type ButtonsBlock,
  type ChartBlock,
  type Figure,
  type FragmentBlock,
  type PageBlock,
  type ProgressItem,
} from './fragment/blocks.ts';
export {
  escapeMarkup,
  fitColumns,
  inlineMarkup,
  markdownBlocks,
  MarkdownDocument,
  plainText,
  splitTableRow,
  type CellAlign,
  type ColumnNeed,
  type MarkdownBlock,
  type MarkdownListItem,
  type MarkdownOptions,
} from './markdown.ts';
export {
  followLanded,
  followOnAppend,
  FOLLOW_MAX_ATTEMPTS,
  followTarget,
  isAtBottom,
  resolveFollow,
  shouldRetryFollow,
  type AdjustmentSignal,
  type FollowInput,
  type FollowUpdate,
} from './scroll.ts';
export {
  anchoredValue,
  earlierWindowStart,
  fillStep,
  openWindowStart,
  trimmedWindowStart,
  wantsEarlier,
  TRANSCRIPT_FILL_MS,
  TRANSCRIPT_FIRST_ROWS,
  TRANSCRIPT_PAGE_SIZE,
  TRANSCRIPT_TRIM_SLACK,
  TRANSCRIPT_WINDOW_SIZE,
  type FillState,
} from './transcript-window.ts';
export { createThrottle, REDRAW_INTERVAL_MS, type Throttle, type ThrottleSchedule } from './throttle.ts';

// ── What the window says when there is no agent, or a notice is owed ─────────────────────────────
export {
  DOCS_URL,
  emptyStateView,
  INSTALL_COMMAND,
  NO_AGENT_REMEDY,
  noticeView,
  type EmptyStateView,
  type NoticeView,
} from './empty-state.ts';
export { noticeDue, NOTICE_IDS, type NoticeId } from './notices.ts';

// ── Paired devices: rights on top of `@gjsify/peer` (ADR 0030) ────────────────────────────
export {
  DEVICES_APP_ID,
  DEVICE_RIGHTS,
  allowRights,
  denyRights,
  findDevice,
  isDeviceRight,
  knownRights,
  mayAnswer,
  mergeDeviceList,
  parseDeviceList,
  parseRights,
  renameDevice,
  rightLabel,
  serializeDeviceList,
  type DeviceLookup,
  type DeviceRight,
} from './devices.ts';
export {
  AllowedRooms,
  InternetStates,
  internetStatus,
  isInternetState,
  lostDeviceSteps,
  mayMeetOverInternet,
  relayProblem,
  relayStatus,
  setInternet,
  setUpProblem,
  type InternetState,
  type InternetView,
} from './devices-internet.ts';
export {
  DeviceManager,
  PAIRING_WINDOW_MS,
  candidateAddresses,
  deviceStatus,
  type DeviceManagerOptions,
  type DeviceStore,
  type DeviceView,
  type Done,
  type Failure,
  type PairingOffer,
  type RelayView,
} from './device-manager.ts';
export {
  DEVICE_FORMS,
  deviceLookLabel,
  isDeviceForm,
  parseDeviceLook,
  type DeviceForm,
  type DeviceLook,
} from './device-look.ts';
export { encodeQr, qrLines, qrPixels, type QrLevel, type QrMatrix } from './qr.ts';
export { decodeQr, decodeQrMatrix, type QrImage } from './qr-decode.ts';
export { classifyScannedCode, type ScannedCode } from './qr-scan.ts';
export {
  NodeKeeper,
  NodeLock,
  STALE_MS,
  acquireForListen,
  type KeeperState,
  type KeptNode,
  type NodeHolder,
  type NodeKeeperOptions,
  type NodeKind,
  type NodeLockOptions,
} from './questions/node-lock.ts';

// ── `lotsman listen`: tasks, questions to a person, the channel seam (ADR 0003) ─────────────
export {
  DEFAULT_PERSON_TIMEOUT_MIN,
  PERSON_KINDS,
  REDACTED,
  holdPerson,
  isHeld,
  offerCode,
  parsePersonReply,
  peekCode,
  personRefusal,
  personText,
  releasePerson,
  type PersonHandler,
  type PersonHost,
  type PersonKind,
  type PersonNeededInput,
  type PersonOutcome,
  type PersonReply,
} from './questions/person.ts';
export { PERSON_TOOL, createPersonHost } from './questions/person-server.ts';
export { parseDuration } from './questions/duration.ts';
export {
  decodeTarget,
  encodeTarget,
  routeTarget,
  sameTarget,
  targetOf,
  type QuestionTarget,
  type Route,
  type RouteContext,
} from './questions/question-target.ts';
export { noticeFor, sessionLabel, type NoticeText } from './questions/lock-notice.ts';
export {
  CARD_INPUT_MAX,
  askCard,
  cardAnswer,
  cardAsk,
  cardPermissionQuestion,
  parseQuestionCard,
  permissionCard,
  type CardOption,
  type QuestionCard,
} from './questions/question-card.ts';
export { QUESTION_LINE, questionLine } from './questions/question-line.ts';
export { parseLeftTurns, type LeftTurn, type TurnOffer } from './host/left-turns.ts';
export { BeaconTargets, SIGHTING_FRESH_MS, SoughtDevices } from './questions/beacon-thrift.ts';
export { UnwatchedCards, type CardSource, type UnwatchedCardsOptions } from './host/unwatched-cards.ts';
export {
  METHOD_READ,
  METHOD_SESSIONS,
  READ_WINDOW,
  KnownLists,
  RemoteSessions,
  listAnswer,
  listTag,
  parseWireSessions,
  parseWireTranscript,
  toWireEntry,
  transcriptEntryOf,
  toWireSession,
  toWireTranscript,
  wireListed,
  PARENT_ON_READER,
  type RemoteActivity,
  type RemoteDevice,
  type SessionFetcher,
  type WireEntry,
  type WireSession,
  type WireTranscript,
} from './questions/remote-sessions.ts';
export {
  localAnswer,
  remoteChoice,
  windowQuestionText,
  WindowQuestions,
  WINDOW_ID_PREFIX,
  WINDOW_TASK,
  WINDOW_USER,
  type PublishedAsk,
  type PublishedQuestion,
  type RemoteAnswer,
} from './questions/window-publish.ts';
export {
  askResult,
  mirrorAsks,
  type MirrorAsk,
  MAX_ASK_CHOICES,
  parsePersonAsk,
  personAskText,
  readAskAnswer,
  type AskAnswer,
  type PersonAskOutcome,
  type PersonAsk,
} from './questions/person-ask.ts';
export {
  RemoteQuestionTracker,
  RESOLVED_KEEP_MS,
  UNDELIVERED_AFTER_MS,
  type RemoteRow,
  type RemoteState,
  type RemoteUpdate,
  type TrackerOptions,
} from './questions/remote-view.ts';
export {
  DEFAULT_QUESTION_LIMITS,
  PERSON_NEEDED_OFF,
  type PersonNeededConfig,
  type QuestionLimits,
  type ReleasedArea,
  type RightsLevel,
  type Precheck,
  type Task,
} from './task/task.ts';
export { UsersError, parseUsers, userOf, userProblems, type User } from './users/users.ts';
export { USERS_SCHEMA } from './users/schema.ts';
export {
  deliveryOf,
  deliveryOfTask,
  freeModelNotes,
  unreachableProfileNotes,
  type Delivery,
} from './profile/delivery.ts';
export {
  createdSince,
  findQuestions,
  formatQuestionId,
  isOpen,
  isQuestionText,
  nextQuestionId,
  normalizeQuestionId,
  openQuestions,
  parseAnswer,
  parseQuestions,
  pruneQuestions,
  quickReplies,
  MIRROR_ID_PREFIX,
  type AnswerKind,
  type ParsedAnswer,
  type Question,
  type QuestionOrigin,
  type QuestionAction,
  type QuestionKind,
  type QuestionStatus,
} from './questions/question.ts';
export {
  callDigest,
  describeCall,
  taskGate,
  stripAlways,
  type AskOutcome,
  type GateDecision,
  type TaskGateOptions,
  type GateToken,
} from './task/gate.ts';
export type { QuestionChannel, QuestionMessage } from './questions/channel.ts';
export { CHANNEL_NAMES, type ChannelName } from './questions/channel.ts';
export {
  fetchPage,
  METHOD_PAGE,
  OLD_HOST,
  PAGE_PIECE_BYTES,
  RemotePageError,
  remotePageText,
  toWirePagePiece,
  type PageProblemThere,
  type WirePagePiece,
} from './questions/remote-page.ts';
export {
  DEVICE_LISTEN_HOST,
  DeviceNode,
  parseWireQuestion,
  parseWireResolved,
  type DeviceNodeOptions,
  type DevicePresence,
  type SessionSource,
  type WireQuestion,
  type WireResolved,
} from './questions/device-node.ts';
export { PresenceGrace } from './questions/presence-grace.ts';
export { McpToolError, connectMcp, type McpToolInfo, type McpTools } from './mcp/client.ts';
export { connectMcpServer } from './mcp/connect-server.ts';
export {
  DEFAULT_DESCRIBE_CONCURRENCY,
  DEFAULT_DESCRIBE_TIMEOUT_MS,
  describeSessionServers,
  scrubSecrets,
  type DescribeOptions,
  type McpServerFailure,
  type McpServerTools,
} from './mcp/session-info.ts';
export {
  combineChannels,
  routeChannels,
  type ChannelFailure,
  type ChannelRoute,
} from './questions/channel.ts';
export { localTime } from './time.ts';
export { isId } from './parse.ts';
export { schemaKeys, type SchemaNode } from './schema.ts';
export { ProfileOptionError, applyConfigOptions } from './profile/apply.ts';
export { migrateLegacy, type LegacyMigration } from './profile/legacy.ts';
export { ProfilesError, parseProfiles, type ConfigOptionValue, type Profile } from './profile/profile.ts';
export {
  jobOptionsOf,
  narrowRights,
  profileOf,
  resolveProfile,
  withPreamble,
  type ProfileResolvers,
  type ProfileSession,
} from './profile/resolve.ts';
export { PROFILES_SCHEMA } from './profile/schema.ts';
export { isVoicePolicy, narrowVoice, type VoicePolicy } from './voice-policy.ts';
export {
  ELEVENLABS_API,
  ELEVENLABS_SAMPLE_RATE,
  ELEVENLABS_SPEECH_MODEL,
  elevenLabsProblem,
  parseElevenLabsVoices,
  type SpeechVoice,
} from './elevenlabs.ts';
export {
  speechAccess,
  SpeechRefused,
  VENDOR_NAMES,
  type NoAccess,
  type SpeechAccess,
  type SpeechAccessSource,
  type SpeechCredential,
  type SpeechVendor,
} from './speech-vendor.ts';
export { KEY_CHECKS, KEY_PAGES, keyNeeds, keyVerdict, type KeyUse, type KeyVerdict } from './speech-key.ts';
export { firstToSpeak, PieceBuffer, type RaceOptions } from './speech-stream.ts';
export {
  HostedSpeech,
  LOCAL_SPEECH,
  MISTRAL_SPEECH_MODEL,
  MISTRAL_SPEECH_URL,
  POCKET_SAMPLE_RATE,
  RETRY_AFTER_MS,
  SPEECH_PROVIDERS,
  decodeBase64,
  hostedSpeechEngine,
  isSpeechProvider,
  pcm16ToWav,
  speechAudio,
  speechIsLocal,
  speechNeedsKey,
  speechRequest,
  speechRoute,
  speechSettingsProblem,
  voiceTagsOf,
  type HostedSpeechOptions,
  type PcmPlayer,
  type SpeechContext,
  type SpeechProviderId,
  type SpeechProviderSettings,
  type SpeechRequest,
  type SpeechResponse,
} from './hosted-speech.ts';
export { speakableText, type SpeakableOptions } from './speakable.ts';
export { sentenceChunker, type SentenceChunker, type SentenceChunkerOptions } from './sentence-chunker.ts';
export {
  bindSpeech,
  readAloud,
  readAloudOffered,
  type ReadAloud,
  type ReadAloudOptions,
  type SpeechBinding,
  type SpokenLine,
  type SpeechEngine,
  type SpeechSynthesisLike,
  type SpeechUtteranceLike,
} from './read-aloud.ts';
export {
  VoiceGate,
  voiceDownloadFailed,
  voiceDownloadNotice,
  voiceDownloadingHeading,
  voiceProgressFraction,
  voiceProgressText,
  voiceUnavailableTooltip,
  type VoiceAvailability,
  type VoiceDownloadNotice,
  type VoiceGateOptions,
  type VoiceProgress,
  type VoiceProgressView,
  type VoiceSetup,
} from './voice-setup.ts';
export {
  RECOGNITION_BUDGET_MS,
  RECOGNITION_CANDIDATES,
  MAX_TERMS,
  TERM_BOOST,
  dictationInsertion,
  dictationOffered,
  formatBytes,
  recognitionCandidates,
  termsToPhrases,
  type CandidateFilter,
  type DictationBinding,
  type ModelNeed,
  type PcmAudio,
  type RecognitionAvailability,
  type RecognitionCandidate,
  type RecognitionDevice,
  type Recorder,
  type SpeechPhrase,
  type TranscribeOptions,
  type TranscribeResult,
  type Transcriber,
} from './transcribe.ts';
export {
  KEEP_WARM_MS,
  MICROPHONE_TIMEOUT_MS,
  PushToTalk,
  firstServiceNotice,
  modelNeedParts,
  pushToTalk,
  stuckNotice,
  type PushToTalkMiss,
  type PushToTalkOptions,
  type PushToTalkState,
  type PushToTalkTimers,
} from './push-to-talk.ts';
export {
  downloadAllowed,
  downloadingLine,
  downloadPercent,
  meteredDownloadNotice,
  type DownloadConsent,
  type DownloadNotice,
} from './model-download.ts';
export { dictationView, missSentence, recordingClock, type DictationView } from './dictation-view.ts';
export { HoldGesture, holdGesture, type HoldTarget } from './hold-gesture.ts';
export {
  COMMAND_ECHO_MS,
  COMMAND_QUIET_MS,
  DEFAULT_END_OF_TURN_MS,
  RESUMED_TEXT_SECONDS,
  DEFAULT_SILENCE_SECONDS,
  DEAF_MS,
  ECHO_TAIL_MS,
  ENDING_WARNING_SECONDS,
  HandsFree,
  ListenSwitch,
  TAP_MAX_MS,
  UTTERANCE_LEAD_SECONDS,
  UTTERANCE_MAX_SECONDS,
  WAIT_SECONDS,
  handsFree,
  handsFreeOffered,
  isTap,
  listenSwitch,
  type ConversationBinding,
  type ConversationEngine,
  type EchoCancel,
  type HandsFreeEnd,
  type HandsFreeOptions,
  type HandsFreeState,
  type PcmSource,
  type StreamingFrame,
  type StreamingRecognizer,
  type UtteranceRefiner,
} from './hands-free.ts';
export {
  hostedConversationEngine,
  HostedRecognizer,
  wordsAfter,
  HEARING_TICK_MS,
  KEEP_SECONDS,
  STALL_MS,
  type HearingSocket,
  type HostedHearingOptions,
  type OpenHearingSocket,
} from './hosted-hearing.ts';
export {
  hostedTranscriber,
  recordingRequest,
  recordingText,
  type HostedTranscriberOptions,
  type RecordingRequest,
  type SendRecording,
} from './hosted-dictation.ts';
export {
  pcm16,
  type HearingEnd,
  type HearingEvent,
  type HearingHow,
  type HearingProtocol,
  type HearingTalk,
} from './hearing-protocol.ts';
export {
  HEARING_VENDORS,
  hearingProtocol,
  isHearingVendor,
  type HearingSettings,
  type HearingVendor,
} from './hearing-vendors.ts';
export { elbicHearing } from './elbic-hearing.ts';
export { elevenLabsHearing } from './elevenlabs-hearing.ts';
export { mistralHearing } from './mistral-hearing.ts';
export { handsFreeView, type HandsFreeView } from './hands-free-view.ts';
export {
  TALK_WORDS_MAX,
  talkControl,
  talkQueueLine,
  talkWords,
  type TalkAction,
  type TalkControl,
  type TalkFacts,
  type TalkMotion,
  type TalkWords,
  type TalkWordsInput,
} from './talk-view.ts';
export {
  DEFAULT_PATIENCE,
  graceMs,
  isPatience,
  joinFragments,
  MIN_END_OF_TURN_MS,
  PATIENCES,
  patienceTimes,
  turnEnd,
  type Patience,
  type PatienceTimes,
  type TurnEnd,
  type TurnLanguage,
} from './turn-end.ts';
export {
  VoiceButton,
  type VoiceButtonConversation,
  type VoiceButtonFace,
  type VoiceButtonOptions,
  type VoiceButtonTalk,
} from './voice-button.ts';
export {
  BARGE_IN_GAP_MS,
  BARGE_IN_LEVEL,
  BARGE_IN_SPEECH_MS,
  COMMAND_SPEECH_MS,
  SPEECH_TEXT_MS,
  BargeInDetector,
  bargeInDetector,
  type BargeInChunk,
  type BargeInOptions,
} from './barge-in.ts';
export {
  ECHO_NET_MS,
  ECHO_NET_SENTENCES,
  echoTokens,
  isEcho,
  isEchoWhileSpeaking,
  withoutEchoPrefix,
} from './echo-net.ts';
export {
  ANSWER_ECHO_MS,
  HOST_YES,
  closedAnswer,
  QUESTION_REPEATS,
  QUESTION_TRIES,
  speakQuestion,
  SpokenQuestions,
  type SpokenQuestion,
  type SpokenQuestionMode,
  type SpokenQuestionsOptions,
} from './spoken-question.ts';
export { nameSession, sayableTitle, type SessionToName, type SpokenSession } from './spoken-name.ts';
export { SpokenNotices, type SpokenNoticesOptions } from './spoken-notices.ts';
export { WaitingWords, type WaitingPhrase, type WaitingPhrases } from './waiting-phrases.ts';
export { GATE_LEAD_MS, GATE_QUIET_MS, GATE_TAIL_MS, ResidueGate } from './residue-gate.ts';
export {
  commandOverVoice,
  commandSoundMs,
  commandWasSpoken,
  isCorrection,
  voiceCommand,
  type VoiceCommand,
} from './voice-commands.ts';
export {
  conversationView,
  micView,
  type ConversationPhase,
  type ConversationView,
  type MicInput,
  type MicMode,
  type MicView,
} from './mic-view.ts';
export {
  DICTATION_GRACE_MS,
  SpokenMessages,
  spokenMessages,
  type SpokenMessagesOptions,
} from './spoken-messages.ts';
export {
  acceptsImages,
  fitWithin,
  hasRoomForImage,
  IMAGE_ECHO,
  IMAGE_MAX_COUNT,
  IMAGE_MAX_EDGE,
  IMAGE_MAX_PIXELS,
  IMAGES_REFUSED_PREFIX,
  ImagesNotAcceptedError,
  IMAGES_HELD_MAX_BYTES,
  hasRoomForImageBytes,
  heldImageBytes,
  imageBytes,
  unsentImageCount,
  unsentImagesLine,
  PNG_MAX_BYTES,
  PREVIEW_MAX_EDGE,
  previewsOf,
  promptBlocks,
  type ImagePreview,
  type PromptImage,
} from './prompt-images.ts';
export { PASTE_HOLD_MS, PasteGate } from './paste-gate.ts';
export {
  PERSON_LINE,
  SendQueue,
  sendQueue,
  turnRunning,
  type QueuedMessage,
  type QueueSender,
  type SendQueueOptions,
} from './send-queue.ts';
export {
  sendAgainHint,
  sendAgainLabel,
  SENT_AGAIN_LINE,
  STEER_MAYBE_UNREAD_LINE,
  STEER_UNREAD_LINE,
  steeredCaption,
  MOVE_TO_BACKGROUND_MS,
  steerWaitLine,
  stopAndSendHint,
  stopAndSendLabel,
  SteerWaits,
  type SteerWait,
} from './steering.ts';

export {
  SEND_NOW_CANCEL_MS,
  SEND_NOW_GUARD_MS,
  SEND_NOW_TRANSCRIBE_MS,
  SendNow,
  sendNow,
  sendNowMissSentence,
  type SendNowMiss,
  type SendNowOptions,
  type SendNowPhase,
  type SendNowSteer,
  type SteerAnswer,
} from './send-now.ts';
export {
  ESCAPE_ARM_MS,
  EscapeArbiter,
  escapeArbiter,
  type EscapeAction,
  type EscapeContext,
} from './escape.ts';
export {
  SPOKEN_KIND,
  spokenEntry,
  SPOKEN_REPLY_OPTIONS,
  spokenText,
  speakableSentences,
  type UpdateLike,
} from './spoken-reply.ts';
export {
  onQuickModel,
  TALK_CONTEXT_MAX,
  talkModelBack,
  talkModelLine,
  talkModelOffer,
  talkModelQuestion,
  talkModelStays,
  talksWith,
  type TalkModelOffer,
  type TalkModelQuestion,
  type TalkSetting,
} from './talk-model.ts';
export { VOICE_TURN_CONTEXT, voiceContextIn, voiceTurnContext, withVoiceContext } from './voice-context.ts';
export {
  ELEVENLABS_TAGS,
  tagsFor,
  VoiceTagFilter,
  VOXTRAL_TAGS,
  withoutVoiceTags,
  type VoiceTags,
} from './voice-tags.ts';
export {
  DICTATED_TURN_CONTEXT,
  dictationDraft,
  stillDictated,
  type DictationDraft,
} from './dictation-context.ts';
export { answerQuestion, type AnswerMode, type AnswerResult } from './questions/answer.ts';
export { cancelOrphanedPermissions } from './questions/ask.ts';
export {
  ModelUnavailableError,
  REQUEST_TASK,
  type PrecheckVerdict,
  type QuestionBook,
  type RunDeps,
  type RunLogEntry,
  type RunOutcome,
  type RunResult,
} from './task/deps.ts';
export { parseVerdict, precheckText } from './task/precheck.ts';
export { LOCKED, runTask, type TaskRun } from './task/run.ts';
export { runRequest, type RequestMode, type RequestRun, type RequestRunResult } from './task/request.ts';
export {
  TASK_METADATA,
  TaskFileError,
  TaskUsageError,
  narrowServers,
  parseParamPairs,
  parseRunArgs,
  parseSkillTask,
  renderTask,
  taskOf,
  splitWords,
  type SkillTask,
  type TaskParam,
} from './task/skill.ts';
export {
  MCP_PROTOCOL_VERSIONS,
  RPC,
  createToolServer,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
  type ToolServer,
  type ToolServerOptions,
} from './tool-server.ts';
export {
  RewindInProgressError,
  RewindRefusedError,
  rewindPoints,
  transcriptHistory,
  type RewindPoint,
  type RewindResult,
  type TranscriptHistory,
} from './rewind.ts';
export {
  messageIndexOf,
  messagesFrom,
  resetChoice,
  resetQuestion,
  firstMessageReason,
  knownTargets,
  ownText,
  resetRow,
  type ResetRow,
  textToRestore,
  type ResetChoice,
  type ResetQuestion,
  type ResetSurroundings,
  type RewindTargets,
} from './reset-menu.ts';
export { originLine, parseOrigin, type MessageOrigin } from './origin-line.ts';
export { FILE_MAX_BYTES, FILE_RETENTION_MS, INBOX_MAX_BYTES, displayName, promptOf } from './files.ts';
export {
  acpTraceFile,
  dropFromTrace,
  acpTraceSink,
  fileTraceSink,
  readAcpTrace,
  setAcpTrace,
  traceOfSession,
  type TraceFilter,
} from './acp-trace.ts';
export { joinFolder, listFolders, parentFolder, parseFolderList, type FolderList } from './host/folders.ts';
export {
  COMPACTION_RUNNING,
  type Compaction,
  compactionLine,
  foldCompaction,
  isCompactCommand,
  OPENCODE_COMPACTION_KEY,
} from './compaction.ts';

export { withClaudeBackground } from './agents/claude-background.ts';
export { onlyCommand } from './agent-tasks.ts';
export { takesFullWidth } from './long-text.ts';
export { CODE_COLOURS, codeLanguage, HIGHLIGHT_MAX_CHARS, highlightMarkup } from './highlight.ts';
export { endedNotes, isReplayedEnd, taskNoteLine, taskNoteRecord, wokeNote } from './task-note.ts';
