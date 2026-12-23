# 50. Reacting when memory runs low

- Status: **Accepted**
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0047](0047-a-memory-limit-per-session.md) (the limit per session),
  [ADR 0021](0021-the-main-session.md) (the 1 GiB floor for a start, replaced here),
  [ADR 0015](0015-parallel-conversations.md) (idle chats are retired)

## Context

ADR 0047 stops one session that grows without end. It does not look at the device: several sessions within
their limits, a browser and a build can still use up the memory together. In a Flatpak there are no scopes, so
there is no limit at all.

## Decision

1. **Three stages, from the device's memory** (`memoryMarks`, pure). A mark is an amount of `MemAvailable`:

   | Stage | Mark | 62.7 GB desktop | 8 GB phone | What happens |
   |---|---|---|---|---|
   | Tight | 10 %, at least 1 GiB | 6.3 GB | 1 GB | no session starts by itself |
   | Very tight | 6 %, at least 640 MiB | 3.8 GB | 640 MB | idle agents end, their sessions stay |
   | Emergency | 3 %, at least 384 MiB | 1.9 GB | 384 MB | the largest session is stopped |

2. **Available memory decides, pressure adds to it.** `/proc/pressure/memory` alone is never a stage: one session
   slowed at its own limit raises it for the whole device while plenty is free. Below twice the tight mark,
   `some` of 10 % or more moves the device one stage on. An emergency needs waiting as well (`some` from 10 %
   below its mark, or `full` from 20 % below the very tight one), or less than half its mark.
3. **Free swap is not free memory.** zram is the same memory, packed. For "which is the largest" swapped pages
   count in full; for what ending a session gives back they count as a third (measured: 8.9 GB in 3.7 GB, 2.4 : 1).
4. **A peak ends nothing.** A stage counts after 5 s (tight), 10 s (very tight), 5 s (emergency), and 2 s below half
   the emergency mark. It is left at 1.5 times its mark, held for 10 s.
5. **Idle** is: no turn, no background work, no open question. In an emergency the idle agents go first and get 3 s
   to give their memory back. After a stop nothing else is stopped until the device is out of the very tight stage,
   or 30 s have passed without that.
6. **The largest session** holds the most `anon + shmem + swap`, everything it started included. File cache is left
   out, the kernel takes that back by itself.
7. **Only what Lotsman started.** With a scope that is its cgroup, ended with `cgroup.kill`. Without one it is every
   process that inherited `LOTSMAN_AGENT_GROUP`, a random id in the agent's environment. This also finds a process
   that left the process group. In a Flatpak the same script runs on the host for host agents.
8. **When something else holds the memory, nothing is ended.** Below a fifth of the used memory for all agents
   together, the window only says that Lotsman is not the cause.
9. **The reason is the one of ADR 0047** (`AgentOutOfMemoryError`), so the record, the notice to a parent session and
   the start with the next message are already there. The chat offers **Continue**, which sends a plain message.
   Nothing continues by itself: it would run into the same wall again.
10. **One watcher.** The process that hosts the sessions watches: `lotsman listen`, or the window when it hosts them
    itself. The window asks `listen` for the state it shows. Two Lotsmans of different profiles take turns through a
    file under `$XDG_RUNTIME_DIR/lotsman/memory`, made exclusively: one stop per device in 10 s.
11. **A timer, not a PSI trigger.** A trigger needs `poll()` with `POLLPRI`, which Node and GJS do not offer, and it is
    silent while memory runs low without anybody waiting. The timer runs every 5 s, every second close to a mark, and
    not at all while no agent lives. A look is two small reads. Sizes are measured only from "very tight" on.
12. **One rule for a start** (`roomForSession`). It replaces the 1 GiB floor of ADR 0021; on a phone it is the same
    number. A person's own new chat is not refused, the banner tells them.

`LOTSMAN_MEMORY_WATCH=0` turns the watcher off. The rule for starts stays.

## Consequences

- An idle agent that is started again loads its session first, which takes a few seconds.
- A working session can lose the turn it is in. The transcript is on disk line by line (ADR 0042).
- A process that clears its environment is not found without a scope. One that an agent puts into a scope of its own
  (`systemd-run`) is not counted with a scope.
- A program the agent opened for the person, such as a browser that was not running yet, belongs to the session and
  ends with it.
- Two profiles compare nothing: the first one to act stops *its* largest. A Flatpak and an installation outside it
  do not see each other's file.
- Measured on real processes with raised marks: the 100 MB session was stopped 7 s after its start, a newer one of
  30 MB ran on; with scopes and without. Measuring takes under 1 ms with scopes and about 50 ms without.
