/**
 * `lotsman login` — log in to a provider through opencode's own OAuth flow, without a terminal login.
 *
 * `lotsman auth` hands the person to `opencode auth login`, which needs a terminal and a menu. This is the
 * other path, the one a window can use too: lotsman starts a private `opencode serve`, asks it to begin the
 * login, shows the URL and the code it answers with, and waits until the provider is done. It stores
 * nothing — the credential lands in the agent's own store (`core/login/flow.ts`).
 *
 * ```
 * lotsman login                       # the providers on offer
 * lotsman login poe                   # one method: starts the login
 * lotsman login openai --method chatgpt-headless
 * lotsman login github-copilot --method device --answer deploymentType=github.com
 * echo "$KEY" | lotsman login scaleway   # an API key: read from stdin, never from an argument
 * ```
 *
 * It needs opencode v2. v1 has no such API and answers a 404 on the catalog, which this reports as
 * "use `lotsman auth`" rather than as a failure.
 */

import { _, fmt } from '../../i18n.ts';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

import type { CommandModule } from 'yargs';

import {
  LoginApiError,
  answersFor,
  createLoginApi,
  currentSandboxFacts,
  runLogin,
  serverCommand,
  signInHintFor,
  startServer,
  which,
  whyNoLoginServer,
  type LotsmanPaths,
  type LoginHooks,
  type LoginMethod,
  type LoginProvider,
} from '@lotsman/core';

import { agentForNew } from './choose.ts';
import { err, out, pickArgv } from './output.ts';

function parseAnswers(raw: unknown): Record<string, string> | string {
  const entries = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const answers: Record<string, string> = {};
  for (const entry of entries) {
    const text = String(entry);
    const at = text.indexOf('=');
    if (at < 1) return `--answer wants key=value, got "${text}"`;
    answers[text.slice(0, at)] = text.slice(at + 1);
  }
  return answers;
}

function listProviders(providers: readonly LoginProvider[]): void {
  for (const provider of providers) {
    out(`${provider.id} — ${provider.name}${provider.connected ? '  (connected)' : ''}`);
    for (const method of provider.methods) {
      out(
        `    --method ${method.id}   ${method.label}${method.kind === 'key' ? '  (key read from stdin)' : ''}`,
      );
    }
  }
}

function describeField(method: LoginMethod, key: string): string {
  const field = method.fields.find((candidate) => candidate.key === key);
  if (!field) return key;
  const options = field.options?.map((option) => option.value).join(' | ');
  return `${field.title} (${key})${options ? `: ${options}` : ''}`;
}

/** One line from stdin, or `null` when there is no person to ask (a pipe, a closed stdin). */
function readLine(prompt: string): Promise<string | null> {
  if (!process.stdin.isTTY) return Promise.resolve(null);
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr });
    rl.question(prompt, (answer) => {
      rl.close();
      resolve(answer);
    });
    rl.once('close', () => resolve(null));
  });
}

/**
 * A key from stdin, never from an argument: an argument is in the process list and the shell history.
 * On a terminal the typed characters are not echoed; a pipe is read to its end.
 */
export async function readSecret(prompt: string): Promise<string | null> {
  if (!process.stdin.isTTY) {
    // Events, not `for await`: GJS's stdin is not async-iterable (measured: "process.stdin is not iterable").
    return new Promise((resolve) => {
      const chunks: Buffer[] = [];
      process.stdin.on('data', (chunk) => chunks.push(Buffer.from(chunk as Uint8Array)));
      process.stdin.once('end', () => resolve(Buffer.concat(chunks).toString('utf8').trim() || null));
      process.stdin.once('error', () => resolve(null));
      // The command's own SIGINT handler replaced the default one, so a never-ending stdin would hang.
      process.once('SIGINT', () => resolve(null));
    });
  }
  const muted = new Writable({ write: (_chunk, _encoding, done) => done() });
  process.stderr.write(prompt);
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: muted, terminal: true });
    rl.question('', (answer) => {
      rl.close();
      process.stderr.write('\n');
      resolve(answer.trim() || null);
    });
    rl.once('close', () => resolve(null));
  });
}

/** What `lotsman login` says when the catalog cannot be had; classified by the error's `kind`, not its wording. */
export function providerListProblem(error: unknown): string {
  if (error instanceof LoginApiError) {
    if (error.kind === 'unsupported') {
      return _(`this opencode has no login API (it needs v2) — run \`lotsman auth\` instead`);
    }
    if (error.kind === 'unauthorized') {
      return fmt(
        _(
          'opencode refused the request ({status}): it wants a password lotsman did not send — update lotsman and opencode',
        ),
        { status: String(error.httpStatus) },
      );
    }
  }
  return fmt(_('could not read the provider list: {message}'), {
    message: error instanceof Error ? error.message : String(error),
  });
}

export const NO_PROVIDERS = (): string =>
  _('opencode returned no providers — it may still be starting or has no internet; try again in a moment');

const command = (paths: LotsmanPaths): CommandModule => ({
  command: 'login [provider]',
  describe: _('log in to a provider (browser login or API key) through the agent, with no terminal login'),
  builder: (yargs) =>
    yargs
      .positional('provider', { type: 'string', describe: _('which provider; none lists them') })
      .option('method', {
        type: 'string',
        describe: _('which way to log in; needed when there is more than one'),
      })
      .option('answer', {
        type: 'string',
        array: true,
        describe: _('a field the method asks for, as key=value'),
      })
      .option('agent', {
        type: 'string',
        describe: _('which agent (default: the bundled copy, else your own install)'),
      })
      .strict(),
  handler: async (argv) => {
    const raw = argv as Record<string, unknown>;
    const resolved = agentForNew(paths, pickArgv<string>(raw, 'agent'));
    if (!resolved) return;
    const agent = resolved.command;
    const signInHint = signInHintFor(agent.id);
    if (signInHint !== null) {
      err(signInHint);
      process.exitCode = 1;
      return;
    }

    const reason = whyNoLoginServer(agent, currentSandboxFacts());
    if (reason) {
      err(reason);
      process.exitCode = 1;
      return;
    }
    if (!which(agent.program)) {
      err(
        fmt(_('{program} is not on PATH — install it, or point PATH at it, then try again'), {
          program: agent.program,
        }),
      );
      process.exitCode = 1;
      return;
    }
    const given = parseAnswers(pickArgv<unknown>(raw, 'answer'));
    if (typeof given === 'string') {
      err(given);
      process.exitCode = 1;
      return;
    }
    if (resolved.isolation) {
      err(
        fmt(_('  a login here is kept in {data} and is not your own opencode login'), {
          data: resolved.isolation.data,
        }),
      );
    }

    const server = await startServer(agent).catch((error: unknown) => {
      err(
        `could not start ${serverCommand(agent).title}'s login server: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    });
    if (!server) {
      process.exitCode = 1;
      return;
    }
    let cancelled = false;
    const onInterrupt = (): void => {
      cancelled = true;
    };
    process.on('SIGINT', onInterrupt);
    try {
      const api = createLoginApi(server.send);
      let providers: LoginProvider[];
      try {
        providers = await api.providersWhenReady();
      } catch (error) {
        err(providerListProblem(error));
        process.exitCode = 1;
        return;
      }
      if (providers.length === 0) {
        err(NO_PROVIDERS());
        process.exitCode = 1;
        return;
      }

      const wanted = pickArgv<string>(raw, 'provider');
      if (!wanted) {
        listProviders(providers);
        return;
      }
      const provider = providers.find((candidate) => candidate.id === wanted.toLowerCase());
      if (!provider) {
        err(fmt(_('"{wanted}" is not a provider lotsman offers a login for. These are:'), { wanted }));
        listProviders(providers);
        process.exitCode = 1;
        return;
      }
      const methodId = pickArgv<string>(raw, 'method');
      const method = methodId
        ? provider.methods.find((candidate) => candidate.id === methodId)
        : provider.methods.length === 1
          ? provider.methods[0]
          : undefined;
      if (!method) {
        err(
          methodId
            ? `${provider.name} has no method "${methodId}". It has:`
            : `${provider.name} has more than one way — pick one:`,
        );
        listProviders([provider]);
        process.exitCode = 1;
        return;
      }
      const { answer, missing } = answersFor(method, given);
      if (missing.length > 0) {
        err(fmt(_('{label} needs more before it can start:'), { label: method.label }));
        for (const field of missing) err(`    --answer ${describeField(method, field.key)}`);
        process.exitCode = 1;
        return;
      }

      if (method.kind === 'key') {
        const key = await readSecret(`${provider.name} API key: `);
        if (!key) {
          err('no key given — pipe it in (`… | lotsman login <provider>`) or run this in a terminal.');
          process.exitCode = 1;
          return;
        }
        try {
          await api.connectKey(provider.id, key, answer);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          err(`the key was not accepted: ${reason.split(key).join('[key]')}`);
          process.exitCode = 1;
          return;
        }
        out(fmt(_('logged in to {name}.'), { name: provider.name }));
        err(_('  an agent that is already running may need a restart to see it.'));
        return;
      }

      const hooks: LoginHooks = {
        show: (prompt) => {
          err(fmt(_('\nOpen {url}'), { url: prompt.url }));
          if (prompt.instructions) err(fmt(_('  {instructions}'), { instructions: prompt.instructions }));
          err(
            prompt.mode === 'code'
              ? '  then paste the code the page shows you.'
              : '  lotsman waits here until the provider is done. Ctrl-C cancels.',
          );
        },
        askCode: () => readLine('code: '),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        now: () => Date.now(),
        isCancelled: () => cancelled,
      };
      const result = await runLogin(api, provider.id, method.id, answer, hooks);
      switch (result.kind) {
        case 'connected':
          out(fmt(_('logged in to {name}.'), { name: provider.name }));
          err(_('  an agent that is already running may need a restart to see it.'));
          return;
        case 'failed':
          err(fmt(_('the login failed: {message}'), { message: result.message }));
          break;
        case 'expired':
          err(_('the login ran out of time — start it again.'));
          break;
        case 'cancelled':
          err(_('cancelled.'));
          break;
      }
      process.exitCode = 1;
    } finally {
      process.off('SIGINT', onInterrupt);
      await server.close();
      // The command is finished, so end it. Measured on GJS: any child `startServer` has launched — even
      // a plain `sh` that exits by itself — leaves the main loop running after the handler returns, while
      // the same child through a bare `spawn` does not; the cause is not isolated yet. Without this line
      // `lotsman login` prints its result and then never returns. The delay lets stdout drain first.
      setTimeout(() => process.exit(process.exitCode ?? 0), 50);
    }
  },
});

export const loginCommand = command;
