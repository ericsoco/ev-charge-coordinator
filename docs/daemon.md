# Daemon operations

Runbook detail behind the README's [Long-running daemon](../README.md#long-running-daemon)
section: launchd lifecycle, keep-awake behavior, verification commands, and
operational caveats. Runtime behavior of the decision engine, session monitor,
and re-targeting lives in [design.md](./design.md).

## Ways to run the daemon

`daemon` is the long-running collector and decision engine, with three run
modes (flags after ` -- ` when invoked via npm):

- **foreground** — `npm run daemon`; logs print in the Terminal and are
  appended to `daemon.log`/`daemon.err.log` (the same files the other modes
  write), Ctrl-C stops.
- **background** — `npm run daemon -- --bkgd`; the same daemon detached from
  the Terminal, logging to `daemon.log`/`daemon.err.log` so `daemon logs`
  observes it like any other mode. Stop it with `npm run daemon -- stop`.
- **Login Item** — `npm run daemon -- install`; runs under launchd at every
  login (see below).

All modes take the same single-instance lock (`daemon.lock`): only one daemon
runs at a time, and `npm run daemon -- stop` stops whichever is running — the
launchd agent is booted out first (KeepAlive would resurrect a merely-signaled
launchd daemon), then any lock-holding process is signaled.

## Run at login (macOS launchd)

To keep the daemon running without an open terminal, install it as a per-user
**LaunchAgent**:

```bash
npm run daemon -- install           # build + render launcher & plist + bootstrap into your gui domain
npm run daemon -- install --dry-run # show exactly what it would do; changes nothing
npm run daemon -- stop              # stop the daemon (launchd bootout; agent stays installed) and any --bkgd run
npm run daemon -- restart           # stop (if loaded) + bootstrap the installed plist; no file changes
npm run daemon -- uninstall         # bootout + remove the plist (keeps store, logs, credentials)
```

These wrap `scripts/install-daemon.sh` / `scripts/uninstall-daemon.sh` — the
same actions, runnable without leaving the program.

## Keeping the Mac awake

A daemon that watches for vehicle plug-ins must itself be awake: when macOS
suspends the agent, every poll freezes, and a car that wakes on plug-in
(then re-sleeps if charging does not begin) is invisible in that window.

- The launcher wraps the daemon in `caffeinate -s` (PreventSystemSleep). The
  assertion is honored **only on AC power** — on battery macOS ignores it and
  the machine sleeps normally. Unlike `sleep 0`, it also covers the
  lid-closed (clamshell) case.
- **Waking is self-healing (state-based, not delta-based).** The first rich
  read after sleep re-evaluates the session monitor against *current* state —
  EV SoC from that read, home SoC once the sampler's first fresh sample lands
  (samples older than ~5× `batterySampleSec` are treated as missing, so stale
  pre-sleep data never stops or fails to stop a charge); missed plug-ins,
  sessions, and charge targets are reconstructed from the store; and the
  planned solar re-targeting recomputes from current SoCs on wake (with resume)
  instead of replaying missed updates. What sleep still costs, accepted:
  **nothing software-side can stop charging while the Mac sleeps** — the
  sub-minimum case stays capped by the car's own limit floor (50% on Tesla), the house buffer's only
  backstop is Franklin's hardware, and a session that both starts and ends
  entirely during sleep is never observed.
- Alternative / belt-and-suspenders: `sudo pmset -a sleep 0` — system-wide,
  unlike the launcher's scoped assertion.
- The log tells you what happened either way: `[ev-poll] vehicle asleep —
  waiting…` heartbeats prove the daemon is alive while the car sleeps;
  `[ev-poll] vehicle asleep at init — waking once…` marks the one-time wake
  live auto-start performs to check plug-in state at boot;
  `[daemon] <task> ran Nm late` warns when timers were suspended anyway; and
  `[ev-poll] charging …` lines track progress every rich read during a
  charging session. Forwarded proxy failures are one line each and start
  with `[proxy] ERROR:` (network down, upstream timeout, flaky upstream —
  full tracebacks are suppressed by design); grep `ERROR:` to find them.
  All daemon log lines start with a local timestamp.

## Verify and operate

Label `com.transmote.ev-charge-coordinator.daemon`:

```bash
launchctl print gui/$(id -u)/com.transmote.ev-charge-coordinator.daemon | grep -E $'^\t(state|pid) ='
npm run daemon -- logs     # print recent daemon.log lines (--follow to stream, --err for daemon.err.log)
launchctl kickstart -k gui/$(id -u)/com.transmote.ev-charge-coordinator.daemon  # restart in place
launchctl bootout gui/$(id -u)/com.transmote.ev-charge-coordinator.daemon       # stop (until reinstall/login)
npm run status                                                       # daemon + store summary
```

The tab-anchored grep selects only the job-level lines: `launchctl print`
also reports the job's `resource coalition` and `jetsam coalition` entries,
each with its own deeper-indented `state = active`.

## Caveats

- **Node upgrades:** the agent runs a launcher shim
  (`~/.ev-charge-coordinator/EV Charge Coordinator`) that resolves `node`
  (via nvm or PATH) at each launch — a node upgrade needs no reinstall.
  Re-run `scripts/install-daemon.sh` if the repo directory moves.
- **Login Items title:** macOS names the login item after the launcher shim,
  so it appears as **"EV Charge Coordinator"** (previously "Node.js
  Foundation" — the node binary's signer identity). The old entry may linger
  in System Settings → Login Items until logout/restart.
- **Sleep:** launchd suspends the agent while the Mac sleeps; the first poll
  after wake catches up (a car is usually awake then) — see
  [Keeping the Mac awake](#keeping-the-mac-awake) above.
- **Logs:** launchd does not rotate them; the daemon logs sparsely — truncate
  with `: > ~/.ev-charge-coordinator/logs/daemon.log`.
- **`exit` interplay:** `npm run exit` stops the Franklin proxy the
  daemon owns; the next battery tick re-attaches (respawning it if needed) and
  re-authenticates, so sampling self-heals. The daemon itself keeps running.
- **Weather** collects only after `set-home-location` has stored the home
  location; **EV rows** accumulate only while the car is awake (by design).

