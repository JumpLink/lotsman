# 63. When the processor is overloaded

- Status: **Accepted**
- Date: 2026-12-25
- Deciders: Pascal Garber
- Related: [ADR 0050](0050-reacting-when-memory-runs-low.md) (the same for memory),
  [ADR 0047](0047-a-memory-limit-per-session.md) (scopes, and the lower weight of agents),
  [ADR 0053](0053-finding-what-uses-the-memory.md) (names of programs),
  [ADR 0023](0023-session-tools-in-every-session.md) (who may start sessions), issue #540

## Context

On one day the load was 30 to 50 on 20 threads for more than an hour, with about twenty sessions. Lotsman said
nothing and went on starting sessions, because it only looks at memory. A second time, 15 of the 20 threads went to
a container a session had started and 7 to builds in `run-*.scope`. All of that is outside the agents' own cgroups,
so a sum of those would have blamed nobody.

## Decision

### What is read

1. **Waiting, not the load number.** `some` in `/proc/pressure/cpu` is the share of time in which a task was ready and
   had no processor. The load number also counts tasks that wait for a disk, and says nothing without the number of
   threads.
2. **Pressure alone is not enough.** A container with `--cpus 2` or a scope with a `CPUQuota` waits for its own limit,
   and the kernel counts that for the whole device. Measured: 16 loops held to 2 of 20 threads raised `some avg10` to
   63 % while half of the device was idle. So the processors must be busy as well, from the first line of `/proc/stat`
   between two looks.
3. **Overloaded** is `some avg60` of 40 % or more, `avg300` of 30 % or more, and 90 % busy, all at once.
   - The real case had `avg60` at 57 %. An ordinary busy hour on the same computer had 2 to 8 %.
   - The kernel counts the minutes: from rest, `avg300` needs about four minutes to reach 30 % at 57 %, and two at 90 %.
     One build that ends before that is no overload.
4. **It is over** when `avg60` was below 20 %, or less than 75 % was busy, in three looks in a row, which is a minute.
   Between the two marks nothing changes, so the notice does not flicker.
5. **A look every 60 s**, every 30 s while the marks are reached, and nothing is read while no agent runs. A look is
   one read of 100 bytes. `/proc/stat` is read only when the pressure is high.
6. **The window looks**, as for the disk (ADR 0057): the notice and the start of sub-sessions are both in the window. A
   headless `lotsman listen` starts no sub-sessions and has nobody to tell.

### Who uses it

7. **By unit, not by process.** A build is thousands of short processes, and a list of processes misses them. Every scope
   and service has a counter (`cpu.stat`) that keeps what ended processes used. It is read twice, 10 s apart, in a
   process of its own, only while the device is overloaded, and then every two minutes.
8. **Whose a unit is, its processes say.** Each agent has a random id in its environment (ADR 0050) that everything it
   starts inherits. For the largest units each process is followed to its parent until one has an id. Measured:
   - a scope from `systemd-run --user --scope` inherits the id;
   - a container does not, but its parent is `conmon`, which `podman` started and which has it.
9. **One id, or none.** A unit belongs to a session only if every process in it leads to the same id. An agent's own scope
   is the exception: there one process with the id is enough.
10. **What cannot be told is not guessed.** Then it is "a container", "a build outside Lotsman" (`run-*`), a program by the
    name of its unit, or "another program". A container started through Docker's service or Podman's socket is one of
    those, because its parent is the service. An id no agent here has is "an ended session, or another Lotsman".
11. All units of a session are added up. Shown is what uses half a thread or more, five at most.

### What is shown

12. **One notice, in the place of the one for memory**, and memory goes first: it can end sessions, this cannot. It says
    who uses the most and how many sessions wait. Dismissed, it stays away until the overload is over, or until the first
    session waits.
13. ***Details* opens *Processor Use***, also in the main menu: what uses the most, a row opens its session, and the
    sessions that wait, each with *Start Now*.

### Later starts

14. **A sub-session that would start without a question waits** while the device is overloaded. The tool answers at once:
    it waits, why, that it starts by itself, and that no large build should be started meanwhile. When it has started, the
    agent gets a notice with its id. It counts against the limit of children while it waits.
15. **One at a time.** After the overload one starts every 30 s, in the order they came, and only with enough memory. All
    at once would be the next overload.
16. **Not for ever.** Something outside Lotsman can keep a processor busy for days. A session that has waited for 30
    minutes starts anyway, but only one in ten minutes.
17. **The person can start it anyway** with *Start Now*. The agent can take it back: `lotsman_session_stop` with the id it
    was given.
18. **A waiting start is in memory only.** If Lotsman ends, the agent that asked is told that it did not start. If the
    session that asked has ended, it does not start.

### Agents

19. **`lotsman_status` and `lotsman_memory` say whether the processor is overloaded**, so that an agent holds back a large
    test run. They run in a process of their own and read the numbers themselves. They name no session.

### Deliberately not done

- **No session is ended, paused or slowed** because of the processor. A full processor loses no work.
- A person's own new chat, a card they start, a start on another device and sessions that go on after a restart do not
  wait.
- `nice` and the weight of ADR 0047 stay as they are.
- No history, and no setting. `LOTSMAN_PROCESSOR_WATCH=0` turns all of it off.

## Without `/proc/pressure`

A phone's kernel without PSI, macOS and Windows have no such file. Then there is no notice, no start waits, the tools say
nothing about the processor, and the menu entry is hidden. Nothing is logged as an error. The load number is not used
instead, because of point 1. Without cgroups v2 the notice comes without names.

## Consequences

- A unit whose processes clear their environment and lose their parent belongs to nobody.
- In a Flatpak agents have no scope of their own, so sessions there are mostly not told apart.
- A program an agent opened for the person counts as the session's, as in ADR 0050.
- **A container goes on when its session has ended**, and is then named as an ended session's.
- A container of another person, or of root, is "a container".
- Between the start of an overload and the notice lie about five minutes.
- Work with a low priority counts like any other: a full processor is a full processor.
- Measured on real processes in limited scopes (`app/tests/probes/processor-use.ts`): a scope held to 0.8 and a container
  held to 0.6 threads, started by one synthetic agent, were found as 1.40 threads of its session. The main loop waited
  16 ms at most. A search of 142 units takes 12 ms.
- **A real overload of a whole device was not produced for a test**: the marks and the waiting are tested with generated
  readings. **Not tested in a real Flatpak or on a phone.**
