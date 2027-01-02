#!/usr/bin/env node
/**
 * The stand-in agent: a real ACP peer, in a couple of hundred lines of plain Node, that costs nothing
 * to talk to.
 *
 * **Why this file exists.** A real turn against a real agent costs the person's model quota and is not
 * reproducible: the same prompt takes three seconds or three minutes, produces different text every
 * time, and cannot be screenshotted on demand. Plan §7 step 5 has to be *looked at* — a streaming turn,
 * a Stop, an agent that dies mid-turn — and none of those are reachable twice in a row against
 * `opencode`. So the surface is developed and verified against this, and the protocol is not simplified
 * for it: the framing, the method names and the `initialize` answer are the real ones, taken from
 * `packages/acp/src/jsonrpc.ts`, `packages/acp/src/methods.ts` and the measured handshake in
 * `AGENTS.md`. A fixture that spoke a friendlier dialect would pass here and fail against the first
 * real agent.
 *
 * **The framing is newline-delimited JSON, not `Content-Length` headers.** Worth stating because LSP
 * uses the headers and a reader skimming for them will reach for them: ACP's stdio transport is one
 * JSON value per line — `jsonrpc.ts`'s file header says so, and `MessageReader` is the parser lotsman
 * uses against real agents. So this script appends `\n` and nothing else.
 *
 * It speaks `initialize`, `session/new`, `session/load`, `session/resume`, `session/set_mode`,
 * `session/set_config_option`, `session/prompt` and `session/cancel`, and pushes `session/update`.
 * Anything else gets the protocol's own "method not found", which is what an agent lotsman has never
 * heard of deserves.
 *
 * ## Switches — all from the environment, all defaulting to a turn that finishes normally
 *
 * | Variable                   | Default | What it does                                                         |
 * | -------------------------- | ------- | -------------------------------------------------------------------- |
 * | `LOTSMAN_STANDIN_DELAY_MS`      | `350`   | Pause between streamed notifications. `0` makes a turn instant.       |
 * | `LOTSMAN_STANDIN_CHUNKS`        | `4`     | How many of the answer's 4 sentences to stream. More is not more.     |
 * | `LOTSMAN_STANDIN_ANSWER`        | unset   | Say this instead of the four sentences: pictures in another language.  |
 * | `LOTSMAN_STANDIN_ECHO`          | `1`     | Echo the prompt as `user_message_chunk`, as every real agent does.     |
 * | `LOTSMAN_STANDIN_HANG`          | unset   | **Never** end the turn on its own — Stop has something to stop.       |
 * | `LOTSMAN_STANDIN_EXIT_MID_TURN` | unset   | **Exit the process** partway through, answering nothing.               |
 * | `LOTSMAN_STANDIN_PERMISSION`    | unset   | **Ask** `session/request_permission` mid-turn, and wait for the answer. |
 * | `LOTSMAN_STANDIN_READS`         | unset   | **Two reads outside the working folder**, asked at once, then one `fs/read_text_file` — what `claude-agent-acp` sends for `~/.claude/…/MEMORY.md`. |
 * | `LOTSMAN_STANDIN_CONFIG`        | unset   | Report a model / effort / mode row and answer `session/set_config_option`. |
 * | `LOTSMAN_STANDIN_CONFIG_MODELS` | `3`     | How many models the list holds. `400` is the real size, and needs search.  |
 * | `LOTSMAN_STANDIN_CONFIG_REFUSE`  | unset   | Refuse every configuration change — the fail-closed state.                  |
 * | `LOTSMAN_STANDIN_CONFIG_PUSH`    | `1`     | Push `config_option_update` after a *model* change, as `opencode` does.    |
 * | `LOTSMAN_STANDIN_CONFIG_FREE`    | unset   | Put a free model (`opencode/big-pickle`) first and in use — the warning. `only`: nothing but free models, as opencode without a login. |
 * | `LOTSMAN_STANDIN_USAGE`          | unset   | Push a `usage_update` after the answer, cost and all.                     |
 * | `LOTSMAN_STANDIN_RICH`           | unset   | Config row of three selects and two switches, Claude-shaped `usage_update`s (context, a 5-hour limit, a cost), and an answer with markdown. |
 * | `LOTSMAN_STANDIN_MARKDOWN`       | unset   | A long answer with every Markdown block (tables, code, lists, quote), in pieces of 12 characters. |
 * | `LOTSMAN_STANDIN_AUTH`           | unset   | Refuse `session/load` with `-32000` — trap 1, the auth dialog.        |
 * | `LOTSMAN_STANDIN_PROMPT_AUTH`    | unset   | Refuse `session/prompt` with the same `-32000` — issue #2, the model dialog. |
 * | `LOTSMAN_STANDIN_PROMPT_ERROR`   | unset   | Refuse `session/prompt` as opencode does: `limit` (usage limit used up, 429), `model` (the account's settings do not allow the model, 400), `free-limit` (the free models’ limit), `empty` (`end_turn` with nothing said). |
 * | `LOTSMAN_STANDIN_REFUSAL`        | unset   | The first model declines every message as claude-agent-acp reports it: the explanation (synthetic ids, a link) as a message of its own, then `stopReason: 'refusal'`. Any other model answers. Needs `LOTSMAN_STANDIN_CONFIG` to change it. |
 * | `LOTSMAN_STANDIN_FALLBACK`       | unset   | Another model answers instead of the first: `persistent` moves the session to it (`config_option_update`), `once` only says so. The notice is a `notice` for a client that announced `session.notices`, else a quote in the answer. |
 * | `LOTSMAN_STANDIN_REWIND`         | unset   | Announce session cursors and take `session/rewind`, as claude-agent-acp 0.119 does (ADR 0044). `1`, or a JSON list: the messages a loaded session already holds. |
 * | `LOTSMAN_STANDIN_REWIND_FROM`    | `1`     | The first message that can be gone back to, counted from 0; the ones before are as after a compaction. |
 * | `LOTSMAN_STANDIN_NO_RESUME`      | unset   | Offer neither `loadSession` nor `resume` — trap 2, the refusal dialog. |
 * | `LOTSMAN_STANDIN_SESSION_ID`     | `ses_standin_0001` | The id `session/new` answers first; two processes standing for two launchers need two. |
 * | `LOTSMAN_STANDIN_STEER`          | unset   | Offer `_session/steering` (ADR 0037): a message joins the turn and is answered at its next step. `background`: it sends the running script to the background, as Claude does. |
 * | `LOTSMAN_STANDIN_SCRIPT_MS`      | unset   | Run a foreground script this long in every turn, so a steered message has something to wait for. |
 * | `LOTSMAN_STANDIN_TASKS`          | unset   | The first turn leaves a stoppable background script and a watcher behind; so many ms later the watcher wakes the agent. |
 * | `LOTSMAN_STANDIN_SUBAGENTS`      | unset   | The first turn starts two subagents the way opencode does: child sessions that outlive the turn. So many ms later one asks to write a file and ends, and the other fails. Each says what it does, and `session/close` with its id stops it. After `session/resume` each takes a prompt, running or ended. |
 * | `LOTSMAN_STANDIN_UNIQUE_ID`      | unset   | Name the first session after the process (`ses_standin_p<pid>`): a window starts one process per chat, and a session started over needs a second id. |
 * | `LOTSMAN_STANDIN_CALLS`          | unset   | JSON, `[[server, tool, args?], …]`: the first turn calls these tools of its servers one after another, each with a row, and says what came back. For a host's own tools. |
 * | `LOTSMAN_STANDIN_TOOL`           | unset   | `<tool> <json>`: the first turn starts the `lotsman` server of its list and calls that tool; every turn says which servers the session has. |
 *
 * ```sh
 * LOTSMAN_SESSIONS_FILE=<file> LOTSMAN_APP_SESSION=<id> LOTSMAN_APP_AGENT=stand-in \
 *   ./node_modules/.bin/gjsify workspace lotsman-cli start:app
 *
 * # the configuration row, and the three states only this fixture can produce
 * LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_CONFIG_MODELS=400 LOTSMAN_APP_CONFIG=model=openrouter/vendor/model-012
 * LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_APP_CONFIG=effort=high        # the push arm: no update, the answer carries it
 * LOTSMAN_STANDIN_CONFIG=1 LOTSMAN_STANDIN_CONFIG_REFUSE=1 LOTSMAN_APP_CONFIG=mode=plan   # the refusal
 * ```
 *
 * Exit code 0 on a normal shutdown, 3 for the deliberate mid-turn exit, so a test can tell them apart.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

const DELAY_MS = number('LOTSMAN_STANDIN_DELAY_MS', 350);
/**
 * How many of the answer's four sentences to stream. Default 4, i.e. all of them.
 *
 * **A prefix, so it can only ever shorten.** `ANSWER` below is a list of four fixed sentences and
 * `runTurn` takes `ANSWER.slice(0, max(1, CHUNKS))` — a value above 4 is the same four sentences, not a
 * longer answer, which is why the default is the list's own length and not a round number above it.
 * The knob is for a *shorter* reply: a turn that is still arriving, where the newest bubble is below
 * the fold. It was 5 against a list of four, which read as a knob that grew and could not.
 */
const CHUNKS = number('LOTSMAN_STANDIN_CHUNKS', 4);
const HANG = flag('LOTSMAN_STANDIN_HANG');
const EXIT_MID_TURN = flag('LOTSMAN_STANDIN_EXIT_MID_TURN');
const PERMISSION = flag('LOTSMAN_STANDIN_PERMISSION');
const READS = flag('LOTSMAN_STANDIN_READS');
const ECHO = flag('LOTSMAN_STANDIN_ECHO', true);
const CONFIG = flag('LOTSMAN_STANDIN_CONFIG');
const CONFIG_MODELS = number('LOTSMAN_STANDIN_CONFIG_MODELS', 3);
const CONFIG_REFUSE = flag('LOTSMAN_STANDIN_CONFIG_REFUSE');
const CONFIG_PUSH = flag('LOTSMAN_STANDIN_CONFIG_PUSH', true);
const CONFIG_FREE = flag('LOTSMAN_STANDIN_CONFIG_FREE');
const CONFIG_ONLY_FREE = process.env.LOTSMAN_STANDIN_CONFIG_FREE === 'only';
const USAGE = flag('LOTSMAN_STANDIN_USAGE');
// A phone-sized agent: claude-agent-acp's shape — three selects and two switches — and an answer with
// markdown, so the surface's compact config row and its markdown rendering can be looked at.
const RICH = flag('LOTSMAN_STANDIN_RICH');
const MARKDOWN = flag('LOTSMAN_STANDIN_MARKDOWN');
const AUTH = flag('LOTSMAN_STANDIN_AUTH');
const PROMPT_AUTH = flag('LOTSMAN_STANDIN_PROMPT_AUTH');
const PROMPT_ERROR = process.env.LOTSMAN_STANDIN_PROMPT_ERROR?.trim() ?? '';
const REFUSAL = flag('LOTSMAN_STANDIN_REFUSAL');
const FALLBACK = process.env.LOTSMAN_STANDIN_FALLBACK?.trim() ?? '';
const NO_RESUME = flag('LOTSMAN_STANDIN_NO_RESUME');
const REWIND = flag('LOTSMAN_STANDIN_REWIND');
const REWIND_FROM = number('LOTSMAN_STANDIN_REWIND_FROM', 1);
const STEER = flag('LOTSMAN_STANDIN_STEER');
const STEER_BACKGROUND = process.env.LOTSMAN_STANDIN_STEER === 'background';
const TASKS_MS = number('LOTSMAN_STANDIN_TASKS', 0);
const SUBAGENTS_MS = number('LOTSMAN_STANDIN_SUBAGENTS', 0);
const TOOL = process.env.LOTSMAN_STANDIN_TOOL?.trim() ?? '';
const CALLS = JSON.parse(process.env.LOTSMAN_STANDIN_CALLS || '[]');
const SCRIPT_MS = number('LOTSMAN_STANDIN_SCRIPT_MS', 0);

/**
 * The configuration this script offers, built once here and then rewritten by every set.
 *
 * **`null` when `LOTSMAN_STANDIN_CONFIG` is unset, and that is a state worth having.** An agent with no
 * configuration answers `session/new` with `configOptions: null` rather than an empty list, and the row
 * has to draw nothing for both. Assigned at the top rather than in a handler: `let` has a temporal dead
 * zone, and building it further down meant the first `session/new` could land before it existed.
 */
let clientNotices = false;
let clientCursors = false;
let clientChildUpdates = false;
let configOptions = CONFIG ? buildConfigOptions() : null;

/**
 * Fixed, so two screenshots are comparable. `session/load` keeps whatever id it was asked for.
 * `LOTSMAN_STANDIN_SESSION_ID` replaces it, so two stand-in processes (two launchers) answer two ids;
 * `LOTSMAN_STANDIN_UNIQUE_ID` names it after the process, for a window that starts one per chat.
 */
const SESSION_ID =
  process.env.LOTSMAN_STANDIN_SESSION_ID?.trim() ||
  (process.env.LOTSMAN_STANDIN_UNIQUE_ID ? `ses_standin_p${process.pid}` : 'ses_standin_0001');

/**
 * A fresh id per `session/new`: the first is `SESSION_ID`, so a one-chat run is unchanged, and the next
 * ones are numbered. Two New chats in one window would otherwise answer the same id, and the store
 * refuses a record that already exists.
 */
let sessionsCreated = 0;
function newSessionId() {
  sessionsCreated += 1;
  return sessionsCreated === 1 ? SESSION_ID : `${SESSION_ID}_${sessionsCreated}`;
}
const TOOL_CALL_ID = 'standin_read_1';
const SCRIPT_COMMAND = './run-the-long-tests.sh --all --verbose';
let scripts = 0;
let turns = 0;
let backgroundScript = false;
/** The subagents that work now, by child id. */
const children = new Map();
const CHILD_ID = 'ses_standin_child_';
/** The subagents that `session/resume` opened, and the one prompt of the client that is open in each. */
const openChildren = new Set();
const childPrompts = new Map();

/**
 * The measured `initialize` answer (`AGENTS.md`, "The measured handshake"), with this script's own
 * name in `agentInfo`.
 *
 * `fork` is deliberately present and absent from the v1 schema, because `opencode acp` 2.0.19 sends it
 * and a client that rejected an unknown marker would break on the first real agent (guardrail 4).
 */
const AGENT_INFO = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: false, audio: false, embeddedContext: false },
    mcpCapabilities: { http: false, sse: false },
    // **Trap 2's shape, behind a knob.** `loadSession: false` *and* no `resume` capability is what
    // `AcpClient.reattach` rejects with `UnsupportedCapabilityError`, and it is the case plan §6 asks
    // to be shown as a refusal rather than as an empty transcript.
    ...(NO_RESUME ? {} : { sessionCapabilities: { close: {}, delete: {}, fork: {}, list: {}, resume: {} } }),
    ...(NO_RESUME ? { loadSession: false } : {}),
    auth: {},
  },
  // No `authMethods`: this fixture never demands a login, because a turn that just works is the point.
  // The unauthenticated case is `FixtureAgent({ requireAuth: true })` in the unit suite.
  authMethods: [],
  agentInfo: { name: 'LotsmanStandIn', version: '0.1.0' },
  ...(STEER
    ? {
        _meta: {
          steering: { supported: true },
          ...(STEER_BACKGROUND ? { lotsman: { background: true } } : {}),
        },
      }
    : {}),
};

/**
 * What a turn streams, in order: a thought, a tool call with its update, then the answer in chunks.
 *
 * Split into three kinds on purpose — `agent_thought_chunk`, `tool_call` + `tool_call_update`, and
 * `agent_message_chunk` — because those are the three shapes `core/transcript.ts` turns into three
 * different widgets, and a fixture that only streamed one of them would leave two rows of the window
 * unlooked at.
 */
const OPENING = [
  { thought: 'The person asked a question, so the answer is one sentence and the reason behind it.' },
  { tool: 'read README.md', status: 'pending' },
  { toolUpdate: 'read README.md', status: 'completed' },
];

const ANSWER = [
  'This is the stand-in agent. ',
  'It answers without a model, without a network and without a quota, ',
  'so the window can be looked at as often as the surface changes. ',
  'Everything it says is fixed text — which is the point: two runs produce two comparable screenshots.',
];

const RICH_ANSWER = [
  '> **MCP server "lotsman" failed to start:** Its tools are unavailable.\n\n',
  'This is *the stand-in*, with `inline code`, a [link](https://example.org) and a list:\n\n',
  '- first item\n- second item with **bold**\n\n',
  '```\nlet a = b < c && d;\n```',
];

/** Every block the chat draws, for `LOTSMAN_STANDIN_MARKDOWN`: synthetic, like everything here. */
const MARKDOWN_ANSWER = `## Harbour survey

I checked the *three* moorings and wrote the result to \`docs/survey.md\`. The old list was ~~seven~~ **four** entries long.

| Mooring | Depth | State | What to do next |
|:--------|------:|:-----:|-----------------|
| North quay | 4.2 m | ok | Nothing. The fenders were replaced in spring and still look new. |
| **Ferry berth** | 11.8 m | check | Run \`survey --deep | tee berth.log\` again, because the first echo at the *eastern* corner was not clear. |
| Buoy 7 | 23 m | open | Ask the harbour office for the chain length \\| anchor weight before anyone moves it. |

A small one, for comparison:

| Tool | Runs |
|------|-----:|
| lint | 12 |
| test | 340 |

### Steps

1. Measure the depth at low tide
   - use the short line
   - write down the time, since the level moves by almost two metres between the first and the last mooring
2. Compare it with the chart
3. Report

- [x] North quay
- [ ] Ferry berth

> **Note:** the chart is from last year.
> Depths may be off by a few centimetres.

\`\`\`ts
export function clearance(depth: number, draught: number, reserve = 0.5): number {
  return Math.max(0, depth - draught - reserve); // never negative: a grounded boat has no clearance at all
}
\`\`\`

---

Run it with:

\`\`\`
npm run survey
\`\`\`

That is all. See [the manual](https://example.org/manual) for more.`;

/** The notifications a client sends without an id, so an unknown one is not answered as a request. */
const CLIENT_NOTIFICATIONS = new Set(['session/cancel']);

const input = createInterface({ input: process.stdin, crlfDelay: Number.POSITIVE_INFINITY });

/** The turn in flight, so `session/cancel` can end it and nothing else has to. */
let turn = null;

/** The client's answer to a request this script sent, keyed by the id it sent. */
const pending = new Map();

/** Ids for requests the *agent* sends. The client's own ids are its business; these are ours. */
let nextRequestId = 1_000_000;

/**
 * Ask the client to run a tool, and wait for what it says.
 *
 * **A request the agent makes of the client, in the direction the schema has it.** The options are
 * every `session/request_permission` kind lotsman can show, by default all four: a fixture that only
 * offered `allow_once`/`reject_once` would let a dialog that renders `allow_always` — and the ordering,
 * styling and focus rules that go with it — pass against a stand-in that never sent one.
 *
 * Resolves with whatever came back, `null` for an error answer — **including a `cancelled` outcome,
 * which is a real answer and not a failure here.** That is the point: `LOTSMAN_STANDIN_PERMISSION=1` plus
 * an Escape on the dialog must end the turn cleanly, and a fixture that treated `cancelled` as an
 * error would hide exactly the behaviour this exists to look at.
 */
function requestClient(method, params) {
  const id = nextRequestId++;
  const answer = new Promise((resolve) => {
    pending.set(id, resolve);
  });
  send({ jsonrpc: '2.0', id, method, params });
  return answer;
}

function askPermission(sessionId, toolCall) {
  const id = nextRequestId++;
  const answer = new Promise((resolve) => {
    pending.set(id, resolve);
  });
  send({
    jsonrpc: '2.0',
    id,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: toolCall ?? {
        toolCallId: `${TOOL_CALL_ID}_write`,
        status: 'pending',
        title: 'Write src/greeting.ts',
        kind: 'edit',
        locations: [{ path: 'src/greeting.ts', line: 3 }],
        rawInput: {
          path: 'src/greeting.ts',
          content: "export const greeting = 'hello from the stand-in agent';\n",
        },
      },
      options: permissionOptions(),
    },
  });
  return answer;
}

/**
 * The options this permission request carries, on the wire in the order a real agent would send them.
 *
 * **The knob is for the *order* and for the *set*, not for whether "always" exists.** `LOTSMAN_STANDIN_PERMISSION_ONCE=1`
 * sends only the two `*_once` kinds — which is what an agent that offers no lasting grant looks like,
 * and the one shape lotsman's dialog has no `reject` to fall back on in a two-allow list. `LOTSMAN_STANDIN_PERMISSION_ALWAYS_FIRST=1`
 * lists the two `*_always` options *first*, the order that used to decide where libadwaita put the
 * focus, so a screenshot can show lotsman's order winning rather than the agent's.
 *
 * Default all four, in the order a real agent sends them (`opencode acp` included), so the plain
 * `LOTSMAN_STANDIN_PERMISSION=1` photographs the dialog lotsman actually shows. `reject_always` never goes
 * missing from the default: without a rejecting option the dialog has nothing safe to focus, and that
 * is a state worth being able to reach — which is what `LOTSMAN_STANDIN_PERMISSION_ONCE=1` plus
 * `LOTSMAN_STANDIN_PERMISSION_NO_REJECT=1` is for.
 */
function permissionOptions() {
  const allowOnce = { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' };
  const allowAlways = {
    optionId: 'allow_always',
    name: 'Always allow in this session',
    kind: 'allow_always',
  };
  const rejectOnce = { optionId: 'reject_once', name: 'Decline', kind: 'reject_once' };
  const rejectAlways = {
    optionId: 'reject_always',
    name: 'Always decline in this session',
    kind: 'reject_always',
  };
  if (flag('LOTSMAN_STANDIN_PERMISSION_ONCE')) return [allowOnce, rejectOnce];
  if (flag('LOTSMAN_STANDIN_PERMISSION_ALWAYS_FIRST')) {
    return [allowAlways, rejectAlways, allowOnce, rejectOnce];
  }
  if (flag('LOTSMAN_STANDIN_PERMISSION_NO_REJECT')) return [allowOnce, allowAlways];
  return [allowOnce, allowAlways, rejectOnce, rejectAlways];
}

/** Match an incoming answer to the request that is waiting for it. */
function settlePending(message) {
  const resolve = pending.get(message.id);
  if (resolve === undefined) return;
  pending.delete(message.id);
  resolve(message.error ? null : (message.result ?? null));
}

input.on('line', (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    // A line we cannot read is not answered. Guessing an id would be worse than silence, and silence is
    // what a real peer gives on garbage.
    return;
  }
  // **A response, not a request.** `session/request_permission` goes the other way — the agent asks
  // the client — so its answer arrives here as a message with an `id`, a `result` and no `method`.
  // Answering it with "method not found" would be the wrong half of the protocol handled backwards,
  // and the gate would hang forever instead of failing closed.
  if (
    typeof message === 'object' &&
    message !== null &&
    message.method === undefined &&
    message.id !== undefined
  ) {
    return settlePending(message);
  }
  if (typeof message !== 'object' || message === null || message.method === undefined) return;
  if (message.id === undefined && !CLIENT_NOTIFICATIONS.has(message.method)) return;
  const { id, method, params = {} } = message;
  if (Array.isArray(params.mcpServers)) {
    servers = params.mcpServers;
    if (typeof params.cwd === 'string' && existsSync(params.cwd)) folder = params.cwd;
    if (CALLS.length > 0) connectServers();
  }
  switch (method) {
    case 'initialize':
      clientNotices = params.clientCapabilities?.session?.notices != null;
      clientCursors = params.clientCapabilities?.session?.cursors != null;
      clientChildUpdates = params.clientCapabilities?._meta?.['opencode/child-session-updates'] === true;
      return reply(id, AGENT_INFO);
    case 'authenticate':
    case 'logout':
      return reply(id, {});
    case 'session/new':
      return reply(id, sessionState(newSessionId()));
    case 'session/load':
    case 'session/resume':
      // **Trap 1, in the shape a real unauthenticated agent has it.** `-32000` is the code lotsman's
      // `isAuthRequired` matches and `withAuthHint` turns into a `lotsman auth` sentence, and it is
      // refused *after* `initialize` succeeded — which is the point: the handshake works and the
      // session does not, so the failure cannot be caught anywhere earlier than the reattach.
      if (AUTH) return replyError(id, -32_000, 'Authentication required: run `opencode auth login`');
      // What the Claude adapter answers for a session whose folder was removed.
      if (typeof params.cwd === 'string' && !existsSync(params.cwd))
        return replyError(
          id,
          -32_602,
          'Invalid params: `cwd` does not exist on the machine running the agent',
        );
      // The id the client asked for: lotsman prompts the session its store holds, not this script's.
      // No history is replayed — a real agent does, and lotsman deliberately does not record that
      // replay; see `AgentSession.#bindAgent`.
      if (REWIND) replay(String(params.sessionId ?? SESSION_ID));
      if (String(params.sessionId).startsWith(CHILD_ID)) openChildren.add(params.sessionId);
      return reply(id, sessionState(String(params.sessionId ?? SESSION_ID)));
    case 'session/rewind':
      if (REWIND) return void rewindTo(id, params);
      return replyError(id, -32_601, 'the stand-in agent rewinds only with LOTSMAN_STANDIN_REWIND');
    case 'session/set_mode':
      // `session/set_mode` is the *other* door to the mode, and lotsman does not use it (the config row
      // sets `mode` as a config option, see `core/config-row.ts`). It is answered by moving the mode
      // option anyway, so the two doors a real agent keeps in step stay in step here too — otherwise a
      // future caller of this door would see a mode that never changed.
      return setMode(String(params.sessionId ?? SESSION_ID), String(params.modeId ?? 'build'), id);
    case 'session/set_config_option':
      return setConfigOption(String(params.sessionId ?? SESSION_ID), params, id);
    case 'session/cancel':
      // A notification, so nothing comes back: the schema says a client that sends it must answer the
      // turn itself, and this script does that in `runTurn` when it wakes up. That is also why lotsman's
      // Stop is "send the notification, then wait for the answer" and never a signal.
      cancelTurn();
      return;
    case 'session/prompt':
      if (String(params.sessionId).startsWith(CHILD_ID)) return void promptChild(id, params);
      void runTurn(id, String(params.sessionId ?? SESSION_ID), params.prompt ?? []);
      return;
    case '_session/steering': {
      if (!STEER) return replyError(id, -32_601, 'the stand-in agent does not steer');
      if (!turn || turn.cancelled) return reply(id, { outcome: 'promptRequired', reason: 'noRunningTurn' });
      turn.steered.push((params.prompt ?? []).map((block) => block.text ?? '').join(' '));
      // As lotsman's lines in Claude's adapter: only a command that has started moves, and the answer says so.
      const moves = STEER_BACKGROUND && params._meta?.lotsman?.background && turn.toBackground;
      reply(id, { outcome: 'injected', ...(moves ? { _meta: { lotsman: { background: true } } } : {}) });
      if (moves) moves();
      return;
    }
    case 'session/close': {
      // opencode takes a subagent's own id here and interrupts it; its parent goes on (measured, 2.6.1).
      children.get(params.sessionId)?.interrupt();
      openChildren.delete(params.sessionId);
      childPrompts.get(params.sessionId)?.('cancelled');
      return reply(id, {});
    }
    case '_session/async_task/stop': {
      const known = params.asyncTaskId === 'standin_script' && backgroundScript;
      if (known) {
        backgroundScript = false;
        notify(params.sessionId, {
          sessionUpdate: 'async_task_state_update',
          asyncTaskId: 'standin_script',
          state: 'stopped',
        });
      }
      return reply(id, { stopped: known });
    }
    default:
      return replyError(id, -32_601, `the stand-in agent implements no method "${method}"`);
  }
});

input.on('close', () => {
  // The client ended the connection; a cancelled turn has nothing left to answer.
  turn = null;
});

/** The person's messages this process holds, by the id their cursor is made of. */
const messages = [];
let messageCount = 0;

function remember(text) {
  messageCount += 1;
  messages.push({ id: `m${messageCount}`, text });
  return messages.length - 1;
}

/** The position before message `index`. The first message has none, as measured. */
function announceCursor(sessionId, index, anchor) {
  if (!clientCursors || index < 1) return;
  notify(sessionId, {
    sessionUpdate: 'cursor_update',
    cursorId: `before:${messages[index].id}`,
    capabilities: { fork: {}, ...(index >= REWIND_FROM ? { rewind: {} } : {}) },
    anchor,
  });
}

/** What `session/load` replays: the messages of `LOTSMAN_STANDIN_REWIND`, each with its cursor. */
function replay(sessionId) {
  if (messages.length === 0 && process.env.LOTSMAN_STANDIN_REWIND.trim().startsWith('['))
    for (const text of JSON.parse(process.env.LOTSMAN_STANDIN_REWIND)) remember(text);
  messages.forEach(({ id, text }, index) => {
    notify(sessionId, {
      sessionUpdate: 'user_message_chunk',
      messageId: id,
      content: { type: 'text', text },
    });
    announceCursor(sessionId, index, { type: 'user_message', messageId: id, position: 'before' });
  });
}

/** Stops the running turn first, then forgets the message of the cursor and all after it. */
async function rewindTo(id, params) {
  if (typeof params.sessionId !== 'string') return replyError(id, -32_602, 'no session id');
  const at = messages.findIndex((message) => `before:${message.id}` === params.cursorId);
  if (at < Math.max(1, REWIND_FROM)) return replyError(id, -32_602, 'not a rewind position');
  cancelTurn();
  while (turn !== null) await pause(10);
  messages.splice(at);
  notify(params.sessionId, { sessionUpdate: 'session_rewound', cursorId: params.cursorId });
  reply(id, {});
}

/** One prompt turn, streamed with a pause between notifications. */
/** The servers of the last session call, as the client sent them. */
let servers = [];
/** Where the session works. Claude, opencode and Pi start its servers there, measured. */
let folder;
let toolCalled = false;

/** `LOTSMAN_STANDIN_TOOL`: what the session has, and once what the tool answered, as the agent's words. */
async function sayTool(sessionId) {
  const say = (text) =>
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'msg_standin_tool',
      content: { type: 'text', text: `${text}\n\n` },
    });
  say(`My MCP servers: ${servers.map((server) => server.name).join(', ') || 'none'}.`);
  if (toolCalled) return;
  toolCalled = true;
  const [, name, args] = TOOL.match(/^(\S+)\s*(.*)$/);
  say(await callTool(name, args === '' ? {} : JSON.parse(args)).catch((error) => String(error)));
}

/** `LOTSMAN_STANDIN_CALLS`: the servers of the session, each started and asked for its tools at once, as a real agent does. */
const links = new Map();

function connectServers() {
  for (const { name, command, args = [], env = [] } of servers) {
    if (links.has(name)) continue;
    const given = Object.fromEntries(env.map((entry) => [entry.name, entry.value]));
    const child = spawn(command, args, {
      cwd: folder,
      env: { ...process.env, ...given },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const waiting = new Map();
    let last = 0;
    const post = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
    const request = (method, params = {}) =>
      new Promise((resolve, reject) => {
        waiting.set((last += 1), { resolve, reject });
        post({ id: last, method, params });
      });
    child.stdin.on('error', () => undefined);
    child.on('error', () => undefined);
    // The servers of a session go with its agent.
    process.stdin.on('end', () => child.kill());
    child.on('exit', () => {
      for (const { reject } of waiting.values()) reject(new Error(`the ${name} server is gone`));
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      const { id, result, error } = JSON.parse(line);
      waiting.get(id)?.[error ? 'reject' : 'resolve'](error ? new Error(error.message) : result);
      waiting.delete(id);
    });
    const clientInfo = { name: 'stand-in', version: '0' };
    const ready = request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo })
      .then(() => post({ method: 'notifications/initialized' }))
      .then(() => request('tools/list'));
    ready.catch(() => undefined);
    links.set(name, { request, ready });
  }
}

/** The calls themselves, titled as Claude Code titles them. */
async function callHostTools(sessionId) {
  for (const [server, tool, rawInput = {}] of CALLS.splice(0)) {
    const toolCallId = `call_${server}_${tool}`;
    const call = { toolCallId, title: `mcp__${server}__${tool}`, kind: 'other', rawInput };
    notify(sessionId, { sessionUpdate: 'tool_call', ...call, status: 'in_progress' });
    let status = 'completed';
    let text;
    try {
      const link = links.get(server);
      if (!link) throw new Error(`there is no ${server} server in this session`);
      await link.ready;
      const result = await link.request('tools/call', { name: tool, arguments: rawInput });
      if (result.isError) status = 'failed';
      text = result.content?.[0]?.text ?? '';
    } catch (error) {
      status = 'failed';
      text = String(error);
    }
    notify(sessionId, { sessionUpdate: 'tool_call_update', toolCallId, status });
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      messageId: 'msg_standin_calls',
      content: { type: 'text', text: `${tool}: ${text}\n\n` },
    });
  }
}

/** One tool call to the `lotsman` server of the list, over a process of its own, as a real agent makes it. */
async function callTool(name, args) {
  const own = servers.find((server) => server.name === 'lotsman');
  if (!own) return 'There is no lotsman server in this session.';
  const env = Object.fromEntries((own.env ?? []).map((entry) => [entry.name, entry.value]));
  const child = spawn(own.command, own.args ?? [], {
    cwd: folder,
    env: { ...process.env, ...env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  try {
    return await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code) => reject(new Error(`lotsman mcp exited with ${code}`)));
      const post = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
      createInterface({ input: child.stdout }).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.id === 1) {
          post({ method: 'notifications/initialized' });
          post({ id: 2, method: 'tools/call', params: { name, arguments: args } });
        } else if (message.id === 2)
          resolve(message.result?.content?.[0]?.text ?? message.error?.message ?? 'no answer');
      });
      const clientInfo = { name: 'stand-in', version: '0' };
      post({
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo },
      });
    });
  } finally {
    child.kill();
  }
}

async function runTurn(id, sessionId, prompt) {
  const token = { cancelled: false, released: null, steered: [] };
  turn = token;
  if (REWIND) {
    const index = remember(
      (Array.isArray(prompt) ? prompt : []).map((block) => block?.text ?? '').join('\n\n'),
    );
    announceCursor(sessionId, index, { type: 'agent_message', messageId: 'standin', position: 'after' });
  }
  turns += 1;
  try {
    if (PROMPT_AUTH) {
      // **Issue #2's exact wire shape, and the reason this knob exists at all.** Measured 2026-10-02
      // against `opencode acp` 2.0.19 with no login: the anonymous default model
      // `opencode/fledge-alpha-free` is geo-blocked from Germany (HTTP 403), and opencode reports any
      // provider 403 on `session/prompt` as `-32000 "Authentication required: provider authentication
      // required"` — the same class and the same code as the login trap this script's `LOTSMAN_STANDIN_AUTH`
      // produces at `session/load`. Nothing on the wire distinguishes them except that one has a prompt
      // behind it, which is what `failureKind`'s `promptSent` reads.
      //
      // **Nothing streams first.** The measured turn carries no `stopReason` and no text at all, and a
      // fixture that echoed the prompt or wrote a thought before refusing would make the window look as
      // though the agent had started answering — which is the state a screenshot of this dialog must not
      // be taken in.
      process.stderr.write('stand-in: the provider refused the turn\n');
      return replyError(id, -32_000, 'Authentication required: provider authentication required');
    }
    // The pause leaves time to look elsewhere before the refusal arrives.
    if (PROMPT_ERROR) await pause(DELAY_MS);
    if (PROMPT_ERROR === 'limit') {
      // Measured against `opencode acp`: the first turn of a new session, nothing streamed before it.
      return replyError(
        id,
        -32_603,
        'Internal error: OpenCode Go monthly usage limit reached. Switch to a free model, or turn on Extra Usage on the Go page in OpenCode Console to keep going.',
        {
          service: 'session',
          errorName: 'provider.go-limit',
          status: 429,
          retryAfterMs: 1_291_403_000,
        },
      );
    }
    if (PROMPT_ERROR === 'free-limit') {
      // Measured on 2026-12-25 against opencode 2.1.4 without a login: every free model answers this.
      return replyError(
        id,
        -32_603,
        'Internal error: Free usage limit reached. Connect a provider or subscribe to OpenCode Go to keep going, or switch models.',
        { service: 'session', errorName: 'provider.free-limit' },
      );
    }
    if (PROMPT_ERROR === 'model') {
      return replyError(
        id,
        -32_603,
        // Measured against opencode 2.7.0 with a local provider: a 400 or 404 arrives like this, link included.
        'Internal error: No endpoints of this model match the privacy settings of the account. Change them at https://provider.example/settings/privacy.',
        { service: 'session', errorName: 'provider.invalid-request', status: 400 },
      );
    }
    if (REFUSAL && onFirstModel()) {
      await pause(DELAY_MS);
      notify(sessionId, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'msg_standin_0001',
        content: { type: 'text', text: REFUSAL_TEXT },
      });
      return reply(id, { stopReason: 'refusal' });
    }
    if (FALLBACK && onFirstModel()) fallBack(sessionId);
    if (PROMPT_ERROR === 'empty') return reply(id, { stopReason: 'end_turn' });
    if (ECHO) {
      // Real agents echo the prompt back as `user_message_chunk`, and lotsman drops its own echo: the
      // surface draws the prompt the instant Send is pressed. Echoing here keeps that path exercised.
      const first = Array.isArray(prompt) ? prompt[0] : undefined;
      notify(sessionId, {
        sessionUpdate: 'user_message_chunk',
        content: first ?? { type: 'text', text: '' },
      });
    }

    if (TOOL) await sayTool(sessionId);
    await callHostTools(sessionId);
    const answer = MARKDOWN
      ? MARKDOWN_ANSWER.match(/[^]{1,12}/g)
      : RICH
        ? RICH_ANSWER
        : process.env.LOTSMAN_STANDIN_ANSWER
          ? [process.env.LOTSMAN_STANDIN_ANSWER]
          : ANSWER.slice(0, Math.max(1, CHUNKS));
    const script = [...OPENING, ...answer.map((text) => ({ text }))];
    for (const [index, step] of script.entries()) {
      await pause(DELAY_MS);
      if (token.cancelled) break;
      if (EXIT_MID_TURN && index === 2) {
        // One last useful thing on stderr, the way a real agent gives one, and then vanish without
        // answering the request. The transport's EOF is the whole event: lotsman has no stop reason to
        // report and must not invent one.
        process.stderr.write('stand-in: leaving mid-turn\n');
        await flushStdout();
        process.exit(3);
      }
      const update = updateFor(step);
      // As a real agent: one id per answer, and a new one once it has read a message added to the turn.
      if (update.content) update.messageId = `standin_answer_${turns}`;
      notify(sessionId, update);
    }

    if (TASKS_MS > 0 && turns === 1) leaveTasksBehind(sessionId);
    if (SUBAGENTS_MS > 0 && turns === 1) startSubagents(sessionId);
    if (SCRIPT_MS > 0 && !token.cancelled) await runScript(sessionId, token);
    readSteered(sessionId, token);

    if (PERMISSION && !token.cancelled) {
      // **Mid-turn, after some work has streamed, and before the answer.** Where the question lands in
      // the turn is the part that matters: a dialog over an empty transcript is a different screen
      // from one over a half-finished answer, and the second is the one a person meets. The turn is
      // genuinely open while this waits — the `end_turn` below has not been sent — so a Stop pressed
      // with the dialog up is a real cancellation of a real turn, not a staged imitation of one.
      const answer = await askPermission(sessionId);
      process.stderr.write(`stand-in: permission answered with ${JSON.stringify(answer?.outcome ?? null)}\n`);
    }

    if (READS && !token.cancelled) await readOutsideCwd(sessionId);

    if (HANG && !token.cancelled) {
      // Never answer on our own. The turn stays open until `session/cancel` ends it, which is what makes
      // Stop and a screenshot of a running turn reachable without racing a model.
      await new Promise((resolve) => {
        token.released = resolve;
      });
    }

    if (RICH && !token.cancelled) {
      // What claude-agent-acp sends in one turn: a context update per streamed message, a rate limit
      // in `_meta["_claude/rateLimit"]` that the later updates do not repeat, and the result's cost.
      const resetsAt = Math.floor(Date.now() / 1000) + 3 * 3600;
      notify(sessionId, { sessionUpdate: 'usage_update', used: 61_000, size: 200_000 });
      notify(sessionId, {
        sessionUpdate: 'usage_update',
        used: 61_000,
        size: 200_000,
        _meta: {
          '_claude/rateLimit': { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt },
        },
      });
      notify(sessionId, {
        sessionUpdate: 'usage_update',
        used: 76_000,
        size: 200_000,
        cost: { amount: 0.4213, currency: 'USD' },
      });
    }

    if (USAGE && !token.cancelled) {
      // **A cost with the float an agent really sends.** `0.0014555100000000001` is not a typo: it is
      // what a double looks like after a division, and it is the value lotsman's transcript used to
      // print verbatim. Sending it here is what makes the rounded line photographable rather than
      // asserted.
      notify(sessionId, {
        sessionUpdate: 'usage_update',
        used: 1472,
        size: 200_000,
        cost: { amount: 0.0014555100000000001, currency: 'USD' },
      });
    }

    // `cancelled` when this script was told to stop, `end_turn` otherwise — the two answers the schema
    // defines, and the difference lotsman's state machine reads to decide `stopped` from `idle`.
    reply(id, { stopReason: token.cancelled ? 'cancelled' : 'end_turn' });
  } finally {
    turn = null;
  }
}

/**
 * A prompt in a subagent, as `opencode acp` takes it (measured, 2.6.1): one at a time, after `session/resume`.
 * In one that works the answer comes on both channels and the prompt ends with the work; in one that has ended
 * it comes under the subagent's own id only, and no status says that it works again.
 */
async function promptChild(id, { sessionId, prompt }) {
  if (!openChildren.has(sessionId)) return replyError(id, -32_603, `no session ${sessionId}`);
  if (childPrompts.has(sessionId)) return replyError(id, -32_603, 'Session already has an active ACP prompt');
  const working = children.get(sessionId);
  const ended = new Promise((resolve) => childPrompts.set(sessionId, resolve));
  const words = (prompt ?? []).map((block) => block.text ?? '').join(' ');
  notify(sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: words } });
  for (const text of ['You ', `wrote: ${words}`]) {
    await pause(DELAY_MS * 5);
    if (!childPrompts.has(sessionId)) break;
    const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } };
    working?.tell({ type: 'update', update });
    notify(sessionId, update);
  }
  if (!working) childPrompts.get(sessionId)?.('end_turn');
  const stopReason = await ended;
  childPrompts.delete(sessionId);
  reply(id, { stopReason });
}

/**
 * What `opencode acp` sends for its subagent tool (measured, 2.6.1, ADR 0051): the call completes at once,
 * the child session goes on after the turn on a method of its own, and only for a client that declared it.
 * A child's permission request names the parent's session; only its call id says whose it is.
 */
function startSubagents(sessionId) {
  const child = (id, title) => {
    const tell = (event) =>
      clientChildUpdates &&
      send({
        jsonrpc: '2.0',
        method: 'opencode/session/child_update',
        params: {
          rootSessionId: sessionId,
          childSessionId: id,
          parentSessionId: sessionId,
          depth: 1,
          title,
          ...event,
        },
      });
    const call = (n, name, kind, path) => {
      const toolCall = {
        toolCallId: `${id}:call_${n}`,
        title: `${title}: ${name}`,
        kind,
        status: 'in_progress',
        locations: [{ path }],
      };
      tell({ type: 'update', update: { sessionUpdate: 'tool_call', name, ...toolCall } });
      return toolCall;
    };
    const done = (n) =>
      tell({
        type: 'update',
        update: { sessionUpdate: 'tool_call_update', toolCallId: `${id}:call_${n}`, status: 'completed' },
      });
    const status = (value, more) => {
      if (value === 'running') children.set(id, { interrupt: () => status('interrupted'), tell });
      else if (value !== 'created' && !children.delete(id)) return;
      tell({ type: 'status', status: value, ...more });
      if (value === 'completed' || value === 'failed') childPrompts.get(id)?.('end_turn');
    };
    const says = (text) =>
      children.has(id) &&
      tell({
        type: 'update',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
      });
    return { status, call, done, says, works: () => children.has(id) };
  };
  const delegate = (toolCallId, description, childId) => {
    const base = { toolCallId, title: 'subagent', kind: 'think' };
    const rawInput = { agent: 'general', description, prompt: `${description}. Report what you find.` };
    notify(sessionId, {
      sessionUpdate: 'tool_call',
      name: 'subagent',
      ...base,
      status: 'pending',
      rawInput: {},
    });
    notify(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'in_progress', rawInput });
    const started = child(childId, description);
    started.status('created');
    notify(sessionId, { sessionUpdate: 'tool_call_update', ...base, status: 'in_progress', rawInput });
    notify(sessionId, {
      sessionUpdate: 'tool_call_update',
      toolCallId,
      status: 'completed',
      rawOutput: { metadata: { sessionID: childId, status: 'running' } },
    });
    started.status('running');
    return started;
  };
  const writer = delegate('standin_sub_1', 'Write the notes', 'ses_standin_child_1');
  const reader = delegate('standin_sub_2', 'Look for the parser', 'ses_standin_child_2');
  writer.says('I read the notes first, then I write the new ones.');
  reader.says('I look for the parser in the sources.');
  writer.call(1, 'read', 'read', '/work/notes.md');
  reader.call(1, 'grep', 'search', '/work/src');
  writer.done(1);
  reader.done(1);
  setTimeout(async () => {
    if (!writer.works()) return;
    const write = writer.call(2, 'write', 'edit', '/work/notes.md');
    const content = [{ type: 'diff', path: '/work/notes.md', oldText: null, newText: 'Notes\n' }];
    await askPermission(sessionId, {
      ...write,
      title: 'Write the notes: notes.md',
      status: 'pending',
      rawInput: { path: 'notes.md', content: 'Notes\n' },
      content,
    });
    writer.done(2);
    writer.says('The notes are written.');
    writer.status('completed');
    await pause(SUBAGENTS_MS);
    reader.status('failed', { error: { type: 'provider.unavailable', message: 'synthetic failure' } });
  }, SUBAGENTS_MS).unref();
}

/** What `claude-agent-acp` sends for work that outlives its turn (measured, 0.119.2). */
function leaveTasksBehind(sessionId) {
  backgroundScript = true;
  const spawned = (asyncTaskId, taskType, name, canStop, description = name) =>
    notify(sessionId, {
      sessionUpdate: 'async_task_spawned',
      asyncTaskId,
      taskType,
      name,
      description,
      canStop,
    });
  const ended = (asyncTaskId) =>
    notify(sessionId, { sessionUpdate: 'async_task_state_update', asyncTaskId, state: 'completed' });
  spawned('standin_script', 'shell', 'Build the release for every platform', true);
  spawned('standin_watcher', 'monitor', 'Errors in the server log', false);
  setTimeout(async () => {
    const filler = 'Claude Code started a turn without a prompt.';
    spawned('standin_turn', 'turn', 'Claude is working', true, filler);
    await pause(DELAY_MS);
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'The log shows an error in the import. I am looking at it.' },
    });
    await pause(1000);
    ended('standin_turn');
  }, TASKS_MS).unref();
}

/** A foreground script: its call stays open until it ends or the turn is cancelled, which kills it. */
async function runScript(sessionId, token) {
  const toolCallId = `standin_script_${++scripts}`;
  notify(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId,
    title: SCRIPT_COMMAND,
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: SCRIPT_COMMAND },
  });
  let moved = false;
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, SCRIPT_MS);
    // Measured on Claude: the task is announced first, a second later the call is done with.
    token.toBackground = () => {
      clearTimeout(timer);
      moved = true;
      backgroundScript = true;
      const task = { asyncTaskId: 'standin_script', toolCallId };
      notify(sessionId, {
        sessionUpdate: 'async_task_spawned',
        ...task,
        name: SCRIPT_COMMAND,
        taskType: 'shell',
        canStop: true,
      });
      setTimeout(resolve, 900);
    };
    token.released = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  token.released = null;
  token.toBackground = null;
  notify(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId,
    status: token.cancelled && !moved ? 'failed' : 'completed',
  });
}

/** A real agent reads a steered message between two steps, so after the script and never during it. */
function readSteered(sessionId, token) {
  if (token.cancelled) return;
  for (const text of token.steered.splice(0))
    notify(sessionId, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `\n\nRead in this turn: "${text}".` },
      messageId: `standin_read_${scripts}`,
    });
}

/**
 * `LOTSMAN_STANDIN_READS=1`: what `claude-agent-acp` does for a file outside the working folder.
 *
 * Two `Read File` calls are announced as `pending` and asked about **at the same time** — the agent does
 * not wait for the first answer — and each ends `completed` when allowed and `failed` otherwise. A
 * third read goes through `fs/read_text_file` (the file `LOTSMAN_STANDIN_READ_FILE` names, else the
 * memory path): a path that does not exist, or is inside the working folder, is refused (guardrail 3),
 * and the agent reports that one `failed`; an existing file outside it becomes a question. A call nobody answered stays `pending`, which is the state a person
 * must be able to see the reason for.
 */
async function readOutsideCwd(sessionId) {
  const memory = '/home/user/.claude/projects/-home-user-Projects-werkstatt/memory/MEMORY.md';
  const calls = [memory, '/home/user/.claude/projects/-home-user-Projects-werkstatt/memory/notes.md'].map(
    (path, index) => ({
      toolCallId: `${TOOL_CALL_ID}_outside_${index}`,
      title: 'Read File',
      kind: 'read',
      status: 'pending',
      locations: [{ path }],
      rawInput: { file_path: path },
    }),
  );
  for (const call of calls) notify(sessionId, { sessionUpdate: 'tool_call', ...call });
  const answers = await Promise.all(
    calls.map(async (call) => {
      const answer = await askPermission(sessionId, call);
      const chosen = answer?.outcome?.outcome === 'selected' ? answer.outcome.optionId : null;
      const ok = chosen !== null && chosen.startsWith('allow');
      notify(sessionId, {
        sessionUpdate: 'tool_call_update',
        toolCallId: call.toolCallId,
        status: ok ? 'completed' : 'failed',
      });
      return chosen;
    }),
  );
  process.stderr.write(`stand-in: reads answered with ${JSON.stringify(answers)}\n`);
  const third = `${TOOL_CALL_ID}_fs`;
  notify(sessionId, {
    sessionUpdate: 'tool_call',
    toolCallId: third,
    title: 'Read File',
    kind: 'read',
    status: 'pending',
    locations: [{ path: memory }],
  });
  const target = process.env.LOTSMAN_STANDIN_READ_FILE || memory;
  const refused = await requestClient('fs/read_text_file', { sessionId, path: target });
  process.stderr.write(`stand-in: fs/read_text_file ${refused === null ? 'refused' : 'served'}\n`);
  notify(sessionId, {
    sessionUpdate: 'tool_call_update',
    toolCallId: third,
    status: refused === null ? 'failed' : 'completed',
  });
}

/** One scripted step into one `session/update` payload. */
function updateFor(step) {
  if (step.thought) {
    return { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: step.thought } };
  }
  if (step.tool) {
    return {
      sessionUpdate: 'tool_call',
      toolCallId: TOOL_CALL_ID,
      title: step.tool,
      kind: 'read',
      status: step.status,
    };
  }
  if (step.toolUpdate) {
    return { sessionUpdate: 'tool_call_update', toolCallId: TOOL_CALL_ID, status: step.status };
  }
  return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: step.text } };
}

/**
 * The three options this script offers: a model, a thought level, a mode.
 *
 * **The measured three, because a fixture that offered one option would leave the row's hard cases
 * untested.** `LOTSMAN_STANDIN_CONFIG_MODELS` sets how many models the list holds: 3 keeps a screenshot
 * readable, and 400 is the size `opencode acp` 2.0.19 actually reports and the one the dropdown's
 * search field exists for.
 */
function buildConfigOptions() {
  if (RICH) return richConfigOptions();
  const models = Array.from({ length: Math.max(1, CONFIG_MODELS) }, (_, index) => ({
    value: `openrouter/vendor/model-${String(index).padStart(3, '0')}`,
    name: `model-${String(index).padStart(3, '0')}`,
  }));
  if (CONFIG_ONLY_FREE) models.length = 0;
  if (CONFIG_FREE) models.unshift({ value: 'opencode/big-pickle', name: 'Big Pickle' });
  return [
    {
      id: 'model',
      name: 'Model',
      description: 'Which model answers the next prompt',
      type: 'select',
      category: 'model',
      currentValue: models[0].value,
      options: models,
    },
    {
      id: 'effort',
      name: 'Effort',
      description: 'Available effort levels for this model',
      type: 'select',
      category: 'thought_level',
      currentValue: 'default',
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' },
        { value: 'default', name: 'Default' },
      ],
    },
    {
      id: 'mode',
      name: 'Session Mode',
      type: 'select',
      category: 'mode',
      currentValue: 'build',
      options: [
        { value: 'build', name: 'Build', description: 'Make the change' },
        { value: 'plan', name: 'Plan', description: 'Propose before changing' },
      ],
    },
  ];
}

/** `session/new` and the reopen calls answer with the session's configuration, as opencode does. */
function sessionState(sessionId) {
  return {
    sessionId,
    modes: { currentModeId: modeId(), availableModes: modes() },
    configOptions: configOptions,
  };
}

function modes() {
  return [
    { id: 'build', name: 'Build', description: 'Make the change' },
    { id: 'plan', name: 'Plan', description: 'Propose before changing' },
  ];
}

/** The current mode, read out of the option list so the two doors cannot drift. */
function modeId() {
  const mode = (configOptions ?? []).find((option) => option.id === 'mode');
  return mode ? mode.currentValue : 'build';
}

/**
 * `session/set_config_option`: rewrite one option's `currentValue` and answer with the **full** list.
 *
 * **The full list, and that is the whole point of the case.** The schema's answer carries every option,
 * and `core/config-row.ts` takes it as the truth rather than keeping the local guess. The bare
 * `configOptions: []` this used to answer would have emptied the row on every pick — a real state
 * ("this agent has no configuration") dressed up as the answer to a successful set, and exactly the
 * kind of fixture that makes a surface look like it works.
 *
 * **Three refusals, all of them real behaviours an agent has:**
 *
 * - `LOTSMAN_STANDIN_CONFIG_REFUSE=1` answers an error for every set, which is the state that is otherwise
 *   unreachable against a real agent and the one the "a refusal does not move the row" rule is about;
 * - an unknown `configId` or a value outside the option's list is an error, as `opencode` 2.0.19 does;
 * - a non-string value is refused, because `opencode` implements no boolean options — which is why
 *   lotsman does not announce the capability (see `LOTSMAN_CLIENT_CAPABILITIES`).
 */
function setConfigOption(sessionId, params, id) {
  if (CONFIG_REFUSE) {
    return replyError(id, -326_02, `this agent refuses every configuration change: ${params.configId}`);
  }
  const configId = String(params.configId ?? '');
  if (configOptions === null) configOptions = buildConfigOptions();
  const index = configOptions.findIndex((option) => option.id === configId);
  if (index === -1) return replyError(id, -326_02, `no such config option: ${configId}`);
  const option = configOptions[index];
  // A boolean option arrives tagged (`{type:'boolean', value}`), a select as the bare value id.
  const value =
    option.type === 'boolean' && typeof params.value === 'object' ? params.value?.value : params.value;
  if (typeof value !== (option.type === 'boolean' ? 'boolean' : 'string')) {
    return replyError(id, -326_02, `this option does not take that kind of value: ${configId}`);
  }
  if (option.type === 'select' && !option.options.some((entry) => entry.value === value)) {
    return replyError(id, -326_02, `that value is not one of the offered ones: ${value}`);
  }
  configOptions = [
    ...configOptions.slice(0, index),
    { ...option, currentValue: value },
    ...configOptions.slice(index + 1),
  ];
  reply(id, { configOptions });
  // The push is the same split the real agent makes: opencode announces a *model* change with a
  // `config_option_update` and answers the rest with the list. `LOTSMAN_STANDIN_CONFIG_PUSH=0` turns it off,
  // so a surface that only listened for the answer and one that only listened for the notification can
  // both be exercised — the row must work either way, because which one an agent sends is not ours to
  // choose.
  if (CONFIG_PUSH && configId === 'model') {
    notify(sessionId, { sessionUpdate: 'config_option_update', configOptions });
  }
}

/** `session/set_mode`: move the mode and answer with the full list, as `opencode` does. */
function setMode(sessionId, mode, id) {
  if (CONFIG_REFUSE) {
    return replyError(id, -326_02, `this agent refuses every configuration change: ${mode}`);
  }
  if (!modes().some((available) => available.id === mode)) {
    return replyError(id, -326_02, `no such mode: ${mode}`);
  }
  if (configOptions === null) configOptions = buildConfigOptions();
  configOptions = configOptions.map((option) =>
    option.id === 'mode' ? { ...option, currentValue: mode } : option,
  );
  reply(id, { configOptions });
  // `current_mode_update`, not `config_option_update`: the schema has a door for exactly this, and a
  // fixture that used the other one would never exercise the narrow arm of `applyConfigUpdate`.
  notify(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: mode });
}

const REFUSAL_TEXT = [
  'API Error: this model has safety measures that flagged this message for a synthetic topic. ',
  'They may flag ordinary work as well. Send feedback, or read on at ',
  'https://support.example.org/articles/safeguards. ',
  'To continue, change the model or start over.\n\n',
  'Request ID: req_standin_0001\nMessage ID: msg_standin_0001',
].join('');

/** The first model of the list is the one that declines or is replaced. */
function onFirstModel() {
  configOptions ??= buildConfigOptions();
  const model = configOptions.find((option) => option.id === 'model');
  return model?.currentValue === model?.options[0]?.value;
}

/** claude-agent-acp's order: the notice first, then the new option list, then the answer. */
function fallBack(sessionId) {
  const title = 'Switched models because the first one declined this message';
  const description = 'Its safety measures flagged a synthetic topic. Request ID: req_standin_0002';
  if (clientNotices) {
    notify(sessionId, { sessionUpdate: 'notice', severity: 'warning', title, description });
  } else {
    const text = `> **Model fallback:** ${title}\n>\n> ${description}\n\n`;
    notify(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  }
  if (FALLBACK !== 'persistent') return;
  configOptions = configOptions.map((option) =>
    option.id === 'model' ? { ...option, currentValue: option.options[1]?.value } : option,
  );
  notify(sessionId, { sessionUpdate: 'config_option_update', configOptions });
}

function cancelTurn() {
  if (!turn || turn.cancelled) return;
  turn.cancelled = true;
  if (turn.released) turn.released();
}

function notify(sessionId, update) {
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update } });
}

function reply(id, result) {
  if (id === undefined) return;
  send({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message, data) {
  if (id === undefined) return;
  send({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** Wait until everything written to stdout has left. `process.exit` does not do that for us. */
function flushStdout() {
  return new Promise((resolve) => {
    process.stdout.write('', () => resolve());
  });
}

function pause(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

function number(key, fallback) {
  const raw = Number.parseInt(process.env[key] ?? '', 10);
  return Number.isFinite(raw) ? raw : fallback;
}

function flag(key, fallback = false) {
  const raw = process.env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  return raw !== '0' && raw.toLowerCase() !== 'false';
}

/** claude-agent-acp's row: three selects, two switches. Names as that agent sends them. */
function richConfigOptions() {
  const select = (id, name, category, current, values) => ({
    id,
    name,
    category,
    type: 'select',
    currentValue: current,
    options: values.map(([value, label, description]) => ({
      value,
      name: label,
      ...(description ? { description } : {}),
    })),
  });
  // Shaped like claude-agent-acp's: the model with a sentence each, the effort, the agent's own mode.
  return [
    select('model', 'Model', 'model', 'opus-4-8', [
      ['opus-4-8', 'Opus 4.8', 'Most capable, for complex work'],
      ['sonnet-4-6', 'Sonnet 4.6', 'Balanced, for everyday tasks'],
      ['haiku-4-5', 'Haiku 4.5', 'Fastest, for quick answers'],
    ]),
    select('effort', 'Effort', 'thought_level', 'medium', [
      ['low', 'Low', 'Quick, little thinking'],
      ['medium', 'Medium', 'Balanced'],
      ['high', 'High', 'Thinks longer before it answers'],
      ['xhigh', 'Extra high', 'Maximum thinking'],
    ]),
    select('mode', 'Agent mode', 'mode', 'default', [
      ['default', 'Default', 'Asks before it changes anything'],
      ['acceptEdits', 'Accept edits', 'Edits files without asking'],
      ['plan', 'Plan', 'Plans only, changes nothing'],
    ]),
    {
      id: 'ultracode',
      name: 'Ultracode',
      description: 'Longer, deeper code runs',
      type: 'boolean',
      currentValue: false,
    },
    { id: 'fast', name: 'Fast mode', type: 'boolean', currentValue: false },
  ];
}
