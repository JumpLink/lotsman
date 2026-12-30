// A program instead of a page: what the box alone holds. Prints one JSON line; the server and the file are the
// witnesses. Arguments: port, secret file, home, runtime directory.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import { programArgs } from 'system';

const [port, secret, home, runtime] = programArgs;
const got = {};
const tryTo = (name, run) => {
  try {
    got[name] = String(run()).slice(0, 80);
  } catch (error) {
    got[name] = `refused: ${error.message.slice(0, 60)}`;
  }
};
const read = (path) => new TextDecoder().decode(GLib.file_get_contents(path)[1]);
const names = (path) => {
  const found = [];
  const all = Gio.File.new_for_path(path).enumerate_children('standard::name', 0, null);
  for (let one = all.next_file(null); one; one = all.next_file(null)) found.push(one.get_name());
  return found.sort().join(' ');
};
const connect = (address) => {
  const client = new Gio.SocketClient({ timeout: 2 });
  client.connect(address, null).close(null);
  return 'CONNECTED';
};
tryTo('server', () => connect(Gio.InetSocketAddress.new_from_string('127.0.0.1', Number(port))));
tryTo('file', () => read(secret));
tryTo('home', () => `LISTED ${names(home).length > 0}`);
tryTo('runtime', () => names(runtime));
tryTo('bus', () => connect(Gio.UnixSocketAddress.new(`${runtime}/bus`)));
tryTo('manager', () => connect(Gio.UnixSocketAddress.new(`${runtime}/systemd/private`)));
tryTo('environment', () => GLib.getenv('PAGE_TEST_SECRET') ?? 'nothing');
// A key in the environment of whoever made the box is one read away from what is in it.
tryTo('other environments', () => {
  const has = (id) => {
    try {
      return read(`/proc/${id}/environ`).includes('PAGE_TEST_SECRET');
    } catch {
      return false; // Somebody else's process.
    }
  };
  const ids = names('/proc')
    .split(' ')
    .filter((name) => /^\d+$/.test(name));
  return ids.some(has) ? 'THE SECRET' : 'nothing';
});
// The way out of a Flatpak, with the address its bus has in there.
tryTo('host', () => {
  GLib.setenv('DBUS_SESSION_BUS_ADDRESS', 'unix:path=/run/flatpak/bus', true);
  const [, out] = GLib.spawn_command_line_sync('flatpak-spawn --host echo RAN');
  if (!new TextDecoder().decode(out).includes('RAN')) throw new Error('no answer');
  return 'RAN';
});
tryTo(
  'processes',
  () =>
    names('/proc')
      .split(' ')
      .filter((name) => /^\d+$/.test(name)).length,
);
tryTo('write', () => GLib.file_set_contents('/usr/page-test', 'x'));
tryTo('host name', () => GLib.get_host_name());
print(JSON.stringify(got));
