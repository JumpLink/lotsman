# 47. A memory limit per session

- Status: **Accepted**
- Date: 2026-12-23
- Deciders: Pascal Garber
- Related: [ADR 0014](0014-agent-control-of-lotsman.md) (the scope a restarted Lotsman gets),
  [ADR 0021](0021-the-main-session.md) (no session is started below 1 GiB of free memory),
  [ADR 0042](0042-one-file-per-session.md) (why an ended session loses nothing on record)

## Context

One agent's test run started about 1,970 processes and used about 110 GB. Every agent of `lotsman listen`
ran in the service's own cgroup, without a limit. The desktop became unusable, and one kernel OOM kill ended
the service with every session in it (`OOMPolicy=stop`). The check before a start (ADR 0021) looks once, and
cannot see what a session does later.

## Decision

1. **Each agent runs in a transient systemd user scope of its own**, with everything it starts.
   `systemd-run --scope` registers its own pid and then `exec`s the agent, so the pid, the pipes and the
   process group are the ones Lotsman made; a cancel and a kill reach the agent as before. The try-first
   shell line is the one the restart already used (`scopeOrPlain`).
2. **All scopes sit in `app-lotsman.slice`**, which has a limit too. The window, `listen` and the development
   copy share it: the limit is the device's.
3. **The limits come from the device's memory** (`sessionLimits`, pure):

   | | Rule | 62.7 GB desktop | 8 GB phone |
   |---|---|---|---|
   | All sessions, `MemoryMax` | all but 20 %, at least 2 GB left | 50.1 GB | 6 GB |
   | One session, `MemoryMax` | a quarter, at least 3 GB, at most ¾ of all | 15.7 GB | 3 GB |
   | One session, `MemoryHigh` | 97 % of its maximum | 15.2 GB | 2.9 GB |
   | `MemorySwapMax` | an eighth of the maximum on top | 2.0 / 6.3 GB | 0.4 / 0.8 GB |
   | `TasksMax` (threads count) | fixed | 2048 / 8192 | 2048 / 8192 |

   - Three runaways at once still fit under the limit of all.
   - Swap is small because zram swap is memory too, and not zero so that an idle agent can be paged out.
   - 2048 tasks hold a browser, a test run and a build together. A refused fork ends nothing by itself.
4. **The high mark is close to the maximum.** The kernel's brake grows with the square of the distance over
   the mark. Measured, one process growing under a small limit: 1.6 s to the end at 97 % of 400 MB, 11.6 s at
   95 %, and at 90 % of 200 MB not within 45 s. It grows with the size of the limit: 97 % is estimated at under
   a minute for 15.7 GB, 95 % at several. The slice has no high mark, since it would slow every session for
   what one does.
5. **At the limit the whole scope ends** (`OOMPolicy=kill`), not one process of it. The kernel would take the
   largest, often the agent itself, and leave a fork loop running. It also makes systemd keep the reason.
6. **The reason is a type.** After an exit by a signal that Lotsman did not send, the scope's `Result` is read;
   `oom-kill` becomes `AgentOutOfMemoryError`, failure kind `memory`, with the peak in bytes on the record.
   The chat says "Stopped because memory ran out", a session that started this one is told `failed: memory`,
   and the next message starts the agent again. Nothing restarts by itself. An end between turns is recorded
   the same way.
7. **A scope ends with the Lotsman that started it**: `BindsTo=` and `StopPropagatedFrom=` name the unit
   Lotsman runs in. `BindsTo=` alone left the scope running over `systemctl restart` (measured). The scope
   gets SIGTERM, and SIGKILL after 5 s.
8. **Agents wait first when the processor is full** (2026-12-25). `app-lotsman.slice` has `CPUWeight=50`, where
   other apps have 100, and the example unit of `listen` has 300. An idle processor is still theirs entirely.
9. **Without scopes everything stays as it was**: in a Flatpak, off Linux, without a user manager, or with
   systemd before 254 (`--expand-environment`, needed so that a `$` in an agent's arguments survives).
   `lotsman status` says which of the two it is. `LOTSMAN_SESSION_LIMITS=0` turns the limits off.

## Consequences

- A build that needs more than a quarter of the memory ends its session. The knob is the way out for now.
- `Result=oom-kill` covers the session's limit, the limit of all and the device running out. The record does
  not say which.
- Where Lotsman does not run in a user unit (a plain SSH or console login), there is nothing to bind to. An
  agent then ends on the end of its stdin, as before.
- A process that left the agent's group on its own still outlives the agent, as before, but no longer Lotsman.
- A scope that had to be killed on Lotsman's own end stays listed as failed until the next login or
  `systemctl --user reset-failed`.
- What an agent starts with its own `systemd-run --user` sits beside the slice, in `app.slice`: neither the
  limits nor the weight reach it. Seen with a headless browser that used five cores for half an hour.
- A start takes about 18 ms longer (measured).
- The limits do not look at what else uses the memory. Reacting to that (no new sessions, ending idle agents,
  stopping the largest) is [ADR 0050](0050-reacting-when-memory-runs-low.md).
