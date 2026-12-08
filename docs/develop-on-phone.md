# Develop Lotsman on the phone

How to work on Lotsman itself on a Debian arm64 phone (for example VibeOS on a OnePlus 6T), with
the released app installed next to a development build. For installing the released package and an
agent, see [Debian arm64 phone](debian-arm64.md).

## Check out and build

Clone the repository to a normal path under your home directory, for example
`~/Projects/lotsman`, and work there. The toolchain is gjsify; the conventions in
[conventions.md](conventions.md) apply (`gjsify install`, never `npm install`).

```sh
gjsify install
gjsify run build                          # the CLI bundle, app/dist/lotsman.gjs.mjs
gjsify run build:app:dev                  # the window, development profile
gjsify workspace lotsman-cli start:app:dev
```

`build:app:dev` builds "Lotsman (Dev)": id `eu.jumplink.Lotsman.Devel`, its own directories
(`~/.config/lotsman-devel`, and `lotsman-devel` under data, state and cache). It runs beside the
installed Lotsman instead of handing over to it, and it never reads or writes the installed app's
sessions. Copy `~/.config/lotsman/settings.json` to `~/.config/lotsman-devel/` to start with the
same agent. Details: [packaging](packaging.md#the-development-profile-lotsman-dev).

## A launcher for the Dev build

A user-level desktop entry starts the Dev build from the phone's app grid. Save it as
`~/.local/share/applications/eu.jumplink.Lotsman.Devel.desktop`, with your checkout in `Path`:

```ini
[Desktop Entry]
Name=Lotsman (Dev)
Comment=Lotsman built from the local checkout (development profile)
Path=/home/<user>/Projects/lotsman
Exec=gjsify run app/dist/lotsman-app-dev.gjs.mjs
Icon=eu.jumplink.Lotsman.Devel
StartupWMClass=eu.jumplink.Lotsman.Devel
Terminal=false
Type=Application
Categories=Development;GTK;
StartupNotify=true
X-Vibeos-Keyboard=fit
```

Desktop entries do not expand `~`, so write the absolute path in `Path`, and an absolute path to
`gjsify` in `Exec` if it is not on the session's `PATH` (for example `~/.local/bin/gjsify`, spelled
out). `StartupWMClass` has to match the app id, or the shell shows a second, generic icon.
`X-Vibeos-Keyboard=fit` makes VibeOS shrink the window above the on-screen keyboard instead of
sliding it up under it, so the composer and the end of the transcript stay in view; other shells
ignore the key. Rebuild
with `gjsify run build:app:dev` after a change; the entry always starts the newest bundle.

## Install the arm64 deb without dpkg

To try a released package without root, or to keep it out of the system, unpack the `.deb` into
`~/.local`:

```sh
mkdir -p /tmp/lotsman-deb && cd /tmp/lotsman-deb
ar x ~/Downloads/lotsman-app_<version>-1_arm64.deb
tar -xf data.tar.*                        # data.tar.xz or data.tar.zst
cp -r usr/* ~/.local/
```

The `lotsman` and `lotsman-app` launchers that `gjsify ship` writes find their libraries relative
to their own location, so they work from `~/.local/bin` without exporting anything. What still
points at `/usr` is the desktop entry: edit
`~/.local/share/applications/eu.jumplink.Lotsman.desktop` and set `Exec` to the absolute path of
`~/.local/bin/lotsman-app`; if the entry has a `Path` line, point it at a directory that exists or
remove it. Then refresh the launcher cache with `update-desktop-database ~/.local/share/applications`.

Remove it by deleting the files you copied; there is no package record, so `apt` does not know about
it. Prefer `sudo apt install ./lotsman-app_<version>-1_arm64.deb` when you can.

## Speech models

The speech recogniser and the voice activity detector load their models from gjsify's shared model
cache, `~/.cache/gjsify/models`. The files are large, immutable downloads that hold no user data,
and both the installed app and the Dev build use the same cache, so a model is fetched once.
Under `speech/` each model has its own directory; `silero-v5` is the Silero VAD that ends a turn
after a stretch of quiet (see [speech recognition](voice/spracherkennung.md)). Do not copy models
into the repository, and do not delete the cache to "reset" the Dev build: its state is in
`~/.config/lotsman-devel` and the other `lotsman-devel` directories.

## Let an agent work on Lotsman through Lotsman

When the agent you talk to through Lotsman edits Lotsman, two tools in Lotsman's own MCP server close
the loop ([ADR 0014](adr/0014-agent-control-of-lotsman.md)):

- `lotsman_screenshot` returns a PNG of the main window, so the agent sees the change it made.
- `lotsman_restart` saves the state, starts the rebuilt copy detached and quits; the new copy
  reopens the same session and sends one automatic turn naming its version. The Dev build restarts
  **without asking**; the installed app asks a person first.

Run the agent from the Dev build for this loop. The agent has no other control over its own window:
no keys, no clicks, and no way to answer its own permission prompts. That limit is deliberate
(ADR 0014, "The self-approval rule"). A restart needs the bundle to be rebuilt first, so the cycle
is: the agent changes code, runs `gjsify run build:app:dev`, then calls `lotsman_restart`.
