#!/usr/bin/env node
/**
 * An ACP agent for `probes/talk-path.ts` that takes the time it is told to and writes down when things happened:
 * one JSON line each in `TIMED_AGENT_LOG`. It answers every message with the next answer of `TIMED_AGENT_ANSWERS`
 * (JSON: lists of pieces; a number is a pause in milliseconds). Synthetic; it reads and runs nothing.
 *
 * `TIMED_AGENT_MODELS` (JSON: `[id, name, description]` each) gives it models and three efforts to choose from.
 * `TIMED_AGENT_USED`: the tokens it reports in use after an answer.
 * `TIMED_AGENT_START_MS` before it answers `initialize`, `TIMED_AGENT_OPEN_MS` before a session is there.
 */
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const ms = (name) => Number(process.env[`TIMED_AGENT_${name}_MS`] ?? 0);
const answers = JSON.parse(process.env.TIMED_AGENT_ANSWERS ?? '[["Ja. "]]');
const note = (what, text = '') =>
  appendFileSync(process.env.TIMED_AGENT_LOG, `${JSON.stringify({ what, text, at: Date.now() })}\n`);
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const sleep = (wait) => new Promise((resolve) => setTimeout(resolve, wait));

const models = JSON.parse(process.env.TIMED_AGENT_MODELS ?? '[]');
const chosen = { model: models[0]?.[0], effort: 'high' };
const efforts = [
  ['low', 'Low'],
  ['medium', 'Medium'],
  ['high', 'High'],
];
const select = (id, name, category, values) => ({
  type: 'select',
  id,
  name,
  category,
  currentValue: chosen[id],
  options: values.map(([value, label, description]) => ({ value, name: label, description })),
});
const configOptions = () => [
  select('model', 'Model', 'model', models),
  select('effort', 'Effort', 'thought_level', efforts),
];
const withOptions = (result) => (models.length > 0 ? { ...result, configOptions: configOptions() } : result);

async function answer({ method, params }) {
  switch (method) {
    case 'initialize':
      note('started');
      await sleep(ms('START'));
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true },
        agentInfo: { name: 'timed-agent', version: '0.0.0' },
        authMethods: [],
      };
    case 'session/new':
    case 'session/load':
      await sleep(ms('OPEN'));
      note('opened');
      return withOptions(method === 'session/new' ? { sessionId: `ses_timed_${process.pid}` } : {});
    case 'session/set_config_option':
      chosen[params.configId] = params.value;
      note('set', `${params.configId}=${params.value}`);
      return { configOptions: configOptions() };
    case 'session/prompt': {
      note('prompt', params.prompt.at(-1)?.text);
      const pieces = answers.length > 1 ? answers.shift() : answers[0];
      for (const piece of pieces) {
        if (typeof piece === 'number') await sleep(piece);
        else {
          note('said', piece);
          const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: piece } };
          send({ method: 'session/update', params: { sessionId: params.sessionId, update } });
        }
      }
      if (process.env.TIMED_AGENT_USED) {
        const update = {
          sessionUpdate: 'usage_update',
          used: Number(process.env.TIMED_AGENT_USED),
          size: 1_000_000,
        };
        send({ method: 'session/update', params: { sessionId: params.sessionId, update } });
      }
      note('ended');
      return { stopReason: 'end_turn' };
    }
    default:
      return {};
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.method && message.id !== undefined)
    void answer(message).then((result) => send({ id: message.id, result }));
}
