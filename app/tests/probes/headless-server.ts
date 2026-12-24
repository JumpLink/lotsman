/**
 * What a person does from their PC with a paired server that has no window (docs/server.md): the calls the
 * window makes, through the `lotsman listen` of *this* machine, printed one line each. Run it as the user
 * whose `listen` is paired with the server; the server's agent should be `scripts/stand-in-agent.mjs`.
 *
 * ```sh
 * ./node_modules/.bin/gjsify build app/tests/probes/headless-server.ts --app gjs --outfile <dir>/headless-server.mjs
 * gjs -m headless-server.mjs <step…>
 * ```
 *
 * Steps, in any order: `peers` · `list` · `info` · `start=<folder>` · `prompt=<text>` (waits for the end of
 * the turn; a card is answered with its `allow_once`) · `leave=<text>` (sends it and goes away, so that a
 * card becomes a question) · `answer=<yes|no|text>` (the newest open question of another device) ·
 * `session=<id>` · `resume` (that one, else the last of `list` or `start`) · `read` · `archive` · `sleep=<seconds>`.
 * Exits 1 at the first step that fails.
 */

import { LinkCaller, connectLink, pipedTunnel, readHostFile, type Frame } from '@lotsman/core';

import { listenPaths } from '../../src/core/paths.ts';
import { questionBook } from '../../src/core/question-state.ts';
import { hostFiles } from '../../src/core/session-host.ts';
import { gjsMainLoop } from '../../src/core/main.ts';

const { stateDir } = listenPaths();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const say = (step: string, value: unknown) => console.log(`${step}: ${JSON.stringify(value)}`);

async function local(): Promise<LinkCaller> {
  const address = readHostFile(hostFiles(stateDir).address);
  if (!address) throw new Error('no `lotsman listen` runs here');
  return new LinkCaller(await connectLink(address));
}

interface Peer {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
}

async function main(steps: readonly string[]): Promise<void> {
  const here = await local();
  let server = '';
  let session = '';
  let sub = 0;
  let turn: { running: boolean; text: string } = { running: false, text: '' };
  let answerCards = true;
  let tunnel: LinkCaller | null = null;

  const online = async (): Promise<Peer> => {
    for (let i = 0; i < 100; i++) {
      const peer = ((await here.call('devices.peers')) as Peer[]).find((one) => one.online);
      if (peer) return peer;
      await sleep(200);
    }
    throw new Error('no paired device is connected after 20 s');
  };
  const onFrame = (frame: Frame) => {
    const data = frame['data'] as unknown[] | Record<string, unknown>;
    if (frame['event'] === 'state') {
      const state = data as { turnRunning?: boolean; snapshot?: { sessionId?: string | null } };
      turn = { ...turn, running: state.turnRunning === true };
      if (state.snapshot?.sessionId) session = state.snapshot.sessionId;
    }
    if (frame['event'] === 'onPermission') {
      const options = (data as { view?: { options?: { optionId: string; kind: string }[] } }[])[0]?.view
        ?.options;
      say('  card offers', options?.map((option) => option.kind) ?? data);
      const once = options?.find((option) => option.kind === 'allow_once');
      if (answerCards && once) void tunnel?.call('reply', { ask: frame['ask'], value: once.optionId });
    }
  };
  const open = async (): Promise<LinkCaller> => {
    if (tunnel && !tunnel.link.closed) return tunnel;
    server ||= (await online()).id;
    tunnel = await pipedTunnel(local, server);
    tunnel.listen(onFrame);
    return tunnel;
  };
  const adopt = (value: unknown) => {
    const { sub: id, state } = value as { sub: number; state: unknown };
    sub = id;
    onFrame({ event: 'state', data: state as Frame });
  };

  for (const step of steps) {
    const at = step.indexOf('=');
    const [name, value] = at < 0 ? [step, ''] : [step.slice(0, at), step.slice(at + 1)];
    if (name === 'sleep') await sleep(Number(value) * 1000);
    else if (name === 'session') session = value;
    else if (name === 'peers') {
      const peer = await online();
      server = peer.id;
      say(name, { name: peer.name, online: peer.online });
    } else if (name === 'list') {
      server ||= (await online()).id;
      const answer = (await here.call('devices.list', { device: server })) as
        | { sessions?: unknown }
        | unknown[];
      const sessions = (Array.isArray(answer) ? answer : answer.sessions) as Record<string, unknown>[];
      session = String(sessions[0]?.['id'] ?? session);
      say(
        name,
        sessions.map(({ id, agent, label, activity, archived }) => ({
          id,
          agent,
          label,
          activity,
          archived,
        })),
      );
    } else if (name === 'info') say(name, await (await open()).call('info'));
    else if (name === 'start') {
      const caller = await open();
      const { agents } = (await caller.call('info')) as { agents: { id: string }[] };
      adopt(await caller.call('start', { agent: agents[0]?.id, cwd: value }));
      say(name, 'started');
    } else if (name === 'resume') {
      adopt(await (await open()).call('resume', { id: session }));
      say(name, session);
    } else if (name === 'prompt' || name === 'leave') {
      const caller = await open();
      answerCards = name === 'prompt';
      const sent = caller.call('call', { sub, method: 'prompt', args: [value] });
      if (name === 'prompt') {
        await sent;
        for (let i = 0; i < 100 && turn.running; i++) await sleep(100);
        say(name, { session, running: turn.running });
      } else {
        sent.catch(() => undefined);
        await sleep(1500);
        caller.link.close();
        say(name, { session });
      }
    } else if (name === 'answer') {
      const asked = () =>
        questionBook(stateDir, () => new Date())
          .read()
          .filter((question) => question.origin && question.status === 'open')
          .pop();
      for (let i = 0; i < 75 && !asked(); i++) await sleep(200);
      const question = asked();
      if (!question) throw new Error('no question of another device arrived in 15 s');
      say('  question', {
        id: question.id,
        kind: question.kind,
        on: question.origin?.name,
        text: question.text,
      });
      say(name, await here.call('devices.answer', { id: question.id, text: value }));
    } else if (name === 'read') {
      server ||= (await online()).id;
      const got = (await here.call('devices.read', { device: server, id: session })) as {
        entries: { kind: string; text?: string }[];
      };
      say(
        name,
        got.entries.map(({ kind, text }) => `${kind}: ${(text ?? '').slice(0, 60)}`),
      );
    } else if (name === 'archive') say(name, await (await open()).call('archive', { ids: [session] }));
    else throw new Error(`no step ${name}`);
  }
}

// `process.argv` differs between `gjs -m` and node; every step is a word of its own.
const steps = process.argv.slice(2).filter((word) => !word.endsWith('.mjs'));
const loop = gjsMainLoop();
main(steps).then(
  () => process.exit(0),
  (error: unknown) => {
    console.log(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
loop?.run();
