# Lotsman on a Debian arm64 phone

How to run Lotsman on a phone with a plain Debian userland (GNOME Mobile style images, for
example VibeOS on a OnePlus 6T): aarch64, system GJS, no Flatpak.

## Install the package

Download `lotsman-app_<version>-1_arm64.deb` from the release page, then:

```sh
sudo apt install ./lotsman-app_<version>-1_arm64.deb
```

The package installs two commands: `lotsman-app` (the window) and `lotsman` (the command line).
It carries the arm64 native library for the HTTP bridge and sets `GI_TYPELIB_PATH` and
`LD_LIBRARY_PATH` itself, so nothing needs exporting.

Check it:

```sh
lotsman --version
lotsman --help
lotsman agents
```

`lotsman agents` lists which agent launchers Lotsman found. A fresh phone shows both as not found.

## Requirements

- GJS 1.82 or newer with GTK 4 and libadwaita 1.x from the distribution. `apt` pulls the `gir1.2-*`
  packages named in the package's `Depends`.
- `gjsify ship` prints a warning when the declared minimum GJS is newer than Debian stable ships. Read
  it before you lower the bound: a lower bound installs fine and fails at start-up on an old GJS.
- Speech recognition and reading aloud have arm64 builds: `@gjsify/sherpa-native-linux-arm64` and the
  `@gjsify/sherpa-tts-linux-arm64` helper. A checkout run (`gjsify install`, then the app) speaks on a
  OnePlus 6T. The `.deb` does not carry the helper yet: `gjsify ship` could not stage an executable
  plus its `espeak-ng-data/` tree until gjsify/gjsify#2803. After the bump, add to `gjsify.ship` in
  `app/package.json`: `"extraFiles": {"linux-arm64": {"lib/lotsman-app/sherpa-tts":
  "../node_modules/@gjsify/sherpa-tts-linux-arm64/prebuilds/linux-arm64"}}` (and the `linux-x64` twin).
  The app already looks for `sherpa-tts/gjsify-sherpa-tts` beside its bundle.

## Install an agent

Lotsman starts a coding agent as a subprocess. Install one:

- **opencode**: unpack the release archive for `linux-arm64` from the opencode releases and put the
  `opencode` binary on `PATH` (for example `~/.opencode/bin`). Lotsman starts it as `opencode acp`.
- **Claude Code**: install `claude`, then the ACP adapter:

  ```sh
  npm install -g @agentclientprotocol/claude-agent-acp
  ```

  See [the Claude Code adapter](claude-code.md) for the terms that apply.

Sign in with the agent's own flow (`opencode auth login`, or `claude` and its sign-in prompt). Lotsman
never asks for or stores the credentials; the agent keeps them in its own config directory.

## Run a development build next to the installed app

`gjsify ship --profile development` (or `build:app:dev` in `app/`) makes "Lotsman (Dev)" with the id
`eu.jumplink.Lotsman.Devel`, so it starts beside the installed Lotsman instead of raising its window,
and keeps its data in `lotsman-devel`. Copy only `~/.config/lotsman/settings.json` into
`~/.config/lotsman-devel/` to start with the same agent. See [packaging](packaging.md#the-development-profile-lotsman-dev).
