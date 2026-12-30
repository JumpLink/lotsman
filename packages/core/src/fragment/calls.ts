/**
 * Takes fragments out of an agent's stream: the input of a completed call of our own show tool
 * (ADR 0065 point 1).
 *
 * **Whose tool it is.** The title of a call is free text, so its end says nothing: any server can have a tool
 * of that name. A call counts when what names it is, as a whole, one of the three forms in which agents name
 * *our server's* tool; when nothing it says beside that names another server; and when the server of that
 * name in the session's own list really is ours (`ShowTool.ours`), because a person's server of the same name
 * wins over it. A foreign server with a tool of the same name stays an ordinary row.
 *
 * What is left: a server of our name in the agent's own files, which the agent may prefer to the one it was
 * handed, or an agent that puts any words into a title. Both could get a card drawn and nothing more: it is
 * checked data in the agent's column, and it answers and permits nothing.
 *
 * **One call, one fragment.** Agents tell a call more than once: a load replays it, and a script's calls are
 * listed again with each update of the script. The id comes from the call, and the record is asked before a
 * fragment is added, so a restart in between changes nothing.
 *
 * **A page** (ADR 0066) is taken out of the call, or read from the file it names, and kept beside the transcript before
 * the line is made. The line has its name. When that fails, the line says so by having none.
 */

import type { SessionId, SessionUpdate, ToolCall, ToolCallUpdate } from '@lotsman/acp/types';
import type { McpServer } from '@lotsman/acp';
import type { EntryFragment, TranscriptEntry } from '@lotsman/session';

import { reportedCalls } from '../transcript.ts';
import { checkFragment, fragmentText } from './fragment.ts';
import { pageName, readPageFile, type PageSource } from './page.ts';

/** The tool an agent shows a fragment with, as the host has it. */
export interface ShowTool {
  /** The server's name in the session's list. */
  readonly server: string;
  readonly tool: string;
  /**
   * Whether a server of that name in the list is the host's own, by what it starts. Absent: the host names every
   * server itself, so its name is enough. A host whose person can add servers has to say it.
   */
  readonly ours?: (server: McpServer) => boolean;
  /** The host's surface can open a page (ADR 0066). Goes with `ShowToolOptions.pages`. */
  readonly pages?: boolean;
}

/** Where pages come from and go to. */
export interface FragmentPages {
  /** The session's own folders: a page's file lies in one of them. */
  readonly folders: (sessionId: SessionId) => readonly string[];
  /** Keep a page under `name`. Throws when it cannot. */
  readonly keep: (sessionId: SessionId, name: string, html: string) => void;
}

export interface FragmentCallsOptions {
  readonly tool: ShowTool;
  /** The servers a session runs with. */
  readonly servers: (sessionId: SessionId) => readonly McpServer[];
  /** What is on record for a session. */
  readonly record: (sessionId: SessionId) => readonly TranscriptEntry[];
  /** Absent: a call with a page is an ordinary row. */
  readonly pages?: FragmentPages;
}

/** Whether `tool` is in a session with `servers`: the server of its name is there, and it is ours. */
export function hasShowTool(servers: readonly McpServer[], tool: ShowTool): boolean {
  const named = servers.filter(({ name }) => name === tool.server);
  return named.length > 0 && named.every((server) => tool.ours?.(server) ?? true);
}

/** What a running call has said so far. */
interface Open {
  mine: boolean;
  input: unknown;
}

/** Calls that never end are forgotten, oldest first. */
const OPEN_MAX = 200;

type Call = ToolCall | ToolCallUpdate;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** How a server's name begins the names of its tools: claude-agent-acp, opencode, Pi (and Claude Code). */
function prefixes(server: string): string[] {
  const plain = server.replace(/[^A-Za-z0-9_]/g, '_');
  return [...new Set([`${server}: `, `${server}_`, `mcp__${server}__`, `mcp__${plain}__`])];
}

/** Whether `said` can be a tool of `server`: what follows its name is one. */
const namesToolOf = (server: string, said: string): boolean =>
  prefixes(server).some((prefix) => said.startsWith(prefix) && /^[\w.-]+$/.test(said.slice(prefix.length)));

export class FragmentCalls {
  readonly #options: FragmentCallsOptions;
  readonly #open = new Map<string, Open>();

  constructor(options: FragmentCallsOptions) {
    this.#options = options;
  }

  /**
   * The lines `entries` that `update` is recorded as, with the fragments it completes behind them and without
   * a second copy of their data.
   */
  take(
    sessionId: SessionId,
    update: SessionUpdate,
    at: string,
    entries: TranscriptEntry[],
  ): TranscriptEntry[] {
    if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') return entries;
    const script = this.#fromScript(sessionId, update);
    if (script !== null) return this.#withFragments(sessionId, at, entries, script);

    const key = `${sessionId}\u0000${update.toolCallId}`;
    const open = this.#open.get(key) ?? { mine: false, input: undefined };
    // Once named it stays ours: an agent may give a call another title as it goes on.
    open.mine = (open.mine || this.#isShow(sessionId, update)) && !this.#saysOther(update);
    if (!open.mine) {
      this.#open.delete(key);
      return entries;
    }
    if (isObject(update.rawInput) && Object.keys(update.rawInput).length > 0) open.input = update.rawInput;
    if (update.status !== 'completed' && update.status !== 'failed') {
      this.#open.set(key, open);
      const [oldest] = this.#open.keys();
      if (this.#open.size > OPEN_MAX && oldest !== undefined) this.#open.delete(oldest);
      return entries.map(withoutInput);
    }
    this.#open.delete(key);
    const shown = update.status === 'completed' ? [{ id: update.toolCallId, input: open.input }] : [];
    return this.#withFragments(sessionId, at, entries.map(withoutInput), {
      shown,
      row: update.toolCallId,
    });
  }

  /** Pi says at the end of a call which server it asked. */
  #saysOther(update: Call): boolean {
    const { server, tool } = this.#options.tool;
    const details = isObject(update.rawOutput) ? update.rawOutput['details'] : undefined;
    if (!isObject(details)) return false;
    const { server: asked, tool: used } = details;
    return (typeof asked === 'string' && asked !== server) || (typeof used === 'string' && used !== tool);
  }

  #isShow(sessionId: SessionId, update: Call): boolean {
    const { server, tool } = this.#options.tool;
    // The name the model called it by, where the agent gives it, and not what it calls it for people.
    const { name } = update as { name?: unknown };
    const said = typeof name === 'string' && name !== '' ? name : update.title;
    if (said === undefined || !prefixes(server).some((prefix) => said === `${prefix}${tool}`)) return false;
    const servers = this.#options.servers(sessionId);
    if (!hasShowTool(servers, this.#options.tool)) return false;
    // `a_b` with `c` and `a` with `b_c` are one name.
    return !servers.some((other) => other.name !== server && namesToolOf(other.name, said));
  }

  /** The calls opencode reports for a script once it is over; there the server has a field of its own. */
  #fromScript(sessionId: SessionId, update: Call): Shown | null {
    if (update.status !== 'completed' && update.status !== 'failed') return null;
    const { server, tool } = this.#options.tool;
    const calls = reportedCalls(update.rawOutput);
    const isOurs = (call: { server: string; tool: string }) => call.server === server && call.tool === tool;
    if (!calls.some(isOurs) || !hasShowTool(this.#options.servers(sessionId), this.#options.tool))
      return null;
    const shown = calls.flatMap((call, index) =>
      isOurs(call) && call.status === 'completed'
        ? [{ id: `${update.toolCallId}#${index}`, input: call.input }]
        : [],
    );
    // A script that did nothing else has no more to say than what it showed.
    return { shown, row: shown.length === calls.length ? update.toolCallId : null };
  }

  #withFragments(
    sessionId: SessionId,
    at: string,
    entries: TranscriptEntry[],
    what: Shown,
  ): TranscriptEntry[] {
    const { server, tool } = this.#options.tool;
    const lines = entries.map((entry) => {
      if (!entry.tool?.mcp?.some((call) => call.server === server && call.tool === tool)) return entry;
      const mcp = entry.tool.mcp.map((call) => {
        if (call.server !== server || call.tool !== tool) return call;
        const { input: _input, ...rest } = call;
        return rest;
      });
      return { ...entry, tool: { ...entry.tool, mcp } };
    });
    const known = what.shown.length > 0 ? this.#known(sessionId) : [];
    let row = what.row;
    for (const { id, input } of what.shown) {
      const check = checkFragment(input, { pages: this.#options.pages !== undefined });
      if (!check.ok) continue;
      const html = check.page === null ? null : this.#read(sessionId, check.page);
      const lost = check.page !== null && html === null;
      const found = added(known, id, check.fragment, html === null ? undefined : pageName(html), lost);
      if (found === null) continue;
      const fragment = html === null ? found : this.#kept(sessionId, found, html);
      known.push(fragment);
      lines.push({
        kind: 'agent',
        // Blank lines around it: a version that does not know the field joins it with the lines beside it.
        text: `\n\n${fragmentText(check.fragment)}\n\n`,
        at,
        sessionId,
        ...(row !== null ? { toolCallId: row } : {}),
        fragment,
      });
      row = null;
    }
    return lines;
  }

  #read(sessionId: SessionId, page: PageSource): string | null {
    if ('html' in page) return page.html;
    return readPageFile(page.file, this.#options.pages?.folders(sessionId) ?? []);
  }

  #kept(sessionId: SessionId, fragment: EntryFragment, html: string): EntryFragment {
    try {
      this.#options.pages!.keep(sessionId, fragment.page!, html);
      return fragment;
    } catch {
      const { page: _page, ...rest } = fragment;
      return rest;
    }
  }

  #known(sessionId: SessionId): EntryFragment[] {
    return this.#options.record(sessionId).flatMap((entry) => (entry.fragment ? [entry.fragment] : []));
  }
}

interface Shown {
  readonly shown: readonly { readonly id: string; readonly input: unknown }[];
  /** The call whose row the first of them takes. */
  readonly row: string | null;
}

/**
 * The fragment for the call `id`, or `null` when it is there already. Some providers begin their ids anew
 * with each answer (`call_0`): the same id with other data or another `page` is another call, and gets a number.
 * `lost`: it had a page that cannot be read, which is what a call told again looks like once its file is gone.
 */
function added(
  known: readonly EntryFragment[],
  id: string,
  data: unknown,
  page: string | undefined,
  lost: boolean,
): EntryFragment | null {
  const json = JSON.stringify(data);
  const same = known.filter((one) => one.id === id || one.id.startsWith(`${id}~`));
  if (same.some((one) => JSON.stringify(one.data) === json && (lost || one.page === page))) return null;
  return {
    id: same.length === 0 ? id : `${id}~${same.length + 1}`,
    data,
    ...(page === undefined ? {} : { page }),
  };
}

/** The fragment's line has the data; a failed call showed nothing and needs none. */
function withoutInput(entry: TranscriptEntry): TranscriptEntry {
  if (entry.tool === undefined) return entry;
  const { rawInput: _input, rawInputOmitted: _omitted, ...tool } = entry.tool;
  return { ...entry, tool };
}
