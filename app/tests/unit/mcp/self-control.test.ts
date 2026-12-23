/**
 * Agent control of Lotsman (ADR 0014): the two tool schemas, the profile-dependent confirmation, the
 * restart orchestration with fakes (no process starts or exits here), the resume turn and record, and the
 * inbox the tool child and the window talk through. Synthetic temp directories only.
 */

import { describe, expect, it } from '@gjsify/unit';

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createToolServer, type ConfirmedRun } from '@lotsman/core';

import {
  CONTROL_REQUEST_MAX_AGE_MS,
  controlInbox,
  type ControlResponse,
} from '../../../src/core/control-inbox.ts';
import { ownMcpServer } from '../../../src/core/own-mcp.ts';
import type { ListenPaths } from '../../../src/core/paths.ts';
import {
  handleControl,
  INTERRUPTED_MAX_AGE_MS,
  interruptedText,
  lastOpenFile,
  performRestart,
  readLastOpen,
  relaunchCommand,
  rememberOpen,
  reopensLastConversation,
  restartAction,
  restartNeedsConfirmation,
  resumeAction,
  resumeFile,
  resumeNeedsConfirmation,
  resumeOnce,
  resumeText,
  RESUME_MAX_AGE_MS,
  takeAnyResume,
  takeResume,
  TurnMarker,
  turnMarkerFile,
  writeResume,
  type ControlDeps,
} from '../../../src/core/self-control.ts';
import {
  lotsmanTools,
  TOOL_RESTART,
  TOOL_MCP_ADD,
  TOOL_QUOTA,
  TOOL_RUN,
  TOOL_SCREENSHOT,
  TOOL_STATUS,
  TOOL_TASKS,
} from '../../../src/frontends/cli/tools.ts';

const ID = '123e4567-e89b-12d3-a456-426614174000';

function temp<T>(body: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'lotsman-self-'));
  return Promise.resolve(body(dir)).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function listenIn(dir: string): ListenPaths {
  return {
    stateDir: join(dir, 'state'),
    usersFile: join(dir, 'users.json'),
    profilesFile: join(dir, 'profiles.json'),
    tasksFile: join(dir, 'tasks.json'),
    tasksDir: join(dir, 'tasks'),
  };
}

function fakeDeps(profile: 'default' | 'development', answer: 'approved' | 'declined') {
  const calls: string[] = [];
  const responses: ControlResponse[] = [];
  const deps: ControlDeps = {
    profile,
    version: 'v1-2-gabc',
    screenshot: () => 'UE5H',
    restart: () => {
      calls.push('restart');
      return 'ok';
    },
    confirm: async <T>(_action: unknown, run: () => T): Promise<ConfirmedRun<T>> => {
      calls.push('confirm');
      return answer === 'approved'
        ? { type: 'ran', value: run() }
        : { type: 'not-run', outcome: { type: 'declined' } };
    },
    respond: (_id, response) => {
      responses.push(response);
    },
  };
  return { deps, calls, responses };
}

export default async () => {
  await describe('agent control: tool schemas (ADR 0014)', async () => {
    await it('adds exactly two tools, with no arguments', async () => {
      await temp((dir) => {
        const tools = lotsmanTools(listenIn(dir), undefined, controlInbox(join(dir, 'state')));
        expect(tools.map((tool) => tool.name)).toStrictEqual([
          TOOL_STATUS,
          TOOL_TASKS,
          TOOL_RUN,
          TOOL_MCP_ADD,
          TOOL_QUOTA,
          TOOL_SCREENSHOT,
          TOOL_RESTART,
        ]);
        for (const name of [TOOL_SCREENSHOT, TOOL_RESTART]) {
          const tool = tools.find((candidate) => candidate.name === name)!;
          expect(tool.inputSchema).toStrictEqual({
            type: 'object',
            properties: {},
            additionalProperties: false,
          });
          expect(tool.description.length > 40).toBe(true);
        }
      });
    });

    await it('the self-approval rule: no tool presses, types, clicks or approves', async () => {
      await temp((dir) => {
        const tools = lotsmanTools(listenIn(dir), undefined, controlInbox(join(dir, 'state')));
        for (const tool of tools)
          expect(/key|press|click|type_|action|approve|allow|answer|widget|activate/.test(tool.name)).toBe(
            false,
          );
      });
    });

    await it('without a control inbox the two tools are absent', async () => {
      await temp((dir) => {
        expect(lotsmanTools(listenIn(dir)).map((tool) => tool.name)).toStrictEqual([
          TOOL_STATUS,
          TOOL_TASKS,
          TOOL_RUN,
          TOOL_MCP_ADD,
          TOOL_QUOTA,
        ]);
      });
    });

    await it('lotsman_screenshot returns the window as MCP image content', async () => {
      await temp(async (dir) => {
        const fake = {
          submit: (kind: string) => {
            expect(kind).toBe('screenshot');
            return ID;
          },
          take: () => [],
          respond: () => {},
          wait: async () => ({ ok: true, text: 'shot', png: 'UE5H' }),
        };
        const server = createToolServer({
          name: 'lotsman',
          version: '1',
          tools: lotsmanTools(listenIn(dir), undefined, fake),
        });
        const reply = (await server.handle({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: TOOL_SCREENSHOT, arguments: {} },
        })) as {
          result: { content: { type: string; data?: string; mimeType?: string }[]; isError: boolean };
        };
        expect(reply.result.isError).toBe(false);
        expect(reply.result.content[1]).toStrictEqual({ type: 'image', data: 'UE5H', mimeType: 'image/png' });
      });
    });

    await it('lotsman_screenshot is an error when no window answers', async () => {
      await temp(async (dir) => {
        const fake = { submit: () => ID, take: () => [], respond: () => {}, wait: async () => null };
        const tool = lotsmanTools(listenIn(dir), undefined, fake).find((t) => t.name === TOOL_SCREENSHOT)!;
        let message = '';
        try {
          await tool.run({});
        } catch (error) {
          message = (error as Error).message;
        }
        expect(message).toContain('No Lotsman window');
      });
    });

    await it('lotsman_restart only files a request and says "requested"', async () => {
      await temp(async (dir) => {
        const filed: string[] = [];
        const fake = {
          submit: (kind: string) => (filed.push(kind), ID),
          take: () => [],
          respond: () => {},
          wait: async () => null,
        };
        const tool = lotsmanTools(listenIn(dir), undefined, fake).find((t) => t.name === TOOL_RESTART)!;
        const reply = await tool.run({});
        expect(filed).toStrictEqual(['restart']);
        expect((reply.data as { status: string }).status).toBe('requested');
        expect(reply.text).toContain('Do not call this again');
      });
    });

    await it("the server child hands a development window's state directory down", () => {
      const server = ownMcpServer({
        argv: ['gjs', '/x/lotsman.gjs.mjs'],
        execPath: '/usr/bin/gjs',
        exists: () => true,
        env: [['LOTSMAN_STATE_DIR', '/s']],
      });
      expect(server && 'env' in server ? server.env : null).toStrictEqual([
        { name: 'LOTSMAN_STATE_DIR', value: '/s' },
      ]);
    });
  });

  await describe('agent control: confirmation depends on the profile', async () => {
    await it('only the development build restarts without asking', () => {
      expect(restartNeedsConfirmation('default')).toBe(true);
      expect(restartNeedsConfirmation('development')).toBe(false);
    });

    await it('default profile: asks, and a no restarts nothing', async () => {
      const { deps, calls } = fakeDeps('default', 'declined');
      await handleControl({ id: ID, kind: 'restart', at: 0 }, deps);
      expect(calls).toStrictEqual(['confirm']);
    });

    await it('default profile: a yes restarts, after the question', async () => {
      const { deps, calls } = fakeDeps('default', 'approved');
      await handleControl({ id: ID, kind: 'restart', at: 0 }, deps);
      expect(calls).toStrictEqual(['confirm', 'restart']);
    });

    await it('development profile: restarts at once, asks nobody', async () => {
      const { deps, calls } = fakeDeps('development', 'declined');
      await handleControl({ id: ID, kind: 'restart', at: 0 }, deps);
      expect(calls).toStrictEqual(['restart']);
    });

    await it('a screenshot never asks, in either profile', async () => {
      for (const profile of ['default', 'development'] as const) {
        const { deps, calls, responses } = fakeDeps(profile, 'declined');
        await handleControl({ id: ID, kind: 'screenshot', at: 0 }, deps);
        expect(calls).toStrictEqual([]);
        expect(responses[0]!.png).toBe('UE5H');
      }
    });

    await it('a screenshot that cannot be drawn is answered as an error', async () => {
      const { deps, responses } = fakeDeps('default', 'declined');
      await handleControl(
        { id: ID, kind: 'screenshot', at: 0 },
        {
          ...deps,
          screenshot: () => {
            throw new Error('no size');
          },
        },
      );
      expect(responses[0]).toStrictEqual({ ok: false, text: 'no size' });
    });

    await it('a screenshot that waits for the next frame is answered once it is drawn', async () => {
      const { deps, responses } = fakeDeps('default', 'declined');
      await handleControl(
        { id: ID, kind: 'screenshot', at: 0 },
        { ...deps, screenshot: () => Promise.resolve('UE5H') },
      );
      expect(responses[0]!.ok).toBe(true);
      expect(responses[0]!.png).toBe('UE5H');
    });

    await it('a screenshot whose wait for a frame fails is answered as an error', async () => {
      const { deps, responses } = fakeDeps('default', 'declined');
      await handleControl(
        { id: ID, kind: 'screenshot', at: 0 },
        { ...deps, screenshot: () => Promise.reject(new Error('did not repaint')) },
      );
      expect(responses[0]).toStrictEqual({ ok: false, text: 'did not repaint' });
    });

    await it('the question names the action and the version', () => {
      const action = restartAction('v1-2-gabc');
      expect(action.kind).toBe('restart-lotsman');
      expect(action.details[0]!.value).toBe('v1-2-gabc');
    });
  });

  await describe('agent control: restart orchestration (fakes, nothing really exits)', async () => {
    await it('writes the record, relaunches, then quits — in that order', async () => {
      await temp((dir) => {
        const order: string[] = [];
        const text = performRestart({
          stateDir: dir,
          sessionId: 's1',
          version: 'v1',
          now: () => 1000,
          relaunch: () =>
            order.push(existsSync(resumeFile(dir)) ? 'relaunch(record ready)' : 'relaunch(no record)'),
          quit: () => order.push('quit'),
        });
        expect(order).toStrictEqual(['relaunch(record ready)', 'quit']);
        expect(text).toContain('v1');
        expect(takeResume(dir, 1500)).toStrictEqual({ sessionId: 's1', from: 'v1', at: 1000 });
      });
    });

    await it('carries the unsent text in the record and empties the queue only after the relaunch', async () => {
      await temp((dir) => {
        const order: string[] = [];
        performRestart({
          stateDir: dir,
          sessionId: 's1',
          version: 'v1',
          now: () => 1000,
          unsent: { read: () => 'Außerdem', drop: () => order.push('drop') },
          relaunch: () => order.push('relaunch'),
          quit: () => order.push('quit'),
        });
        expect(order).toStrictEqual(['relaunch', 'drop', 'quit']);
        expect(takeResume(dir, 1500)).toStrictEqual({
          sessionId: 's1',
          from: 'v1',
          at: 1000,
          unsent: 'Außerdem',
        });
      });
    });

    await it('a failed relaunch keeps the unsent text where it was', async () => {
      await temp((dir) => {
        let dropped = false;
        try {
          performRestart({
            stateDir: dir,
            sessionId: 's1',
            version: 'v1',
            now: () => 1,
            unsent: { read: () => 'queued', drop: () => (dropped = true) },
            relaunch: () => {
              throw new Error('cannot start');
            },
            quit: () => undefined,
          });
        } catch {
          // expected
        }
        expect(dropped).toBe(false);
      });
    });

    await it('a relaunch that fails leaves the copy running and no record behind', async () => {
      await temp((dir) => {
        let quit = false;
        let thrown = '';
        try {
          performRestart({
            stateDir: dir,
            sessionId: 's1',
            version: 'v1',
            now: () => 1,
            relaunch: () => {
              throw new Error('cannot start');
            },
            quit: () => {
              quit = true;
            },
          });
        } catch (error) {
          thrown = (error as Error).message;
        }
        expect(thrown).toBe('cannot start');
        expect(quit).toBe(false);
        expect(existsSync(resumeFile(dir))).toBe(false);
      });
    });

    await it('relaunch: systemd-run scope when present, plain setsid otherwise, host flatpak in a sandbox', () => {
      const base = {
        argv: ['gjs', '/opt/lotsman/lotsman-app.gjs.mjs'],
        execPath: '/usr/bin/gjs',
        pid: 4242,
        env: {},
        appId: 'eu.jumplink.Lotsman',
        exists: (path: string) => path === '/opt/lotsman/lotsman-app.gjs.mjs',
      };
      const withSystemd = relaunchCommand({ ...base, systemdRun: true })!;
      expect(withSystemd.slice(0, 2)).toStrictEqual(['sh', '-c']);
      expect(withSystemd[2]).toContain('systemd-run --user --scope');
      expect(withSystemd[2]).toContain('exec "$@"');
      expect(withSystemd).toContain('setsid');
      expect(withSystemd.slice(-3)).toStrictEqual(['/usr/bin/gjs', '-m', '/opt/lotsman/lotsman-app.gjs.mjs']);
      expect(withSystemd).toContain('4242');
      const plain = relaunchCommand({ ...base, systemdRun: false })!;
      expect(plain[0]).toBe('setsid');
      const sandboxed = relaunchCommand({
        ...base,
        systemdRun: false,
        env: { FLATPAK_ID: 'eu.jumplink.Lotsman' },
      })!;
      expect(sandboxed.slice(0, 3)).toStrictEqual(['flatpak-spawn', '--host', 'setsid']);
      expect(sandboxed.at(-1)).toBe('eu.jumplink.Lotsman');
      expect(relaunchCommand({ ...base, systemdRun: true, exists: () => false })).toBe(null);
    });

    await it("relaunch: through the project's gjsify run when the bundle sits in a checkout", () => {
      const entry = '/src/lotsman/app/dist/lotsman-app-dev.gjs.mjs';
      const launcher = '/src/lotsman/node_modules/.bin/gjsify';
      const command = relaunchCommand({
        argv: ['gjs', entry],
        execPath: '/usr/bin/gjs',
        pid: 7,
        env: { GI_TYPELIB_PATH: '/stale' },
        appId: 'eu.jumplink.Lotsman.Devel',
        systemdRun: false,
        exists: (path) => path === entry || path === launcher,
      })!;
      expect(command.slice(-4)).toStrictEqual([launcher, 'run', '--exec', entry]);
      // Too far up is not this project's: four directories, then the plain interpreter start.
      const far = relaunchCommand({
        argv: ['gjs', '/a/b/c/d/e/lotsman-app.gjs.mjs'],
        execPath: '/usr/bin/gjs',
        pid: 7,
        env: {},
        appId: 'x',
        systemdRun: false,
        exists: (path) => path === '/a/b/c/d/e/lotsman-app.gjs.mjs' || path === '/a/node_modules/.bin/gjsify',
      })!;
      expect(far.slice(-3)).toStrictEqual(['/usr/bin/gjs', '-m', '/a/b/c/d/e/lotsman-app.gjs.mjs']);
    });

    await it('the wait loops are bounded', () => {
      const command = relaunchCommand({
        argv: ['gjs', '/a/lotsman-app.gjs.mjs'],
        execPath: '/usr/bin/gjs',
        pid: 1,
        env: {},
        appId: 'x',
        systemdRun: false,
        exists: () => true,
      })!;
      expect(command.join(' ')).toContain('-lt 100');
    });
  });

  await describe('agent control: resume', async () => {
    await it('the automatic turn names the version', () => {
      expect(resumeText('0.7.0-12-gabcdef')).toBe('Lotsman restarted, version 0.7.0-12-gabcdef.');
    });

    await it('a record is taken once', async () => {
      await temp((dir) => {
        writeResume(dir, { sessionId: 's1', from: 'v', at: 10 });
        expect(takeResume(dir, 20)!.sessionId).toBe('s1');
        expect(takeResume(dir, 20)).toBe(null);
      });
    });

    await it('a stale or malformed record resumes nothing', async () => {
      await temp((dir) => {
        writeResume(dir, { sessionId: 's1', from: 'v', at: 10 });
        expect(takeResume(dir, 10 + RESUME_MAX_AGE_MS + 1)).toBe(null);
        writeResume(dir, { sessionId: 's1', from: 'v', at: 10 });
        writeFileSync(resumeFile(dir), '{not json');
        expect(takeResume(dir, 20)).toBe(null);
      });
    });

    await it('a running turn leaves a marker; its end and a clean close remove it', async () => {
      await temp((dir) => {
        const marker = new TurnMarker(dir, 'v1');
        marker.sync('s1', 100);
        expect(existsSync(turnMarkerFile(dir))).toBe(true);
        marker.sync(null);
        expect(existsSync(turnMarkerFile(dir))).toBe(false);
        marker.sync('s1', 100);
        marker.clear();
        expect(existsSync(turnMarkerFile(dir))).toBe(false);
      });
    });

    await it('a marker taken while its turn still runs is written again', async () => {
      await temp((dir) => {
        const marker = new TurnMarker(dir, 'v1');
        marker.sync('s1', 100);
        expect(takeAnyResume(dir, 100)?.sessionId).toBe('s1');
        expect(existsSync(turnMarkerFile(dir))).toBe(false);
        marker.sync('s1', 200);
        expect(existsSync(turnMarkerFile(dir))).toBe(true);
      });
    });

    await it('the records are taken on the first window, not at process start, and once', async () => {
      await temp((dir) => {
        new TurnMarker(dir, 'v1').sync('s1', Date.now());
        const take = resumeOnce(dir);
        expect(existsSync(turnMarkerFile(dir))).toBe(true);
        expect(take()?.sessionId).toBe('s1');
        expect(existsSync(turnMarkerFile(dir))).toBe(false);
        new TurnMarker(dir, 'v1').sync('s2', Date.now());
        expect(take()?.sessionId).toBe('s1');
        expect(existsSync(turnMarkerFile(dir))).toBe(true);
      });
    });

    await it('the marker holds the session and the version, never the prompt', async () => {
      await temp((dir) => {
        new TurnMarker(dir, 'v1').sync('s1', 100);
        const text = readFileSync(turnMarkerFile(dir), 'utf8');
        expect(Object.keys(JSON.parse(text)).sort()).toStrictEqual(['at', 'from', 'sessionId']);
      });
    });

    await it('a copy that died mid-turn is continued, once, within a day', async () => {
      await temp((dir) => {
        new TurnMarker(dir, 'v1').sync('s1', 100);
        const resume = takeAnyResume(dir, 200)!;
        expect(resume.reason).toBe('interrupted');
        expect(resume.sessionId).toBe('s1');
        expect(takeAnyResume(dir, 200)).toBe(null);
        new TurnMarker(dir, 'v1').sync('s1', 100);
        expect(takeAnyResume(dir, 100 + INTERRUPTED_MAX_AGE_MS + 1)).toBe(null);
        expect(existsSync(turnMarkerFile(dir))).toBe(false);
      });
    });

    await it('a turn that listen ran is left to listen, and continued here when listen is gone', async () => {
      await temp((dir) => {
        new TurnMarker(dir, 'v1', true).sync('s1', 100);
        expect(takeAnyResume(dir, 200, true)).toBe(null);
        expect(existsSync(turnMarkerFile(dir))).toBe(false);
        new TurnMarker(dir, 'v1', true).sync('s1', 100);
        expect(takeAnyResume(dir, 200, false)?.sessionId).toBe('s1');
        // This window ran it itself: listen has no record of it.
        new TurnMarker(dir, 'v1').sync('s1', 100);
        expect(takeAnyResume(dir, 200, true)?.sessionId).toBe('s1');
      });
    });

    await it('a restart record wins over a marker, and both are taken', async () => {
      await temp((dir) => {
        new TurnMarker(dir, 'v1').sync('s-turn', 100);
        writeResume(dir, { sessionId: 's-restart', from: 'v1', at: 150 });
        const resume = takeAnyResume(dir, 200)!;
        expect(resume.reason).toBe('restart');
        expect(resume.sessionId).toBe('s-restart');
        expect(takeAnyResume(dir, 200)).toBe(null);
      });
    });

    await it('only an interrupted turn in the default profile asks first', () => {
      expect(resumeNeedsConfirmation('default', 'interrupted')).toBe(true);
      expect(resumeNeedsConfirmation('development', 'interrupted')).toBe(false);
      expect(resumeNeedsConfirmation('default', 'restart')).toBe(false);
      expect(resumeAction('v9').kind).toBe('resume-interrupted');
      expect(resumeAction('v9').details[0]!.value).toBe('v9');
    });

    await it('the interrupted turn says what happened and names the version', () => {
      const text = interruptedText('0.7.0-1-gabc');
      expect(text).toContain('0.7.0-1-gabc');
      expect(text).toContain('continue where you left off');
    });

    await it('no open conversation is a record with no session', async () => {
      await temp((dir) => {
        writeResume(dir, { sessionId: null, from: 'v', at: 5 });
        expect(takeResume(dir, 6)!.sessionId).toBe(null);
      });
    });
  });

  await describe('agent control: the control inbox', async () => {
    await it('files, takes once, answers and waits', async () => {
      await temp(async (dir) => {
        const inbox = controlInbox(dir, () => 1000);
        const id = inbox.submit('screenshot');
        const [request] = inbox.take(1000);
        expect(request).toStrictEqual({ id, kind: 'screenshot', at: 1000 });
        expect(inbox.take(1000)).toStrictEqual([]);
        inbox.respond(id, { ok: true, text: 't', png: 'x' });
        expect(await inbox.wait(id, { maxPolls: 2, sleep: async () => {} })).toStrictEqual({
          ok: true,
          text: 't',
          png: 'x',
        });
      });
    });

    await it('the wait is bounded and gives up with null', async () => {
      await temp(async (dir) => {
        let sleeps = 0;
        const answer = await controlInbox(dir).wait(ID, { maxPolls: 3, sleep: async () => void sleeps++ });
        expect(answer).toBe(null);
        expect(sleeps).toBe(3);
      });
    });

    await it('a stale request is dropped, never acted on later', async () => {
      await temp((dir) => {
        const inbox = controlInbox(dir, () => 0);
        inbox.submit('restart');
        expect(inbox.take(CONTROL_REQUEST_MAX_AGE_MS + 1)).toStrictEqual([]);
      });
    });

    await it('a kind the agent invents is dropped', async () => {
      await temp((dir) => {
        const inbox = controlInbox(dir, () => 0);
        inbox.submit('restart');
        const dirOfRequests = join(dir, 'control-requests');
        writeFileSync(
          join(dirOfRequests, '0-bad.json'),
          JSON.stringify({ id: ID, kind: 'press-key', at: 0 }),
        );
        const kinds = inbox.take(0).map((request) => request.kind);
        expect(kinds).toStrictEqual(['restart']);
      });
    });
  });

  await describe('agent control: review follow-ups', async () => {
    await it('an automatic continuation that dies too is not continued again', async () => {
      await temp((dir) => {
        const marker = new TurnMarker(dir, '1.0.0');
        marker.continuing(ID);
        marker.sync(ID, 1_000);
        expect(JSON.parse(readFileSync(turnMarkerFile(dir), 'utf8')).continued).toBe(true);
        expect(takeAnyResume(dir, 2_000)).toBe(null);
      });
    });

    await it('the continuation mark ends with its turn', async () => {
      await temp((dir) => {
        const marker = new TurnMarker(dir, '1.0.0');
        marker.continuing(ID);
        marker.sync(ID, 1_000);
        marker.sync(null, 1_500);
        marker.sync(ID, 2_000);
        expect(takeAnyResume(dir, 3_000)?.reason).toBe('interrupted');
      });
    });

    await it('a stale restart record still gives back the unsent words, and reopens nothing', async () => {
      await temp((dir) => {
        writeResume(dir, { sessionId: ID, from: '1.0.0', at: 0, unsent: 'half a thought' });
        const resume = takeAnyResume(dir, RESUME_MAX_AGE_MS + 1);
        expect(resume?.sessionId).toBe(null);
        expect(resume?.unsent).toBe('half a thought');
      });
    });

    await it('the unsent words of a stale restart ride along with an interrupted turn', async () => {
      await temp((dir) => {
        writeResume(dir, { sessionId: ID, from: '1.0.0', at: 0, unsent: 'still mine' });
        new TurnMarker(dir, '1.0.0').sync(ID, RESUME_MAX_AGE_MS);
        const resume = takeAnyResume(dir, RESUME_MAX_AGE_MS + 1);
        expect(resume?.reason).toBe('interrupted');
        expect(resume?.sessionId).toBe(ID);
        expect(resume?.unsent).toBe('still mine');
      });
    });
  });

  await describe('agent control: the last open conversation', async () => {
    await it('only the development build reopens it on a plain start', () => {
      expect(reopensLastConversation('development')).toBe(true);
      expect(reopensLastConversation('default')).toBe(false);
    });

    await it('is remembered by id and read back, and stays after reading', async () => {
      await temp((dir) => {
        expect(readLastOpen(dir)).toBe(null);
        rememberOpen(dir, ID);
        expect(readLastOpen(dir)).toBe(ID);
        expect(readLastOpen(dir)).toBe(ID);
        expect(JSON.parse(readFileSync(lastOpenFile(dir), 'utf8'))).toStrictEqual({ sessionId: ID });
      });
    });

    await it('a malformed file reads as none', async () => {
      await temp((dir) => {
        writeFileSync(lastOpenFile(dir), '{"sessionId": 7}');
        expect(readLastOpen(dir)).toBe(null);
        writeFileSync(lastOpenFile(dir), 'not json');
        expect(readLastOpen(dir)).toBe(null);
      });
    });
  });
};
