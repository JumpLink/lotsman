// Test entry: aggregates every *.test.ts suite (each a default-exported async fn) and runs them
// under @gjsify/unit, on GJS and Node both (`gjsify test`). Keep this list in sync when adding a
// test file. What works on real repositories and folders is in `test-folders.mts`: most of the time went there.
import './support/run-folder.ts';

import { run } from '@gjsify/unit';

import jsonrpc from './unit/acp/jsonrpc.test.ts';
import client from './unit/acp/client.test.ts';
import permissionQueue from './unit/acp/permission-queue.test.ts';
import gate from './unit/acp/gate.test.ts';
import opencodeShape from './unit/acp/opencode-shape.test.ts';
import configOptions from './unit/acp/config-options.test.ts';
import transport from './unit/acp/transport.test.ts';
import air from './unit/acp/air.test.ts';
import cursors from './unit/acp/cursors.test.ts';
import receivedCalls from './unit/acp/received-calls.test.ts';

import sessionModel from './unit/session/model.test.ts';
import sessionStore from './unit/session/store.test.ts';
import sessionStoreReads from './unit/session/store-reads.test.ts';
import turnWriter from './unit/session/turn-writer.test.ts';
import agedSessions from './unit/host/aged-sessions.test.ts';
import autoArchive from './unit/core/auto-archive.test.ts';
import sessionShelf from './unit/host/session-shelf.test.ts';
import sessionLeftovers from './unit/core/session-leftovers.test.ts';

import pageBox from './unit/page/box.test.ts';
import pageFlatpak from './unit/page/flatpak.test.ts';
import pageHtml from './unit/page/html.test.ts';
import pageHere from './unit/page/here.test.ts';
import pageProtocol from './unit/page/protocol.test.ts';

import auth from './unit/core/auth.test.ts';
import naming from './unit/core/naming.test.ts';
import sessionNaming from './unit/core/session-naming.test.ts';
import offerLink from './unit/core/offer-link.test.ts';
import copiedAgents from './unit/core/copied-agents.test.ts';
import copiedServers from './unit/core/copied-servers.test.ts';
import settingsCopy from './unit/core/settings-copy.test.ts';
import settingsCopyNodes from './unit/listen/settings-copy-nodes.test.ts';
import sessionOffer from './unit/core/session-offer.test.ts';
import takeOverLink from './unit/core/take-over-link.test.ts';
import takeOverSource from './unit/core/take-over-source.test.ts';
import takeOverTarget from './unit/core/take-over-target.test.ts';
import accountEdit from './unit/core/account-edit.test.ts';
import accountState from './unit/core/account-state.test.ts';
import accountUsage from './unit/core/account-usage.test.ts';
import changeAccountTest from './unit/core/change-account.test.ts';
import changeFolderTest from './unit/core/change-folder.test.ts';
import agentStateFiles from './unit/core/agent-state-files.test.ts';
import agentState from './unit/core/agent-state.test.ts';
import claudeCopy from './unit/core/claude-copy.test.ts';
import claudeFile from './unit/core/claude-file.test.ts';
import takeOverFlow from './unit/core/take-over.test.ts';
import turnSilence from './unit/core/turn-silence.test.ts';
import deviceInfos from './unit/core/device-infos.test.ts';
import remotePace from './unit/core/remote-pace.test.ts';
import remoteSourceTests from './unit/core/remote-source.test.ts';
import config from './unit/core/config.test.ts';
import composerMenu from './unit/core/composer-menu.test.ts';
import slashCommands from './unit/core/slash-commands.test.ts';
import configCache from './unit/core/config-cache.test.ts';
import optionsProbe from './unit/core/options-probe.test.ts';
import configRow from './unit/core/config-row.test.ts';
import mcpToggles from './unit/core/mcp-toggles.test.ts';
import sessionInfo from './unit/core/session-info.test.ts';
import flatpakSelf from './unit/core/flatpak-self.test.ts';
import piMcp from './unit/core/pi-mcp.test.ts';
import sessionList from './unit/mcp/session-list.test.ts';
import subagents from './unit/mcp/subagents.test.ts';
import failure from './unit/core/failure.test.ts';
import limitNotice from './unit/core/limit-notice.test.ts';
import turnFailure from './unit/core/turn-failure.test.ts';
import refusalAndFallback from './unit/core/refusal-and-fallback.test.ts';
import freeModels from './unit/core/free-models.test.ts';
import modelList from './unit/core/model-list.test.ts';
import modelPolicy from './unit/core/model-policy.test.ts';
import hostWords from './unit/core/host-words.test.ts';
import job from './unit/core/job.test.ts';
import usage from './unit/core/usage.test.ts';
import usageState from './unit/core/usage-state.test.ts';
import quota from './unit/core/quota.test.ts';
import compaction from './unit/core/compaction.test.ts';
import contextLimit from './unit/core/context-limit.test.ts';
import highlight from './unit/core/highlight.test.ts';
import markdown from './unit/core/markdown.test.ts';
import policy from './unit/core/policy.test.ts';
import interrupt from './unit/core/interrupt.test.ts';
import transcript from './unit/core/transcript.test.ts';
import composerState from './unit/core/composer-state.test.ts';
import agents from './unit/core/agents.test.ts';
import cliClaude from './unit/core/cli-claude.test.ts';
import sandbox from './unit/core/sandbox.test.ts';
import scope from './unit/core/scope.test.ts';
import memoryCause from './unit/core/memory-cause.test.ts';
import leftOvers from './unit/core/leftovers.test.ts';
import memoryAgent from './unit/core/memory-agent.test.ts';
import supervised from './unit/core/supervised.test.ts';
import closeAgent from './unit/core/close-agent.test.ts';
import memoryWatch from './unit/core/memory-watch.test.ts';
import processor from './unit/core/processor.test.ts';
import waitingStarts from './unit/mcp/waiting-starts.test.ts';
import shellPath from './unit/core/shell-path.test.ts';
import catalog from './unit/core/catalog.test.ts';
import flatpakModule from './unit/core/flatpak-module.test.ts';
import detect from './unit/core/detect.test.ts';
import adapterSetup from './unit/core/adapter-setup.test.ts';
import adapterUpdate from './unit/core/adapter-update.test.ts';
import programUpdates from './unit/core/program-updates.test.ts';
import autoUpdates from './unit/core/auto-updates.test.ts';
import staleAdapter from './unit/core/stale-adapter.test.ts';
import agentAccounts from './unit/core/agent-accounts.test.ts';
import newChat from './unit/core/new-chat.test.ts';
import newSession from './unit/core/new-session.test.ts';
import install from './unit/core/install.test.ts';
import isolation from './unit/core/isolation.test.ts';
import acpTrace from './unit/core/acp-trace.test.ts';
import resolve from './unit/core/resolve.test.ts';
import devAgent from './unit/core/dev-agent.test.ts';
import paths from './unit/core/paths.test.ts';
import unsentStore from './unit/core/unsent-store.test.ts';
import migrate from './unit/core/migrate.test.ts';
import buildProfileTest from './unit/core/build-profile.test.ts';
import main from './unit/core/main.test.ts';
import settings from './unit/core/settings.test.ts';
import globalMcp from './unit/core/global-mcp.test.ts';
import mcpInbox from './unit/core/mcp-inbox.test.ts';
import mcpOauth from './unit/core/mcp-oauth.test.ts';
import ownMcp from './unit/core/own-mcp.test.ts';
import settingsView from './unit/core/settings-view.test.ts';
import scroll from './unit/core/scroll.test.ts';
import transcriptWindow from './unit/core/transcript-window.test.ts';
import sessionGroups from './unit/core/session-groups.test.ts';
import treeCollapse from './unit/core/tree-collapse.test.ts';
import remoteRows from './unit/core/remote-rows.test.ts';
import sessionArchive from './unit/core/session-archive.test.ts';
import shelfActions from './unit/core/shelf-actions.test.ts';
import transcriptSearch from './unit/core/transcript-search.test.ts';
import restartAgent from './unit/core/restart-agent.test.ts';
import deviceChoice from './unit/core/device-choice.test.ts';
import deviceLook from './unit/core/device-look.test.ts';
import transcriptItems from './unit/core/transcript-items.test.ts';
import transcriptProjection from './unit/core/transcript-projection.test.ts';
import turn from './unit/core/turn.test.ts';
import permissionMode from './unit/core/permission-mode.test.ts';
import permission from './unit/core/permission.test.ts';
import confirmation from './unit/core/confirmation.test.ts';
import hostTools from './unit/core/host-tools.test.ts';
import hostLimits from './unit/core/host-limits.test.ts';
import agentSetup from './unit/core/agent-setup.test.ts';
import resetMenu from './unit/core/reset-menu.test.ts';
import rewind from './unit/core/rewind.test.ts';
import talkModel from './unit/core/talk-model.test.ts';
import warmUp from './unit/core/warm-up.test.ts';
import agentSession from './unit/core/agent-session.test.ts';
import keepOptions from './unit/core/keep-options.test.ts';
import hostedSession from './unit/host/hosted-session.test.ts';
import hostCalls from './unit/host/host-calls.test.ts';
import localLink from './unit/host/local-link.test.ts';
import deviceDesk from './unit/host/device-desk.test.ts';
import subagentSessions from './unit/host/subagent-sessions.test.ts';
import subagentWriting from './unit/host/subagent-writing.test.ts';
import twinUpdates from './unit/core/twin-updates.test.ts';
import deviceTunnel from './unit/host/device-tunnel.test.ts';
import deviceTunnels from './unit/host/device-tunnels.test.ts';
import devicesInternet from './unit/listen/devices-internet.test.ts';
import hostFolders from './unit/host/folders.test.ts';
import diedAtWork from './unit/core/died-at-work.test.ts';
import interrupted from './unit/core/interrupted.test.ts';
import deathCount from './unit/core/death-count.test.ts';
import hostRelink from './unit/core/host-relink.test.ts';
import continueSessions from './unit/core/continue-sessions.test.ts';
import hostTurns from './unit/core/host-turns.test.ts';
import listenMcp from './unit/core/listen-mcp.test.ts';
import sessionHost from './unit/core/session-host.test.ts';
import agentTasks from './unit/core/agent-tasks.test.ts';
import taskStripPace from './unit/core/task-strip-pace.test.ts';
import childSessions from './unit/core/child-sessions.test.ts';
import cwd from './unit/core/cwd.test.ts';
import devtoolsDeny from './unit/core/devtools-deny.test.ts';
import conversation from './unit/core/conversation.test.ts';
import devices from './unit/core/devices.test.ts';
import deviceManager from './unit/core/device-manager.test.ts';
import nodeLock from './unit/core/node-lock.test.ts';
import qr from './unit/core/qr.test.ts';
import qrDecode from './unit/core/qr-decode.test.ts';
import notices from './unit/core/notices.test.ts';
import emptyState from './unit/core/empty-state.test.ts';
import onboarding from './unit/core/onboarding.test.ts';
import loginProviders from './unit/core/login-providers.test.ts';
import loginFlow from './unit/core/login-flow.test.ts';
import loginController from './unit/core/login-controller.test.ts';
import loginApi from './unit/core/login-api.test.ts';
import customProviders from './unit/core/custom-providers.test.ts';
import providerSettings from './unit/core/provider-settings.test.ts';
import server from './unit/core/server.test.ts';
import questionActions from './unit/core/question-actions.test.ts';
import answerDialog from './unit/core/answer-dialog.test.ts';
import answerView from './unit/core/answer-view.test.ts';
import remoteQuestions from './unit/core/remote-questions.test.ts';
import questionTarget from './unit/core/question-target.test.ts';
import windowPublish from './unit/core/window-publish.test.ts';
import unwatchedCards from './unit/core/unwatched-cards.test.ts';
import deskHost from './unit/core/desk-host.test.ts';
import personAsk from './unit/core/person-ask.test.ts';
import fragment from './unit/core/fragment.test.ts';
import showTool from './unit/mcp/show-tool.test.ts';
import fragmentCalls from './unit/core/fragment-calls.test.ts';
import fragmentPage from './unit/core/fragment-page.test.ts';
import pageDesk from './unit/core/page-desk.test.ts';
import fragmentAnswer from './unit/core/fragment-answer.test.ts';
import fragmentChart from './unit/core/fragment-chart.test.ts';
import fragmentForm from './unit/core/fragment-form.test.ts';
import fragmentSliders from './unit/core/fragment-sliders.test.ts';
import lockNotice from './unit/core/lock-notice.test.ts';

import users from './unit/listen/users.test.ts';
import listenQuestions from './unit/listen/questions.test.ts';
import beaconThrift from './unit/listen/beacon-thrift.test.ts';
import deviceNode from './unit/listen/device-node.test.ts';
import deviceFiles from './unit/listen/device-files.test.ts';
import presenceGrace from './unit/listen/presence-grace.test.ts';
import remoteSessions from './unit/listen/remote-sessions.test.ts';
import taskGate from './unit/listen/gate.test.ts';
import runState from './unit/listen/run-state.test.ts';
import listenRunner from './unit/listen/runner.test.ts';
import listenPerson from './unit/listen/person.test.ts';
import listenChatText from './unit/listen/chat-text.test.ts';
import mcpTools from './unit/mcp/tools.test.ts';
import selfControl from './unit/mcp/self-control.test.ts';
import sessionTools from './unit/mcp/session-tools.test.ts';
import undeliveredMessages from './unit/mcp/undelivered-messages.test.ts';
import agentCalls from './unit/mcp/agent-calls.test.ts';
import mainSession from './unit/mcp/main-session.test.ts';
import askPersonWait from './unit/mcp/ask-person-wait.test.ts';
import sessionReset from './unit/mcp/session-reset.test.ts';
import task from './unit/task/task.test.ts';
import profile from './unit/profile/profile.test.ts';
import profileMigrate from './unit/profile/migrate.test.ts';

import hookValue from './unit/gui/hook-value.test.ts';
import chatPattern from './unit/gui/chat-pattern.test.ts';
import sessionAvatar from './unit/gui/session-avatar.test.ts';
import accent from './unit/gui/accent.test.ts';
import alertDialogClasses from './unit/gui/alert-dialog-classes.test.ts';
import modelPolicyHook from './unit/gui/model-policy-hook.test.ts';
import speechHook from './unit/gui/speech-hook.test.ts';
import speechEngine from './unit/gui/speech-engine.test.ts';
import toolLine from './unit/gui/tool-line.test.ts';
import sessionInfoLine from './unit/gui/session-info-line.test.ts';
import mediaRefs from './unit/gui/media-refs.test.ts';
import priel from './unit/gui/priel.test.ts';
import rowActions from './unit/gui/row-actions.test.ts';
import chatPool from './unit/gui/chat-pool.test.ts';
import keyboardInset from './unit/gui/keyboard-inset.test.ts';

import speakable from './unit/core/speakable.test.ts';
import readAloud from './unit/core/read-aloud.test.ts';
import elevenLabs from './unit/core/elevenlabs.test.ts';
import hearingSocket from './unit/core/hearing-socket.test.ts';
import hearingVendors from './unit/core/hearing-vendors.test.ts';
import hostedDictation from './unit/core/hosted-dictation.test.ts';
import hostedHearing from './unit/core/hosted-hearing.test.ts';
import hostedSpeech from './unit/core/hosted-speech.test.ts';
import speechKey from './unit/core/speech-key.test.ts';
import speechStream from './unit/core/speech-stream.test.ts';
import voiceSetup from './unit/core/voice-setup.test.ts';
import pushToTalk from './unit/core/push-to-talk.test.ts';
import holdGesture from './unit/core/hold-gesture.test.ts';
import handsFreeTest from './unit/core/hands-free.test.ts';
import spokenQuestionTest from './unit/core/spoken-question.test.ts';
import spokenNoticesTest from './unit/core/spoken-notices.test.ts';
import pageSessionsTest from './unit/core/page-sessions.test.ts';
import remotePageTest from './unit/core/remote-page.test.ts';
import spokenStartTest from './unit/core/spoken-start.test.ts';
import voiceNoticesTest from './unit/core/voice-notices.test.ts';
import voiceCommandsTest from './unit/core/voice-commands.test.ts';
import echoNetTest from './unit/core/echo-net.test.ts';
import turnEndTest from './unit/core/turn-end.test.ts';
import promptImagesTest from './unit/core/prompt-images.test.ts';
import pasteGateTest from './unit/core/paste-gate.test.ts';
import sendNowTest from './unit/core/send-now.test.ts';
import taskNoteTest from './unit/core/task-note.test.ts';
import claudeBackgroundTest from './unit/core/claude-background.test.ts';
import undeliveredTest from './unit/core/undelivered.test.ts';
import restoreFolderTest from './unit/core/restore-folder.test.ts';
import deliveryTest from './unit/core/delivery.test.ts';
import steeringTest from './unit/core/steering.test.ts';
import acpSteeringTest from './unit/acp/steering.test.ts';
import sendQueueTest from './unit/core/send-queue.test.ts';
import spokenMessagesTest from './unit/core/spoken-messages.test.ts';
import micViewTest from './unit/core/mic-view.test.ts';
import talkViewTest from './unit/core/talk-view.test.ts';
import voiceButtonTest from './unit/core/voice-button.test.ts';
import spokenReply from './unit/core/spoken-reply.test.ts';
import voiceTags from './unit/core/voice-tags.test.ts';
import dictationHook from './unit/gui/dictation-hook.test.ts';
import dictationEngine from './unit/gui/dictation-engine.test.ts';
import modelInstall from './unit/gui/model-install.test.ts';
import echoCancel from './unit/gui/echo-cancel.test.ts';

import i18n from './unit/i18n.test.ts';
import smoke from './unit/smoke.test.ts';

run({
  naming,
  sessionNaming,
  takeOverFlow,
  turnSilence,
  deviceInfos,
  remotePace,
  remoteSourceTests,
  agentState,
  claudeCopy,
  claudeFile,
  accountEdit,
  accountState,
  accountUsage,
  changeAccountTest,
  changeFolderTest,
  agentStateFiles,
  offerLink,
  copiedAgents,
  copiedServers,
  settingsCopy,
  settingsCopyNodes,
  sessionOffer,
  takeOverLink,
  takeOverSource,
  takeOverTarget,
  jsonrpc,
  client,
  permissionQueue,
  gate,
  opencodeShape,
  configOptions,
  transport,
  air,
  cursors,
  resetMenu,
  rewind,
  talkModel,
  warmUp,
  receivedCalls,
  sessionModel,
  sessionStore,
  sessionStoreReads,
  turnWriter,
  agedSessions,
  autoArchive,
  sessionShelf,
  sessionLeftovers,
  auth,
  config,
  composerMenu,
  slashCommands,
  configCache,
  optionsProbe,
  configRow,
  failure,
  limitNotice,
  turnFailure,
  refusalAndFallback,
  freeModels,
  modelList,
  modelPolicy,
  hostWords,
  job,
  usage,
  usageState,
  quota,
  compaction,
  contextLimit,
  highlight,
  markdown,
  policy,
  interrupt,
  transcript,
  composerState,
  agents,
  cliClaude,
  sandbox,
  scope,
  pageBox,
  pageFlatpak,
  pageHtml,
  pageHere,
  pageProtocol,
  memoryCause,
  leftOvers,
  memoryAgent,
  supervised,
  closeAgent,
  memoryWatch,
  processor,
  waitingStarts,
  shellPath,
  catalog,
  flatpakModule,
  detect,
  adapterSetup,
  adapterUpdate,
  programUpdates,
  autoUpdates,
  staleAdapter,
  agentAccounts,
  newChat,
  newSession,
  install,
  isolation,
  acpTrace,
  resolve,
  devAgent,
  paths,
  unsentStore,
  migrate,
  buildProfileTest,
  main,
  settings,
  globalMcp,
  mcpInbox,
  mcpOauth,
  ownMcp,
  settingsView,
  scroll,
  transcriptWindow,
  sessionGroups,
  treeCollapse,
  remoteRows,
  sessionArchive,
  shelfActions,
  transcriptSearch,
  restartAgent,
  deviceChoice,
  deviceLook,
  transcriptItems,
  transcriptProjection,
  turn,
  permission,
  permissionMode,
  confirmation,
  hostTools,
  hostLimits,
  agentSetup,
  agentSession,
  keepOptions,
  hostedSession,
  hostCalls,
  localLink,
  deviceDesk,
  deviceTunnel,
  deviceTunnels,
  devicesInternet,
  hostFolders,
  diedAtWork,
  interrupted,
  deathCount,
  hostRelink,
  continueSessions,
  hostTurns,
  listenMcp,
  sessionHost,
  agentTasks,
  taskStripPace,
  childSessions,
  subagentSessions,
  subagentWriting,
  twinUpdates,
  mcpToggles,
  sessionInfo,
  flatpakSelf,
  piMcp,
  sessionList,
  subagents,
  cwd,
  devtoolsDeny,
  conversation,
  devices,
  deviceManager,
  nodeLock,
  qr,
  qrDecode,
  notices,
  emptyState,
  onboarding,
  loginProviders,
  loginFlow,
  loginController,
  loginApi,
  customProviders,
  providerSettings,
  server,
  questionActions,
  answerDialog,
  answerView,
  remoteQuestions,
  questionTarget,
  windowPublish,
  unwatchedCards,
  deskHost,
  personAsk,
  fragment,
  fragmentCalls,
  fragmentPage,
  pageDesk,
  fragmentAnswer,
  fragmentChart,
  fragmentForm,
  fragmentSliders,
  showTool,
  lockNotice,
  users,
  listenQuestions,
  beaconThrift,
  deviceNode,
  deviceFiles,
  presenceGrace,
  remoteSessions,
  taskGate,
  runState,
  listenRunner,
  listenPerson,
  listenChatText,
  mcpTools,
  selfControl,
  sessionTools,
  undeliveredMessages,
  agentCalls,
  mainSession,
  askPersonWait,
  sessionReset,
  task,
  profile,
  profileMigrate,
  hookValue,
  chatPattern,
  sessionAvatar,
  accent,
  alertDialogClasses,
  modelPolicyHook,
  speechHook,
  speechEngine,
  toolLine,
  sessionInfoLine,
  mediaRefs,
  priel,
  rowActions,
  chatPool,
  keyboardInset,
  speakable,
  readAloud,
  elevenLabs,
  hearingSocket,
  hearingVendors,
  hostedDictation,
  hostedHearing,
  hostedSpeech,
  speechKey,
  speechStream,
  voiceSetup,
  pushToTalk,
  holdGesture,
  handsFreeTest,
  spokenQuestionTest,
  spokenNoticesTest,
  pageSessionsTest,
  remotePageTest,
  spokenStartTest,
  voiceNoticesTest,
  voiceCommandsTest,
  turnEndTest,
  echoNetTest,
  promptImagesTest,
  pasteGateTest,
  sendQueueTest,
  spokenMessagesTest,
  sendNowTest,
  deliveryTest,
  undeliveredTest,
  restoreFolderTest,
  steeringTest,
  claudeBackgroundTest,
  taskNoteTest,
  acpSteeringTest,
  micViewTest,
  talkViewTest,
  voiceButtonTest,
  spokenReply,
  voiceTags,
  dictationHook,
  dictationEngine,
  modelInstall,
  echoCancel,
  i18n,
  smoke,
});
