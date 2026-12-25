# Privacy

This page describes what the app Lotsman does with your data. It is a desktop app with a command line, not an online service. It describes version 0.8.0. The app is open source, so key statements link to the source file they are based on and can be checked rather than taken on trust.

The provider's details are in the [legal notice](../legal-notice/). Contact for privacy questions: Pascal Garber, JumpLink, pascal@jumplink.eu.

## 1. The developer receives no data

The developer runs no server for this app. The source contains no analytics, no crash reporting, no telemetry and no update check. Lotsman does not update itself.

## 2. The agent and its provider are separate

Lotsman shows a conversation between you and a coding agent. The agent is a program of its own, made by somebody else: OpenCode, Claude Code or Pi. Lotsman starts it on your computer and hands it what you write, the pictures you attach and the folder you chose. The agent can read and change files and run commands there.

The agent sends what it needs for an answer to the provider of the model you chose, with your own account. That can include the contents of your files. Agents can also open connections of their own, for example to look for updates. What the agent and the provider do with the data is governed by their terms and privacy policies, not by this page. Lotsman has no influence on it.

Some free models may store what you send and use it for training. Lotsman shows a warning while such a model is in use ([free-models.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/free-models.ts)).

## 3. What is stored on your computer

- Your conversations, with small previews of attached pictures: `~/.local/share/lotsman/sessions.json`. Only your user account can read the file ([store.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/session/src/store.ts)).
- Your settings: `~/.config/lotsman/settings.json` ([settings.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/core/settings.ts)).
- Open questions, the list of paired devices, the key of this device, files received from paired devices, and a log that holds ids and no conversation text: `~/.local/state/lotsman` ([paths.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/core/paths.ts), [action-log.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/core/action-log.ts)).
- The options an agent last offered: `~/.cache/lotsman` ([config-cache.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/core/config-cache.ts)).
- Speech models, once you have used speech.

These are the paths on Linux. The files are not encrypted by Lotsman. Agents keep records of their own in their own folders.

Lotsman runs without a sandbox. The Flatpak asks for access to all your files, because an agent has to work with them ([Flatpak manifest](https://github.com/JumpLink/lotsman/blob/v0.8.0/eu.jumplink.Lotsman.json)).

## 4. Passwords and keys

The key for a hosted speech service and the tokens and secret headers of MCP servers are kept in the keyring of your desktop, not in a file ([speech-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/frontends/gui/speech-keyring.ts), [mcp-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/frontends/gui/mcp-keyring.ts)). When you log in to a model provider, the agent stores the login. Lotsman passes an API key on to the agent and does not keep it.

## 5. Connections Lotsman makes by itself

**Looking for paired devices in your network.** While the window is open or `lotsman listen` runs, Lotsman sends a short signal into the local network every few seconds and listens for connections from other devices, even if you have not paired one. The signal does not contain your name or the name of your computer. A connection is encrypted, and only devices you have paired are accepted ([window-node.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/core/window-node.ts), [device-node.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/questions/device-node.ts)). There is no server in between. If you start the window with the environment variable `LOTSMAN_DEVICES=0`, the window does not do this.

Lotsman makes no other connection to the network without something you set up or start.

## 6. Connections for functions you use

- **Paired devices.** A device you pair sees the name of your computer and your sessions, can answer for you, which includes an agent's requests for permission, and can start sessions and send you files. You can take away each of these rights or remove the device ([device-manager.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/device-manager.ts)).
- **Speaking and dictating** (Linux). Speech is recognised on your computer, and recordings do not leave it. The first use downloads a speech model from `huggingface.co`, several hundred megabytes. On a metered connection Lotsman asks first ([model-download.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/model-download.ts)).
- **Reading aloud** (Linux). The voice runs on your computer. Its first use downloads a voice from `huggingface.co`, unless your system already has one. In the preferences you can choose a speech server at an address you enter, or the service of Mistral (`api.mistral.ai`) with your own key. Then the sentences to be read go there ([hosted-speech.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/hosted-speech.ts)).
- **MCP servers.** These are tools you add for the agent. Lotsman passes them to the agent, connects to them itself for the page with session details, and handles the sign-in if a server needs one. For a sign-in Lotsman names the address of a public file as its identification, `https://jumplink.github.io/lotsman/oauth/client.json`. The server you sign in to may fetch it from GitHub. The file contains nothing about you ([mcp-oauth.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/app/src/core/mcp-oauth.ts)).
- **Messenger.** If you configured a messenger for `lotsman listen`, questions and answers go through the program you named there ([source.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/messenger/source.ts)).
- **Your own model servers.** If you add a local model or another endpoint, Lotsman asks that address which models it has ([api.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/custom/api.ts)).
- **Login.** To log in to a provider, Lotsman starts a small server of OpenCode that only your own computer can reach. The login page opens in your browser ([server.ts](https://github.com/JumpLink/lotsman/blob/v0.8.0/packages/core/src/agents/server.ts)).

## 7. Installation

The packages are downloaded from GitHub. When you install the Flatpak, OpenCode is downloaded from `registry.npmjs.org` and checked against a fixed checksum ([Flatpak manifest](https://github.com/JumpLink/lotsman/blob/v0.8.0/eu.jumplink.Lotsman.json)). `lotsman agents --install` does the same after asking you. As with every download, the server sees your IP address.

## 8. Your rights

The developer holds no personal data about you from the app, so there is nothing to look up or delete on that side. Your data is on your computer and, as far as you use them, with the services named above; use their own channels for requests. If you delete the folders from section 3, the data Lotsman stored in files is gone. Questions about this page: pascal@jumplink.eu.

## 9. Changes

This page describes the version people can download. It is renewed with each release that changes what is described here.
