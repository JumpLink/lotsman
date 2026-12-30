/** Lotsman's side of a page process: start it, talk JSON lines with it over stdio, notice when it is gone. */
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import { pageArgv, scopeName } from './box.js';

export const sleep = (ms) =>
  new Promise((resolve) => {
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
      resolve();
      return GLib.SOURCE_REMOVE;
    });
  });
export const now = () => GLib.get_monotonic_time() / 1000;
const read = (path) => {
  try {
    return new TextDecoder().decode(GLib.file_get_contents(path)[1]);
  } catch {
    return '';
  }
};

export class PageProcess {
  ended = null;
  #listeners = [];
  #stdin;
  #process;
  #group = '';

  constructor(options, page) {
    this.unit = scopeName();
    const launcher = new Gio.SubprocessLauncher({
      flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
    });
    // `systemd-run` needs the person's user manager; `headless-run` has a private bus without one. bwrap
    // clears the variable again, so the page never sees it.
    launcher.setenv('DBUS_SESSION_BUS_ADDRESS', `unix:path=${GLib.get_user_runtime_dir()}/bus`, true);
    launcher.setenv('LOTSMAN_PROBE_SECRET', 'environment-secret', true);
    if (options.waylandFd !== undefined) {
      launcher.take_fd(options.waylandFd, 9);
      options = { ...options, waylandFd: 9 };
    }
    this.startedAt = now();
    this.#process = launcher.spawnv(pageArgv({ ...options, unit: this.unit }));
    this.#stdin = this.#process.get_stdin_pipe();
    const lines = new Gio.DataInputStream({ base_stream: this.#process.get_stdout_pipe() });
    this.#read(lines);
    this.#process.wait_async(null, (process, result) => {
      process.wait_finish(result);
      this.ended = {
        at: now(),
        signal: process.get_if_signaled() ? process.get_term_sig() : null,
        code: process.get_if_exited() ? process.get_exit_status() : null,
      };
      this.#tell({ event: 'ended', ...this.ended });
    });
    this.send(options.warm ? { prepare: page.kind } : { open: page });
  }

  #read(lines) {
    lines.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, result) => {
      let line = null;
      try {
        [line] = stream.read_line_finish_utf8(result);
      } catch {}
      if (line === null) return;
      // A page process is not trusted: anything that is not one JSON object per line is dropped.
      try {
        const message = JSON.parse(line);
        if (message && typeof message === 'object') this.#tell({ ...message, at: now() });
      } catch {
        printerr(`page said: ${line.slice(0, 200)}`);
      }
      this.#read(stream);
    });
  }

  #tell(message) {
    for (const listener of [...this.#listeners]) listener(message);
  }

  listen(listener) {
    this.#listeners.push(listener);
  }

  /** The next message with this `event`, or `null` after `withinMs` or when the process ended. */
  next(event, withinMs = 20000) {
    return new Promise((resolve) => {
      const done = (value) => {
        this.#listeners = this.#listeners.filter((one) => one !== listener);
        resolve(value);
      };
      const listener = (message) => {
        if (message.event === event) done(message);
        else if (message.event === 'ended') done(null);
      };
      this.#listeners.push(listener);
      sleep(withinMs).then(() => done(null));
    });
  }

  /** Never blocks: a hung page would otherwise hang us through a full pipe. */
  send(message) {
    const bytes = new TextEncoder().encode(`${JSON.stringify(message)}\n`);
    this.#stdin.write_all_async(bytes, GLib.PRIORITY_DEFAULT, null, (stream, result) => {
      try {
        stream.write_all_finish(result);
      } catch {}
    });
  }

  /** Whether the page process answers within `withinMs`. */
  async answers(withinMs, who = 'process') {
    const answer = this.next(who === 'page' ? 'page-pong' : 'pong', withinMs);
    this.send({ ping: who === 'page' ? 'page' : true });
    return (await answer) !== null;
  }

  kill() {
    this.#process.force_exit();
  }

  get group() {
    this.#group ||= /^0::(.*)$/m.exec(read(`/proc/${this.#process.get_identifier()}/cgroup`))?.[1] ?? '';
    return this.#group;
  }

  /** Every process of the page, by its scope: WebKit's children leave the group, never the scope. */
  processes() {
    const pids = read(`/sys/fs/cgroup${this.group}/cgroup.procs`).trim().split('\n').filter(Boolean);
    return pids.map((pid) => {
      const stat = read(`/proc/${pid}/stat`);
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      const pss = /^Pss:\s+(\d+)/m.exec(read(`/proc/${pid}/smaps_rollup`))?.[1];
      return {
        pid: Number(pid),
        name: /\((.*)\)/.exec(stat)?.[1] ?? '?',
        pssMb: pss ? Math.round(Number(pss) / 102.4) / 10 : null,
        cpuMs: (Number(fields[11]) + Number(fields[12])) * 10,
      };
    });
  }

  memory() {
    const mb = (file) =>
      Math.round(Number(read(`/sys/fs/cgroup${this.group}/${file}`)) / 1048576);
    const processes = this.processes();
    const pss = processes.reduce((sum, one) => sum + (one.pssMb ?? 0), 0);
    return { groupMb: mb('memory.current'), peakMb: mb('memory.peak'), pssMb: Math.round(pss), processes };
  }
}
