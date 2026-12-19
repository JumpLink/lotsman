/**
 * `lotsman listen` — the long-running receiver: it answers the person's chat requests (`/ask`, `/run`,
 * `/tasks`, `/status`) and carries their answers to the agents' questions (ADR 0003). It starts no
 * task on its own; a task starts with `lotsman run` or `/run`.
 *
 * One process, one pass per minute: look at the request settings, sleep. The messenger receive loop
 * and the notification buttons do the actual work between passes.
 *
 * users.json and profiles.json are read once at start — restart after editing them. A task's
 * SKILL.md is read per run, so an edit to it is picked up by the next run.
 */

import GLib from '@girs/glib-2.0';
import { _, fmt } from '../../i18n.ts';
import { homedir } from 'node:os';

import type { CommandModule } from 'yargs';

import {
  SessionService,
  adoptShellPath,
  answerQuestion,
  cancelOrphanedPermissions,
  combineChannels,
  chatRequests,
  recoverPending,
  connectMcp,
  requestSettings,
  sendToPeer,
  deliveryOf,
  acquireForListen,
  deliveryOfTask,
  freeModelNotes,
  McpLink,
  messengerChannel,
  type MessengerChannel,
  messengerCommand,
  messengerProblem,
  runReceiveLoop,
  ConfirmationBook,
  confirmInChat,
  routeChannels,
  unreachableProfileNotes,
  type ChannelFailure,
  type ChannelRoute,
  type LotsmanPaths,
  type QuestionChannel,
  type Profile,
  type RunDeps,
  type MessengerSettings,
  DeviceManager,
  UnwatchedCards,
  type DeviceDesk,
  WindowQuestions,
  knownRights,
  serveHostLink,
  type FrameLink,
} from '@lotsman/core';

import { hostname } from 'node:os';

import { LOCAL_PRINCIPAL, createSessionStore, forPrincipal } from '@lotsman/session';

import { currentDialogCommand, openAnswerDialog } from '../../core/answer-dialog.ts';
import type { ListenPaths } from '../../core/paths.ts';
import {
  fileCursorStore,
  fileRefStore,
  filePendingStore,
  messengerCursorFile,
  messengerRefsFile,
  pendingRequestsFile,
} from '../../core/messenger-state.ts';
import { activeChannels, desktopMode, messengerSettings, readSettings } from '../../core/settings.ts';
import { stderrChannel } from '../../core/stderr-channel.ts';
import { devicePaths, deviceStore, nodeLock, openDeviceNode, readDevices } from '../../core/devices-state.ts';
import { remotePeers } from '../../core/remote-peers.ts';
import { questionBook } from '../../core/question-state.ts';
import { err, pickArgv } from './output.ts';
import { createRequestsHolder } from './chat-requests.ts';
import { readConfig, runDeps, trackedAgents } from './listen-deps.ts';
import { mcpServersFor } from '../../core/own-mcp.ts';
import { chatCommands } from './tools.ts';
import { hostSessionOptions, startSessionHost, type RunningHost } from '../../core/session-host.ts';
import { answerInbox } from '../../core/answer-inbox.ts';
import { runInbox } from '../../core/run-inbox.ts';
import { confirmedRun, type Confirm } from './task-commands.ts';

const FAILED = new Set(['unknown', 'dropped', 'expired', 'busy', 'invalid']);

/**
 * What a click on a notification does: answer through `answerQuestion`, exactly as `lotsman answer`.
 * `deps` is read late — the channel exists before them, because they carry it.
 */
function answerHandlers(
  paths: LotsmanPaths,
  deps: () => RunDeps | null,
  feedback: () => QuestionChannel | null,
) {
  const windows = new Set<string>();
  const answer = async (questionId: string, text: string) => {
    const current = deps();
    if (!current) return;
    const result = await answerQuestion(questionId, text, current);
    err(fmt(_('  #{questionId}: {message}'), { questionId, message: result.message }));
    if (!FAILED.has(result.mode)) return;
    // Feedback goes to the desktop, not the combined channel: the messenger's own receive loop
    // answers its person in the chat, and a click here must not post "not taken" there.
    const channel = feedback();
    if (!channel) return;
    const owner = result.question?.user;
    for (const user of current.users) {
      if (owner && user.id !== owner) continue;
      await channel.send(user, {
        title: 'lotsman: answer not taken',
        body: result.message,
        questionId: null,
      });
    }
  };
  const report = (questionId: string, error: unknown) =>
    err(`  #${questionId}: ${error instanceof Error ? error.message : String(error)}`);
  return {
    mode: () => desktopMode(readSettings(paths.settingsFile).settings),
    onAnswer: (questionId: string, text: string) => {
      answer(questionId, text).catch((error: unknown) => report(questionId, error));
    },
    onDialog: (questionId: string) => {
      const command = currentDialogCommand();
      if ('problem' in command || windows.has(questionId)) return;
      windows.add(questionId);
      openAnswerDialog(command.command, questionId)
        .then(async (result) => {
          if (result.kind === 'failed')
            err(fmt(_('  #{questionId}: {reason}'), { questionId, reason: result.reason }));
          if (result.kind === 'answer') await answer(questionId, result.text);
        })
        .catch((error: unknown) => report(questionId, error))
        .finally(() => windows.delete(questionId));
    },
  };
}

async function openDesktop(
  paths: LotsmanPaths,
  deps: () => RunDeps | null,
  feedback: () => QuestionChannel | null,
): Promise<QuestionChannel> {
  try {
    const { desktopChannel } = await import('../../core/desktop-channel.ts');
    return desktopChannel({
      onProblem: (problem) => err(fmt(_('  {problem}'), { problem })),
      dialog: !('problem' in currentDialogCommand()),
      ...answerHandlers(paths, deps, feedback),
    });
  } catch (error) {
    err(
      `  no desktop session bus (${error instanceof Error ? error.message : String(error)}); questions go to stderr`,
    );
    return stderrChannel();
  }
}

interface OpenedChannels {
  readonly channel: QuestionChannel;
  /** Present when the messenger is active and complete: the receive loop runs on this link. */
  readonly messenger: {
    readonly link: McpLink;
    readonly settings: MessengerSettings;
    readonly channel: MessengerChannel;
  } | null;
}

/**
 * The channels settings.json asks for, read once at start (a change needs a restart), each message
 * routed by its task's profile (`channels`, `messengerDetail`).
 */
async function openChannels(
  paths: LotsmanPaths,
  stateDir: string,
  profiles: readonly Profile[],
  deps: () => RunDeps | null,
): Promise<OpenedChannels> {
  const settings = readSettings(paths.settingsFile).settings;
  const active = activeChannels(settings);
  let desktop: QuestionChannel | null = null;
  const useDesktop = active.includes('desktop');
  const opened: ChannelRoute[] = [];
  let messenger: OpenedChannels['messenger'] = null;
  if (active.includes('messenger')) {
    const config = messengerSettings(settings);
    const problem = messengerProblem(config);
    if (problem) err(fmt(_('  messenger channel not started: {problem}'), { problem }));
    else {
      const link = new McpLink(
        () =>
          connectMcp(messengerCommand(config), {
            onStderr: (line) => err(fmt(_('  messenger: {line}'), { line })),
          }),
        (line) => err(fmt(_('  {line}'), { line })),
      );
      const channel = messengerChannel(link, config, { refs: fileRefStore(messengerRefsFile(stateDir)) });
      messenger = { link, settings: config, channel };
      opened.push({ name: 'messenger', channel });
    }
  }
  if (useDesktop || opened.length === 0) {
    desktop = await openDesktop(paths, deps, () => desktop);
    opened.unshift({ name: 'desktop', channel: desktop });
  }
  for (const note of unreachableProfileNotes(
    profiles,
    opened.map((route) => route.name),
  ))
    err(fmt(_('  {note}'), { note }));
  // A channel that failed while another delivered is told here, nowhere else: stderr and listen.log.
  const failed: ChannelFailure = (name, error) => {
    const message = error instanceof Error ? error.message : String(error);
    err(fmt(_('  {name}: {message}'), { name, message }));
    deps()?.log?.({
      event: 'error',
      task: '-',
      detail: {
        channel: name,
        kind: error instanceof Error ? error.name : 'Error',
        message: message.slice(0, 200),
      },
    });
  };
  // `deps` is not there until the channel is built; nothing is sent before then.
  const delivery = (task: string) => {
    const current = deps();
    return current ? deliveryOfTask(current, task) : deliveryOf(profiles);
  };
  return { channel: routeChannels(opened, delivery, failed), messenger };
}

/** How long a pass sleeps before it looks at the request settings again. */
const PASS_MS = 60_000;

const command = (paths: LotsmanPaths, listen: ListenPaths): CommandModule => ({
  command: 'listen',
  describe: _('answer chat requests and ask the person when an agent has a question'),
  builder: (yargs) =>
    yargs
      .option('quiet', { type: 'boolean', describe: _("do not echo the agents' log lines") })
      .option('device-port', {
        type: 'number',
        describe: _('port for other paired devices to reach this one (default: any free port)'),
      })
      .strict(),
  handler: async (argv) => {
    const raw = argv as Record<string, unknown>;
    const quiet = pickArgv<boolean>(raw, 'quiet') === true;
    const devicePort = pickArgv<number>(raw, 'devicePort');
    // Started by systemd, `listen` has the user manager's PATH, not the one the agents were installed into.
    adoptShellPath();

    const loaded = readConfig(listen);
    if (!loaded) return;
    for (const note of freeModelNotes(loaded.profiles)) err(fmt(_('  {note}'), { note }));
    let ready: RunDeps | null = null;
    const opened = await openChannels(paths, listen.stateDir, loaded.profiles, () => ready);
    // The peer node (ADR 0030): questions go to paired devices that may see them, and their answers
    // end in `answerQuestion` like any channel's. Not started until the deps exist.
    // GJS has no `Atomics`: while another process holds the store's lock, wait with `usleep`, not a spin.
    const sessionStore = createSessionStore(paths.sessionsFile, {
      lock: { sleep: (ms) => GLib.usleep(ms * 1000) },
    });
    let sessionHost: RunningHost | null = null;
    let unwatched: UnwatchedCards | null = null;
    // A device's chat on a session of this one (plan 4.8): served by this process's host, with the
    // device as the principal. The window's own host is not reachable from here; its tunnel is closed.
    let serveTunnel: (deviceId: string, link: FrameLink) => void = (_device, link) => link.close();
    const peer = openDeviceNode({
      stateDir: listen.stateDir,
      name: hostname(),
      ...(devicePort !== undefined ? { port: devicePort } : {}),
      questions: questionBook(listen.stateDir, () => new Date()),
      answer: async (id, text) => {
        if (!ready)
          return { mode: 'invalid', message: _('listen is still starting'), question: null, run: null };
        return answerQuestion(id, text, ready);
      },
      onProblem: (problem) => err(fmt(_('  {problem}'), { problem })),
      log: (line) => err(fmt(_('  devices: {line}'), { line })),
      // Sessions of this device for a device with `view` (ADR 0034): read from the file per call.
      // "running" from the host below, once it runs.
      sessions: {
        records: () => forPrincipal(sessionStore.all(), LOCAL_PRINCIPAL),
        running: (id) => sessionHost?.service.status(id) === 'running',
      },
      tunnels: (deviceId, link) => serveTunnel(deviceId, link),
    });
    const channel = combineChannels([opened.channel, peer.node.channel], (name, error) =>
      err(
        fmt(_('  {name}: {message}'), {
          name,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    const agents = trackedAgents();
    const live = runDeps({
      paths,
      listen,
      loaded,
      channel,
      open: agents.open,
      quiet,
      forward: peer.node.forward,
    });
    if (!live) return;
    ready = live;

    const dropped = cancelOrphanedPermissions(live);
    if (dropped > 0)
      err(fmt(_('  {dropped} permission question(s) from an earlier listen cancelled'), { dropped }));
    err(
      fmt(
        _(
          'lotsman listen — listening for chat requests and answers, questions via {channel}, state in {dir}',
        ),
        {
          channel: channel.name,
          dir: listen.stateDir,
        },
      ),
    );

    let devicesTimer: ReturnType<typeof setInterval> | undefined;
    let nodeRunning = false;
    // A window of this profile reads other devices' sessions and answers their cards through this
    // node, over the session host's link (ADR 0034 §8): it runs no node of its own while this one does.
    const deviceManager = new DeviceManager({
      store: deviceStore(devicePaths(listen.stateDir)),
      name: () => hostname(),
    });
    const deviceDesk: DeviceDesk = {
      peers: () => remotePeers(deviceManager.list().devices, peer.node.presence()),
      listSessions: (device) => peer.node.listSessions(device),
      readSession: (device, id, after) => peer.node.readSession(device, id, after),
      openTunnel: (device) => peer.node.openTunnel(device),
      answer: async (id, text) => {
        if (!ready) return _('listen is still starting');
        const result = await answerQuestion(id, text, ready);
        return result.message;
      },
    };
    // One node per profile: a window that runs it hands it over, another `listen` keeps it (plan 2.8).
    const lock = nodeLock(devicePaths(listen.stateDir));
    try {
      const other = await acquireForListen(lock);
      if (other) {
        err(
          fmt(
            _(
              '  devices: {kind} (pid {pid}) already runs the device node of this profile; not starting a second',
            ),
            { kind: other.kind, pid: other.pid },
          ),
        );
      } else {
        const port = await peer.node.start();
        nodeRunning = true;
        err(fmt(_('  devices: listening on port {port} for paired devices'), { port }));
        devicesTimer = setInterval(() => {
          peer.refresh();
          lock.touch();
        }, 5000);
      }
    } catch (error) {
      lock.release();
      err(
        fmt(_('  devices: not started ({reason}); questions stay on this device'), {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }

    // The session host of this profile (plan session-host 3.7): a window connects and its chats run
    // here, so they outlive it. Never taken from a window that hosts its own.
    const hostOptions = hostSessionOptions(paths);
    try {
      const started = await startSessionHost({
        kind: 'listen',
        stateDir: listen.stateDir,
        service: new SessionService(),
        optionsFor: hostOptions.optionsFor,
        devices: () => (nodeRunning ? deviceDesk : null),
        resume: hostOptions.resume,
        info: hostOptions.info,
        folders: hostOptions.folders,
        startFor: hostOptions.startFor,
        setParent: hostOptions.setParent,
        agentReach: hostOptions.agentReach,
        deviceName: hostOptions.deviceName,
        deviceRights: (id) => {
          const device = readDevices(devicePaths(listen.stateDir)).get(id);
          return device && device.revokedAt === undefined ? knownRights(device) : null;
        },
      });
      if ('host' in started) {
        sessionHost = started.host;
        const hosted = started.host.service;
        serveTunnel = (deviceId, link) =>
          serveHostLink(link, {
            service: hosted,
            optionsFor: hostOptions.optionsFor,
            resume: hostOptions.resume,
            info: hostOptions.info,
            folders: hostOptions.folders,
            startFor: hostOptions.startFor,
            setParent: hostOptions.setParent,
            agentReach: hostOptions.agentReach,
            deviceName: hostOptions.deviceName,
            takeImage: hostOptions.takeImage,
            principal: () => peer.node.principalOf(deviceId),
          });
        const service = started.host.service;
        // A card of a session no window shows is published as a question, so a device or
        // `lotsman answer` can decide it (a window that views the session publishes its own).
        const windowQuestions = new WindowQuestions({
          questions: questionBook(listen.stateDir, () => new Date()),
        });
        unwatched = new UnwatchedCards({
          sessions: () => service.all,
          publish: (view, sessionId) => windowQuestions.publish(view, sessionId),
          log: (line) => err(fmt(_('  sessions: {line}'), { line })),
        });
        err(_('  sessions: a window opened now runs its chats here'));
      } else
        err(
          fmt(_('  sessions: {kind} (pid {pid}) hosts the sessions of this profile; not hosting'), {
            kind: started.heldBy.kind,
            pid: started.heldBy.pid,
          }),
        );
    } catch (error) {
      err(
        fmt(_('  sessions: not hosted ({reason})'), {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    }

    let stopping = false;
    let wake: (() => void) | null = null;
    const abort = new AbortController();
    const stop = (why: string) => {
      if (stopping) return;
      stopping = true;
      err(fmt(_('  stopping: {why}'), { why }));
      abort.abort();
      wake?.();
    };
    const messenger = opened.messenger;
    const pending = filePendingStore(pendingRequestsFile(listen.stateDir));
    const holder = messenger
      ? createRequestsHolder({
          read: () => {
            const read = readSettings(paths.settingsFile);
            return read.problem ? null : requestSettings(messengerSettings(read.settings));
          },
          profiles: () => live.profiles.map((profile) => profile.id),
          build: (settings) =>
            chatRequests({
              settings,
              deps: live,
              defaultCwd: homedir(),
              pending,
              send: (text) => sendToPeer(messenger.link, messenger.settings, text),
              log: (line) => err(fmt(_('  {line}'), { line })),
              extraMcpServers: mcpServersFor(paths.settingsFile),
            }),
        })
      : null;
    const checkRequests = () => {
      const change = holder?.check();
      if (!change || change.kind === 'unchanged') return;
      err(fmt(_('  {line}'), { line: change.line }));
      live.log?.({
        event: 'request',
        task: '-',
        detail: { requests: change.kind === 'changed' && change.on ? 'on' : 'off' },
      });
    };
    checkRequests();
    if (messenger && holder?.current()) {
      const left = await recoverPending(
        pending,
        (text) => sendToPeer(messenger.link, messenger.settings, text),
        (line) => err(fmt(_('  {line}'), { line })),
      );
      if (left > 0)
        err(
          fmt(_('  {left} chat request(s) from an earlier listen were not completed; the chat was told'), {
            left,
          }),
        );
    }
    // One book for the chat: `/run` and the agent's `lotsman_run` ask in it, and a yes or no in the
    // receive loop answers it. Memory only, so a restart resumes nothing.
    const book = new ConfirmationBook();
    const confirm: Confirm | null = messenger
      ? (action, run) => confirmInChat(book, messenger.link, messenger.settings, action, run)
      : null;
    // Requests an agent filed with `lotsman_run`. Without a chat there is nobody to ask here, so they
    // stay queued for the window instead of being run unasked.
    const inbox = runInbox(listen.stateDir);
    const serveRequests = () => {
      if (!confirm || !messenger) return;
      for (const request of inbox.take()) {
        void confirmedRun(request.task, request.params, live, confirm)
          .then((text) => sendToPeer(messenger.link, messenger.settings, text))
          .catch((error: unknown) =>
            err(
              fmt(_('  run request: {reason}'), {
                reason: error instanceof Error ? error.message : String(error),
              }),
            ),
          );
      }
    };
    const requestTimer = setInterval(serveRequests, 1000);
    // Answers the window filed for questions mirrored from other devices: `answerQuestion` forwards each to
    // the device that asked it, the same call every channel ends in (ADR 0030). The window runs no node.
    const answers = answerInbox(listen.stateDir);
    const serveAnswers = () => {
      for (const request of answers.take()) {
        void answerQuestion(request.question, request.text, live)
          .then((result) => err(fmt(_('  window answer: {message}'), { message: result.message })))
          .catch((error: unknown) =>
            err(
              fmt(_('  window answer: {reason}'), {
                reason: error instanceof Error ? error.message : String(error),
              }),
            ),
          );
      }
    };
    const answerTimer = setInterval(serveAnswers, 1000);
    const cardTimer = setInterval(() => unwatched?.reconcile(), 1000);
    const receive = (signal: AbortSignal) =>
      runReceiveLoop({
        link: messenger!.link,
        settings: messenger!.settings,
        channel: messenger!.channel,
        deps: live,
        cursor: fileCursorStore(messengerCursorFile(listen.stateDir)),
        refs: fileRefStore(messengerRefsFile(listen.stateDir)),
        requests: () => holder?.current(),
        commands: chatCommands(listen, live, confirm!),
        confirmations: book,
        log: (line) => err(fmt(_('  {line}'), { line })),
        signal,
      }).catch((error: unknown) =>
        err(`  messenger: ${error instanceof Error ? error.message : String(error)}`),
      );
    const receiving = messenger ? receive(abort.signal) : null;
    const onSignal = () => stop('signal');
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    try {
      while (!stopping) {
        checkRequests();
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            wake = null;
            resolve();
          }, PASS_MS);
          wake = () => {
            clearTimeout(timer);
            wake = null;
            resolve();
          };
        });
      }
      // A stop ends the agents, which ends their runs as failed.
      await agents.closeAll();
    } finally {
      clearInterval(requestTimer);
      clearInterval(answerTimer);
      clearInterval(cardTimer);
      unwatched?.close();
      if (devicesTimer) clearInterval(devicesTimer);
      nodeRunning = false;
      await peer.node.stop();
      lock.release();
      await sessionHost?.close();
      hostOptions.flush();
      book.expireAll('session-ended');
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      abort.abort();
      await receiving;
      await opened.messenger?.link.close();
      await agents.closeAll();
    }
  },
});

export const listenCommand = command;
