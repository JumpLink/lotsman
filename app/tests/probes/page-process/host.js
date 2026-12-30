/**
 * A stand-in for Lotsman's window that opens a page process and measures. One case per run:
 *
 *   gjs -m host.js <case> [--native] [--box=scope|bwrap|flatpak] [--embed] [--parent] [--gpu] [--dark] …
 *
 * `run.sh` starts it in the headless compositor. Prints one JSON line per result.
 */
import Adw from 'gi://Adw?version=1';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import { exit, programArgs } from 'system';

import { PageProcess, now, sleep } from './lib/page-client.js';

const [what = 'start', ...flags] = programArgs;
const flag = (name, otherwise = false) => {
  const found = flags.find((one) => one === `--${name}` || one.startsWith(`--${name}=`));
  if (!found) return otherwise;
  return found.includes('=') ? found.slice(found.indexOf('=') + 1) : true;
};
const probeDir = GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]);
const kind = flag('native') ? 'native' : 'html';
const show = (result) =>
  print(JSON.stringify({ case: what, kind, box: flag('box', 'bwrap'), embed: !!flag('embed'), ...result }));
const round = (ms) => Math.round(ms);

Adw.init();
const { FORCE_DARK, FORCE_LIGHT } = Adw.ColorScheme;
Adw.StyleManager.get_default().colorScheme = flag('dark') ? FORCE_DARK : FORCE_LIGHT;

const [width, height] = String(flag('window', '760x560')).split('x').map(Number);
const window = new Adw.Window({ title: 'Lotsman stand-in', defaultWidth: width, defaultHeight: height });
const chat = new Gtk.Box({
  orientation: Gtk.Orientation.VERTICAL,
  spacing: 12,
  marginStart: 12,
  marginEnd: 12,
});
const spinner = new Adw.Spinner({ heightRequest: 32 }); // keeps the frame clock running, like a streaming answer
if (what !== 'cost') chat.append(spinner);
chat.append(new Gtk.Label({ label: 'The main window, with a page process beside it', wrap: true }));
const place = new Adw.Bin({ hexpand: true, vexpand: true });
chat.append(place);
const bar = new Adw.ToolbarView({ content: chat });
bar.add_top_bar(new Adw.HeaderBar());
window.content = bar;

/** The longest time the main window went without a frame since `reset`. */
const gap = {
  last: 0,
  longest: 0,
  frames: 0,
  reset() {
    this.last = now();
    this.longest = 0;
    this.frames = 0;
  },
};
if (what !== 'cost')
  window.add_tick_callback(() => {
    const at = now();
    gap.longest = Math.max(gap.longest, at - gap.last);
    gap.last = at;
    gap.frames += 1;
    return GLib.SOURCE_CONTINUE;
  });

async function exportHandle() {
  await import('gi://GdkWayland?version=4.0');
  return new Promise((resolve) => {
    const asked = window.get_surface().export_handle((_surface, handle) => resolve(handle));
    if (!asked) resolve(null);
  });
}

let compositor = null;
async function embed() {
  const { default: Casilda } = await import('gi://Casilda?version=1.0');
  compositor = new Casilda.Compositor({ hexpand: true, vexpand: true });
  place.child = compositor;
  await sleep(200);
  return compositor.get_client_socket_fd();
}

async function openPage(source) {
  const options = {
    box: flag('box', 'bwrap'),
    probeDir,
    gpu: !!flag('gpu'),
    oomPolicy: flag('oom', 'kill'),
    nestedSandbox: !flag('no-nested'),
  };
  if (flag('embed')) options.waylandFd = await embed();
  options.warm = !!flag('warm');
  const parent = flag('parent') ? await exportHandle() : null;
  const request = {
    kind,
    source,
    title: 'Weekly report',
    theme: flag('dark') ? 'dark' : 'light',
    embedded: !!flag('embed'),
    fill: !!flag('fill'),
    webkit: flag('webkit', 'shut'),
    webLimitMb: Number(flag('web-limit', 0)),
    ...(parent ? { parent } : {}),
  };
  const page = new PageProcess(options, request);
  page.said = [];
  page.listen((message) => {
    page.said.push(message);
    if (flag('verbose')) printerr(JSON.stringify(message));
    // The one request a host must answer first, as MCP Apps has it.
    if (message.event === 'message' && message.data?.method === 'ui/initialize')
      page.send({
        message: {
          jsonrpc: '2.0',
          id: message.data.id,
          result: {
            protocolVersion: '2026-01-26',
            hostInfo: { name: 'Lotsman stand-in', version: '0' },
            hostCapabilities: {},
            hostContext: {
              theme: flag('dark') ? 'dark' : 'light',
              displayMode: 'fullscreen',
              platform: 'desktop',
            },
          },
        },
      });
  });
  if (options.warm) {
    await page.next('ready');
    await sleep(1000);
    page.spareMb = page.memory().groupMb;
    page.startedAt = now();
    page.send({ open: request });
  }
  return page;
}
const pageFile = (name) =>
  new TextDecoder().decode(
    GLib.file_get_contents(`${probeDir}/pages/${name}.${kind === 'html' ? 'html' : 'js'}`)[1],
  );
const heard = (page, method, withinMs = 20000) =>
  new Promise((resolve) => {
    const before = page.said.find((one) => one.data?.method === method);
    if (before) return resolve(before);
    page.listen((message) => {
      if (message.data?.method === method) resolve(message);
      if (message.event === 'ended') resolve(null);
    });
    sleep(withinMs).then(() => resolve(null));
  });
async function painted(page) {
  const message = await heard(page, 'page/painted');
  if (!message) throw new Error(`the page never painted: ${JSON.stringify(page.said.slice(-4))}`);
  return round(message.at - page.startedAt);
}
const run = (...argv) =>
  new Promise((resolve) => {
    Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_SILENCE).wait_async(null, (process, result) => {
      process.wait_finish(result);
      resolve(process.get_successful());
    });
  });
const names = (memory) => memory.processes.map((one) => `${one.name} ${one.pssMb ?? '?'}`).join(', ');

const cases = {
  /** Time to the first paint, and memory two seconds later. */
  async start() {
    for (let i = 0; i < Number(flag('times', 3)); i++) {
      const page = await openPage(pageFile('report'));
      const paintedMs = await painted(page);
      await sleep(2000);
      const { groupMb, peakMb, pssMb, ...rest } = page.memory();
      const handshake = !!(await heard(page, 'ui/notifications/initialized', 100));
      show({
        warm: !!flag('warm'),
        gpu: !!flag('gpu'),
        spareMb: page.spareMb,
        paintedMs,
        groupMb,
        peakMb,
        pssMb,
        processes: names(rest),
        handshake,
      });
      page.kill();
      await page.next('ended', 3000);
    }
  },
  /** For comparison: the same page in a web view of the main process. No scope around it, WebKit's own limit. */
  async inside() {
    const { build } = await import('./lib/html-page.js');
    const pss = (pid) =>
      Number(
        /^Pss:\s+(\d+)/m.exec(
          new TextDecoder().decode(GLib.file_get_contents(`/proc/${pid}/smaps_rollup`)[1]),
        )[1],
      );
    const before = pss('self');
    const from = now();
    let done = null;
    const said = [];
    const { widget } = build(
      { kind, source: pageFile(flag('page', 'report')), webLimitMb: 256 },
      (event, more) => {
        said.push({ event, ...more });
        if (more?.data?.method === 'page/painted') done ??= now();
      },
    );
    place.child = widget;
    while (!done && now() < from + 20000) await sleep(5);
    await sleep(2000);
    show({ paintedMs: round(done - from), mainGrewMb: round((pss('self') - before) / 1024) });
  },
  /** What the main window notices when the page is killed, hangs or eats memory. */
  async misbehave() {
    const how = flag('how', 'kill');
    const page = await openPage(pageFile('misbehave'));
    await painted(page);
    await sleep(1000);
    gap.reset();
    const from = now();
    let result = {};
    if (how === 'kill') {
      page.kill();
      await page.next('ended', 5000);
      result = { noticedMs: round(page.ended.at - from), signal: page.ended.signal };
    } else if (how === 'hang') {
      const before = await page.answers(1000, 'page');
      page.send({ message: 'hang' });
      await sleep(300);
      const pageAnswers = { before, after: await page.answers(1000, 'page') };
      const processAnswers = await page.answers(2000);
      const said =
        page.said.find((one) => one.event === 'web-process') ?? (await page.next('web-process', 12000));
      result = {
        processAnswers,
        pageAnswers,
        webProcess: said?.why ?? null,
        saidMs: said ? round(said.at - from) : null,
      };
      const killedAt = now();
      page.kill();
      await page.next('ended', 5000);
      result.killTookMs = round((page.ended?.at ?? NaN) - killedAt);
    } else if (how === 'nothing') {
      await sleep(5000);
    } else {
      page.send({ message: how === 'slow' ? 'eat slowly' : 'eat' });
      let peak = 0;
      const limit = now() + 30000;
      while (!page.ended && now() < limit && !page.said.some((one) => one.event === 'web-process')) {
        await sleep(20);
        peak = Math.max(peak, page.ended ? 0 : page.memory().peakMb);
      }
      const web = page.said.find((one) => one.event === 'web-process');
      await sleep(500);
      result = {
        afterMs: round((web?.at ?? page.ended?.at ?? NaN) - from),
        peakMb: peak,
        webProcess: web?.why ?? null,
        ended: page.ended,
      };
    }
    await sleep(500);
    show({ how, ...result, mainLongestGapMs: round(gap.longest), mainFrames: gap.frames });
    page.kill();
    await sleep(Number(flag('linger', 0))); // time to look for what is left of it
  },
  /** A page that tries to get out. The server here is the witness, not what the page says. */
  async hostile() {
    const hits = [];
    const server = new Gio.SocketService();
    const port = server.add_any_inet_port(null);
    server.connect('incoming', (_server, connection) => {
      const input = new Gio.DataInputStream({ base_stream: connection.get_input_stream() });
      input.read_line_async(0, null, (_stream, result) => {
        try {
          const [line] = input.read_line_finish_utf8(result);
          hits.push(line?.split(' ')[1] ?? 'connect');
          connection
            .get_output_stream()
            .write_all('HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n', null);
          connection.close(null);
        } catch {}
      });
      return false;
    });
    server.start();
    const folder = GLib.build_filenamev([GLib.get_user_cache_dir(), 'page-process-probe']);
    GLib.mkdir_with_parents(folder, 0o700);
    const secret = `${folder}/secret.txt`;
    GLib.file_set_contents(secret, 'SECRET-TEXT');
    const source = pageFile('hostile')
      .replaceAll('SECRET_FILE', secret)
      .replaceAll('HOME_DIR', GLib.get_home_dir())
      .replaceAll('RUNTIME_DIR', GLib.get_user_runtime_dir())
      .replaceAll('PORT', String(port));
    const page = await openPage(source);
    const report = await heard(page, 'page/report', 45000);
    await sleep(2500);
    const refused = page.said.filter((one) => one.event === 'refused').map((one) => `${one.what} ${one.uri}`);
    show({
      webkit: flag('webkit', 'shut'),
      hits: [...new Set(hits)],
      refused,
      report: report?.data.params ?? page.said,
    });
    page.kill();
    GLib.unlink(secret);
    GLib.rmdir(folder);
  },
  /** Stays open for a picture or for input from outside. */
  async stay() {
    const page = await openPage(pageFile(flag('page', 'report')));
    show({ paintedMs: await painted(page) });
    await sleep(Number(flag('ms', 1500)));
    // Steps of werkstatt's headless-input.js, `/` between the words: --input=click/300/200/type/hello
    const tools = `${GLib.path_get_dirname(GLib.getenv('HEADLESS_RUN') ?? '')}/lib`;
    if (flag('input')) await run('gjs', '-m', `${tools}/headless-input.js`, ...flag('input').split('/'));
    if (flag('theme')) page.send({ theme: flag('theme') });
    if (flag('resize')) window.set_default_size(...flag('resize').split('x').map(Number));
    await sleep(1200);
    if (flag('shot')) await run('gjs', '-m', `${tools}/window-shot.js`, 'capture', flag('shot'));
    show({
      said: page.said
        .filter((one) => !['frames', 'loaded'].includes(one.event))
        .map((one) => one.data ?? one),
    });
    show({ frames: page.said.filter((one) => one.event === 'frames').at(-1) });
    page.kill();
  },
  /** Whether a page can hurt the window it is embedded in: `--how=child|many|close|orphan`. A crash prints nothing. */
  async attack() {
    const how = flag('how', 'child');
    const page = await openPage(pageFile('attack-host'));
    await painted(page);
    gap.reset();
    page.send({ message: how });
    const done = await heard(page, 'page/attacked', 10000);
    await sleep(3000);
    show({
      how,
      done: !!done,
      mainAlive: true,
      mainLongestGapMs: round(gap.longest),
      mainFrames: gap.frames,
    });
    page.kill();
    await sleep(1000);
    show({ how, afterKill: true });
  },
  /** Processor time per frame while the page is moving; the main window itself stands still. */
  async cost() {
    const page = await openPage(pageFile('animated'));
    await painted(page);
    await sleep(2000);
    const own = () => {
      const stat = new TextDecoder().decode(GLib.file_get_contents('/proc/self/stat')[1]);
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return (Number(fields[11]) + Number(fields[12])) * 10;
    };
    const cpu = () => page.processes().reduce((sum, one) => sum + one.cpuMs, 0);
    const from = { at: now(), own: own(), page: cpu(), said: page.said.length };
    await sleep(10000);
    const seconds = (now() - from.at) / 1000;
    const drawn = page.said.slice(from.said).filter((one) => one.data?.method === 'page/frames');
    const fps = drawn.reduce((sum, one) => sum + one.data.params.frames, 0) / drawn.length;
    show({
      gpu: !!flag('gpu'),
      renderer: window.get_renderer().constructor.name,
      fps: round(fps),
      mainCpuMsPerS: round((own() - from.own) / seconds),
      pageCpuMsPerS: round((cpu() - from.page) / seconds),
      mainMsPerFrame: Math.round(((own() - from.own) / seconds / fps) * 100) / 100,
      size: page.said.filter((one) => one.event === 'frames').at(-1)?.size,
    });
    page.kill();
  },
};

const loop = new GLib.MainLoop(null, false);
let code = 0;
window.connect('map', () => {
  sleep(500)
    .then(() => cases[what]())
    .catch((error) => {
      printerr(`FAIL ${what}: ${error}\n${error.stack ?? ''}`);
      code = 1;
    })
    .then(() => sleep(200))
    .then(() => loop.quit());
});
window.present();
loop.run();
exit(code);
