# Changelog

All notable changes to NotchNux are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed — Unified **Agents** tab (Claude Code + Antigravity)
- Renamed the `Claude` tab label to **Agents** (pill zone: `Agent sessions`,
  feature: `Agents in the pill`; internal id `claude` kept for compatibility),
  and added `agy` / `antigravity` / `agents` quick commands.
- Unified all 5 views for both agents via a read-only local scanner
  (`src/tools/agy-config.py`):
  - **Sessions**: side-by-side `CLAUDE CODE` and `ANTIGRAVITY` sections plus a
    header button to focus the Antigravity window from any view.
  - **Tokens**: combined, Claude Code, and Antigravity breakdowns.
  - **MCP**: adds `ANTIGRAVITY MCP` servers with tool counts (click opens
    schema folder or focuses Antigravity).
  - **Rules**: adds `ANTIGRAVITY RULES` (global `CLAUDE.md`/`AGENTS.md` and
    plugin rules) with edit buttons.
  - **Plugins**: adds `ANTIGRAVITY PLUGINS` with enabled/disabled state and
    notes when personal skills are shared with Antigravity.

### Fixed
- Clamped multi-line notification peeks (3 lines + `(+N more lines)` summary
  and a 240 px height cap) and aligned the icon to the top on multi-line
  bodies so raw scripts (such as Antigravity `Requesting your permission:`
  notifications) no longer stretch the notch vertically. Permission
  notifications from Antigravity also get a **Focus Antigravity** button,
  click-to-focus, and an entry in Recent Alerts.

### Added — Agent command center, live Antigravity sessions, command dropdown & alerts drawer
- **Claude approvals & questions**: inline pending-actions card inside
  `Claude → Sessions` (with `[1/N]` queue counter, color-coded risk badges,
  readable `key: value` MCP args, compact red/green diff preview for small
  `Edit`/`Write` calls, inline **Deny with note…** input, and clickable buttons
  for single multiple-choice `AskUserQuestion` prompts). High-context sessions
  (`≥ 80% ctx`) also show a quick `/compact` button.
- **Live Antigravity sessions & alerts**: tails active Antigravity
  conversations (`src/tools/agy-sessions.py`) into the pill dots and
  `Claude → Sessions`, with completion/question alerts that focus the
  Antigravity window on click.
- **Interactive command bar dropdown**: `/` and `?` searches render up to 5
  arrow-key/click-selectable rows in the command bar.
- **Recent Alerts drawer**: bell icon with unread dot in the header opens a
  history of the last 15 pill alerts with relative age, click-to-act, and Clear.

### Added — Remote reinstall, Maintenance tab, VPN alerts, quick commands & token tracking
- **Update & Reinstall…** in the `⋯` menu runs `src/tools/reinstall.sh` (pulls
  from the tracked GitHub remote and runs `install.sh --no-prompt`), storing
  `.source-dir` and `.installed-commit` in the extension folder.
- **Maintenance view (`Dev → Maint`) & failed systemd unit alerts**: alerts
  shortly after login when any system or user systemd unit has failed; scans
  reclaimable Docker/Go/uv/npm caches and journal size; runs safe cleanups
  (including **Stop loop** on restarting Docker containers) and opens sudo /
  `dev-setup` scripts in your terminal.
- **VPN disconnect alerts & uptime**: alerts when Tailscale or Forti drops
  unexpectedly (click to reconnect) and shows connected uptime in the Tray row.
- **Command bar quick actions & search**: supports bare keywords (`bal`, `perf`,
  `saver`, `maint`, `prune`, `tokens`, `ram`, `vpn`, `reinstall`, `lock`,
  `suspend`) and `/` or `?` command search.
- **Tokens view (`Claude → Tokens`)**: tracks local **Claude Code** and
  **Antigravity** token usage (Today / 7 days, cache hit %, per-model split,
  and live Claude rate limits) via an incremental byte-offset scanner
  (`src/tools/token-stats.py`).

### Added — Swap meter and high memory alerts
- The Tray tab's System card now shows a **Swap** meter alongside Memory,
  flagging `off` in amber when no swap is active.
- Optional **High memory alerts** (on by default, toggle in Preferences →
  Features) show a banner in the pill when RAM usage crosses 85 % or 95 %
  (with hysteresis so hovering near a threshold doesn't repeat alerts), noting
  `No Swap` when swap is disabled; click the banner to open the System tab.

### Added — a wardrobe that fits, and houses to choose
- **Clothes drawn at the animal's own scale**: hats, scarves and the rest now
  sit right on the animal instead of floating near it. Three slots: head,
  neck and back, so one item of each can be worn together.
- **New items**: a **cape** (back) for 10 completed focus sessions and a
  **party hat** (head) for 100 pets. A **bow tie** and a **bandana** (both
  neck) turn up when digging, as the beanie and scarf do. The straw hat,
  bell and crown still come from 5, 7 and 14-day meal streaks.
- **A picture wardrobe**: the Pet tab shows each item as a tile; a locked
  one says how to earn it when you hover it.
- **Seven houses to choose from** in a new House card: burrow, basket, den,
  hutch, tent, mushroom and box. Each has a little light in the door.
- **The animal walks into its house** to sleep and hops out when it wakes.

### Changed
- The ribbon is now a bandana; saves that owned or wore the ribbon keep it.

### Added — Google Tasks & Calendar (optional, off by default)
- **Google Tasks in the Tasks tab**: pick one of your Google task lists in
  Preferences; the Tasks tab, the Home card and the `t` command then add,
  tick, rename and delete in it. Refreshes every 5 minutes while the tab is
  open. Stars stay local (`gtask-stars.json`).
- **Create and edit calendar events**: a **+** on the Calendar day strip and
  Edit/Delete on events from writable calendars; repeating events ask
  *This event* or *All events* on delete.
- Both go through GNOME's Evolution Data Server and the accounts in
  Settings → Online Accounts (no Google login inside NotchNux), in a helper
  process so a slow network never blocks the shell. Needs
  `gir1.2-ecal-2.0 gir1.2-edataserver-1.2` (Ubuntu/Debian) or
  `evolution-data-server` (Fedora).
- A failed save is undone in the notch with a *Couldn't save to Google*
  alert (*Couldn't save the event* for calendar events), and the typed text
  is kept; a timed-out save re-reads instead.
- Without the libraries, Preferences' Status row (for either switch) shows
  the install command and the Calendar tab says *Calendar editing isn't
  available*. A list deleted on the web reads *This list is gone — pick
  another list*; a list unreachable at login is retried once after 30 s.

### Fixed
- Super+/ now opens the notch from the Activities overview.

### Added — post-it notes
- The Notes tab is now a board of colour-coded post-its (yellow, green, blue,
  pink, purple), each autosaved, with undo for deletes.
- **Pin to desktop**: a pinned note appears as a 180×180 card on the wallpaper,
  under your windows. Drag it anywhere (it stays inside the screen, and comes
  back if its monitor is unplugged); double-click it to edit in the notch.
  A desktop-icons extension (such as Desktop Icons NG) draws its own layer
  over the wallpaper and can cover pinned post-its.
- Notes are stored in `~/.local/share/notchnux/notes.json`; an old `notes.md`
  becomes one post-it and is kept as `notes.md.bak`.

### Added — live activities API
- Scripts and apps can show a title, a line of text, a progress bar and an
  icon in the pill over D-Bus: `io.github.notchnux.Activities` on the session
  bus name `io.github.notchnux`, with `Show`, `Update` and `End`. An activity
  stays until `End`, its timeout (1–600 s, default 8 s) or a click on it. At
  most 8 at once and 20 calls a second per caller; titles are cut at 60
  characters and bodies at 120, and text is never read as markup.
- `notchnux-activity show|update|end` wraps the calls
  (`id=$(notchnux-activity show Build --progress 0.2)`); `install.sh` offers to
  link it into `~/.local/bin`.
- On by default; turn it off in Preferences → Features → *Live activities API*.

### Added — screen sharing and recording indicator
- A red icon in the pill while the screen is shared (screen cast, remote
  desktop) or recorded (including GNOME's own screencast). Click it for a
  **Stop** button that ends them.
- The Tray tab's **Screenshot** tile turns red and reads *Recording* or
  *Sharing* meanwhile; a click on it stops them too.

### Added — follow the system accent
- On GNOME 47+, Preferences → Appearance has an **Accent** choice: *Custom* or
  *System*. With System the notch uses GNOME's accent colour and recolours live
  when it changes in Settings → Appearance. GNOME 46 has no such setting, so the
  option is hidden there and the custom accent is used.

### Added — keyboard shortcut, command bar and keyboard navigation
- **Super+/** toggles the notch from anywhere and opens it with a command bar
  (change or disable the shortcut in Preferences → Keyboard). The bar takes
  `t <task>` (`!` stars it), `25` / `25m` / `1h` for focus, `=` for math, a tab
  name to open it, and `n <note>` to create a new post-it. Press the
  shortcut again to close.
- In the dashboard, Left/Right switch tabs, Ctrl+1…9 open a tab by position,
  Tab / Shift+Tab move focus (with a focus ring) and Esc closes. Esc in a
  field, an open note, a task being edited or the Wi-Fi/Bluetooth sheet
  leaves that first.

### Added — runs on GNOME Shell 46 to 51
- NotchNux now loads on GNOME 46, 47, 48, 49, 50 and 51 (it was 50 only,
  and showed as "out of date" on 51).
- GNOME 51 removed the `vertical` widget property and `Shell.GLSLEffect`.
  Layouts now pick `orientation` or `vertical` for the running shell, and the
  notch mask, wallpaper deck, wallpaper reveal and rounded camera preview
  share one shader base that uses `Clutter.ShaderEffect` on 51 and
  `Shell.GLSLEffect` before it.
- The wallpaper reveal on GNOME 51 decodes the new image itself, since
  Mutter no longer loads background files.
- On GNOME 46–47 the notch stays drawn over maximized windows with *Reclaim
  panel space* on (the unredirect inhibit only worked on 48+).

### Fixed — less CPU and heat from the pill and over fullscreen apps
- A paused track's long title no longer scrolls forever: the title and the
  EQ bars move only while a track plays (each frame of them is a redraw of
  the screen). The title also scrolls again after an island alert, and
  *Scrolling track title* in Preferences starts and stops it right away.
- With *Hide top panel* and *Reclaim panel space* on, a fullscreen app
  (video, game) was composited every frame just to draw the notch over it.
  The notch now tucks away for it, so the app is scanned out directly; it
  comes back over the app for alerts, notification peeks, the pointer at
  the top centre and the mic/camera dots. A window that opens already
  maximized now gets the notch drawn over it too (it used to vanish).

### Added — context and cost per Claude Code session
- Each session's row in the Claude tab shows how full its context window
  is ("55% ctx", green / yellow / red) and what it has cost so far, from
  Claude Code's own status-line numbers.
- The usage card says when the 5-hour window fills at the last hour's pace
  ("full by 15:40 at this pace"), when that's before it resets.
- The status-line step (Preferences → Claude Code → Usage limits) also saves
  each session's numbers to `$XDG_RUNTIME_DIR/notchnux-claude/` (gone at
  logout). Already connected? The row shows **Update** to add that.

### Added — power mode in the Tray
- A **POWER MODE** card in the Tray: Saver · Balanced · Performance (the
  ones this computer offers), set the way GNOME's own Power Mode sets them
  (power-profiles-daemon over D-Bus; no password for the active session).
  It follows changes made elsewhere while the Tray is open, says why when
  Performance is held back (on your lap, running hot), and stays hidden
  without power-profiles-daemon.

### Added — pick the Dev tab's terminal (Warp)
- Preferences → *Dev tab* → **Terminal**: the system default
  (`xdg-terminal-exec`, named in the list) or **Warp**, when installed. The
  Dev tab's terminal, logs and claude buttons open there. Warp takes no
  command line, so a folder opens as a new tab (`warp://action/new_tab`),
  and a command (`docker logs -f …`, `claude`) runs through a Tab Config
  NotchNux writes to `~/.local/share/warp-terminal/tab_configs/notchnux.toml`
  and opens with `warp://tab_config/notchnux`.

### Added — Dev tab: containers, ports and projects
- A **Dev** tab (opt-in, Preferences → Tabs) with a **Containers** view:
  Docker containers grouped by compose project — running, restarting,
  paused, and those that exited with an error in the last day (clean exits
  and old crashes, like a reboot's exit 255, are left out). A row opens its
  logs in your default terminal (`docker logs -f`); its buttons restart it
  and stop or start it; port chips open `http://localhost:PORT`.
- Crash alerts: while the tab is enabled, `docker events` runs in the
  background (it prints only when a container starts, dies or stops). A
  container that dies with an error — not one you stopped, however long
  its shutdown takes — raises an alert; if it keeps dying (3 times in 2
  minutes) a second one says so, and then it stays quiet until it has been
  up for 5 minutes. When Docker stops or starts after login, the watcher
  keeps retrying (every minute at most).
- A **Ports** view: what listens on a TCP port (`ss -ltnp`), your own
  processes with the folder they run in, and Docker's published ports with
  their container's name; each marked *local* (this computer only) or
  *network* (every interface). A row opens `http://localhost:PORT`; the
  stop button asks once ("Stop?"), then sends the process SIGTERM (or runs
  `docker stop`). Other users' ports (cups, DNS) are only counted. Ports
  forwarded by rootless Docker or Podman (rootlesskit, pasta, …) go to
  their container, so Stop never takes every container down. Port ranges
  count each port.
- A **Projects** view: the git repositories in the folders you pick in
  Preferences → *Dev tab · Projects* (searched 3 levels down, repos inside
  repos included, hidden folders and `node_modules` & co. skipped), most
  recently used first. The newest 20 show their branch, changed files and
  ahead/behind (`git --no-optional-locks status`, so a commit running in a
  terminal never meets a lock; with `core.fsmonitor` off, so a repo's own
  config can't make the notch run a program). A row opens the repo in your
  editor (the Claude Code one from Preferences, or the file manager); its
  buttons open a terminal there or start `claude` in it.

### Added — VPN in the Tray
- A **VPN** row in the Tray's connectivity card, shown when Tailscale or the
  Forti VPN (`openfortivpn` with `/etc/openfortivpn/config`) is installed.
  The round button connects the last VPN you used (or turns off what's on);
  the chevron lists each one with its state, a switch, and what to do when
  it needs a setup or a login (the Tailscale login link opens in the
  browser).
- **VPN in the pill** (Features, on by default): a VPN icon while one is
  connected, checked every 30 seconds only while the feature is on.
- `src/tools/vpn-setup.sh`, run once with sudo by you (never by NotchNux):
  a systemd unit, `notchnux-forti.service`, for `openfortivpn -c <config>`
  (no automatic restart, so a wrong password can't lock the account, and
  never started at boot), a polkit rule that lets only your user start and
  stop it, and `tailscale set --operator` for Tailscale. Each part only if
  that VPN is installed (Forti also needs its config); `--config FILE` for
  another Forti config, `--remove` undoes it.

### Added — what Claude Code sessions are doing
- Preferences → Claude Code → **Show what sessions are doing**: a working
  session's row in the Claude tab says what it's doing right now — Bash's
  own description ("Run the tests") or the command, "Editing tray.js",
  "Reading sensors.js", "Searching …", "Fetching code.claude.com", an MCP
  server and tool, a subagent's task. Its folder comes back when the
  session stops working. The pill is unchanged.
- Connect adds a `PreToolUse` hook with `"async": true` to
  `~/.claude/settings.json`: Claude Code runs it in the background and
  never waits for it, and its exit code can't block a tool. It posts each
  tool call to NotchNux through the same private socket as approvals
  (which now runs while either is connected); with NotchNux off, curl
  fails quietly. Disconnect removes only that entry. A very large call
  (a Write of a big file) is read from its start only, so the shell never
  parses megabytes for one line of text.

### Added — Claude Code monitor (opt-in)
- A **Claude** tab lists your running Claude Code sessions (working, needs
  approval, has a question, done, and for how long) with your 5-hour and
  weekly usage. Click a session to bring its terminal forward.
- **Claude Code in the pill** (Features): one dot per session plus the
  5-hour usage in the pill, and a short alert when a session finishes or
  needs you.
- Preferences → Claude Code → **Connect** adds a small step in front of your
  status line in `~/.claude/settings.json` that saves the usage numbers to
  `~/.cache/notchnux`; your status line keeps working, and **Disconnect**
  restores the original. Sessions are read from `~/.claude/sessions`.
  Nothing leaves your machine. Both are off by default.
- Preferences → Claude Code → **Approve from the notch**: permission prompts
  show on a banner with **Allow / Always allow / Deny** that stays until you
  answer, even during Do Not Disturb. The terminal prompt keeps working;
  answering there clears the banner, and clicking the banner (or Open
  terminal) hands the prompt back to the terminal. In auto mode the banner
  shows only once Claude Code really asks you, not for the requests its
  auto mode settles by itself. Allow is offered only when the banner
  shows everything it would approve (file edits and unshown options go to
  the terminal), and Always allow shows the rule it adds. Connect adds a `PermissionRequest`
  hook to `~/.claude/settings.json` that hands each prompt to NotchNux with
  `curl` over a socket in your runtime folder, which only your user can
  reach; NotchNux listens only while connected. A command too long to show
  in full, prompts inside subagents, plan approvals and Claude's questions
  are approved in the terminal.
- The Claude tab has **Sessions · MCP** views. MCP lists servers that need
  `/mcp` (a login, or a recent failure), read from Claude Code's own cache,
  and a short alert says when one newly does. **Check now** runs `claude mcp
  list` in the newest session's folder, with that session's own environment
  (so servers see your terminal's PATH), and lists the failures with their
  reason, then the connected servers with their command or URL. With no
  session running, Check now waits for one: the desktop's PATH would fail
  servers started through nvm & co., and Claude Code would then skip them in
  every session for 15 minutes. Long lists scroll.
- Sessions has a **Remote Control for new sessions** switch
  (`remoteControlAtStartup` in `~/.claude/settings.json`; off removes the
  key again). Each running session's row has **/rc** and **/rename**
  buttons: Claude Code only takes those at the session's own prompt, so
  they copy the command and bring its terminal forward.
- An **open in editor** button (Preferences → Claude Code → Editor: VS Code,
  Cursor or Antigravity, whichever is installed) opens `~/.claude` with the
  current view's file (`settings.json`, or `~/.claude.json` for MCP), and
  each Rules group has its own button for that file.
- A **Rules** view switches the default permission mode for new sessions
  (Default / Accept edits / Plan / Auto; never bypassPermissions) and lists
  the allow / ask / deny rules from `~/.claude/settings.json` and each
  running session's `.claude/settings*.json`. × asks once, then removes the
  rule; files keep their own layout and the old copy is kept as `name~`.
- A **Plugins** view turns plugins on or off with `claude plugin
  enable/disable` (open sessions pick it up after `/reload-plugins`), and
  personal skills (`~/.claude/skills`) and each running session's project
  skills on or off through `skillOverrides`; turning one back on removes
  the override, so the file returns to how it was. Skills follow Claude
  Code's order (admin policy, the folder's local settings, its project
  settings, then yours): a personal skill says where a running session's
  folder decides otherwise, and those folder overrides are listed with a ×
  to remove them.

### Added — temperatures and fan control (beta)
- Preferences → **Temperatures & fan**, all off by default and read from
  the kernel's hardware sensors (`/sys/class/hwmon`):
  - **Temperature in the pill**: one sensor (CPU, SSD or GPU, whichever
    this computer has) next to the pill's stats, coloured as it warms up.
  - **Temperatures in Tray**: every sensor that reports gets a meter in the
    Tray's System card. A discrete GPU that's asleep reads *asleep*
    instead of being woken up to read it (ThinkPads report their NVIDIA
    card through the laptop's own sensor chip; elsewhere an NVIDIA card,
    which doesn't report there, is left out).
  - **Fan control (beta)**: Auto · Low · Med · High · Max · Off in Tray,
    with the fan speed. It stays locked until you run
    `sudo sh src/tools/fan-setup.sh` once (it lets your user set the fan's
    `pwm` files; `--remove` undoes it). A manual level goes back to Auto
    when the CPU reaches 85 °C or can't be read, when you turn the setting
    off, and when NotchNux stops (screen lock, logout); it is never
    restored at login. On ThinkPads the setup also turns on the firmware's
    2-minute fan watchdog, so even a crash can't leave the fan off.

### Added — keep the fan level you set
- Preferences → *Temperatures & fan* → **Back to Auto when hot** (on by
  default). Off: a manual fan level stays when the CPU reaches 85 °C or
  can't be read, instead of going back to Auto, and NotchNux no longer
  hands the fan back when it stops (closing the lid locks the screen, and
  GNOME stops extensions on the lock screen). The level is remembered and
  put back as NotchNux starts again (unlock, login), since the firmware may
  reset it on resume. NotchNux still re-sends it every minute while it
  runs, so a ThinkPad's fan watchdog keeps it.
- `fan-setup.sh --no-watchdog` also turns the ThinkPad fan watchdog off at
  once, so a kept level lasts while the screen is locked too.

### Added — header shortcuts, 1 to 8
- Preferences → Tabs → **Header shortcuts** sets how many tabs sit beside
  Home, 1 to 8 (5 before, still the default). Lowering it hides the extra
  shortcuts; raising it again brings them back until you next edit them in
  the grid.

### Changed — extensions.gnome.org readiness
- Clipboard history is now opt-in for new installs (Preferences → Tabs);
  the metadata description declares clipboard and network use.
- Logging goes through one helper: each distinct error is logged once per
  session (a failing poll can't flood the journal) and diagnostic messages
  only appear with `NOTCHNUX_DEBUG=1`. No more enable/disable log lines.
- No synchronous file IO left in the shell: the config, tasks, notes, focus
  state, pinned clips and weather cache load asynchronously at enable, and
  CPU, network, RAM and backlight readings, the lyrics cache and the live
  config reload are async too. (The prefs window, a separate process, still
  reads the config synchronously before each save.)
- `shell-version` is now just GNOME 50, the only version it has been tested on.
- Added `pack.sh` to build the upload zip.

### Fixed
- The wallpaper thumbnail worker is killed when the extension is disabled
  instead of being left to finish on its own.
- Preferences rows with "&" in their text show it again: "Volume &
  brightness in the notch", "Charging & low battery alerts", and a
  wallpaper folder, GSConnect device or mirrored indicator with "&" in its
  name (they showed an empty title).
- A banner whose text wraps (a long Claude Code command) no longer hides
  its last line under the action buttons, and it shows the command exactly,
  without a hyphen where a long word wraps.
- The Tray's network meter no longer counts VPN traffic twice: tailscale,
  ppp, tun and wg links are skipped, like docker and bridge links.
- The privacy dots' microphone and camera monitors stop retrying after 5
  failures in a row, as intended (they retried forever); a monitor that
  worked again gets fresh retries.
- Armed confirm buttons ("Remove?" in the Claude tab's Rules) grow to fit
  their word instead of being cut in the round button.
- Commands NotchNux runs (claude, and now tailscale, docker, git, ss) share
  one runner, `src/helpers/proc.js`, that also returns their error output
  and keeps their output when stderr has a non-UTF-8 byte.

## [1.6.1] - 2026-11-01

### Fixed — text fields trapping the notch open
- Clicking into a text field (Add a task, notes, search…) and then clicking
  outside no longer leaves the field focused with the notch stuck open. While
  a field has the keyboard, the notch holds a modal grab that routes every
  click to itself, so the outside-click check now goes by click position:
  outside the notch closes it, inside but off the field just drops focus so
  hover-out closes it again.

## [1.6.0] - 2026-11-01

### Changed — Wallpaper tab is a slit deck
- Images are now slanted slits; the current one opens to full width and the
  row slides (spring, velocity-preserving) to keep it centred, with a little
  parallax and dimming on the neighbours. Wheel or trackpad steps move the
  selection instantly and the wallpaper is applied once you stop scrolling.

### Added — animated wallpaper changes on the desktop
- A new wallpaper is revealed on the desktop (above the background, under
  windows) before GNOME takes over: grow from the notch, slanted wipe, fade or
  none — *Settings → Wallpaper → Change animation*. Applies to timed rotation
  too.

## [1.5.0] - 2026-11-01

### Added — drag & drop onto the Shelf
- Drag a file from Files, the desktop or any app toward the notch: it opens on
  the Shelf, the drop zone lights up ("Release to add") and dropping copies the
  file in. Wayland only hands drag data to app windows, so a tiny invisible
  helper window (`src/tools/drop-catcher.js`) sits under the open dashboard for
  the length of the drag; it is hidden from the window list and exits after a
  few idle minutes.

### Fixed — GNOME 50 input
- The Wi-Fi / Bluetooth sheets' close (X) button and rows did nothing: a
  press handler returning `EVENT_STOP` cancelled St.Button's click gesture.
- `ClutterEvent.get_source()` returns null on GNOME 50, so every "was this
  click inside…" check failed silently (tapping a Wi-Fi row closed the sheet;
  the pill's right-click and swipe area tests). Now uses
  `global.stage.get_event_actor()`.

### Added — island behaviour (inspired by Dynamic Ledge)
- **Alerts in the notch.** Volume, brightness and other GNOME level pop-ups,
  charging, low battery (20 % / 10 %), headphones connecting and a heads-up
  5 minutes before a calendar event grow out of the pill for a moment, one at a
  time (same-kind alerts update in place; key-press feedback is never queued).
- **Hide when idle** (off by default). The island tucks into the top edge while
  nothing is live and comes back for music, timers, the mic/camera and alerts,
  or when you rest the pointer at the top centre. Once revealed (or after the
  dashboard closes) the pill stays up for 4 s of real idleness before tucking,
  instead of vanishing the moment the pointer moves off it.
- **Grid launcher.** The header now holds Home plus up to five shortcuts; every
  tab and toggle lives behind the new grid button. Hold a tile (or press Edit)
  to choose the shortcuts.
- **Clipboard** tab: the last 20 text clips, with search and pinning. Passwords
  are skipped, and only pinned clips are saved to disk.
- **Lyrics in the Music tab.** The new lyrics button in the transport swaps the
  vinyl and volume dial for a cover tile and timed lyrics from lrclib.net that
  scroll with the song (Apple Music's layout). The button only appears for
  songs that have lyrics; a song without them falls back to the player and the
  next one with lyrics opens straight into them. Lookups happen while the Music
  tab is open, can be turned off, and are cached (one request per song).
- **Stopwatch** in the Focus tab, with laps, shown live in the pill.
- **Keep Awake** (blocks idle and suspend), **Stats in the pill** (memory and
  CPU), two-finger **swipe** to skip tracks or pull the notch open, and a
  **right-click** quick menu on the pill.

### Changed
- **Tray rebuilt as a Control Center.** A Connectivity card (Wi-Fi, Bluetooth,
  Hotspot, Airplane Mode as round toggles; Wi-Fi and Bluetooth open their
  network/device sheets), Silence / Night Light / Screenshot / Lock tiles, thick
  drag-and-scroll Volume and Brightness sliders (click the speaker to mute), a
  Devices card and a compact System card (CPU, memory, disk, network) instead of
  seven ring gauges. Everything updates in place; meters move by transform.
- **Springs keep their momentum.** Interrupting the open/close (hovering out
  mid-open) now turns around smoothly instead of stopping dead, and a slow
  first frame no longer makes the notch jump a quarter of the way open.
- Wi-Fi and Bluetooth sheets now drop out of the header and fade away when
  dismissed, and only rebuild their rows when the list actually changes.
- Pitch-black island, system colours for status, and an island-style content
  swap (fade + slight scale from the top edge) between tabs and alerts.
- **New island look** (inspired by Hitodama's island): solid near-black,
  flush with the top edge and flared into it by concave shoulders, with no rim
  and no drop shadow. The tab rail loses its track, the active tab is an
  accent-tinted pill in the accent colour, and cards are flat, borderless tiles.
- **Glass rebuilt.** The blur now runs over a clone of the wallpaper + windows
  and is masked to the island's rounded shape by a small shader.

### Fixed
- Typing a Wi-Fi password was wiped every 3 seconds by the network list refresh.
- Logging out spammed "already disposed" errors: the shell had already torn
  down the message tray, panel and menus the notch tried to disconnect from.
- Glass blur bled past the rounded bottom corners (a background blur always
  paints a square).
- Dark smears around the notch with glass on, which never showed up in
  screenshots: a partial repaint made the blur sample the notch's own last
  frame. Fixed at the source, so the *Artifact-free blur* option (a full-screen
  redraw every frame) is gone.
- Dashboard content hung below the box for a few frames while it opened or
  closed; the island now clips to its own bounds.

## [1.4.0] - 2026-10-23

A redesign around your day, plus a full performance, stability and security
pass. The audit behind it — every finding, with how it was verified — is in
[AUDIT.md](AUDIT.md).

### Added
- **Home tab** (new default): greeting + weather, your next calendar event, top
  tasks with quick-add, the focus timer and now-playing controls.
- **Tasks tab**: add with Enter (`!` prefix stars a task), click to edit in
  place, star, delete, tick off with an animated check; **Open / Done** views and
  "Clear done". Stored in `~/.local/share/notchnux/tasks.json`.
- **Focus tab**: 15 / 25 / 50-minute sessions with automatic 5 / 15-minute
  breaks, optional **Do Not Disturb while focusing** (only ever undoes its own
  change), today's sessions and minutes, and a completion banner with
  *Start break*. Keeps running across screen locks.
- **Notes tab**: an autosaving scratchpad.
- **Live activity in the pill**: a running focus session shows its ring and
  countdown in the pill (click to open Focus); music yields to it.
- **Weather**: the 6-hour forecast strip (it was always fetched, never shown);
  the last forecast is kept and shown instantly after unlock/offline.
- **Artifact-free blur** switch for the glass styles (opt-in; see Fixed).

### Changed
- **Tab rail**: icon tabs over one travelling accent indicator; the active tab's
  label slides open. All twelve tabs fit — the old carousel hid half of them.
  Settings and the session actions moved into one **⋯** menu.
- **Motion**: the notch now blooms open on a spring with a hint of overshoot,
  folds back without bounce, swells slightly on hover, and tabs cross-slide in
  the direction you're moving. Buttons dip when pressed. All motion respects
  GNOME's *reduce animations* setting.
- Tabs are kept alive between visits and refreshed in place: switching back to a
  tab or re-opening the notch no longer rebuilds it.
- The quick-toggle formerly called *Focus* (do not disturb) is now *Silence*,
  to avoid clashing with the focus timer.

### Performance
- Wallpaper rotate/enhance and thumbnails run in a separate worker process
  instead of a per-pixel JS loop on the compositor thread (multi-second freezes).
- Adding a file to the Shelf copies asynchronously (a large file used to freeze
  the desktop for the whole copy).
- Mic/camera detection streams from `pw-dump --monitor` and a V4L2 watcher
  process instead of spawning and parsing ~230 KB of JSON in the shell every 6 s
  (~100 ms of jank per poll); the indicator now reacts in ~0.2 s.
- GeoClue, UPower, BlueZ, rfkill, logind and MPRIS start-up are fully async; the
  Music tab updates in place (volume scrolling no longer rebuilds it); the Tray
  rebuilds only the card that changed; the clock wakes once a minute; date
  formatting uses cached formatters; the dashboard is pre-warmed after login.

### Fixed
- The Shelf was wiped on **every screen lock**, not once per login.
- The notification peek **wedged GNOME's notification queue** after the first
  suppressed banner — later banners (including critical ones) never showed.
- The Studio **camera kept streaming after the notch collapsed**.
- Text fields (Wi-Fi password) never received the keyboard.
- MPRIS players were only detected by polling (`NameOwnerChanged` never fired).
- Errors after unlock / shell shutdown from callbacks outliving the notch.
- `needs an allocation` / `not in the stage` warnings on every open.
- Accessory battery types were mis-labelled; Tray's top-bar row could overflow
  the dashboard; blank preference group titles caused by unescaped `&`.

### Security
- No command lines are built from file or device names any more (Shelf
  *Reveal* uses the FileManager1 D-Bus API; Studio pipelines are built from
  GStreamer elements).
- Album art from MPRIS players is size- and type-checked and streamed with a
  hard cap; caches are pruned.
- Config, tasks, notes and caches are private (`0600` files, `0700` folders);
  the precise address is no longer written to the system journal.
- Hotspot passwords come from the kernel CSPRNG (60 bits) and are shown in a
  transient notification; critical notifications are never swallowed; the
  shell and preferences no longer overwrite each other's settings.


### Added
- **Tray tab networking overhaul — device/network lists, radio toggles, and
  in-notch scanning**:
  - The **Devices card** is now shorter and scrolls: it shows about three
    accessories at a time and scrolls when there are more, instead of capping at
    three. A **Bluetooth radio toggle** sits in the card header, and an **Add
    device…** row opens an in-notch overlay that powers Bluetooth on, scans for
    nearby devices, and pairs + connects the one you tap (works for "Just Works"
    devices; no PIN entry).
  - The **Wi-Fi card** gains a dedicated **Wi-Fi radio toggle** (alongside the
    existing hotspot button) and now lists your **saved/known networks** below the
    status line — the connected one is badged, and tapping another activates it.
    The list scrolls past ~3 entries. An **Add network…** row opens an overlay
    that scans for available access points; secure networks reveal an inline
    password field so you can join a new network without leaving the notch.
  - New NetworkManager helpers back this (saved-connection listing, rescan,
    access-point enumeration, activate-saved, and create-and-connect), plus BlueZ
    helpers for adapter power, discovery start/stop, nearby-device enumeration and
    pair-then-connect. All calls are async so the shell never blocks.

- **Backdrop blur / "glass" appearance**: a new **Glass & Blur** group in
  preferences composites a real gaussian blur of the wallpaper and windows
  behind the notch (via `Shell.BlurEffect` in `BACKGROUND` mode). Choose a glass
  style preset — **Liquid Glass** (Apple-style vivid frost), **Frosted**
  (Samsung-style neutral), **Clear** (barely-there), or **Acrylic**
  (Windows-style) — each of which sets the surface tint, opacity, rim highlight
  and blur brightness. Blur *strength* is controlled independently for the
  collapsed pill and the open dashboard, and animates smoothly between the two
  as the notch expands/collapses. Off by default; every control applies live.
  Each glass style now also carries its own recommended blur strengths, so
  picking a style applies a complete look (tint + rim + strength) and moves the
  strength sliders to match — and a **Reset to defaults** button restores the
  shipped style and strengths in one click.
- **WiFi row in the Tray tab**: a compact Wi-Fi card sits below the devices card
  (beside the mirrored top-bar row), showing the radio state and the connected
  network's name + signal. Click the row to toggle Wi-Fi on/off. A **hotspot**
  button starts/stops a Wi-Fi hotspot — it reuses an existing hotspot connection
  if you have one, otherwise creates a WPA2 access point and notifies you of the
  generated SSID and password. Uses NetworkManager; the row hides itself when
  there's no Wi-Fi hardware.
- **Pick which indicators the Tray tab mirrors**: a new **Mirrored indicators**
  group in preferences lists every top-bar / Quick Settings indicator NotchNux can
  mirror, each with its own switch, so you can hide the ones you don't want in the
  Tray tab's row. The shell publishes the list of indicators it actually sees into
  the config, so the picker reflects your real environment (open the Tray tab once
  to populate it). Everything shows by default; changes apply to the notch live.

### Fixed
- **Trailing blur outline / "breathing" shimmer on the glass surface**
  ([#1](https://github.com/Adityasah2004/NotchNux/issues/1)). With backdrop blur on,
  an outline of the pill/dashboard lingered on screen (the reporter saw it stay
  for ~5 seconds) and continuously re-rendered content — the spinning vinyl disc,
  EQ bars, the clock tick — made the frosted surface flicker/"breathe". Neither
  could be captured in a screenshot or screen recording. Root cause: Clutter's
  *clipped redraws* optimization only repaints the small rectangle that changed,
  but a `BACKGROUND` blur samples a larger region, so any partial repaint left the
  blur's sampled area stale (the artifact lives in the compositor framebuffer, not
  the scene graph — hence invisible to capture). NotchNux now disables clipped
  redraws (via the Clutter `DISABLE_CLIPPED_REDRAWS` debug flag, as blur-my-shell
  does) **only while blur is enabled**, and always restores them when blur is
  turned off or the extension unloads — since the flag is compositor-global.
- **Glass & Blur settings never returned to their defaults.** Switching the glass
  style only changed the frost look and left the blur-strength sliders untouched,
  and there was no way to restore the shipped values once they'd been moved. Glass
  styles now carry and apply their own strengths, and a **Reset to defaults**
  button restores the default style and blur strengths in one click.
- **Notch vanished behind a maximized window with "Reclaim panel space" on** (even
  without true fullscreen), flickering back only while scrolling or taking a
  screenshot. With the panel strut reclaimed, a maximized window reaches the very
  top of the monitor and Mutter unredirects it (direct scanout), so nothing drawn
  above it — the top-chrome notch included — was composited. NotchNux now inhibits
  unredirection **only while a window is actually covering the top strip** (tracked
  via window restack/resize signals), keeping the notch drawn over the covering
  window without disabling direct scanout the rest of the time — so fullscreen
  video keeps its scanout path when nothing overlaps the notch. Released
  automatically when the covering window moves away or the feature is turned off.
- **Mirrored GSConnect tile opened the whole system menu.** GSConnect's Quick
  Settings toggle keeps its device list in a QuickToggleMenu, which (unlike an
  old-style panel menu) has no boxpointer and expands inside the Quick Settings
  grid — so the previous "click = open the menu" path popped it up over the
  system-menu area instead of under the notch. Clicking a mirrored Quick Settings
  tile now performs the toggle's primary on/off action (flipping `checked` for
  toggle-mode toggles like GSConnect's service and Caffeine's inhibitor) with no
  stray menu.

## [1.3.0] - 2026-07-30

### Added
- **Mirror top-bar indicators**: the Tray tab now shows a "TOP BAR" row that
  mirrors the GNOME panel's status area (extension indicators + system icons).
  Clicking one opens that indicator's own menu anchored under the notch, so you
  can reach your extensions with the panel hidden. Non-destructive — the real
  panel keeps its actors. Toggle it with the new **Mirror top-bar indicators**
  feature switch (on by default). Hovering an icon now shows a tooltip with the
  indicator's name, so unlabelled icons (Caffeine, etc.) are identifiable.
- **Scroll the top edge to switch workspaces (with the panel hidden)**: some
  extensions let you scroll over the GNOME top bar to change workspaces, but
  hiding the panel removes that region. The new **Scroll top edge to switch
  workspaces** feature mounts an invisible full-width strip along the very top
  of the screen that captures scroll and switches workspaces itself — so the
  gesture keeps working with the bar hidden. Only active while "Hide top panel"
  is on; clicks pass through and it reserves no space. Off by default.

### Fixed
- **Notch vanished when maximizing a window with "Hide top panel" + "Reclaim
  panel space" on.** The notch is now mounted with `trackFullscreen: false`, so
  a maximized/fullscreen window no longer hides it. The panel is also kept
  hidden reliably: GNOME re-shows `panelBox` during its own region recomputes
  (opening/maximizing a window, workspace switches), so we watch its visibility
  and re-hide it while "Hide top panel" is on instead of flickering back.

## [1.2.0] - 2026-07-30

### Added
- **Wallpaper rotation**: a new **Wallpaper** dashboard tab plus a **Wallpaper**
  group in the preferences window. Rotate the desktop background through a
  chosen folder of images on a custom interval (seconds/minutes/hours), in
  sequential or random order, with optional auto-pause on battery and in
  fullscreen. The dashboard tab is a horizontal filmstrip of thumbnails —
  scroll through them or click one to switch immediately; landing on an image
  makes it current and restarts the rotation timer.
  - Only still images (JPG/PNG/WebP/etc.) are supported: GNOME on Wayland
    renders the background itself and accepts a static image URI only, so
    video/GIF/live wallpapers can't be drawn behind the desktop.
  - New `WallpaperHelper` (`src/helpers/wallpaper.js`) owns folder scanning,
    the `org.gnome.desktop.background` GSettings writes, the rotation timer,
    and auto-pause; settings persist to `config.json` under a `wallpaper` key.

## [1.1.0] - 2026-07-16

### Added
- **Native preferences window** (`prefs.js`): a GTK4/libadwaita settings window
  (Appearance, Tabs, Features, Quick Share, System) launched from the gear
  button via `extension.openPreferences()`. It shares `ConfigStore` with the
  shell, writing to `~/.config/notchnux/config.json`.
- **Live config reload**: the shell watches `config.json` and re-applies accent,
  tab order, and feature toggles as soon as the preferences window writes them —
  no shell restart required.
- **Quick Share via GSConnect**: send shelf files to paired GSConnect devices
  through the `shareFile` GAction, with a per-file Send action, a multi-device
  picker, and a footer that reports device state.
- **Shelf drop zone**: a click-to-browse / paste-a-file target
  (`pasteFilesFromClipboard` via `wl-paste`), standing in for Wayland
  drag-and-drop.
- **Pill notification indicator**: a bell + unread count on the collapsed pill
  that follows the accent colour and reflows the pill width.

### Changed
- **Analog clock** redesigned: a rounded-square dark body with a light circular
  dial, hour ticks, and dark hands for contrast.
- **Media timeline** fill is now pinned to the base's top-left via `FixedLayout`
  so it grows strictly left-to-right instead of floating centred.
- **Calendar** anchors its fetched event window to today and debounces the
  scroll flush, so scrolling rebuilds only the agenda instead of the whole tab.
- `install.sh` now installs `prefs.js`.

### Removed
- The in-notch settings panel, its tab-order drag machinery, toggle widgets,
  and associated CSS, now that the native preferences window owns that UI.

### Fixed
- The Alerts tab count badge wraps its label in a `Bin` so the digit always
  receives an allocation and no longer collapses to an empty dot.

## [1.0.0] - Initial release

- First release of the NotchNux GNOME Shell extension: a dynamic pill-shaped
  notch and dashboard panel for media, system monitoring, weather, a files
  shelf, and connected devices.
