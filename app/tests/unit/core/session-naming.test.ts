/**
 * `core/session-naming.ts` (ADR 0039): which agent names a session, what it is given, and that a
 * failure or a refused model leaves the session unnamed. The job is a fake; no agent runs.
 */
import { describe, expect, it } from '@gjsify/unit';

import type { AgentCommand, JobOptions, JobResult } from '@lotsman/core';
import { appendTurns, newSession, withUserTitle, type SessionRecord } from '@lotsman/session';

import type { SessionConfigOption } from '@lotsman/acp/types';

import {
  nameSession,
  namingAgentOf,
  namingModelName,
  namingModelOf,
  openingOf,
  type NamingAgent,
  type NamingDeps,
} from '../../../src/core/session-naming.ts';

const AT = '2026-12-19T10:00:00.000Z';
const PROMPT = 'Bitte prüfe, warum der Build auf dem Telefon fehlschlägt, und behebe es.';

function piSession(): SessionRecord {
  return appendTurns(newSession({ id: 'ses_n', agent: 'pi', cwd: '/tmp', at: AT, title: PROMPT }), [
    { kind: 'user', text: PROMPT, at: AT },
    { kind: 'agent', text: 'Der Build ', at: AT, agentTitle: PROMPT.slice(0, 80) },
    { kind: 'agent', text: 'scheitert am Linker.', at: AT },
  ]);
}

const COMMAND = { id: 'pi', program: 'pi-acp', args: [] } as unknown as AgentCommand;

function deps(over: Partial<NamingDeps> = {}) {
  const seen: JobOptions<unknown>[] = [];
  const removed: string[] = [];
  const d: NamingDeps = {
    setting: undefined,
    resolve: async () => COMMAND,
    sessionModel: () => 'anthropic/claude-sonnet-5-5',
    tempDir: () => '/tmp/lotsman-naming-test',
    removeDir: (dir) => removed.push(dir),
    run: async <T>(options: JobOptions<T>): Promise<JobResult<T>> => {
      seen.push(options as JobOptions<unknown>);
      return {
        value: options.parse({ title: 'Build auf dem Telefon', icon: 'applications-engineering-symbolic' }),
        sessionId: 'job',
        model: options.model ?? 'm',
        stopReason: 'end_turn',
      } as JobResult<T>;
    },
    ...over,
  };
  return { d, seen, removed };
}

export default async () => {
  await describe('session naming (ADR 0039)', async () => {
    await it('takes the first prompt and the whole first answer', async () => {
      expect(openingOf(piSession())).toStrictEqual({
        prompt: PROMPT,
        answer: 'Der Build scheitert am Linker.',
      });
      expect(openingOf(newSession({ id: 'x', agent: 'pi', cwd: '/tmp', at: AT }))).toBe(null);
    });

    await it("names with the session's own agent and model by default, with no tools", async () => {
      const { d, seen, removed } = deps();
      expect(await nameSession(piSession(), d)).toStrictEqual({
        title: 'Build auf dem Telefon',
        icon: 'applications-engineering-symbolic',
      });
      const job = seen[0]!;
      expect(job.command).toBe(COMMAND);
      expect(job.model).toBe('anthropic/claude-sonnet-5-5');
      expect(job.mcpServers).toStrictEqual([]);
      expect(job.cwd).toBe('/tmp/lotsman-naming-test');
      expect(job.prompt).toContain('Der Build scheitert am Linker.');
      expect(removed).toStrictEqual(['/tmp/lotsman-naming-test']);
    });

    await it('uses the agent and model the setting names, and nothing when it is off', async () => {
      const record = piSession();
      expect(
        namingAgentOf(record, { agent: 'opencode', model: 'ollama-local/qwen4-local' }, () => null),
      ).toStrictEqual({ id: 'opencode', source: undefined, model: 'ollama-local/qwen4-local' });
      const { d, seen } = deps({ setting: { agent: 'off' } });
      expect(await nameSession(record, d)).toBe(null);
      expect(seen.length).toBe(0);
    });

    await it('refuses a free hosted model whatever the host allows', async () => {
      const { d, seen } = deps({ setting: { agent: 'opencode', model: 'opencode/big-pickle' } });
      await nameSession(piSession(), d);
      const policy = seen[0]!.modelPolicy;
      expect(policy('opencode/deepseek-v4.1-flash-free')).toBe('deny');
      expect(policy('anthropic/claude-sonnet-5-5')).toBe('allow');
    });

    await it('leaves a named, renamed or really titled session alone', async () => {
      const { d, seen } = deps();
      expect(await nameSession(withUserTitle(piSession(), 'Lotsman'), d)).toBe(null);
      const titled = appendTurns(piSession(), [
        { kind: 'agent', text: '', at: AT, agentTitle: 'Linker error' },
      ]);
      expect(await nameSession(titled, d)).toBe(null);
      expect(seen.length).toBe(0);
    });

    await it('gives up quietly when the agent is missing or the job fails, and still cleans up', async () => {
      expect(await nameSession(piSession(), deps({ resolve: async () => null }).d)).toBe(null);
      const failing = deps({
        run: async () => {
          throw new Error('agent failed');
        },
      });
      expect(await nameSession(piSession(), failing.d)).toBe(null);
      expect(failing.removed.length).toBe(1);
    });

    await it('says why it gave up, and does not throw when no temp folder can be made', async () => {
      const lines: string[] = [];
      const failing = deps({
        log: (line) => lines.push(line),
        run: async () => {
          throw new Error('agent failed');
        },
      });
      expect(await nameSession(piSession(), failing.d)).toBe(null);
      expect(lines.some((line) => line.includes('agent failed'))).toBe(true);
      const noDir = deps({
        log: (line) => lines.push(line),
        tempDir: () => {
          throw new Error('disk full');
        },
      });
      expect(await nameSession(piSession(), noDir.d)).toBe(null);
      expect(lines.some((line) => line.includes('disk full'))).toBe(true);
      expect(noDir.removed.length).toBe(0);
    });
  });

  await describe('the model row in Preferences', async () => {
    const options = [
      {
        id: 'model',
        name: 'Model',
        type: 'select',
        category: 'model',
        currentValue: 'big',
        options: [
          { value: 'big', name: 'Big 5' },
          { value: 'local/small', name: 'Small local' },
        ],
      },
    ] as unknown as SessionConfigOption[];
    const known: NamingAgent = { id: 'opencode', label: 'OpenCode', options };
    const unknown: NamingAgent = { id: 'pi', label: 'Pi', options: null };

    await it('takes an offered model by id or by name, and refuses one the agent does not offer', async () => {
      expect(namingModelOf(known, 'local/small')).toBe('local/small');
      expect(namingModelOf(known, 'small local')).toBe('local/small');
      expect(namingModelOf(known, 'huge')).toBe(null);
    });
    await it('keeps a model as typed while the agent has not said what it offers', async () => {
      expect(namingModelOf(unknown, 'any/model')).toBe('any/model');
    });
    await it("names the model a job would use: the chosen one, else the agent's default", async () => {
      expect(namingModelName(known, 'local/small')).toBe('Small local');
      expect(namingModelName(known)).toBe('Big 5');
      expect(namingModelName(unknown, 'any/model')).toBe('any/model');
      expect(namingModelName(unknown)).toBe(null);
    });
  });
};
