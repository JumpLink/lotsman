# Architecture decision records

One file per decision that is expensive to reverse. Name: `NNNN-short-title.md`, numbered in
order, never reused.

Each record has a title, then `Status`, `Date`, `Deciders` and optionally `Related`, followed by
**Context**, **Decision**, **Consequences**. Add **Order of work** when the decision is a plan.

Statuses: **Proposed** (written, not yet agreed), **Accepted**, **Superseded by NNNN**,
**Rejected**. A superseded record stays; only its status changes. A record that loses only some
parts stays **Accepted** and names the record and the parts.

| # | Title | Status |
|---|---|---|
| [0001](0001-lotsman-as-an-embeddable-widget.md) | lotsman as an embeddable widget | Accepted |
| [0002](0002-assistant-in-continuous-operation.md) | The assistant in continuous operation | Accepted |
| [0003](0003-serve-tasks-questions-channel.md) | `lotsman serve`: tasks, questions and the channel seam | Accepted |
| [0004](0004-headless-job-api.md) | A headless job API in `@lotsman/core` | Accepted |
| [0005](0005-two-gettext-domains.md) | Two gettext domains: the app's and the library's | Accepted |
| [0006](0006-per-user-agent-install.md) | A per-user install of the pinned agent, on request | Accepted |
| [0007](0007-profiles-tasks-triggers.md) | Profiles, tasks and triggers | Accepted |
| [0008](0008-messenger-channel-as-mcp-contract.md) | The messenger channel as an MCP contract | Removed ([0041](0041-messenger-removed.md)) |
| [0009](0009-voice-as-a-surface.md) | Voice as a surface | Proposed |
| [0010](0010-conversation-mode.md) | Conversation mode | Proposed |
| [0011](0011-language-first-commands-as-shortcuts.md) | Language first, commands as shortcuts | Accepted |
| [0012](0012-wake-word-and-hands-free-turns.md) | Wake word and hands-free turns | Proposed |
| [0013](0013-permission-mode-per-chat.md) | A permission mode per chat | Accepted |
| [0014](0014-agent-control-of-lotsman.md) | Agent control of Lotsman | Proposed |
| [0015](0015-parallel-conversations.md) | Parallel conversations | Proposed |
| [0016](0016-agent-tasks-and-air-extensions.md) | Agent tasks and the AIR extensions | Accepted |
| [0017](0017-usage-indicator.md) | The usage indicator | Proposed |
| [0018](0018-agent-slash-commands.md) | Agent slash commands in the composer | Proposed |
| [0019](0019-session-rename-is-local.md) | Renaming a session is local, and the person's name wins | Proposed |
| [0020](0020-context-limit.md) | A context limit per agent | Proposed |
| [0021](0021-the-main-session.md) | The main session | Proposed |
| [0022](0022-speaking-through-a-server.md) | Speaking through a server | Proposed |
| [0023](0023-session-tools-in-every-session.md) | Session tools in every session | Accepted |
| [0026](0026-mcp-servers-for-pi.md) | MCP servers for Pi through the environment | Accepted |
| [0027](0027-global-mcp-servers.md) | Global MCP servers, managed in Lotsman | Accepted |
| [0028](0028-images-in-a-prompt.md) | Images in a prompt | Accepted |
| [0029](0029-starting-a-session-over.md) | Starting a session over | Accepted |
| [0030](0030-devices.md) | Devices: questions on every paired device, sessions on another device | Accepted |
| [0031](0031-sign-in-through-the-agents-own-login.md) | Sign in through the agent's own login | Accepted |
| [0032](0032-asking-the-person.md) | An agent asks the person, from any chat and any device | Accepted |
| [0033](0033-scanning-a-pairing-code.md) | Scanning a pairing code: camera portal, GStreamer, a decoder in core | Accepted |
| [0035](0035-agents-talk-to-agents.md) | Agents talk to agents, on this device and on others | Proposed |
| [0036](0036-files-across-devices.md) | Files across devices | Proposed |
| [0037](0037-steer-a-running-turn.md) | Steer a running turn | Accepted |
| [0038](0038-the-persons-own-agents-first.md) | The person's own agents first, the bundled OpenCode last | Accepted |
| [0039](0039-naming-a-session.md) | Naming a session when its agent does not | Accepted |
| [0040](0040-continuing-a-session-on-another-device.md) | Continuing a session on another device | Accepted |
| [0041](0041-messenger-removed.md) | The messenger is removed, to be designed again | Accepted |
| [0042](0042-one-file-per-session.md) | One file per session, the transcript appended | Proposed |
| [0043](0043-session-notices.md) | Session notices and a model the agent moves to | Proposed |
| [0044](0044-rewind-the-transcript.md) | Rewind the transcript | Accepted |
| [0045](0045-interrupted-sessions-go-on.md) | Every interrupted session goes on | Proposed |
| [0046](0046-asking-for-the-allowance.md) | An agent asks how much of an allowance is left | Proposed |
| [0047](0047-a-memory-limit-per-session.md) | A memory limit per session | Accepted |
| [0048](0048-background-commands-for-every-agent.md) | Background commands and watchers for agents that have none | Proposed |
| [0049](0049-the-model-and-effort-of-a-session.md) | The model and effort a person picked belong to the session | Proposed |
| [0050](0050-reacting-when-memory-runs-low.md) | Reacting when memory runs low | Accepted |
| [0051](0051-subagents-of-every-agent.md) | Subagents of every agent | Accepted |
| [0052](0052-which-mcp-servers-a-session-starts-with.md) | Which MCP servers a session starts with | Accepted |
| [0053](0053-finding-what-uses-the-memory.md) | Finding what uses the memory | Accepted (part 1) |
| [0054](0054-updating-the-agents.md) | Updating the agents, not only their adapters; by itself where the person chose that | Accepted |
| [0055](0055-archiving-and-deleting-sessions.md) | Archiving and deleting sessions | Accepted |
| [0056](0056-several-accounts-for-one-agent.md) | Several accounts for one agent | Accepted (slice 1) |
| [0057](0057-disk-space-and-what-agents-leave.md) | Disk space, and what agents leave behind | Accepted (part 1, points 17 and 18) |
| [0058](0058-interrupted-turns-on-a-server.md) | Interrupted turns on a server ask the person's devices | Accepted |
| [0059](0059-devices-over-the-internet.md) | Devices over the internet go through the person's own relay | Accepted |
| [0060](0060-a-working-folder-of-its-own.md) | A working folder of its own for a chat | Accepted |
| [0061](0061-the-main-session-as-voice-assistant.md) | The main session as a voice assistant | Proposed |
| [0062](0062-a-hosts-limits-for-every-agent.md) | A host's limits hold for every agent, and one helper for hosts | Accepted |
| [0063](0063-when-the-processor-is-overloaded.md) | When the processor is overloaded | Accepted |
| [0064](0064-lotsman-becomes-leinenlos.md) | Lotsman becomes Leinenlos | Proposed |
| [0065](0065-native-fragments-in-the-chat.md) | Native fragments in the chat | Accepted |
| [0066](0066-a-page-in-a-process-of-its-own.md) | A page in a process of its own | Accepted |
| [0067](0067-favourites-and-the-archive-by-itself.md) | Favourites, and an archive that fills by itself | Accepted |
| [0068](0068-the-folder-of-a-chat.md) | The folder of a chat: where it starts, and changing it later | Accepted |
| [0069](0069-a-conversation-through-hosted-speech.md) | A conversation through hosted speech | Proposed |
| [0070](0070-copying-settings-to-another-device.md) | Copying settings to another device | Proposed |
