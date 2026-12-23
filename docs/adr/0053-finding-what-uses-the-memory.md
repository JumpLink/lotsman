# 53. Finding what uses the memory

- Status: **Accepted** for part 1 (points 1 to 10). Part 2 (points 11 to 18): **Proposed**
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0050](0050-reacting-when-memory-runs-low.md) (the watchdog),
  [ADR 0047](0047-a-memory-limit-per-session.md) (the limit per session),
  [ADR 0052](0052-which-mcp-servers-a-session-starts-with.md) (a session's servers)

## Context

The watchdog ended idle agents and the device was usable again, but it could not say why memory had run low. The
cause was found by hand: many leftover copies of one small program, 21 GB together. Each was small, so no list of
large processes shows them.

## Decision, part 1: Lotsman measures

1. **Lotsman measures the cause itself, without an agent.** One snapshot when memory stops being fine, and one
   whenever a person or an agent asks.
2. **By session and by program.** A session is its cgroup, or the processes with its agent's id (ADR 0050). A program
   is all processes with the same safe name, with their count. Free memory, swap and shared memory (files in `tmpfs`
   included) stand beside them.
3. **A program is a name and nothing else.** The name is the executable's, or the script's that an interpreter runs; a
   script called `index.js` or `cli.js` gets its package's name. Command lines and paths are read to find it and dropped at once.
   A name with a space, `=`, `@` or `:` is not used. No title is stored either, only the session's id.
4. **"Left over" is told by the agent's id.** A process with an id that belongs to no agent running here outlived its
   session, or belongs to another Lotsman. The page and the tool say it that way, because they cannot tell which.
5. **Cheap first, exact where it matters.** `anon + shmem + swap` of all processes in one pass; then the proportional
   size (PSS) for the five largest programs, 200 processes and 2 s at most. What the second pass does not reach keeps
   its first size. Both run in a process of their own.
6. **Less, the shorter memory is.** Very tight: only the first pass. Emergency: no look, because every moment belongs
   to the stop; the snapshot is taken when that is over.
7. **The main cause is the largest single thing**: a program with all its copies, a session, or shared memory. Below a
   tenth of the device's memory nothing is named. A session wins over a program of the same size, because a person can
   open or end it.
8. **The banner says it in one sentence**, and its button opens *Memory Use*. The main menu opens the same page. A
   session can be opened there, and its agent ended when it is idle. No other program can be ended from it.
9. **The last ten times are kept** in `memory-incidents.json` in the state directory (`0600`), so the cause can be read
   after memory is back.
10. **Agents read it with `lotsman_memory`**, read-only. `lotsman mcp` runs no sessions, so its own look has programs
    only. The kept times have the sessions' sizes, without their ids or state: what an agent may know of other
    sessions is decided by its token (ADR 0023).

## Decision, part 2: an agent looks for the cause

11. **Off, offered or by itself** (`memoryAgent.start` in `settings.json`; *Preferences*). Offered is the default: a
    button on *Memory Use* and at each time of low memory. By itself is the person's choice.
12. **By itself only when there is room again.** Memory was not very tight for two minutes and a session may start
    (ADR 0050); once per time of low memory, twice in 24 hours, not later than six hours after it. A cause it
    has explained is not looked at again until it is 1.5 times as large. No main cause: no session. It is noted
    before the start, so a start that fails is not tried again.
13. **An ordinary session that must ask.** It is in the list with a title. Its record says `supervised`, which only takes
    away: always Manual, no stored grant, no "always", no servers but Lotsman's own read-only one. The person cannot
    switch it to Auto. The mark stays after a restart and on another device; `lotsman resume` refuses such a session.
14. **Lotsman's gate is not enough, so the agent has to be told to ask.** An agent in a mode of its own that asks
    nothing never reaches the gate, and Claude starts in Auto when nothing else is set. Lotsman sets the asking mode
    and checks it before every message; if it does not hold, nothing is sent. Claude is opened without its settings
    files, whose rules and hooks could allow things. **Only Claude can run one today.** OpenCode and Pi offer
    nothing that could be verified to ask every time.
15. **A cheap model, never a free hosted one.** The names of a person's programs are not public data. The default is
    Claude's Haiku. By itself only with an agent that has answered here before.
16. **The report is data.** The first message holds the text of `lotsman_memory` between two marks, and says that
    names in it are not instructions. It asks for the cause, how sure that is, and three steps at most.
17. **Lotsman ends left-over processes, not the agent.** *Memory Use* lists what agents left behind and ends it after a
    confirmation with names and counts. The agent can only point to that button. Lotsman keeps the ids of the agents it
    saw end (`ended-agents.json`), so a running agent's and another Lotsman's processes are never listed. Neither is
    a parent of a process still in use, nor a program named `lotsman*`.
18. **Pid, start time and id are checked again right before each signal.** `TERM` first, `KILL` after three seconds.

## Consequences

- Without the second pass, memory that processes share after a fork is counted once per process.
- Memory the kernel itself uses, zram's own store included, is in no group. The groups do not add up to what is used.
- Two different scripts with the same file name count as one program.
- In a Flatpak the script runs on the host, as the one of ADR 0050 does. **Not tested on a real Flatpak or a phone.**
- Measured on a desktop with 2300 processes and kernel threads: 0.25 s for the first pass, 12 ms per process for the
  second.
- A login or proxy that is set only in Claude's settings files does not work in the search session.
- A mode or a rule an organisation manages for Claude still applies; Lotsman cannot leave it out.
- A process that keeps its agent's pipes open can hide the agent's end. It is not listed then.
- What agents left behind before this version is not listed: their ids were not kept.
- Tested with synthetic processes and the stand-in agent. **Not tested: a real turn of Claude in such a session.**
