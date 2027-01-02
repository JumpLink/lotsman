/**
 * What a chat surface drives: the part of `AgentSession` that `LotsmanChat` uses (plan session-host 3.1).
 *
 * In process this is the `AgentSession` itself; once the session host leaves the window (Phase 3) it is
 * a hosted session's view or a proxy over a link. The surface does not know which. A `Pick` rather than a
 * second list of signatures, so the interface cannot drift from the controller it names.
 */

import { AgentSession, type AgentSessionOptions } from '../agent-session.ts';

export type ChatBackend = Pick<
  AgentSession,
  | 'acceptsImages'
  | 'activeMcpServers'
  | 'agentRunning'
  | 'appendHostEntry'
  | 'bind'
  | 'changeAccount'
  | 'changeFolder'
  | 'checkAnswer'
  | 'chooseNewChatAgent'
  | 'chooseNewChatFolder'
  | 'chooseNewChatMode'
  | 'chooseNewChatOptions'
  | 'chooseNewChatOwnFolder'
  | 'chooseNewChatServers'
  | 'commands'
  | 'configOptions'
  | 'configRow'
  | 'confirm'
  | 'confirmationReady'
  | 'confirmations'
  | 'dismissPermission'
  | 'mcpToggles'
  | 'permissionAsked'
  | 'permissionMode'
  | 'permissionWaiting'
  | 'prompt'
  | 'restartAgent'
  | 'restoreFolder'
  | 'rewind'
  | 'rewindTargets'
  | 'setConfigOption'
  | 'setConfigSwitch'
  | 'setMcpServer'
  | 'setPermissionMode'
  | 'setSessionMode'
  | 'shutdown'
  | 'snapshot'
  | 'stageConfigOption'
  | 'stageConfirmation'
  | 'stagePermissionRequest'
  | 'startConversation'
  | 'startNow'
  | 'startedWith'
  | 'steer'
  | 'stop'
  | 'stopTask'
  | 'superviseNewChat'
  | 'tasksRunning'
  | 'turnRunning'
  | 'turnSessionId'
  | 'usage'
  | 'waitingQuestion'
  | 'warmUp'
>;

/** Builds a chat's backend from the options a surface would give `AgentSession`, events included. */
export type ChatBackendFactory = (options: AgentSessionOptions) => ChatBackend;

/** The default: a controller of its own, in this process (what every chat was before Phase 3). */
export const ownAgentSession: ChatBackendFactory = (options) => new AgentSession(options);
