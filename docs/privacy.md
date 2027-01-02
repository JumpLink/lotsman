# Privacy

This page describes what the app Lotsman does with your data. It is a desktop app with a command line, not an online service. It describes version 0.12.0. The app is open source, so key statements link to the source file they are based on and can be checked rather than taken on trust.

The provider's details are in the [legal notice](../legal-notice/). Contact for privacy questions: Pascal Garber, JumpLink, pascal@jumplink.eu.

## 1. The developer receives no data

The developer runs no server for this app. The source contains no analytics, no crash reporting and no telemetry. Lotsman does not look for a new version of itself and does not update itself. It does look for new versions of your agents, see section 5.

## 2. The agent and its provider are separate

Lotsman shows a conversation between you and a coding agent. The agent is a program of its own, made by somebody else: OpenCode, Claude Code or Pi. Lotsman starts it on your computer and hands it what you write, the pictures you attach and the folder you chose. The agent can read and change files and run commands there.

The agent sends what it needs for an answer to the provider of the model you chose, with your own account. That can include the contents of your files. Agents can also open connections of their own, for example to look for updates. What the agent and the provider do with the data is governed by their terms and privacy policies, not by this page. Lotsman has no influence on it.

Lotsman also starts an agent or gives it work without a message from you in these cases:

- After the window opens, it starts your installed agents for a moment to learn which models they offer. No message is sent.
- If an agent gives a new conversation no title of its own, Lotsman asks for one, with the beginning of the first message and answer. By default the same agent and model are asked. You can choose another or switch it off in the preferences ([session-naming.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/session-naming.ts)).
- Work that a restart or a crash cut off goes on by itself ([continue-sessions.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/continue-sessions.ts)).
- If you switch it on, an agent looks for the cause when memory runs low ([memory-agent.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/memory-agent.ts)).

Agents can read your other conversations in Lotsman and write to them, so text from one conversation can reach the provider of another. An agent on a free or unknown model does not get that text. You can limit this with `agentCalls` in the settings file ([agent-calls.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/agent-calls.ts)).

Some free models may store what you send and use it for training. Lotsman shows a warning while such a model is in use ([free-models.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/free-models.ts)).

## 3. What is stored on your computer

- Your conversations, with small previews of attached pictures and the pages an agent made for you: `~/.local/share/lotsman/sessions.d`. Only your user account can read them. Archiving keeps them, *Delete…* removes them. When Lotsman moved the conversations of an older version there, it kept the old file as `sessions.v1-backup.json` ([store.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/session/src/store.ts)).
- Your settings: `~/.config/lotsman/settings.json` ([settings.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/settings.ts)).
- Working folders Lotsman made for a conversation: `~/.local/share/lotsman/worktrees`. After you archive the conversation, Lotsman removes the folder and saves its commits, changes and new files in `~/.local/share/lotsman/worktrees.d`. Such a copy can contain anything that was in the folder. It goes when you delete the conversation ([own-folders.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/own-folders.ts)).
- Text you typed and did not send, open questions, what was unfinished, the list of paired devices, the key of this device, the address of your relay and the keys for it, files received from paired devices, how much of your allowance is left, when memory or disk space ran low and which programs used the most, and a log that holds ids and no conversation text: `~/.local/state/lotsman` ([paths.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/paths.ts), [action-log.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/action-log.ts)).
- A temporary folder for each conversation, where agents put files while they work: `~/.cache/lotsman/tmp`. It is removed a day after you archive or delete the conversation, unless it is still in use or holds work that is nowhere else ([session-tmp.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/session-tmp.ts)).
- The options an agent last offered and the newest versions of your agents: `~/.cache/lotsman` ([config-cache-file.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/config-cache-file.ts)).
- Speech models, once you have used speech. What you say is not saved as a recording, only as the text of your message.

These are the paths on Linux. The Flatpak keeps most of them under `~/.var/app/eu.jumplink.Lotsman`. The files are not encrypted by Lotsman. Agents keep records of their own in their own folders.

Lotsman runs without a sandbox. The Flatpak asks for access to all your files, because an agent has to work with them ([Flatpak manifest](https://github.com/JumpLink/lotsman/blob/v0.12.0/eu.jumplink.Lotsman.json)).

## 4. Passwords and keys

The key for a hosted speech service and the tokens and secret headers of MCP servers are kept in the keyring of your desktop, not in a file ([speech-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/frontends/gui/speech-keyring.ts), [mcp-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/frontends/gui/mcp-keyring.ts)). When you log in to a model provider, the agent stores the login. Lotsman passes an API key on to the agent and does not keep it. After you store a key for a speech service, Lotsman asks that service once whether it accepts the key; nothing but the key is sent ([speech-key.ts](https://github.com/JumpLink/lotsman/blob/main/packages/core/src/speech-key.ts)).

## 5. Connections Lotsman makes by itself

**Looking for paired devices in your network.** While the window is open or `lotsman listen` runs, Lotsman sends a short signal into the local network every few seconds and listens for connections from other devices, even if you have not paired one. The signal does not contain your name or the name of your computer. A connection is encrypted, and only devices you have paired are accepted ([window-node.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/window-node.ts), [device-node.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/questions/device-node.ts)). There is no server in between. If you start the window with the environment variable `LOTSMAN_DEVICES=0`, the window does not do this.

**Looking for new versions of your agents.** Once a day, while the window is open, Lotsman asks for the newest version of the agents installed on your computer: at `downloads.claude.ai` for Claude Code, `opencode.ai` for OpenCode, `pi.dev` for Pi, and at the npm registry (`registry.npmjs.org`, or the one you set up) for those installed from there. Only the name of the program is sent, not your version. As with every connection, the server sees your IP address. *Agents and updates* in the preferences switches this off. If you choose *By itself* there, Lotsman also downloads and installs the updates ([latest-versions.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/latest-versions.ts)).

Lotsman makes no other connection to the network without something you set up or start.

## 6. Connections for functions you use

- **Paired devices.** A device you pair sees the name of your computer and your sessions, can answer for you, which includes an agent's requests for permission, can start, move, archive and delete sessions, and can send you files. If you move a conversation to a device, its text goes there. To scan a pairing code, Lotsman uses the camera; the picture stays on your computer. You can take away each of these rights or remove the device ([device-manager.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/device-manager.ts)).
- **Paired devices over the internet.** Off until you enter a relay and switch it on for a device. A relay is a small program on a server that you or somebody you trust runs; the developer runs none. While it is switched on, Lotsman stays connected to it. What goes through is encrypted between your devices, and the relay cannot read it. Whoever runs it can see the name a device was added with there, the IP address each device connects from and when, which two connections belong together, and how much data passes ([devices-internet.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/devices-internet.ts)).
- **Speaking and dictating** (Linux). Speech is recognised on your computer, and recordings do not leave it, unless you choose a service in the preferences for listening: then it hears you while a conversation listens, and it gets the recording of what you dictate when you let the button go, with your own key. Lotsman asks you before the first dictation goes to a service. elbic (`api.eu.elbic.com`) hears on servers in the EU and deletes what it heard, Mistral (`api.mistral.ai`) keeps it for 30 days, ElevenLabs (`api.elevenlabs.io`) may store it in the US. No other service than the one you chose is asked. The entry and the talk view show it while you speak, and a profile marked local-only never uses it ([hosted-hearing.ts](https://github.com/JumpLink/lotsman/blob/main/packages/core/src/hosted-hearing.ts), [hosted-dictation.ts](https://github.com/JumpLink/lotsman/blob/main/packages/core/src/hosted-dictation.ts)). Without a service, the first use downloads a speech model from `huggingface.co`, several hundred megabytes. On a metered connection Lotsman asks first ([model-download.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/model-download.ts)).
- **Reading aloud** (Linux). The voice runs on your computer. Its first use downloads a voice from `huggingface.co`, unless your system already has one. In the preferences you can choose a speech server at an address you enter, or the service of Mistral (`api.mistral.ai`) or ElevenLabs (`api.elevenlabs.io`) with your own key. Then the sentences to be read go there ([hosted-speech.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/hosted-speech.ts)).
- **Pages an agent makes.** A page opens when you press *Open Page*, in a process without access to the network and your files ([page-process.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/page/src/page-process.ts)). What it wants to write goes into your message, and you decide whether to send it. A link opens in your browser after you agreed to the address.
- **MCP servers.** These are tools you add for the agent. Lotsman passes them to the agent, connects to them itself for the page with session details, and handles the sign-in if a server needs one. For a sign-in Lotsman names the address of a public file as its identification, `https://jumplink.github.io/lotsman/oauth/client.json`. The server you sign in to may fetch it from GitHub. The file contains nothing about you ([mcp-oauth.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/mcp-oauth.ts)).
- **A working folder of its own for a conversation.** When you switch this on for a new conversation in a git project, git fetches the newest state from the server the project comes from, with your own login there ([own-folders.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/own-folders.ts)).
- **Installing and updating agents.** When you press *Update…* or let Lotsman install an agent or its adapter, the download comes from the maker of the agent or from the npm registry ([install.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/install.ts)).
- **Your own model servers.** If you add a local model or another endpoint, Lotsman asks that address which models it has ([api.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/custom/api.ts)).
- **Login.** To log in to a provider, Lotsman starts a small server of OpenCode that only your own computer can reach. The login page opens in your browser ([server.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/server.ts)).

## 7. Installation

The packages are downloaded from GitHub. The Flatpak from there contains OpenCode ([check-flatpak.sh](https://github.com/JumpLink/lotsman/blob/v0.12.0/scripts/check-flatpak.sh)). The other packages do not contain an agent. If there is none on your computer, Lotsman offers to set up OpenCode. Only when you press *Download and Start*, or run `lotsman agents --install` and agree, does it download OpenCode from `registry.npmjs.org` and compare it with a fixed checksum ([install.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/install.ts)). As with every download, the server sees your IP address.

## 8. Your rights

The developer holds no personal data about you from the app, so there is nothing to look up or delete on that side. Your data is on your computer and, as far as you use them, with the services named above; use their own channels for requests. If you delete the folders from section 3, the data Lotsman stored in files is gone. Questions about this page: pascal@jumplink.eu.

## 9. Changes

This page describes the version people can download. It is renewed with each release that changes what is described here.
