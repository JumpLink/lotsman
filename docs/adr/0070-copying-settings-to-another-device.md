# 70. Copying settings to another device

- Status: **Proposed**
- Date: 2027-01-02
- Deciders: Pascal Garber
- Related: [ADR 0030](0030-devices.md) (devices, rights), [ADR 0040](0040-continuing-a-session-on-another-device.md) (an offer, then
  the pull), [ADR 0059](0059-devices-over-the-internet.md) (the relay), [ADR 0022](0022-speaking-through-a-server.md) and
  [0069](0069-a-conversation-through-hosted-speech.md) (speech and its keys), [ADR 0027](0027-global-mcp-servers.md) and
  [0052](0052-which-mcp-servers-a-session-starts-with.md) (MCP servers), [ADR 0056](0056-several-accounts-for-one-agent.md) (accounts),
  [guardrails](../guardrails.md)

## Context

Every device is set up on its own. Somebody who chose a voice and a listener on the computer and typed two API keys there has to do all
of it again on the phone, with a small keyboard.

Settings are a file without secrets; the keys are in the keyring. Two paired devices have an encrypted channel whose ends are pinned, and
a relay between them can read nothing (ADR 0059).

## Decision

1. **A copy when the person asks for it, no sync.** *Preferences → Devices → Copy Settings to …* on the device that has them. A sync would
   need rules for two changes at once, and would carry a mistake, or a server somebody slipped in, to every device unasked.
2. **Groups with a switch each**: *Speaking and listening*, *MCP servers*, *Agents and models*, *Other preferences*. Keys are a switch of their own
   that says how many and for what.
3. **A yes on each device.** The sender's tap names one device. The receiver shows what would change, from what to what, and applies
   nothing before the yes there. The card closes as a no after ten minutes.
4. **The keys leave only after the second yes.** Three requests on the device channel, all answered by a window:

   | Request | From, to | What |
   |---|---|---|
   | `copy.offer` | sender, receiver | a ticket, the settings, the **names** of the keys. Answered at once: the card is shown, or why not |
   | `copy.take` | receiver, sender | after the yes: the ticket and which keys are wanted. The answer holds them, once |
   | `copy.done` | receiver, sender | what came of it, also a no |

   So a declined copy has sent no secret, and one the sender withdrew applies nothing: `copy.take` is asked for even without keys.
   The ticket is random, for one device, and ends after ten minutes.
5. **From keyring to keyring.** The sending window reads a key when `copy.take` arrives, the receiving one stores it at once. In between it
   is only in memory: of the two windows, and of `lotsman listen` where that holds the node. It passes the three requests on without
   looking into them. No key is in a file, a log, an error text, the ACP trace or a transcript. A receiver without a keyring asks for
   none, applies the rest, and both sides name the keys that are missing.
6. **The right is `start`**, on the receiver, for the sender. No new one.
   - It already means "what this device sends may run here", and a copied MCP server is a command that runs here. A device that may not
     start anything shall not put a command in front of the person either.
   - It only decides who may *ask*. The yes on the card decides what happens. A switch "may copy settings" would look like the
     protection and would not be it.
   - Devices paired since 2026-12-14 have it, so nobody has to go to the other device first. For one without it the sender is told
     what to allow, and where.
   - The sender needs no right for the receiver: its person chose the device.
7. **An agent has no part in it.** There is no tool and no command in the terminal. On the session host's link only a window of this computer may pass
   the requests on; an agent, a session or another device as the caller is refused. As for every setting, a program that runs as
   the person could write the file and read the keyring itself. That is not new.
8. **What is received is a stranger's text.** At most 64 KiB, known groups and fields only, each checked by the rules of the settings file. What is
   not known or not valid is left out and named on the card. A speech key is at most 500 visible ASCII characters, that of an MCP server 4000 (it may
   be a signed token), and only for a name that was offered and wanted. One card per device at a time, and a growing pause after a no, as for offered sessions (ADR 0040).
9. **Only what the person set travels.** A setting on its default is not sent and changes nothing. Nothing is deleted on the receiver. What is there
   already and differs is replaced only where the card says so: single choices (the voice) yes, **a key or an MCP server of the same
   name only with a switch of its own, off at first**.
10. **Undo, for seven days or until the next copy.** *Undo* stands on the receiver's Devices page. `settings-copy.json` in the state directory (`0600`)
    holds the earlier values of the fields that changed, and no secret. **An earlier key is kept in the keyring**, in an entry of its own, with
    the one that replaced it. What the person changed since the copy stays as they set it. After that time the entry is removed.

### What stays on its device

| | Why |
|---|---|
| Logins of the agents, accounts | They belong to the agent, and Lotsman never reads them (ADR 0031, 0056) |
| Browser sign-ins of MCP servers | Their tokens renew, and two devices would throw each other out. The server travels, *Sign In* is shown there |
| Device identity, pairings, relay access | They are what tells the devices apart |
| Folders, and what is kept per folder | Paths of this computer |
| Setup commands of worktrees | They run without a question, and only the person types them (ADR 0060) |
| The voice of this device, a speech server on `localhost` | It may not be there |
| The yes to dictating through a service | Asked once per device, at the first hold (ADR 0069, point 8) |
| The main session's settings | Its folders, and how much may run at once on this computer |
| Permission mode, *Auto after a restart* | Never raised in passing. Where the sender has Auto it is a switch of its own, off at first, on both sides |

### MCP servers, agents and models

11. **An MCP server** shows all that decides what runs on the card: command, arguments, variables, or address and headers. Each has a switch, off at
    first where it would replace another one of that name.
    - One whose command is not found there arrives switched off, with the reason. So does one at `localhost`: that is a program of the other computer.
    - Its secret headers count as keys and come with it, or not at all.
    - **A key never stands beside an address it was not meant for.** The keyring files a header's key under the server's name. So a server that is
      replaced loses its key and its sign-in before the new address is written, also when none comes along, and *Undo* brings all three back together.
      A server somebody signed in to since, or gave another key, stays with it.
    - The yes is for the servers the card showed. If one of them changed while the card was open, nothing is applied and the person is told.
    - Servers a package brought, and switches over them, stay on their computer. Two servers that differ only in their switches are the same.
12. **A model or an agent** the receiver does not offer is left out and named. An agent is taken as it is installed there, and keeps the account it has
    there. What an agent offers is known once it ran: until then its model is taken, and the chat says when the agent has no such model. What is kept
    per agent is joined: one that was not sent stays as it is.
    - **Auto is told by its value**, by the receiver itself. A sender that put it among the other settings changes nothing about that.

### Versions

13. An older Lotsman does not know `copy.offer`, and the sender says: "Lotsman on … is too old to take settings. Update it there." A newer one sends
    fields this one leaves out (point 8). The offer has no version number: a field is known or it is not.

## Order of work

1. **Speaking and listening** with its keys, end to end: the channel, both pages, undo.
2. **MCP servers.**
3. **Agents and models, other preferences.**

## Consequences

- Lotsman has to be open on both devices, as for a moved session. `listen` alone has nobody to ask and no keyring.
- A key that is copied is then on two devices. Whoever loses one revokes the key at the service. Locking the device out does not do that.
- A new setting has to be put into a group or into the table above; the type check fails until it is.

## Alternatives

- **The keys in the offer.** One request less, but a device that says no would have had them.
- **A file to export and import.** Works without pairing, and puts secrets into a file.
- **A right of its own**, off for paired devices: a walk to the other device before the first copy, for a question that is asked there anyway.
