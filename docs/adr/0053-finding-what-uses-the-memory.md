# 53. Finding what uses the memory

- Status: **Proposed**
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0050](0050-reacting-when-memory-runs-low.md) (the watchdog),
  [ADR 0047](0047-a-memory-limit-per-session.md) (the limit per session)

## Context

The watchdog ended idle agents and the device was usable again, but it could not say why memory had run low. The
cause was found by hand: many leftover copies of one small program, 21 GB together. Each was small, so no list of
large processes shows them.

## Decision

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

## Consequences

- Without the second pass, memory that processes share after a fork is counted once per process.
- Memory the kernel itself uses, zram's own store included, is in no group. The groups do not add up to what is used.
- Two different scripts with the same file name count as one program.
- In a Flatpak the script runs on the host, as the one of ADR 0050 does. **Not tested on a real Flatpak or a phone.**
- Measured on a desktop with 2300 processes and kernel threads: 0.25 s for the first pass, 12 ms per process for the
  second.
