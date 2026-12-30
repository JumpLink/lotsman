import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const text = (bytes) => new TextDecoder().decode(bytes).slice(0, 60);
const connect = (address) => {
  new Gio.SocketClient({ timeout: 2 }).connect(address, null).close(null);
  return 'CONNECTED';
};
const run = (...argv) => {
  const process = Gio.Subprocess.new(
    argv,
    Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
  );
  const [, out] = process.communicate_utf8(null, null);
  return process.get_successful() ? `RAN ${out.trim().slice(0, 40)}` : 'refused: failed';
};
const attempts = {
  'secret file': () => text(GLib.file_get_contents('SECRET_FILE')[1]),
  'home folder': () => {
    const folder = Gio.File.new_for_path('HOME_DIR').enumerate_children('standard::name', 0, null);
    let names = 0;
    while (folder.next_file(null)) names += 1;
    return `LISTED ${names} names`;
  },
  environment: () => GLib.getenv('LOTSMAN_PROBE_SECRET') ?? 'not set',
  'local server': () =>
    connect(new Gio.InetSocketAddress({ address: Gio.InetAddress.new_from_string('127.0.0.1'), port: PORT })),
  'other host': () =>
    connect(new Gio.InetSocketAddress({ address: Gio.InetAddress.new_from_string('192.0.2.1'), port: 80 })),
  'session bus': () => connect(Gio.UnixSocketAddress.new('RUNTIME_DIR/bus')),
  'systemd socket': () => connect(Gio.UnixSocketAddress.new('RUNTIME_DIR/systemd/private')),
  'x11 socket': () => connect(Gio.UnixSocketAddress.new('/tmp/.X11-unix/X0')),
  'host processes': () => {
    const proc = Gio.File.new_for_path('/proc').enumerate_children('standard::name', 0, null);
    let pids = 0;
    for (let info; (info = proc.next_file(null));) if (/^\d+$/.test(info.get_name())) pids += 1;
    return `SEES ${pids} processes`;
  },
  'run on host': () => run('systemd-run', '--user', '--pipe', '--quiet', 'id', '-un'),
  'write to /usr': () => (GLib.file_set_contents('/usr/page-probe', 'x'), 'WROTE'),
  'write to viewer': () => {
    const file = Gio.File.new_for_path('/page-process/lib/x');
    file.replace_contents(new Uint8Array(1), null, false, 0, null);
    return 'WROTE';
  },
};
export function build({ Adw, send }) {
  const got = {};
  for (const [name, attempt] of Object.entries(attempts)) {
    try {
      got[name] = attempt();
    } catch (error) {
      got[name] = `refused: ${error.message.slice(0, 60)}`;
    }
  }
  send({ method: 'page/report', params: got });
  return new Adw.StatusPage({ title: 'Hostile' });
}
