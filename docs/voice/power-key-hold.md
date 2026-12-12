# Power-key hold

A host with a hardware key can start push to talk without a window in front: the shell launches
Lotsman and activates two GApplication actions on `eu.jumplink.Lotsman`. VibeOS does this with the
power key.

| Action | Parameter | Meaning | Same as |
|---|---|---|---|
| `app.hold` | `(bb)` = (held, locked) | `true`: key down, start recording. `false`: key up, stop and transcribe | F9 down / F9 up |
| `app.hold-cancel` | none | the hold was given up before key up: stop listening, send nothing | Esc |

## What a hold does

- The transcript goes into the entry for review and is **not sent**, as with F9 (ADR 0010, stage 2).
  Whether a hold turn should be sent is not decided by any ADR; it stays an open question.
- The order rules live in `HoldGesture` (`packages/core/src/hold-gesture.ts`): a duplicate down or up
  is ignored, an up without a down is ignored, a cancel after the up is ignored, and a hold that
  arrives before the window exists is replayed when the window attaches.
- `locked` is only recorded for the hold's duration. It widens nothing and narrows nothing yet:
  there is no mechanism that narrows tools per call (follow-up). Outward actions still go through
  the confirmation rule (ADR 0011); nothing is approved by a hold.
- The `voice` policy applies as for F9: a profile with `off` offers no hold.

## Manual test

Start the app, then from another terminal:

```bash
gapplication action eu.jumplink.Lotsman hold '(true, false)'    # key down
gapplication action eu.jumplink.Lotsman hold '(false, false)'   # key up
gapplication action eu.jumplink.Lotsman hold-cancel             # given up
```

Without a microphone: `LOTSMAN_APP_DICTATION=1` swaps in the silent fake engine
([dev fixtures](../dev-fixtures.md)). The headless check
`scripts/probes/hold-actions.sh` runs exactly this on a private bus:

```bash
gjsify workspace lotsman-cli build:app
<werkstatt>/scripts/headless-run -- scripts/probes/hold-actions.sh
```
