/**
 * `lotsman listen` — the long-running receiver: it carries the person's answers to the agents'
 * questions (ADR 0003), through the desktop notification and the paired devices. It starts no
 * task on its own; a task starts with `lotsman run`.
 *
 * One process, one pass per minute. The notification buttons and the device node do the actual work
 * between passes.
 *
 * users.json and profiles.json are read once at start — restart after editing them. A task's
 * SKILL.md is read per run, so an edit to it is picked up by the next run.
 */

import GLib from '@girs/glib-2.0';
import { _, _n, fmt } from '../../i18n.ts';

import type { CommandModule } from 'yargs';

import {
  MEMORY_FINE,
  SessionService,
  adoptShellPath,
  answerQuestion,
  cancelOrphanedPermissions,
  combineChannels,
  deliveryOf,
  acquireForListen,
  deliveryOfTask,
  freeModelNotes,
  routeChannels,
  unreachableProfileNotes,
  type ChannelFailure,
  type ChannelRoute,
  type LotsmanPaths,
  type QuestionChannel,
  type Profile,
  type RunDeps,
  DeviceManager,
  UnwatchedCards,
  type DeviceDesk,
  WindowQuestions,
  knownRights,
  serveHostLink,
  type FrameLink,
  OfferRelay,
  copyRelay,
  type TakeOverHost,
  effectiveCatalog,
  untoldUpdates,
  folderGone,
  type DeviceView,
} from '@lotsman/core';

import { createHash } from 'node:crypto';
import { hostname } from 'node:os';

import { createSessionStore, labelOf } from '@lotsman/session';

import { currentDialogCommand, openAnswerDialog } from '../../core/answer-dialog.ts';
import { stateRootsOf } from '../../core/agent-accounts.ts';
import { ownFoldersRoot, type ListenPaths } from '../../core/paths.ts';
import { agentUpdatesSetting, autoAfterRestart, desktopMode, readSettings } from '../../core/settings.ts';
import { stderrChannel } from '../../core/stderr-channel.ts';
import { devicePaths, deviceStore, nodeLock, openDeviceNode, readDevices } from '../../core/devices-state.ts';
import { remotePeers } from '../../core/remote-peers.ts';
import { questionBook } from '../../core/question-state.ts';
import { err, pickArgv } from './output.ts';
import { readConfig, runDeps, trackedAgents } from './listen-deps.ts';
import {
  hostSessionOptions,
  resumeFor,
  startSessionHost,
  type RunningHost,
} from '../../core/session-host.ts';
import { LeftTurns, TurnJournal, WINDOW_WAIT_MS, takeTurns } from '../../core/host-turns.ts';
import { leftTurnsText } from '../../core/left-turns-question.ts';
import { continuationText, relativesOf } from '../../core/continuation-text.ts';
import { keepEndedAgents } from '../../core/ended-agents.ts';
import { memoryNotice } from '../../core/memory-notice.ts';
import { memoryReport, roomForSession, startMemoryWatch } from '../../core/memory-watch.ts';
import { restUnwatchedAgents } from '../../core/rest-unwatched.ts';
import type { ArchivedFolders } from '../../core/archived-folders.ts';
import type { AutoArchive } from '../../core/auto-archive.ts';
import { FolderKeeper, settleFolders } from '../../core/folder-keeper.ts';
import { OwnFolders, tidyOwnFolders } from '../../core/own-folders.ts';
import { cleanSessionTmp } from '../../core/session-tmp-cleaner.ts';
import { sessionFolders } from '../../core/session-tmp.ts';
import { restartNeedsConfirmation } from '../../core/self-control.ts';
import { builtVersion, runProfile } from '../../core/build-profile.ts';
import { readAgentState } from '../../core/agent-state-files.ts';
import { ownSessions } from '../../core/own-sessions.ts';
import { hostedPorts, lazyTakeOverHost, takeOverHost } from '../../core/take-over-source.ts';
import { answerInbox } from '../../core/answer-inbox.ts';
import { shareAgentUse } from '../../core/agent-use.ts';
import { freeConnection } from '../../core/network.ts';
import { autoUpdates, sharedUpdater } from '../../core/update-service.ts';
import {
  markTold,
  readUpdateRecords,
  saveUpdateRecord,
  updateRecordsFile,
} from '../../core/update-records.ts';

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
    // Feedback goes to the desktop, not the combined channel: a click here must not post "not taken"
    // to a paired device that did not click.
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
}

/**
 * The channels settings.json asks for, read once at start (a change needs a restart), each message
 * routed by its task's profile (`channels`).
 */
async function openChannels(
  paths: LotsmanPaths,
  stateDir: string,
  profiles: readonly Profile[],
  deps: () => RunDeps | null,
): Promise<OpenedChannels> {
  let desktop: QuestionChannel | null = null;
  desktop = await openDesktop(paths, deps, () => desktop);
  const opened: ChannelRoute[] = [{ name: 'desktop', channel: desktop }];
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
  return { channel: routeChannels(opened, delivery, failed) };
}

/** How long a pass sleeps; the work happens in the timers and handlers, the loop keeps the process up. */
const PASS_MS = 60_000;

const command = (paths: LotsmanPaths, listen: ListenPaths): CommandModule => ({
  command: 'listen',
  describe: _('ask the person when an agent has a question and carry the answer back'),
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

    const loaded = readConfig(listen, { withoutTasks: true });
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
    let memoryWatch: ReturnType<typeof startMemoryWatch> = null;
    let resting: ReturnType<typeof restUnwatchedAgents> | null = null;
    let tmpCleaner: ReturnType<typeof cleanSessionTmp> | null = null;
    let folderTidier: ReturnType<typeof tidyOwnFolders> | null = null;
    let folderSettler: ReturnType<typeof settleFolders> | null = null;
    let archivedFolders: ArchivedFolders | null = null;
    let autoArchive: AutoArchive | null = null;
    let takeOverFor: { service: RunningHost['service']; host: TakeOverHost } | null = null;
    const takeOverSource = (): TakeOverHost | null => {
      if (!sessionHost) return null;
      if (takeOverFor?.service !== sessionHost.service)
        takeOverFor = {
          service: sessionHost.service,
          host: takeOverHost(
            hostedPorts({
              store: sessionStore,
              service: sessionHost.service,
              flush: hostOptions.flush,
              readState: (agent, cwd, id, account) =>
                readAgentState(agent, cwd, id, stateRootsOf(paths.settingsFile, account)),
              now: () => new Date().toISOString(),
            }),
          ),
        };
      return takeOverFor.host;
    };
    // ADR 0040: a session another device offers needs a window (a folder may have to be chosen, a card
    // answered). One that is connected to the host below takes it; without one the offer is refused.
    const offerRelay = new OfferRelay(hostname());
    // ADR 0070: settings another device sends, and the keys it fetches, are a window's to answer, with its keyring.
    const copies = copyRelay(hostname());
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
        ...ownSessions(sessionStore),
        running: (id) => sessionHost?.service.status(id) === 'running',
        agentRuns: (id) => sessionHost?.service.runsAgent(id) === true,
      },
      tunnels: (deviceId, link) => serveTunnel(deviceId, link),
      // ADR 0040: a device with `move` takes a session over; the host below holds the sessions.
      takeOver: lazyTakeOverHost(
        () => takeOverSource(),
        () => _('This device is still starting. Try again in a moment.'),
      ),
      takeOffer: (offer) => offerRelay.receive(offer),
      copies: (request) => copies.receive(request),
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
      fmt(_('lotsman listen — listening for answers, questions via {channel}, state in {dir}'), {
        channel: channel.name,
        dir: listen.stateDir,
      }),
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
      readPagePiece: (device, id, page, at) => peer.node.readPagePiece(device, id, page, at),
      openTunnel: (device) => peer.node.openTunnel(device),
      takeOverCall: (device, method, params) => peer.node.takeOverCall(device, method, params),
      offers: peer.node.offers,
      offerRelay,
      copyCall: (device, method, params) => peer.node.copyCall(device, method, params),
      copyRelay: copies,
      sendFile: (device, bytes, offer) => peer.node.sendFile(device, bytes, offer),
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
        // At once: a pairing code made right after the start names this port (`DeviceStore.nodePort`).
        peer.refresh();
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
    let journal: TurnJournal | null = null;
    let leftTurns: LeftTurns | null = null;
    // Before anything can start an agent, a turn that is continued included.
    keepEndedAgents(listen.stateDir, (line) => err(fmt(_('  memory: {line}'), { line })));
    memoryWatch = startMemoryWatch({
      service: {
        restIdle: async () => (await sessionHost?.service.restIdle()) ?? 0,
        agentSessions: () => sessionHost?.service.agentSessions() ?? [],
      },
      stateDir: listen.stateDir,
      onState: (state) => {
        const line = memoryNotice(state) ?? _('Memory is fine again.');
        err(fmt(_('  memory: {line}'), { line }));
      },
      log: (line) => err(fmt(_('  memory: {line}'), { line })),
    });
    const hostOptions = hostSessionOptions(paths);
    const service = new SessionService({
      subagent: hostOptions.subagent,
      resume: resumeFor(hostOptions),
    });
    // Taken whoever hosts: left on disk while a window hosts, they would be continued by some later start,
    // long after the person went on with them.
    const interrupted = takeTurns(listen.stateDir);
    const turnJournal = new TurnJournal(listen.stateDir);
    // The default profile asks before a cut-off turn goes on (ADR 0014), and nothing here can ask.
    const alone = !restartNeedsConfirmation(runProfile());
    const records = hostOptions.records();
    const all = new Set(interrupted.map(({ id }) => id));
    const windowQuestions = new WindowQuestions({
      questions: questionBook(listen.stateDir, () => new Date()),
    });
    const left = new LeftTurns(interrupted, {
      service,
      journal: turnJournal,
      optionsFor: hostOptions.optionsFor,
      resume: hostOptions.resume,
      // systemd stops and starts `listen`; from here the two look the same, so no "you asked for it".
      text: (id) => {
        const turn = interrupted.find((one) => one.id === id);
        return continuationText({
          version: builtVersion ?? 'unknown',
          ended: 'died',
          work: [turn?.tasksOnly ? 'tasks' : 'turn'],
          asked: turn?.asked ?? null,
          ...relativesOf(id, records, all),
        });
      },
      folderGone: (id) => {
        const cwd = records.find((record) => record.id === id)?.cwd;
        return cwd !== undefined && folderGone(cwd);
      },
      room: () => roomForSession().enough,
      alone,
      autoAfterRestart: () => autoAfterRestart(readSettings(paths.settingsFile).settings),
      ask: (turns) => {
        const answers = (device: DeviceView) =>
          !device.revoked && device.rights.includes('view') && device.rights.includes('grant');
        if (!nodeRunning || !deviceManager.list().devices.some(answers)) return null;
        const auto = autoAfterRestart(readSettings(paths.settingsFile).settings);
        const asked = turns.map(({ id, ranAuto }) => {
          const record = sessionStore.get(id);
          return {
            title: record ? labelOf(record) : id,
            child: record?.parent !== undefined,
            auto: auto && ranAuto === true && record?.supervised !== true,
          };
        });
        return windowQuestions.publishPlain(leftTurnsText(asked, hostname()), {
          tool: 'continue',
          kind: null,
          digest: createHash('sha256')
            .update(JSON.stringify(turns.map(({ id }) => id)))
            .digest('hex'),
        });
      },
      tell: (count) => {
        const title = fmt(_n('{count} session stands still', '{count} sessions stand still', count), {
          count,
        });
        err(fmt(_('  sessions: {line}'), { line: title }));
        const body = _('Lotsman ended while they worked. Open Lotsman to go on with them.');
        for (const user of loaded.users)
          void Promise.resolve(opened.channel.send(user, { title, body, questionId: null })).catch(
            (error: unknown) =>
              err(
                fmt(_('  sessions: {line}'), {
                  line: error instanceof Error ? error.message : String(error),
                }),
              ),
          );
      },
      log: (line) => err(fmt(_('  sessions: {line}'), { line })),
    });
    const archived = hostOptions.archivedFolders(service);
    const shelf = hostOptions.shelfFor(service, archived, (ids) => {
      left.forget(ids);
      for (const id of ids) turnJournal.drop(id);
    });
    try {
      const started = await startSessionHost({
        kind: 'listen',
        stateDir: listen.stateDir,
        service,
        optionsFor: hostOptions.optionsFor,
        devices: () => (nodeRunning ? deviceDesk : null),
        resume: hostOptions.resume,
        info: hostOptions.info,
        folders: hostOptions.folders,
        worktreeOffer: hostOptions.worktreeOffer,
        startFor: hostOptions.startFor,
        setParent: hostOptions.setParent,
        agentReach: hostOptions.agentReach,
        deviceName: hostOptions.deviceName,
        memory: () => memoryWatch?.state() ?? MEMORY_FINE,
        memoryReport: () => memoryReport(listen.stateDir, () => service.agentSessions()),
        turns: left,
        shelf,
        deviceRights: (id) => {
          const device = readDevices(devicePaths(listen.stateDir)).get(id);
          return device && device.revokedAt === undefined ? knownRights(device) : null;
        },
      });
      if ('host' in started) {
        sessionHost = started.host;
        // The chats run here, so whatever asked in one before this start is gone with its agent.
        windowQuestions.cancelStale();
        resting = restUnwatchedAgents(service, (line) => err(fmt(_('  sessions: {line}'), { line })));
        const folders = sessionFolders(listen.stateDir, () => undefined);
        if (folders)
          tmpCleaner = cleanSessionTmp({
            folders,
            stateDir: listen.stateDir,
            heads: () => sessionStore.heads(),
            log: (line) => err(fmt(_('  sessions: {line}'), { line })),
          });
        const said = (line: string): void => err(fmt(_('  sessions: {line}'), { line }));
        const chatFolders = new OwnFolders({ root: ownFoldersRoot(), log: said });
        folderTidier = tidyOwnFolders(chatFolders, () => sessionStore.heads().map(({ cwd }) => cwd), said);
        folderSettler = settleFolders(new FolderKeeper({ folders: chatFolders, log: said }), said);
        archived.start();
        archivedFolders = archived;
        autoArchive = hostOptions.autoArchive(service, shelf);
        autoArchive.start();
        serveTunnel = (deviceId, link) =>
          serveHostLink(link, {
            service,
            optionsFor: hostOptions.optionsFor,
            resume: hostOptions.resume,
            info: hostOptions.info,
            folders: hostOptions.folders,
            worktreeOffer: hostOptions.worktreeOffer,
            startFor: hostOptions.startFor,
            setParent: hostOptions.setParent,
            agentReach: hostOptions.agentReach,
            deviceName: hostOptions.deviceName,
            takeImage: hostOptions.takeImage,
            shelf,
            principal: () => peer.node.principalOf(deviceId),
          });
        // A card of a session no window shows is published as a question, so a device or
        // `lotsman answer` can decide it (a window that views the session publishes its own).
        unwatched = new UnwatchedCards({
          sessions: () => service.all,
          publish: (view, sessionId) => windowQuestions.publish(view, sessionId),
          log: (line) => err(fmt(_('  sessions: {line}'), { line })),
        });
        err(_('  sessions: a window opened now runs its chats here'));
        journal = turnJournal;
        leftTurns = left;
        left.begin();
        if (left.left > 0)
          err(
            fmt(_('  sessions: {line}'), {
              line: alone
                ? `${left.left} cut off; a window goes on with them, or listen in ${WINDOW_WAIT_MS / 1000} s`
                : `${left.left} cut off; they wait for a window, or for a yes on a paired device`,
            }),
          );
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

    // Updates of the agents by themselves, where the person chose that (ADR 0054). A window runs the same loop.
    const agentUse = shareAgentUse(() => sessionHost?.service.agentSessions() ?? []);
    const updateRecords = updateRecordsFile(listen.stateDir);
    const updates = autoUpdates({
      mode: () => agentUpdatesSetting(readSettings(paths.settingsFile).settings),
      bundled: effectiveCatalog(paths.dataDir),
      updater: sharedUpdater(),
      freeConnection,
      done: async ({ known }, record) => {
        saveUpdateRecord(updateRecords, known.key, record);
        const news = untoldUpdates({ [known.key]: record });
        // What went well waits for the window. Trouble is told now, and then not a second time there.
        if (!news?.trouble) return;
        for (const user of loaded.users)
          await opened.channel.send(user, { title: _('Agent update'), body: news.text, questionId: null });
        markTold(updateRecords, news.keys, readUpdateRecords(updateRecords));
      },
      log: (line) => err(fmt(_('  agent updates: {line}'), { line })),
    });
    updates.start();

    const recordTurns = () => {
      try {
        journal?.sync(sessionHost?.service.all ?? []);
        leftTurns?.look();
      } catch (error) {
        err(fmt(_('  sessions: {line}'), { line: error instanceof Error ? error.message : String(error) }));
      }
    };
    let stopping = false;
    let wake: (() => void) | null = null;
    const stop = (why: string) => {
      if (stopping) return;
      stopping = true;
      // One last look, then no more: ending the agents ends their turns, and those are the ones to continue.
      recordTurns();
      journal?.freeze();
      leftTurns?.stop();
      err(fmt(_('  stopping: {why}'), { why }));
      wake?.();
    };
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
    const turnTimer = setInterval(recordTurns, 1000);
    const onSignal = () => stop('signal');
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);

    try {
      while (!stopping) {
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
      clearInterval(answerTimer);
      clearInterval(cardTimer);
      clearInterval(turnTimer);
      unwatched?.close();
      resting?.close();
      tmpCleaner?.close();
      folderTidier?.close();
      folderSettler?.close();
      archivedFolders?.close();
      autoArchive?.close();
      updates.stop();
      agentUse.close();
      memoryWatch?.close();
      if (devicesTimer) clearInterval(devicesTimer);
      nodeRunning = false;
      await peer.node.stop();
      lock.release();
      await sessionHost?.close();
      hostOptions.flush();
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
      await agents.closeAll();
    }
  },
});

export const listenCommand = command;
