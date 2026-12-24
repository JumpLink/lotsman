# Lotsman on a server

A Linux server without a screen can run your sessions. You see them on your PC and phone like those of any other
device: you start new ones there, read along, and answer the questions their agents ask. The server needs no desktop,
no login screen and no keyring. You only need SSH to set it up.

You need Lotsman newer than 0.8.0, on the server and on the device you pair with it.

## Install

The packages on the release page contain the window too, and ask for GTK. Debian 13 cannot install the `.deb`: its GTK
and GJS are older than the window needs. The command line runs there, so unpack the package into your home directory
instead. Do all of this as the user the agents are to work as, not as root.

**Debian 13** (`amd64`, or `arm64` with the other file):

```sh
sudo apt install --no-install-recommends gjs gir1.2-soup-3.0
dpkg-deb -x lotsman-app_<version>-1_amd64.deb ~/lotsman-unpacked
```

**Fedora:**

```sh
sudo dnf install --setopt=install_weak_deps=False gjs libsoup3 cpio
mkdir -p ~/lotsman-unpacked
rpm2cpio lotsman-app-<version>-1.x86_64.rpm | (cd ~/lotsman-unpacked && cpio -idm)
```

Then, on both:

```sh
mkdir -p ~/.local && cp -r ~/lotsman-unpacked/usr/. ~/.local/ && rm -r ~/lotsman-unpacked
~/.local/bin/lotsman --version
```

On Fedora this is 30 small packages and no GTK. Debian's own `gjs` package brings GTK 3 with it; nothing uses it.

Now install an agent and sign in to it, as you would in any terminal: see [Claude Code](claude-code.md), [Pi](pi.md),
or the opencode releases. `lotsman agents` shows which ones Lotsman finds. `lotsman auth --agent <id>` starts the
agent's own login. Do not copy a login from another computer.

## Run it as a service

`lotsman listen` is the process that runs the sessions and talks to your devices. Give it a fixed port, 47700 here, so
that your devices find it again after a restart:

```sh
mkdir -p ~/.config/systemd/user
cat > ~/.config/systemd/user/lotsman-listen.service <<'UNIT'
[Unit]
Description=lotsman listen: sessions for the paired devices

[Service]
ExecStart=%h/.local/bin/lotsman listen --quiet --device-port 47700
Restart=on-failure
RestartSec=30
UMask=0077

[Install]
WantedBy=default.target
UNIT
sudo loginctl enable-linger "$USER"
systemctl --user daemon-reload
systemctl --user enable --now lotsman-listen
journalctl --user -u lotsman-listen
```

`enable-linger` is what starts the service at boot and keeps it running when you log out. The journal should say
`devices: listening on port 47700 for paired devices`. It needs no `users.json` and no `profiles.json`; those are for
[tasks](tasks.md).

Debian 13 also logs one warning about `GLib.unix_signal_add` at each start. It is harmless.

## Open one port

Your devices connect to the server on **TCP 47700**. Open that one, better only for your VPN if you have one:

```sh
sudo ufw allow 47700/tcp                                                         # Debian with ufw
sudo firewall-cmd --permanent --add-port=47700/tcp && sudo firewall-cmd --reload # Fedora
```

A connection from a device that is not paired is closed before anything is read. Lotsman listens on every IPv4 address
of the server, so the firewall decides who can reach it. It does not listen on IPv6. UDP 47616 is how devices find each
other within one network; a server elsewhere does not need it, leave it closed.

## Pair

Pairing uses a port of its own for up to five minutes. **From a PC, use an SSH tunnel**, and that port stays closed to
everyone else. On the PC:

```sh
ssh -t -L 47701:127.0.0.1:47701 you@server.example \
  '~/.local/bin/lotsman devices pair --port 47701 --address 127.0.0.1 --address server.example'
```

`server.example` is the name or IPv4 address your devices reach the server at, a VPN address for example. Copy the line
that starts with `gjsify-peer:` and, while the command still waits, pass it on in a second terminal of the PC:

```sh
lotsman devices pair 'gjsify-peer:1?…'
```

or paste it in *Preferences → Devices*. The PC connects within a few seconds. The server's journal says
`<your PC>: connected`.

**From a phone** there is no tunnel. Open TCP 47701 for these minutes, run
`lotsman devices pair --port 47701 --address server.example` on the server over SSH, and scan the code the terminal
shows. Make the terminal at least 75 columns wide, or only the text appears. Close the port afterwards.

A device paired before, or one whose server moved, does not pair again. Tell it the address, on that device:

```sh
lotsman devices address <server> server.example:47700
```

## Rights

Pairing gives each side every right on the other. That is right for your PC on the server. The other way round, think
about it: whoever breaks into the server could then read and start sessions on your PC. Take the rights away there; the
server's sessions and questions still arrive. **On the PC:**

```sh
lotsman devices deny <server> all
```

On the server, `lotsman devices list` shows the paired devices, `lotsman devices deny <device> start` takes one right
away, and `lotsman devices revoke <device>` refuses a lost device from then on. All of it applies within seconds.

## Update

Unpack the new package over the old files as in [Install](#install), then:

```sh
systemctl --user restart lotsman-listen
```

A restart cuts off what is running. Half a minute later the server asks once on your paired devices whether the
sessions it names are to go on. A yes continues them, each asking before it acts. A no leaves them as they are; a
message to one, *go on* is enough, continues it later. A device needs the rights `view` and `grant` on the server to be
asked. You can also answer on the server: `lotsman questions`, then `lotsman answer <id> yes`.

## What is different without a screen

- Questions reach your paired devices. On the server, `lotsman questions` lists them and `lotsman answer <id> yes`
  answers one.
- MCP servers whose key is in the keyring, or that need a sign-in in the browser, are left out.
- There is no notification, no microphone and no window.

## When it does not connect

| You see | Do this |
|---|---|
| The service stops when you log out | `sudo loginctl enable-linger "$USER"` |
| `pairing failed: no answer to pair` | The server knows this device already: use `lotsman devices address`, not a new pairing |
| Paired, but never connected | Is TCP 47700 open, and does the service use `--device-port 47700`? |
| `no paired device`, or the sessions are not shown | `lotsman devices list` on the server: does your device have `view`? |

Everything else `listen` does is in [its own guide](listen.md).
