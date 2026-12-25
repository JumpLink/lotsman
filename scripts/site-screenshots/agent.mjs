#!/usr/bin/env node
/**
 * The agent of the website's screenshots: plays one invented turn over ACP and asks for a permission.
 * No model, no network. `run.mjs` puts it on PATH under the names of the real programs, so the window finds
 * its agents the usual way. The texts are in `scenes.mjs`.
 */
import { createInterface } from 'node:readline';

import { TURN } from './scenes.mjs';

const turn = TURN[process.env.SITE_LANG === 'de' ? 'de' : 'en'];
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const select = (id, name, category, currentValue, options) => ({
  id,
  name,
  category,
  type: 'select',
  currentValue,
  options: options.map(([value, label]) => ({ value, name: label })),
});
const configOptions = [
  select('model', 'Model', 'model', 'example/large', [
    ['example/large', 'Example Large'],
    ['example/small', 'Example Small'],
  ]),
  select('effort', 'Effort', 'thought_level', 'medium', [
    ['low', 'Low'],
    ['medium', 'Medium'],
    ['high', 'High'],
  ]),
];

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined || method === undefined) return;
  const update = (value) =>
    send({ method: 'session/update', params: { sessionId: params.sessionId, update: value } });
  if (method === 'initialize') {
    send({
      id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } },
        authMethods: [],
        agentInfo: { name: 'Example', version: '1.0.0' },
      },
    });
  } else if (method === 'session/new') {
    send({ id, result: { sessionId: `ses_site_${process.pid}`, configOptions } });
  } else if (method === 'session/load') {
    send({ id, result: { configOptions } });
  } else if (method === 'session/prompt') {
    // The turn stays open at the question: that is the picture.
    for (const step of turn.steps) update(step);
    send({
      id: 1_000_000,
      method: 'session/request_permission',
      params: { sessionId: params.sessionId, toolCall: turn.ask, options: turn.options },
    });
  } else {
    send({ id, error: { code: -32601, message: `method not found: ${method}` } });
  }
});
