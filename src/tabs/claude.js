// Claude tab + the pill's Claude Code dots.
//
//   pill:  ( ♫ Song…     Tue 3 · 2:32 PM     ● ◉ ○ 42%   🔋 87% )
//            one dot per session (working · waiting for you · finished),
//            then the 5-hour usage
//   tab:   Sessions · MCP views. Sessions: 5-hour / weekly usage bars, the
//          Remote Control for new sessions switch, then one row per live
//          session (with /rc and /rename shortcuts). MCP: servers that need
//          /mcp (from Claude Code's own cache) or failed the last "Check
//          now", then the connected ones. The header opens ~/.claude in the
//          editor picked in Preferences. Rules:
//          the default mode for new sessions, and allow / ask / deny rules
//          from the user's settings and every live session's folder.
//          Plugins: plugin on/off (the claude CLI) and skill on/off
//          (skillOverrides), personal and per live folder.
//
// Data comes from files Claude Code already writes (see helpers/claude.js).
// The sessions folder is watched, so a session asking for approval shows up
// at once; a 30 s sweep catches crashed sessions, refreshes the usage figure
// and the tab's "time in state". Nothing runs unless the `claudeMonitor`
// feature is on or the Claude tab is open.
//
// Approve from the notch: while connected, a server on a socket in the
// user's runtime folder receives Claude Code's PermissionRequest hook (see
// helpers/claude.js) and holds each
// request until a button on a sticky banner answers it, or the terminal
// answers first (seen as the session leaving its waiting state).
//
// What sessions are doing: while connected, the same server takes Claude
// Code's PreToolUse hook (async, never waited on) and a working session's
// row says what it's doing ("Editing tray.js"). The tab only, not the pill.
//
// Methods mixed into the NotchNux actor, like tabs/tray.js.

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import Soup from 'gi://Soup';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    SESSIONS_DIR, USAGE_PATH, SESSION_FILE, statsPath, parseSessionStats, fmtCost, recordUsage, usageForecast,
    parseSession, procStat, isLive, alertFor,
    parseUsage, sortSessions, pillDots, companionMood, fmtAge,
    APPROVE_PATH, HOOK_TIMEOUT_S, approveSocketPath, passThrough, asksAtOnce, describeRequest, decisionBody, describeActivity, activityFromPrefix, ACTIVITY_PATH,
    classifyRisk, extractQuestion, formatRequestDetails,
    MCP_AUTH_PATH, parseNeedsAuth, newAuthNames, parseMcpList, mcpSummary, claudeBinary,
    SAFE_MODES, rulesOf, removeRule, setDefaultMode, claudeSettingsFiles, readSettingsAsync, writeSettingsAsync,
    SETTINGS_PATH, parsePluginList, parseSkillMeta, setSkillOverride, skillSources, parseEnviron,
    mcpCheckOutcome, MANAGED_SETTINGS_PATH, effectiveSkill, skillEdit,
    CLAUDE_DIR, remoteAtStartup, setRemoteAtStartup, editorApp,
} from '../helpers/claude.js';
import { run, killAll } from '../helpers/proc.js';
import { fmtTokens, shortModelName, parseTokenReport, parseAgyUsageReport } from '../helpers/tokens.js';
import { agyAlertFor, parseAgySessionsReport, parseAgyConfigReport } from '../helpers/antigravity.js';
import {
    KB_VAULT_NAME, KB_QMD_URL, obsidianOpenUri, obsidianGraphUri,
    slugifyKb, formatQuickCaptureMarkdown, searchKbIndex, parseKbState,
    parseAskResponse, extractRepoNames, buildProcessArgs,
    parseInsightsPayload, formatProviderStatus,
    normalizeTask, taskSignature, formatProcessButtonLabel, filterAndSortRepos,
} from '../helpers/kb.js';
import { readTextAsync } from '../helpers/productivity.js';
import { fmt } from '../helpers/format.js';
import { addPressFeedback } from '../helpers/motion.js';
import { accentHex } from '../helpers/widgets.js';
import { logError } from '../helpers/log.js';
import { SYS, statColor, iconBtn } from './ledge.js';
import { VERTICAL } from '../helpers/compat.js';

const SWEEP_S = 30;
const DEBOUNCE_MS = 150;
const ALERT_MS = 4000;
const DONE_GREY = 'rgba(255, 255, 255, 0.35)';
const STATE_TEXT = { working: 'Working', approval: 'Needs approval', question: 'Has a question', done: 'Done' };
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
// Activity bodies past this (a Write of a big file) aren't parsed on the
// compositor thread: their first ACTIVITY_PREFIX bytes hold what's shown.
const ACTIVITY_PARSE_MAX = 64 * 1024;
const ACTIVITY_PREFIX = 8 * 1024;
// Gone before the hook times out (a click after that would do nothing), even
// when the cut-off falls just after a sweep. Monotonic, like Claude Code's
// timer: a suspend doesn't age a request.
const REQUEST_MAX_AGE_US = (HOOK_TIMEOUT_S - SWEEP_S - 5) * 1e6;
// A click this soon after a banner (re)appears is the tail of a double-click
// meant for the one before it.
const CLICK_GUARD_US = 500 * 1000;
const CLAUDE_VIEWS = [['sessions', 'Sessions'], ['kb', 'KB'], ['tokens', 'Tokens'], ['setup', 'Setup']];
const SETUP_SUBVIEWS = [['mcp', 'MCP'], ['rules', 'Rules'], ['plugins', 'Plugins']];
const OVERRIDE_TEXT = { 'name-only': 'name only', 'user-invocable-only': 'only when you ask' };
const OVERRIDE_COLOR = { on: SYS.green, off: SYS.red };
const SCOPE_TEXT = { local: 'local', project: 'project' };
const MODE_LABELS = [['default', 'Default'], ['acceptEdits', 'Accept edits'], ['plan', 'Plan'], ['auto', 'Auto']];
const KIND_COLOR = { allow: SYS.green, ask: SYS.orange, deny: SYS.red };
const CONFIRM_MS = 3000;
// `claude mcp list` starts every server: ~20 s for 22 of them.
const MCP_CHECK_TIMEOUT_S = 90;
// Claude Code's login cache also holds servers that just failed, so "auth"
// reads as "needs /mcp" (log in or reconnect there).
const MCP_TEXT = {
    failed: ['Failed', SYS.red, ''],
    auth: ['Needs /mcp', SYS.orange, 'Log in or reconnect it with /mcp in a Claude session'],
    pending: ['Pending approval', SYS.orange, 'Approve it in a Claude session'],
    ok: ['Connected', SYS.green, ''],
};
// What the header's editor button opens next to ~/.claude, per view.
const HOME_DIR = GLib.get_home_dir();
const VIEW_FILE = { sessions: SETTINGS_PATH, tokens: null, kb: null, rules: SETTINGS_PATH, mcp: `${HOME_DIR}/.claude.json`, plugins: null };
const lookupApp = id => Shell.AppSystem.get_default().lookup_app(id)?.get_app_info() ?? null;
const ALERT_ICON = { approval: 'dialog-warning-symbolic', question: 'dialog-question-symbolic', done: 'object-select-symbolic' };

function dotColor(kind) {
    return { working: accentHex(), waiting: SYS.orange, fresh: SYS.green, done: DONE_GREY }[kind];
}

function stateColor(state) {
    return state === 'working' ? accentHex() : state === 'done' ? DONE_GREY : SYS.orange;
}

export function text(t, cls, props = {}) {
    let l = new St.Label({ text: t, style_class: cls, y_align: Clutter.ActorAlign.CENTER, ...props });
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
}

export function dot(color) {
    return new St.Widget({ style_class: 'nn-claude-dot', style: `background-color: ${color};`,
        y_align: Clutter.ActorAlign.CENTER });
}

const read = (path, cancellable) => new Promise(resolve => readTextAsync(path, cancellable, resolve));

export function scrolled(child) {
    let scroll = new St.ScrollView({ style_class: 'nn-claude-scroll', x_expand: true });
    scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
    scroll.set_overlay_scrollbars(true);
    scroll.set_child(child);
    return scroll;
}

// "16:30" today, "Thu 09:00" later on.
function fmtReset(ms) {
    if (!ms)
        return 'reset';
    let d = new Date(ms);
    let time = fmt(d, { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString()
        ? `resets ${time}` : `resets ${fmt(d, { weekday: 'short' })} ${time}`;
}

const ClaudeFeatures = {
    // ================================================================ lifecycle

    _initClaude() {
        this._claude = {
            sessions: new Map(),   // pid → session (helpers/claude.js parseSession)
            unseen: new Set(),     // pids that finished since the tab was last opened
            usage: null,
            tabOpen: false,
            monitor: null, monitorId: 0, debounceId: 0, sweepId: 0,
            cancellable: null, seq: 0, pillSig: '',
            mcp: { auth: null, check: null, running: false, error: '' },
            tokens: {
                data: null, loading: false, error: '', at: 0, window: 'today',
                agyQuota: null, agyQuotaLoading: false, agyQuotaError: '', agyQuotaAt: 0,
            },
            agy: { sessions: new Map(), loading: false, at: 0 },
            agyConfig: { data: null, loading: false, at: 0 },
            kb: { sub: 'insights', prevSub: 'insights', query: '', indexMd: '', state: null, loading: false, at: 0,
                  vec: null, insights: null, chat: [], asking: false, searchRes: null, searching: false,
                  maintBusy: false, embedLog: '', embedTimer: 0, tasksTimer: 0, showEmbedLog: false,
                  jobExpanded: false, mode: 'search', repoFilter: 'unanalyzed', batchLimit: 5,
                  processSteps: { openwiki: true, sync: true, analyze: true, extract: false, guide: true, embed: true, lint: true },
                  armedDiscard: null, armedQmd: false, armedProcessAll: false,
                  armedForceEmbed: false, armedStopJob: false, armTimer: 0 },
            // seq: newest load wins; key: the live folders a load covered.
            rules: { files: [], loaded: false, loading: false, seq: 0, key: null, error: '', armed: null },
            extras: { plugins: null, skills: [], overrides: [], loaded: false, loading: false, seq: 0, pseq: 0, key: null,
                error: '', actionError: '', note: '', busy: new Set() },
            edits: Promise.resolve(),   // settings edits run one after another
            procs: new Map(),      // running `claude` commands → { id: timeout source, timedOut }
            requests: [],          // held approvals, FIFO; the head is the one on screen
            activity: new Map(),   // sessionId → what it's doing (PreToolUse), while working
            server: null, socketPath: '', closing: null, listenLogged: false, starting: false, startSeq: 0,
        };
        this._buildPillClaude();
        this._syncClaudeMonitor();
    },

    _destroyClaude() {
        this._stopClaudeApprove();
        // No timer may outlive disable(): close now. Held replies can be cut
        // off then (Claude Code reads that as no decision too).
        this._closeClaudeServer();
        killAll(this._claude.procs);
        this._stopKbEmbedPoll();
        this._stopKbTasksPoll();
        this._clearKbArmTimer();
        this._disarmClaudeRule();
        this._stopClaudeMonitor();
    },

    _onClaudeFeatureToggled() {
        this._syncClaudeMonitor();
        this._updateTuck();
    },

    // The socket server runs for approvals or for activity.
    _claudeListens() {
        return this._config.claudeApprove || this._config.claudeActivity;
    },

    _syncClaudeMonitor() {
        // Approvals need the monitor too: it's how a terminal answer is seen.
        let listen = this._claudeListens();
        if (this._config.isFeatureEnabled('claudeMonitor') || this._claude.tabOpen || listen)
            this._startClaudeMonitor();
        else
            this._stopClaudeMonitor();
        if (listen)
            this._startClaudeApprove();
        else
            this._stopClaudeApprove();
        // Approvals off while activity stays on: the server keeps running,
        // the held prompts go back to the terminal.
        if (!this._config.claudeApprove)
            this._flushClaudeRequests();
        if (!this._config.claudeActivity)
            this._claude.activity.clear();
        this._syncPillClaude();
    },

    _startClaudeMonitor() {
        let c = this._claude;
        if (c.cancellable)
            return;
        c.cancellable = new Gio.Cancellable();
        try {
            // Works before ~/.claude/sessions exists too; the sweep covers
            // any monitor failure.
            c.monitor = Gio.File.new_for_path(SESSIONS_DIR).monitor_directory(Gio.FileMonitorFlags.NONE, null);
            c.monitorId = c.monitor.connect('changed', () => this._queueClaudeRead());
        } catch (e) {
            logError('Claude sessions monitor', e);
        }
        c.sweepId = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, SWEEP_S, () => {
            this._readClaude();
            return GLib.SOURCE_CONTINUE;
        });
        this._readClaude();
    },

    _stopClaudeMonitor() {
        let c = this._claude;
        if (!c?.cancellable)
            return;
        c.cancellable.cancel();
        c.cancellable = null;
        c.seq++;
        if (c.monitor) {
            c.monitor.disconnect(c.monitorId);
            c.monitor.cancel();
            c.monitor = null;
        }
        for (let id of [c.debounceId, c.sweepId]) {
            if (id)
                GLib.Source.remove(id);
        }
        c.debounceId = c.sweepId = 0;
        // Forget everything: comparing against hour-old state on the next
        // start would raise stale "finished" alerts.
        c.sessions = new Map();
        c.unseen.clear();
        c.usage = null;
        c.mcp.auth = null;
    },

    // A session file changed: re-read once the burst of writes settles.
    _queueClaudeRead() {
        let c = this._claude;
        if (c.debounceId)
            GLib.Source.remove(c.debounceId);
        c.debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DEBOUNCE_MS, () => {
            c.debounceId = 0;
            this._readClaude();
            return GLib.SOURCE_REMOVE;
        });
    },

    _readClaude() {
        let c = this._claude;
        let cancellable = c.cancellable;
        if (!cancellable)
            return;
        let seq = ++c.seq;
        Gio.File.new_for_path(SESSIONS_DIR).enumerate_children_async('standard::name',
            Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancellable, async (dir, res) => {
                let names = [];
                try {
                    let en = dir.enumerate_children_finish(res);
                    let info;
                    while ((info = en.next_file(null)) !== null) {
                        if (SESSION_FILE.test(info.get_name()))
                            names.push(info.get_name());
                    }
                    en.close(null);
                } catch (e) {
                    if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        return;
                    // No sessions folder (Claude Code not used yet): no sessions.
                }
                let found = await Promise.all(names.map(async name => {
                    let s = parseSession(await read(`${SESSIONS_DIR}/${name}`, cancellable) ?? '');
                    // Caught mid-write: keep what we knew about that pid.
                    s ??= c.sessions.get(parseInt(name)) ?? null;
                    if (!s)
                        return null;
                    if (!isLive(s, await read(`/proc/${s.pid}/stat`, cancellable)))
                        return null;
                    // Context and cost, when the status line is connected.
                    let stats = statsPath(s.sessionId);
                    return { ...s, stats: stats ? parseSessionStats(await read(stats, cancellable) ?? '') : null };
                }));
                let usage = parseUsage(await read(USAGE_PATH, cancellable) ?? '');
                let auth = parseNeedsAuth(await read(MCP_AUTH_PATH, cancellable) ?? '');
                if (this._destroyed || seq !== c.seq)
                    return;
                this._applyClaude(found.filter(Boolean), usage, auth);
                this._readAntigravitySessions();
            });
    },

    _readAntigravitySessions(force = false) {
        let ag = this._claude?.agy;
        if (!ag || ag.loading || (!force && Date.now() - ag.at < 10000))
            return;
        ag.loading = true;
        let script = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
            .get_child('tools').get_child('agy-sessions.py').get_path();
        run(['python3', script], { timeoutS: 5, procs: this._claude.procs }, r => {
            ag.loading = false;
            if (this._destroyed)
                return;
            ag.at = Date.now();
            let list = r.ok ? parseAgySessionsReport(r.out) : null;
            if (!list)
                return;
            let alerts = this._config.isFeatureEnabled('claudeMonitor');
            let next = new Map();
            for (let s of list) {
                let prev = ag.sessions.get(s.id);
                next.set(s.id, s);
                let a = agyAlertFor(prev, s);
                if (a && alerts) {
                    this._pushAlert({
                        kind: 'agy', ms: 5000,
                        icon: a.state === 'waiting' ? 'dialog-question-symbolic' : 'object-select-symbolic',
                        color: a.state === 'waiting' ? SYS.orange : SYS.green,
                        title: a.title, value: a.value,
                        valueColor: a.state === 'waiting' ? SYS.orange : SYS.green,
                        onClick: () => this._raiseAntigravityWindow(),
                    });
                }
            }
            ag.sessions = next;
            this._syncPillClaude();
            this._updateClaudeTab(false);
        });
    },

    _raiseAntigravityWindow() {
        try {
            let actors = global.get_window_actors();
            let win = actors.map(a => a.get_meta_window?.()).find(w => {
                if (!w)
                    return false;
                let cls = String(w.get_wm_class?.() ?? '');
                let title = String(w.get_title?.() ?? '');
                return /antigravity/i.test(cls) || /antigravity/i.test(title);
            });
            if (win) {
                if (this.isExpanded)
                    this._collapseImmediately();
                Main.activateWindow(win);
            }
        } catch (e) {
            logError('Could not focus Antigravity window', e);
        }
    },

    _applyClaude(list, usage, auth = null) {
        let c = this._claude;
        let alerts = this._config.isFeatureEnabled('claudeMonitor');
        let next = new Map();
        for (let s of list) {
            let prev = c.sessions.get(s.pid);
            next.set(s.pid, s);
            let a = alertFor(prev, s);
            // A held request already has its banner.
            let held = a?.state === 'approval' && c.requests.some(r => r.sessionId && r.sessionId === s.sessionId);
            if (a && alerts && !held)
                this._pushClaudeAlert(s, a);
            if (s.state !== 'done')
                c.unseen.delete(s.pid);
            else if (prev && prev.state !== 'done')
                c.unseen.add(s.pid);
        }
        for (let pid of c.unseen) {
            if (!next.has(pid))
                c.unseen.delete(pid);
        }
        if (c.tabOpen)
            c.unseen.clear();
        c.sessions = next;
        c.usage = usage;
        c.usageSamples = recordUsage(c.usageSamples ?? [], usage?.fiveHour, Date.now());
        let fresh = [];
        if (auth !== null) {   // null: caught mid-write, keep the last one
            fresh = newAuthNames(c.mcp.auth, auth);
            c.mcp.auth = auth;
        }
        if (fresh.length && alerts)
            this._pushAlert({ kind: 'claude-mcp', icon: 'dialog-password-symbolic', color: SYS.orange,
                title: fresh.length === 1 ? fresh[0] : `${fresh.length} MCP servers`,
                value: fresh.length === 1 ? 'needs /mcp' : 'need /mcp', valueColor: SYS.orange, ms: ALERT_MS,
                onClick: () => this._openClaudeView('mcp') });
        // Activity is only shown while a session works.
        let working = new Set([...next.values()].filter(s => s.state === 'working').map(s => s.sessionId));
        for (let id of c.activity.keys()) {
            if (!working.has(id))
                c.activity.delete(id);
        }
        // A socket that couldn't be opened is retried with every read.
        if (this._claudeListens())
            this._startClaudeApprove();
        this._sweepClaudeRequests();
        this._syncPillClaude();
        if (this._invalidateTab('claude'))
            this._updateClaudeTab();
        this._updateTuck();
    },

    _pushClaudeAlert(s, a) {
        let color = a.state === 'done' ? SYS.green : SYS.orange;
        // Kind per session: two sessions needing you queue up instead of one
        // replacing the other (helpers/alerts.js).
        this._pushAlert({ kind: `claude:${s.pid}`, icon: ALERT_ICON[a.state], color,
            title: a.title, value: a.value, valueColor: color, ms: ALERT_MS,
            onClick: () => this._raiseClaudeTerminal(s.pid) });
    },

    // Keeps the hide-when-idle notch out while a session waits for you.
    _claudeNeedsYou() {
        // (the island's start-up tuck asks before _initClaude has run: nobody is waiting yet)
        if (!this._claude || !this._config.isFeatureEnabled('claudeMonitor'))
            return false;
        for (let s of this._claude.sessions.values()) {
            if (s.state === 'approval' || s.state === 'question')
                return true;
        }
        return false;
    },

    // Bring the session's terminal forward: walk up its parent processes to
    // the first one that owns a window. Warp (like gnome-terminal) runs every
    // tab in one process, so that's its most recently used window — the tab
    // itself can't be picked from outside.
    async _raiseClaudeTerminal(pid) {
        let owners = new Map();
        for (let w of global.display.get_tab_list(Meta.TabList.NORMAL, null)) {
            let p = w.get_pid();
            if (p > 0 && !owners.has(p))
                owners.set(p, w);   // MRU order: the first is the most recent
        }
        for (let p = pid, hops = 0; p > 1 && hops < 16; hops++) {
            let win = owners.get(p);
            if (win) {
                if (this.isExpanded)
                    this._collapseImmediately();
                Main.activateWindow(win);
                return;
            }
            let stat = await read(`/proc/${p}/stat`, null);
            if (!stat || this._destroyed)
                return;
            p = procStat(stat).ppid;
        }
    },

    // ================================================================ approvals

    // Asks first whether something already answers on the socket (another
    // NotchNux of this user, e.g. a second login): if so it's left alone and
    // retried with the next sessions read. A dead socket file is replaced.
    _startClaudeApprove() {
        let c = this._claude;
        if (c.server || c.starting)
            return;
        this._closeClaudeServer();   // a stop just before: let it go now
        let path = approveSocketPath();
        let seq = ++c.startSeq;
        c.starting = true;
        new Gio.SocketClient().connect_async(Gio.UnixSocketAddress.new(path), null, (client, res) => {
            let live = false;
            try {
                client.connect_finish(res).close(null);
                live = true;
            } catch (e) {
                // nothing listening: stale or missing
            }
            c.starting = false;
            if (this._destroyed || seq !== c.startSeq || !this._claudeListens())
                return;
            if (live) {
                if (!c.listenLogged)
                    logError(`Claude approvals: ${path} is already in use, leaving it alone`);
                c.listenLogged = true;
                return;
            }
            this._listenClaudeApprove(path);
        });
    },

    _listenClaudeApprove(path) {
        let c = this._claude;
        let server = new Soup.Server();
        server.add_handler(APPROVE_PATH, (srv, msg) => this._onClaudeRequest(msg));
        server.add_handler(ACTIVITY_PATH, (srv, msg) => this._onClaudeActivity(msg));
        try {
            GLib.unlink(path);   // left behind by a crash; Soup won't reuse it
            server.listen(Gio.UnixSocketAddress.new(path), 0);
        } catch (e) {
            // Approvals stay in the terminal; retried on the next sync.
            if (!c.listenLogged)
                logError(`Claude approvals: can't listen on ${path}`, e);
            c.listenLogged = true;
            server.disconnect();
            return;
        }
        c.server = server;
        c.socketPath = path;
    },

    // Every held request gets "no decision", so the terminal dialogs carry on.
    _flushClaudeRequests() {
        let c = this._claude;
        if (!c?.requests.length)
            return;
        let pending = c.requests;
        c.requests = [];
        let shown = c.shown;
        c.shown = null;
        for (let r of pending)
            this._replyClaude(r.msg, 200, decisionBody('none'));
        if (shown && this._peekSticky && !this._destroyed)
            this._hideNotificationPeek();
    },

    _stopClaudeApprove() {
        let c = this._claude;
        if (!c)
            return;
        c.startSeq++;   // a start still asking about the socket gives up
        if (!c.server)
            return;
        this._flushClaudeRequests();
        // Closing the sockets at once would cut those replies off: stop taking
        // requests (gone socket / 404 = no decision too), close a moment later.
        GLib.unlink(c.socketPath);
        c.server.remove_handler(APPROVE_PATH);
        c.server.remove_handler(ACTIVITY_PATH);
        let server = c.server;
        c.server = null;
        c.closing = {
            server,
            id: GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                c.closing.id = 0;
                this._closeClaudeServer();
                return GLib.SOURCE_REMOVE;
            }),
        };
        if (this._peekSticky && !this._destroyed)
            this._hideNotificationPeek();
    },

    _closeClaudeServer() {
        let c = this._claude;
        if (!c.closing)
            return;
        if (c.closing.id)
            GLib.Source.remove(c.closing.id);
        c.closing.server.disconnect();
        c.closing = null;
    },

    _replyClaude(msg, status, body = '') {
        try {
            msg.set_status(status, null);
            if (body)
                msg.set_response('application/json', Soup.MemoryUse.COPY, new TextEncoder().encode(body));
            msg.unpause();
        } catch (e) {
            logError('Claude approval reply failed', e);
        }
    },

    // A hook's JSON body, or null after replying 405 / 413 / 400.
    _readClaudeJson(msg) {
        if (msg.get_method() !== 'POST') {
            this._replyClaude(msg, 405);
            return null;
        }
        // ponytail: only this user's processes can reach the socket, so the
        // size check after Soup buffered the body is enough; an early handler
        // would be needed if it ever listens anywhere wider.
        let bytes = msg.get_request_body().flatten().get_data() ?? new Uint8Array();
        if (bytes.length > MAX_REQUEST_BYTES) {
            this._replyClaude(msg, 413);
            return null;
        }
        let req = null;
        try {
            req = JSON.parse(new TextDecoder().decode(bytes));
        } catch (e) {
            // answered below
        }
        if (!req || typeof req !== 'object') {
            this._replyClaude(msg, 400);
            return null;
        }
        return req;
    },

    // PreToolUse (async): note what the session is doing, answer at once.
    _onClaudeActivity(msg) {
        let size = msg.get_request_body().length ?? 0;
        let req;
        if (msg.get_method() === 'POST' && size > ACTIVITY_PARSE_MAX) {
            let bytes = msg.get_request_body().flatten().get_data() ?? new Uint8Array();
            req = activityFromPrefix(new TextDecoder().decode(bytes.subarray(0, ACTIVITY_PREFIX)));
        } else {
            req = this._readClaudeJson(msg);
            if (!req)
                return;
        }
        this._replyClaude(msg, 204);
        let id = String(req.session_id ?? '');
        if (!this._config.claudeActivity || !id)
            return;
        this._claude.activity.set(id, describeActivity(req));
        if (this._claudeUi)
            this._updateClaudeMetas(this._claudeUi);
    },

    _onClaudeRequest(msg) {
        let req = this._readClaudeJson(msg);
        if (!req)
            return;
        // Approvals off (activity keeps the server up): the terminal decides.
        if (passThrough(req) || !this._config.claudeApprove)
            return this._replyClaude(msg, 200, decisionBody('none'));

        let c = this._claude;
        msg.pause();
        let r = { req, msg, sessionId: String(req.session_id ?? ''), at: GLib.get_monotonic_time(), wallAt: Date.now(),
            seenWaiting: false, ready: asksAtOnce(req) };
        c.requests.push(r);
        // A session shows one dialog at a time: a new request means its
        // older ones were answered in the terminal. "No decision" is safe
        // even if that's wrong — it never approves anything.
        for (let old of c.requests.filter(o => o !== r && o.sessionId && o.sessionId === r.sessionId))
            this._answerClaudeRequest(old, 'none');
        // Read the sessions now: if the last read already saw this wait, a
        // terminal answer would never look like one (seenWaiting stays false).
        this._queueClaudeRead();
        this._presentClaudeRequest();
        this._updateClaudeTab(false);
    },

    _answerClaudeRequest(r, kind, note = '') {
        let c = this._claude;
        let i = c.requests.indexOf(r);
        if (i < 0)
            return;
        c.requests.splice(i, 1);
        this._replyClaude(r.msg, 200, decisionBody(kind, r.req, note));
        // The one on screen: move on to the next, or spring back to the pill.
        if (r === c.shown) {
            c.shown = null;
            if (this._peekSticky && !this._presentClaudeRequest(true))
                this._hideNotificationPeek();
        }
        this._updateClaudeTab(false);
    },

    // After each sessions read. A request is over when its session moved on:
    // seen asking and not any more (answered in the terminal), or its status
    // changed after the request came in without asking (auto mode settled
    // it, the turn ended). Claude Code leaves the hook running either way.
    // One older than the hook's timeout can't be answered any more.
    _sweepClaudeRequests() {
        let c = this._claude;
        if (!c.requests.length)
            return;
        let now = GLib.get_monotonic_time();
        for (let r of [...c.requests]) {
            let s = [...c.sessions.values()].find(x => x.sessionId && x.sessionId === r.sessionId);
            let waiting = s?.state === 'approval' || s?.state === 'question';
            if (waiting)
                r.seenWaiting = r.ready = true;
            let movedOn = !waiting && (r.seenWaiting || (s?.since ?? 0) > r.wallAt);
            if (now - r.at > REQUEST_MAX_AGE_US || movedOn)
                this._answerClaudeRequest(r, 'none');
        }
        this._presentClaudeRequest();   // one that just became ready
    },

    // Show the oldest ready request on the sticky banner. `replace` swaps the
    // banner already up. Returns whether a Claude banner is showing.
    _presentClaudeRequest(replace = false) {
        let c = this._claude;
        let ready = c?.requests.filter(x => x.ready) ?? [];
        let r = ready[0];
        if (!r || this.isExpanded || this._isExpanding || (this._peekSticky && !replace))
            return false;
        let s = [...c.sessions.values()].find(x => x.sessionId && x.sessionId === r.sessionId);
        let qPrefix = ready.length > 1 ? `[1/${ready.length}] ` : '';
        let question = extractQuestion(r.req);
        let risk = classifyRisk(r.req);
        let details = formatRequestDetails(r.req);
        let { title, body, exact, always } = describeRequest(r.req, s?.name);
        // Clicking the banner or Open terminal hands the prompt back to the
        // terminal (no decision) and brings it forward: the banner goes away.
        let toTerminal = () => {
            if (s)
                this._raiseClaudeTerminal(s.pid);
            this._answerClaudeRequest(r, 'none');
        };
        r.shownAt = GLib.get_monotonic_time();
        c.shown = r;
        let act = (label, fn) => ({ label, manualHide: true, callback: () => {
            if (GLib.get_monotonic_time() - r.shownAt >= CLICK_GUARD_US)
                fn();
        } });
        let answer = (label, kind, note = '') => act(label, () => this._answerClaudeRequest(r, kind, note));
        if (question) {
            let who = s?.name || 'Claude Code';
            let actions = question.options.map(o => answer(o.label, 'answer', o.label));
            actions.push(act('Terminal', toTerminal));
            this._showNotificationPeek(`${qPrefix}${who} asks`, question.question,
                new Gio.ThemedIcon({ name: 'dialog-question-symbolic' }), null, actions,
                { sticky: true, onMainClick: toTerminal });
            return !!this._peekSticky;
        }
        let shownBody = /^mcp__/.test(r.req?.tool_name ?? '') && details.summary ? details.summary : body;
        if (risk.level === 'danger')
            shownBody = `[${risk.label}] ${shownBody}`;
        let canAllow = exact || details.isSmallDiff;
        let actions = canAllow ? [answer('Allow', 'allow')] : [act('Open terminal', toTerminal)];
        // Only a plain allow rule for this tool, and the banner says which.
        if (always) {
            actions.push(answer('Always allow', 'always'));
            shownBody = `${shownBody}\nAlways allow adds ${always}`;
        }
        actions.push(answer('Deny', 'deny'));
        this._showNotificationPeek(`${qPrefix}${title}`, shownBody, new Gio.ThemedIcon({ name: 'dialog-warning-symbolic' }), null, actions,
            { sticky: true, onMainClick: toTerminal });
        return !!this._peekSticky;
    },

    // ================================================================ pill

    _buildPillClaude() {
        let box = new St.BoxLayout({ style_class: 'nn-pill-claude', y_align: Clutter.ActorAlign.CENTER, visible: false });
        this._pillClaudeDots = new St.BoxLayout({ style_class: 'nn-pill-claude-dots', y_align: Clutter.ActorAlign.CENTER });
        this._pillClaudePct = new St.Label({ style_class: 'nn-pill-claude-pct', y_align: Clutter.ActorAlign.CENTER });
        box.add_child(this._pillClaudeDots);
        box.add_child(this._pillClaudePct);
        // Beside the battery, in the right zone (index inserts are taken by
        // the live-activity zones on the left).
        this._pill.insert_child_below(box, this._pillBatteryBox);
        this._pillClaudeBox = box;
    },

    _syncPillClaude() {
        let box = this._pillClaudeBox;
        if (!box)
            return;
        let c = this._claude;
        let agyList = [...(c.agy?.sessions?.values() ?? [])];
        let show = this._config.isFeatureEnabled('claudeMonitor') && (c.sessions.size > 0 || agyList.length > 0);
        let synthetic = agyList.map((s, i) => ({
            pid: `agy-${s.id}`,
            state: s.state === 'waiting' ? 'question' : s.state,
            startedAt: s.since || i,
        }));
        let dots = show ? pillDots([...c.sessions.values(), ...synthetic], c.unseen) : [];
        let mood = companionMood(dots.map(d => d.kind));
        let fresh = dots.filter(d => d.kind === 'fresh').reduce((n, d) => n + (d.count || 1), 0);
        this._pillRabbit?.setClaude(mood, fresh, mood === 'idle' ? null : dotColor(mood));
        let pct = show && c.usage?.fiveHour ? Math.round(c.usage.fiveHour.pct) : null;
        let sig = JSON.stringify([dots, pct, accentHex()]);
        if (sig === c.pillSig && show === box.visible)
            return;
        let newWait = dots.some(d => d.kind === 'waiting') && !c.pillSig.includes('waiting');
        c.pillSig = sig;
        this._pillClaudeDots.destroy_all_children();
        for (let d of dots) {
            let w = dot(dotColor(d.kind));
            if (d.count) {
                let pair = new St.BoxLayout({ style_class: 'nn-pill-claude-count', y_align: Clutter.ActorAlign.CENTER });
                pair.add_child(w);
                pair.add_child(new St.Label({ text: String(d.count), y_align: Clutter.ActorAlign.CENTER }));
                this._pillClaudeDots.add_child(pair);
            } else {
                this._pillClaudeDots.add_child(w);
            }
            // ponytail: a few pulses when a wait starts, then solid — an
            // endless pulse would repaint the stage every frame for as long
            // as a session sits waiting.
            if (d.kind === 'waiting' && newWait && St.Settings.get().enable_animations)
                w.ease({ opacity: 70, duration: 600, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE,
                    repeatCount: 5, autoReverse: true, onComplete: () => { w.opacity = 255; } });
        }
        this._pillClaudePct.visible = pct !== null;
        if (pct !== null) {
            this._pillClaudePct.set_text(`${pct}%`);
            this._pillClaudePct.set_style(`color: ${statColor(pct)};`);
        }
        box.visible = show;
        if (!this.isExpanded && !this._alertShowing)
            this._applyPillWidth();
    },

    // ================================================================ tab

    _renderClaudeTab() {
        let panel = new St.BoxLayout({ style_class: 'notchnux-panel nn-claude', ...VERTICAL, x_expand: true });

        let seg = new St.BoxLayout({ style_class: 'nook-segmented', x_align: Clutter.ActorAlign.START });
        let segBtns = {};
        for (let [id, label] of CLAUDE_VIEWS) {
            let b = new St.Button({ style_class: 'nook-segment', label, can_focus: true });
            b.connect('clicked', () => this._openClaudeView(id));
            seg.add_child(b);
            segBtns[id] = b;
        }
        let top = new St.BoxLayout({ x_expand: true });
        top.add_child(seg);
        top.add_child(new St.Widget({ x_expand: true }));
        let agyFocusBtn = iconBtn('go-jump-symbolic', 'nook-mini-btn', () => this._raiseAntigravityWindow(),
            'Focus Antigravity window');
        top.add_child(agyFocusBtn);
        // Opens ~/.claude plus the view's file in the editor from Preferences.
        let editBtn = new St.Button({ style_class: 'nook-mini-btn', can_focus: true, visible: false,
            y_align: Clutter.ActorAlign.CENTER });
        editBtn.set_child(new St.Icon({ icon_size: 16 }));
        editBtn.connect('clicked', () => {
            if (this._claudeView === 'kb') {
                this._openInEditor([this._kbPaths().vault]);
                return;
            }
            let key = this._claudeView === 'setup' ? (this._claudeSetupSub ?? 'mcp') : this._claudeView;
            this._openInEditor([CLAUDE_DIR, VIEW_FILE[key]]);
        });
        addPressFeedback(editBtn);
        top.add_child(editBtn);
        panel.add_child(top);

        // ---- Sessions ----
        let sessionsView = new St.BoxLayout({ ...VERTICAL, x_expand: true });
        let usageCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true });
        let usageHead = new St.BoxLayout({ x_expand: true });
        usageHead.add_child(text('USAGE', 'nook-card-eyebrow', { x_expand: true }));
        let rcBtn = new St.Button({ style_class: 'nn-chip-subtle', label: 'RC: Off', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Toggle Remote Control for new sessions' });
        rcBtn.connect('clicked', () => this._toggleClaudeRemote());
        usageHead.add_child(rcBtn);
        usageCard.add_child(usageHead);
        let five = this._ccMeter(usageCard, '5-hour');
        let week = this._ccMeter(usageCard, 'Weekly');
        let resets = text('', 'nook-card-meta nn-claude-resets');
        usageCard.add_child(resets);
        sessionsView.add_child(usageCard);
        let pendingBox = new St.BoxLayout({ ...VERTICAL, x_expand: true, visible: false });
        sessionsView.add_child(pendingBox);
        let list = new St.BoxLayout({ style_class: 'nn-claude-list', ...VERTICAL, x_expand: true });
        sessionsView.add_child(scrolled(list));
        panel.add_child(sessionsView);

        // ---- Tokens (Claude Code + Antigravity) ----
        let tokensView = new St.BoxLayout({ ...VERTICAL, x_expand: true });
        let tokHead = new St.BoxLayout({ style_class: 'nn-claude-head', x_expand: true });
        let tokSeg = new St.BoxLayout({ style_class: 'nook-segmented', y_align: Clutter.ActorAlign.CENTER });
        let tokWinBtns = {};
        for (let [wid, wlabel] of [['today', 'Today'], ['week', '7 days']]) {
            let b = new St.Button({ style_class: 'nook-segment', label: wlabel, can_focus: true });
            b.connect('clicked', () => {
                this._claude.tokens.window = wid;
                this._updateClaudeTokens(this._claudeUi.tokens);
                this._resizeClaudeTab();
            });
            tokSeg.add_child(b);
            tokWinBtns[wid] = b;
        }
        tokHead.add_child(tokSeg);
        tokHead.add_child(new St.Widget({ x_expand: true }));
        let tokRefresh = iconBtn('view-refresh-symbolic', 'nook-mini-btn', () => this._loadClaudeTokens(true), 'Refresh tokens');
        tokHead.add_child(tokRefresh);
        tokensView.add_child(tokHead);
        let tokensList = new St.BoxLayout({ style_class: 'nn-claude-list', ...VERTICAL, x_expand: true });
        tokensView.add_child(scrolled(tokensList));
        panel.add_child(tokensView);

        // ---- Knowledge Base (dev-kb + QMD) — decluttered 2-row Control Center ----
        let kbView = new St.BoxLayout({ ...VERTICAL, x_expand: true });

        // Row 1: unified search/ask/guide/note bar + explicit mode selector + refresh
        let kbSearchRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-bottom: 6px;' });
        let kbEntry = new St.Entry({ hint_text: 'Search dev-kb / filter repos…', can_focus: true,
            x_expand: true, style_class: 'nook-input nook-input-compact' });
        this._makeTypable(kbEntry);
        kbEntry.clutter_text.connect('text-changed', () => {
            let kb = this._claude.kb;
            if (kb.mode !== 'search')
                return;
            kb.query = kbEntry.get_text();
            if (kb.query.trim()) {
                if (kb.sub !== 'repos')
                    kb.sub = 'search';
            } else if (kb.sub === 'search') {
                kb.sub = kb.prevSub || 'insights';
            }
            this._updateKbView(this._claudeUi?.kb);
        });
        kbEntry.clutter_text.connect('activate', () => {
            let kb = this._claude.kb;
            let q = kbEntry.get_text().trim();
            if (!q)
                return;
            if (kb.mode === 'ask') {
                kbEntry.set_text('');
                this._askKb(q);
            } else if (kb.mode === 'guide') {
                kbEntry.set_text('');
                this._generateKbGuide(q);
            } else if (kb.mode === 'note') {
                kbEntry.set_text('');
                this._kbQuickCapture(q);
            } else {
                this._searchKbAgentic(q);
            }
        });
        kbSearchRow.add_child(kbEntry);

        let kbModeBtn = new St.Button({ style_class: 'nn-chip-subtle', label: 'Search ▾', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER, accessible_name: 'Cycle input mode: Search, Ask, + Guide, + Note' });
        kbModeBtn.connect('clicked', () => {
            let kb = this._claude.kb;
            let modes = ['search', 'ask', 'guide', 'note'];
            kb.mode = modes[(modes.indexOf(kb.mode) + 1) % modes.length];
            if (kb.mode === 'ask')
                kb.sub = 'ask';
            else if (kb.mode === 'search' && kb.sub === 'ask')
                kb.sub = kb.prevSub || 'insights';
            const hints = {
                search: 'Search dev-kb / filter repos…',
                ask: 'Ask dev-kb (Enter = Claude / AGY)…',
                guide: 'Generate How-To guide in inbox/…',
                note: 'Quick capture draft into inbox/…',
            };
            kbEntry.set_hint_text(hints[kb.mode]);
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbSearchRow.add_child(kbModeBtn);

        let kbClearBtn = new St.Button({ style_class: 'nn-chip-subtle', label: 'Clear', can_focus: true,
            visible: false, y_align: Clutter.ActorAlign.CENTER });
        kbClearBtn.connect('clicked', () => {
            this._claude.kb.chat = [];
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbSearchRow.add_child(kbClearBtn);
        kbSearchRow.add_child(iconBtn('view-refresh-symbolic', 'nook-mini-btn', () => this._loadKbState(true), 'Refresh KB'));
        kbView.add_child(kbSearchRow);

        // Row 2: 4 Clean Navigation Tabs (Health | Repos | Tasks | Inbox)
        let kbStatRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px; margin-bottom: 6px;' });
        let kbKpis = {};
        let kbStatBtns = {};
        for (let [tabId, kkey, klabel] of [
            ['insights', 'stale', 'Health'],
            ['repos', 'repos', 'Repos'],
            ['tasks', 'activeTasks', 'Tasks'],
            ['inbox', 'inbox', 'Inbox'],
        ]) {
            let b = new St.Button({ style_class: 'nn-kb-stat', x_expand: true, can_focus: true });
            let inner = new St.BoxLayout({ x_expand: true, style: 'spacing: 4px;' });
            let lbl = text(klabel, 'nook-card-meta', { x_expand: true });
            let val = text('0', 'nn-claude-name');
            inner.add_child(lbl);
            inner.add_child(val);
            b.set_child(inner);
            b.connect('clicked', () => {
                let kb = this._claude.kb;
                kb.prevSub = tabId;
                kb.sub = tabId;
                if (this._claudeUi?.kb?.scroll?.vadjustment)
                    this._claudeUi.kb.scroll.vadjustment.value = 0;
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            });
            kbStatRow.add_child(b);
            kbKpis[kkey] = val;
            kbStatBtns[tabId] = b;
        }
        kbView.add_child(kbStatRow);

        // Conditional compact Job Banner (0px when idle; expandable log preview)
        let kbEmbedBox = new St.BoxLayout({ style_class: 'nn-kb-job-banner', ...VERTICAL, x_expand: true, visible: false });
        let kbEmbedHead = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px;' });
        let kbEmbedTitle = text('Job output', 'nook-card-meta', { x_expand: true });
        kbEmbedHead.add_child(kbEmbedTitle);
        let kbToggleLinesBtn = new St.Button({ style_class: 'nn-kb-stage', label: 'Lines', can_focus: true,
            accessible_name: 'Expand or collapse live job log lines' });
        kbToggleLinesBtn.connect('clicked', () => {
            this._claude.kb.jobExpanded = !this._claude.kb.jobExpanded;
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbEmbedHead.add_child(kbToggleLinesBtn);
        let kbTailBtn = new St.Button({ style_class: 'nn-kb-stage', label: 'Log', can_focus: true,
            accessible_name: 'Tail job-latest.log in terminal' });
        kbTailBtn.connect('clicked', () => this._openKbEmbedLog());
        kbEmbedHead.add_child(kbTailBtn);
        let kbStopJobBtn = new St.Button({ style_class: 'nn-btn-danger-ghost', label: 'Stop', can_focus: true,
            visible: false, style: 'height: 24px; padding: 0 8px;',
            accessible_name: 'Cancel active KB job (click twice to confirm)' });
        kbStopJobBtn.connect('clicked', () => this._armCancelKbJob());
        kbEmbedHead.add_child(kbStopJobBtn);
        let kbHideBtn = new St.Button({ style_class: 'nn-kb-stage', label: '×', can_focus: true,
            accessible_name: 'Dismiss job banner' });
        kbHideBtn.connect('clicked', () => {
            this._claude.kb.showEmbedLog = false;
            this._claude.kb.jobExpanded = false;
            this._updateKbView(this._claudeUi?.kb);
            this._resizeClaudeTab();
        });
        kbEmbedHead.add_child(kbHideBtn);
        kbEmbedBox.add_child(kbEmbedHead);
        let kbEmbedLines = new St.Label({ text: '', style_class: 'nook-card-meta', visible: false });
        kbEmbedLines.clutter_text.line_wrap = true;
        kbEmbedLines.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        kbEmbedBox.add_child(kbEmbedLines);
        kbView.add_child(kbEmbedBox);

        let kbList = new St.BoxLayout({ style_class: 'nn-claude-list', ...VERTICAL, x_expand: true });
        let kbScroll = scrolled(kbList);
        kbView.add_child(kbScroll);
        panel.add_child(kbView);

        // ---- Setup wrapper (MCP | Rules | Plugins) ----
        let setupView = new St.BoxLayout({ ...VERTICAL, x_expand: true });
        let setupSeg = new St.BoxLayout({ style_class: 'nook-segmented', style: 'margin-bottom: 8px;' });
        let setupBtns = {};
        for (let [sid, slabel] of SETUP_SUBVIEWS) {
            let b = new St.Button({ style_class: 'nook-segment', label: slabel, can_focus: true });
            b.connect('clicked', () => {
                this._claudeSetupSub = sid;
                if (sid === 'rules') this._claude.rules.loaded = false;
                if (sid === 'plugins') this._claude.extras.loaded = false;
                this._loadAgyConfig();
                this._updateClaudeTab(false);
                this._resizeClaudeTab();
            });
            setupSeg.add_child(b);
            setupBtns[sid] = b;
        }
        setupView.add_child(setupSeg);

        // ---- MCP ----
        let mcpView = new St.BoxLayout({ ...VERTICAL, x_expand: true });
        let head = new St.BoxLayout({ style_class: 'nn-claude-head', x_expand: true });
        let meta = text('', 'nook-card-meta', { x_expand: true });
        head.add_child(meta);
        let checkBtn = new St.Button({ style_class: 'nook-clear-btn', label: 'Check now', can_focus: true,
            y_align: Clutter.ActorAlign.CENTER });
        checkBtn.connect('clicked', () => this._checkClaudeMcp());
        head.add_child(checkBtn);
        mcpView.add_child(head);
        let mcpList = new St.BoxLayout({ style_class: 'nn-claude-list', ...VERTICAL, x_expand: true });
        mcpView.add_child(scrolled(mcpList));
        setupView.add_child(mcpView);

        // ---- Rules ----
        let rulesView = new St.BoxLayout({ ...VERTICAL, x_expand: true });
        let modeRow = new St.BoxLayout({ style_class: 'nn-claude-head', x_expand: true });
        modeRow.add_child(text('Default mode', 'nn-claude-name', { x_expand: true }));
        let modeSeg = new St.BoxLayout({ style_class: 'nook-segmented', y_align: Clutter.ActorAlign.CENTER });
        let modeBtns = {};
        for (let [id, label] of MODE_LABELS) {
            let b = new St.Button({ style_class: 'nook-segment', label, can_focus: true });
            b.connect('clicked', () => this._setClaudeMode(id));
            modeSeg.add_child(b);
            modeBtns[id] = b;
        }
        modeRow.add_child(modeSeg);
        rulesView.add_child(modeRow);
        let modeNote = text('', 'nook-card-meta nn-claude-note');
        rulesView.add_child(modeNote);
        let rulesList = new St.BoxLayout({ style_class: 'nn-claude-list', ...VERTICAL, x_expand: true });
        rulesView.add_child(scrolled(rulesList));
        setupView.add_child(rulesView);

        // ---- Plugins & skills ----
        let pluginsView = new St.BoxLayout({ ...VERTICAL, x_expand: true });
        let extrasNote = text('', 'nook-card-meta nn-claude-note');
        pluginsView.add_child(extrasNote);
        let extrasList = new St.BoxLayout({ style_class: 'nn-claude-list nn-cc-list', ...VERTICAL, x_expand: true });
        pluginsView.add_child(scrolled(extrasList));
        setupView.add_child(pluginsView);
        panel.add_child(setupView);

        this._mount(panel);
        this._claudeUi = { segBtns,
            views: { sessions: sessionsView, kb: kbView, tokens: tokensView, setup: setupView },
            setup: { btns: setupBtns, views: { mcp: mcpView, rules: rulesView, plugins: pluginsView } },
            editBtn, rcBtn, five, week, resets, pendingBox, pendingSig: null, list, sig: null, ages: [],
            tokens: { winBtns: tokWinBtns, list: tokensList, sig: null },
            kb: { modeBtn: kbModeBtn, kpis: kbKpis, statBtns: kbStatBtns, entry: kbEntry,
                  clearBtn: kbClearBtn, toggleLinesBtn: kbToggleLinesBtn, hideBtn: kbHideBtn,
                  stopJobBtn: kbStopJobBtn, embedBox: kbEmbedBox, embedTitle: kbEmbedTitle,
                  embedLines: kbEmbedLines, scroll: kbScroll, list: kbList, sig: null },
            mcp: { meta, btn: checkBtn, list: mcpList, sig: null },
            rules: { modeBtns, note: modeNote, list: rulesList, sig: null },
            extras: { note: extrasNote, list: extrasList, sig: null } };
        this._claudeTabShown();
    },

    // Rendered, or shown again from the kept actors.
    _claudeTabShown() {
        let c = this._claude;
        c.tabOpen = true;
        c.rules.loaded = false;   // re-read settings each time the tab shows
        c.extras.loaded = false;
        c.unseen.clear();
        this._syncClaudeMonitor();
        this._queueClaudeRead();   // fresh context and cost
        this._updateClaudeTab(false);
    },

    _leaveClaudeTab() {
        this._claude.tabOpen = false;
        this._syncClaudeMonitor();
    },

    // Switch views (and open the Claude tab if it isn't up).
    _openClaudeView(id) {
        if (id === 'mcp' || id === 'rules' || id === 'plugins') {
            this._claudeView = 'setup';
            this._claudeSetupSub = id;
            this._loadAgyConfig();
            if (id === 'rules') this._claude.rules.loaded = false;
            if (id === 'plugins') this._claude.extras.loaded = false;
        } else {
            this._claudeView = id;
        }
        if (this._claudeView === 'tokens')
            this._loadClaudeTokens();
        if (this._claudeView === 'kb')
            this._loadKbState(true);
        if (this._claudeView === 'setup')
            this._loadAgyConfig();
        if (this._activeTab !== 'claude' || !this.isExpanded) {
            this._openTab('claude');
            return;
        }
        this._updateClaudeTab(false);
        this._resizeClaudeTab();
    },

    _resizeClaudeTab() {
        if (this.isExpanded && this._activeTab === 'claude' && !this._presenting)
            this._resizeToContent();
    },

    _updateClaudeTab(animate = true) {
        let ui = this._claudeUi;
        if (!ui || this._destroyed)
            return;
        let c = this._claude;

        let view = this._claudeView ??= 'sessions';
        if (view === 'mcp' || view === 'rules' || view === 'plugins') {
            this._claudeSetupSub = view;
            this._claudeView = view = 'setup';
        }
        let setupSub = this._claudeSetupSub ??= 'mcp';
        for (let [id, b] of Object.entries(ui.segBtns)) {
            if (id === view)
                b.add_style_class_name('nook-segment-active');
            else
                b.remove_style_class_name('nook-segment-active');
            ui.views[id].visible = id === view;
        }
        if (ui.setup) {
            for (let [sid, b] of Object.entries(ui.setup.btns)) {
                if (sid === setupSub)
                    b.add_style_class_name('nook-segment-active');
                else
                    b.remove_style_class_name('nook-segment-active');
                ui.setup.views[sid].visible = sid === setupSub;
            }
        }
        let editor = editorApp(this._config.claudeEditor, lookupApp);
        ui.editBtn.visible = !!editor;
        if (editor) {
            ui.editBtn.child.gicon = editor.get_icon();
            // Claude Code rewrites ~/.claude.json while sessions run.
            ui.editBtn.accessible_name = (view === 'setup' && setupSub === 'mcp')
                ? `Open ~/.claude.json in ${editor.get_name()} (close Claude sessions before editing MCP servers by hand)`
                : `Open ~/.claude in ${editor.get_name()}`;
        }

        // ---- Remote Control for new sessions (compact header toggle) ----
        let r = c.rules;
        let user = r.files.find(f => f.scope === 'user');
        let rcOn = remoteAtStartup(user?.settings);
        if (ui.rcBtn) {
            ui.rcBtn.set_label(r.loaded ? (rcOn ? 'RC: On' : 'RC: Off') : 'RC: …');
            ui.rcBtn.reactive = r.loaded && !user?.error;
        }

        // ---- usage ----
        let u = c.usage;
        for (let [m, w] of [[ui.five, u?.fiveHour], [ui.week, u?.weekly]]) {
            m.fill.get_parent().get_parent().visible = !!w;
            if (w)
                this._setMeter(m, w.pct, animate);
        }
        // At the last hour's pace, the 5-hour window fills before it resets.
        let full = usageForecast(c.usageSamples ?? [], Date.now());
        if (!u)
            ui.resets.set_text('Connect Claude Code in NotchNux Preferences to see usage.');
        else
            ui.resets.set_text([u.fiveHour && `5-hour ${fmtReset(u.fiveHour.resetsAt)}`,
                full && `full by ${fmt(new Date(full), { hour: 'numeric', minute: '2-digit' })} at this pace`,
                u.weekly && `weekly ${fmtReset(u.weekly.resetsAt)}`].filter(Boolean).join(' · '));

        this._updateClaudePending(ui);

        // ---- sessions: rebuild only when the set or a state changes ----
        let sessions = sortSessions(c.sessions.values());
        let agySessions = [...(c.agy?.sessions?.values() ?? [])];
        let sig = JSON.stringify([
            sessions.map(s => [s.pid, s.state, s.name, s.folder]),
            agySessions.map(s => [s.id, s.state, s.name, s.activity, s.tokens, s.model]),
        ]);
        if (sig !== ui.sig) {
            ui.sig = sig;
            ui.list.destroy_all_children();
            ui.ages = [];
            ui.metas = [];
            if (sessions.length === 0 && agySessions.length === 0) {
                let empty = new St.BoxLayout({ style_class: 'nook-empty', ...VERTICAL, x_expand: true });
                empty.add_child(new St.Icon({ icon_name: 'utilities-terminal-symbolic', icon_size: 22,
                    style_class: 'nook-dim', x_align: Clutter.ActorAlign.CENTER }));
                empty.add_child(new St.Label({ text: 'No active Claude or Antigravity sessions',
                    style_class: 'nook-empty-title', x_align: Clutter.ActorAlign.CENTER }));
                ui.list.add_child(empty);
            }
            if (sessions.length && agySessions.length)
                ui.list.add_child(text('CLAUDE CODE', 'nook-card-eyebrow nn-claude-group'));
            for (let s of sessions)
                ui.list.add_child(this._buildClaudeRow(s, ui));
            if (agySessions.length) {
                ui.list.add_child(text('ANTIGRAVITY', 'nook-card-eyebrow nn-claude-group'));
                for (let s of agySessions)
                    ui.list.add_child(this._buildAgyRow(s, ui));
            }
            this._resizeClaudeTab();
        }
        let now = Date.now();
        for (let { label, since } of ui.ages)
            label.set_text(fmtAge(now - since));
        this._updateClaudeMetas(ui);

        this._updateClaudeMcp(ui.mcp);
        if (view === 'setup')
            this._loadAgyConfig();
        if (view === 'tokens')
            this._loadClaudeTokens();
        this._updateClaudeTokens(ui.tokens);
        if (view === 'kb') {
            this._loadKbState(false);
            this._startKbTasksPoll();
        } else {
            this._stopKbTasksPoll();
        }
        this._updateKbView(ui.kb);
        // Load on open, and again when the live folders change (sessions
        // usually arrive after the view opens). Sessions reads the user's
        // settings too, for the Remote Control switch.
        let key = this._claudeFoldersKey();
        let stale = st => st.key !== key || (!st.loaded && !st.loading);
        if (((view === 'setup' && setupSub === 'rules') || view === 'sessions') && stale(c.rules))
            this._loadClaudeRules();
        this._updateClaudeRules(ui.rules);
        if (view === 'setup' && setupSub === 'plugins' && stale(c.extras))
            this._loadClaudeExtras();
        this._updateClaudeExtras(ui.extras);
    },

    _claudeFoldersKey() {
        return [...new Set([...this._claude.sessions.values()].map(s => s.cwd).filter(Boolean))].sort().join('\n');
    },

    _updateClaudePending(ui) {
        let box = ui?.pendingBox;
        if (!box)
            return;
        let c = this._claude;
        let ready = c.requests.filter(x => x.ready);
        let sig = JSON.stringify(ready.map(r => [r.sessionId, r.at, r.req?.tool_name]));
        if (sig === ui.pendingSig)
            return;
        ui.pendingSig = sig;
        box.destroy_all_children();
        box.visible = ready.length > 0;
        if (!ready.length)
            return;
        let r = ready[0];
        let s = [...c.sessions.values()].find(x => x.sessionId && x.sessionId === r.sessionId);
        let risk = classifyRisk(r.req);
        let question = extractQuestion(r.req);
        let details = formatRequestDetails(r.req);
        let { title, body, exact, always } = describeRequest(r.req, s?.name);
        let riskColor = { safe: SYS.green, edit: SYS.blue, shell: SYS.orange, danger: SYS.red }[risk.level] ?? SYS.orange;

        let card = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true });
        let head = new St.BoxLayout({ x_expand: true });
        let countTag = ready.length > 1 ? `[1/${ready.length}] ` : '';
        head.add_child(text(`${countTag}${question ? `${s?.name || 'Claude Code'} asks` : title}`, 'nn-claude-name', { x_expand: true }));
        head.add_child(text(risk.label, 'nn-claude-badge', { style: `color: ${riskColor};` }));
        card.add_child(head);

        let toTerminal = () => {
            if (s)
                this._raiseClaudeTerminal(s.pid);
            this._answerClaudeRequest(r, 'none');
        };

        if (question) {
            card.add_child(text(question.question, 'nook-card-meta'));
            let opts = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-top: 6px;' });
            for (let o of question.options) {
                let b = new St.Button({ style_class: 'nn-dev-chip', label: o.label, can_focus: true,
                    accessible_name: o.description || o.label });
                b.connect('clicked', () => this._answerClaudeRequest(r, 'answer', o.label));
                opts.add_child(b);
            }
            let termBtn = new St.Button({ style_class: 'nn-dev-chip', label: 'Terminal', can_focus: true });
            termBtn.connect('clicked', toTerminal);
            opts.add_child(termBtn);
            card.add_child(opts);
        } else {
            let preview = details.summary || body;
            if (preview)
                card.add_child(text(preview, 'nook-card-meta'));
            if (details.diffLines.length) {
                let diffBox = new St.BoxLayout({ ...VERTICAL, x_expand: true, style: 'margin-top: 4px;' });
                for (let dl of details.diffLines) {
                    let col = dl.sign === '-' ? SYS.red : SYS.green;
                    let line = dl.text.length > 80 ? `${dl.text.slice(0, 79)}…` : dl.text;
                    diffBox.add_child(text(`${dl.sign} ${line}`, 'nook-card-meta', { style: `color: ${col}; font-family: monospace;` }));
                }
                card.add_child(diffBox);
            }
            let btns = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-top: 6px;' });
            if (exact || details.isSmallDiff) {
                let allow = new St.Button({ style_class: 'nn-btn-primary', label: 'Allow', can_focus: true });
                allow.connect('clicked', () => this._answerClaudeRequest(r, 'allow'));
                btns.add_child(allow);
            }
            if (always) {
                let alw = new St.Button({ style_class: 'nn-chip-subtle', label: 'Always', can_focus: true,
                    accessible_name: `Always allow adds ${always}` });
                alw.connect('clicked', () => this._answerClaudeRequest(r, 'always'));
                btns.add_child(alw);
            }
            let deny = new St.Button({ style_class: 'nn-btn-danger-ghost', label: 'Deny', can_focus: true });
            deny.connect('clicked', () => this._answerClaudeRequest(r, 'deny'));
            btns.add_child(deny);
            let term = new St.Button({ style_class: 'nn-chip-subtle', label: 'Terminal', can_focus: true });
            term.connect('clicked', toTerminal);
            btns.add_child(term);
            card.add_child(btns);

            let noteEntry = new St.Entry({
                style_class: 'nook-command-entry',
                hint_text: 'Deny with note… (Enter sends)',
                can_focus: true,
                x_expand: true,
                style: 'margin-top: 6px;',
            });
            noteEntry.clutter_text.connect('activate', () => {
                this._answerClaudeRequest(r, 'deny', noteEntry.get_text());
            });
            this._makeTypable?.(noteEntry);
            card.add_child(noteEntry);
        }
        box.add_child(card);
        this._resizeClaudeTab();
    },

    _loadAgyConfig(force = false) {
        let cfg = this._claude?.agyConfig;
        if (!cfg || cfg.loading || (!force && Date.now() - cfg.at < 30000))
            return;
        cfg.loading = true;
        let script = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
            .get_child('tools').get_child('agy-config.py').get_path();
        run(['python3', script], { timeoutS: 8, procs: this._claude.procs }, r => {
            cfg.loading = false;
            if (this._destroyed)
                return;
            cfg.at = Date.now();
            let parsed = r.ok ? parseAgyConfigReport(r.out) : null;
            if (parsed)
                cfg.data = parsed;
            this._updateClaudeTab(false);
        });
    },

    // ---- Tokens view (Claude Code + Antigravity) ----
    _loadAgyQuota(force = false) {
        let t = this._claude.tokens;
        if (t.agyQuotaLoading || (!force && t.agyQuotaAt && Date.now() - t.agyQuotaAt < 60000))
            return;
        t.agyQuotaLoading = true;
        this._updateClaudeTokens(this._claudeUi?.tokens);
        let agyBin = GLib.file_test(`${HOME_DIR}/.local/bin/agy`, GLib.FileTest.IS_EXECUTABLE)
            ? `${HOME_DIR}/.local/bin/agy`
            : 'agy';
        run([agyBin, 'usage', '--json'], { timeoutS: 20, procs: this._claude.procs }, r => {
            t.agyQuotaLoading = false;
            if (this._destroyed)
                return;
            t.agyQuotaAt = Date.now();
            let parsed = r.ok ? parseAgyUsageReport(r.out) : null;
            if (parsed)
                t.agyQuota = parsed;
            t.agyQuotaError = parsed ? '' : (r.err?.trim() || 'Quota unavailable');
            this._updateClaudeTokens(this._claudeUi?.tokens);
            this._resizeClaudeTab();
        });
    },

    _loadClaudeTokens(force = false) {
        this._loadAgyQuota(force);
        let t = this._claude.tokens;
        if (t.loading || (!force && Date.now() - t.at < 30000))
            return;
        t.loading = true;
        let script = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent()
            .get_child('tools').get_child('token-stats.py').get_path();
        run(['python3', script], { timeoutS: 10 }, r => {
            t.loading = false;
            if (this._destroyed)
                return;
            t.at = Date.now();
            let parsed = r.ok ? parseTokenReport(r.out) : null;
            t.data = parsed;
            t.error = parsed ? '' : (r.err?.trim() || 'Could not read token logs');
            this._updateClaudeTokens(this._claudeUi?.tokens);
            this._resizeClaudeTab();
        });
    },

    _updateClaudeTokens(ui) {
        if (!ui)
            return;
        let t = this._claude.tokens;
        let win = t.window || 'today';
        for (let [wid, b] of Object.entries(ui.winBtns)) {
            if (wid === win)
                b.add_style_class_name('nook-segment-active');
            else
                b.remove_style_class_name('nook-segment-active');
        }
        let u = this._claude.usage;
        let sig = JSON.stringify([
            win, t.loading, t.error, t.data, u?.fiveHour?.pct, u?.weekly?.pct,
            t.agyQuotaLoading, t.agyQuotaError, t.agyQuota,
        ]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        ui.list.destroy_all_children();
        if (t.error && !t.data) {
            ui.list.add_child(text(t.error, 'nook-card-meta'));
            return;
        }
        if (!t.data) {
            ui.list.add_child(text('Scanning local token logs…', 'nook-card-meta'));
            return;
        }

        const quotaColor = (pct) => (pct >= 85 ? SYS.red : pct >= 60 ? SYS.orange : '#34d399');
        const addQuotaRows = (card, rows) => {
            for (let r of rows) {
                let pct = Math.max(0, Math.min(100, Math.round(r.usedPct)));
                let wrap = new St.BoxLayout({ ...VERTICAL, x_expand: true, style: 'spacing: 2px; margin-top: 2px;' });
                let lblRow = new St.BoxLayout({ x_expand: true });
                lblRow.add_child(text(r.label, 'nook-card-meta', { x_expand: true }));
                let rightBits = [`${pct}% used`];
                if (Number.isFinite(r.remainingPct))
                    rightBits[0] = `${pct}% used (${r.remainingPct}% left)`;
                if (r.resetMs)
                    rightBits.push(fmtReset(r.resetMs));
                lblRow.add_child(text(rightBits.join(' · '), 'nook-card-meta', { style: `color: ${quotaColor(pct)};` }));
                wrap.add_child(lblRow);
                let track = new St.BoxLayout({ style_class: 'nn-tok-bar', x_expand: true, style: 'height: 6px; border-radius: 3px;' });
                if (pct > 0) {
                    let fill = new St.Widget({
                        style: `height: 6px; border-radius: 3px; background-color: ${quotaColor(pct)};`,
                        width: Math.max(4, Math.round((pct / 100) * 380)),
                    });
                    track.add_child(fill);
                }
                wrap.add_child(track);
                card.add_child(wrap);
            }
        };

        const addCard = (eyebrow, bucket, extraLine, models = [], quotaRows = [], quotaNote = '') => {
            let card = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true });
            card.add_child(text(eyebrow, 'nook-card-eyebrow'));
            let top = new St.BoxLayout({ x_expand: true });
            top.add_child(text(`${fmtTokens(bucket.total)} tokens`, 'nn-claude-name', { x_expand: true }));
            top.add_child(text(`${bucket.turns} turns`, 'nook-card-meta'));
            card.add_child(top);
            let parts = [`in ${fmtTokens(bucket.input)}`];
            if (bucket.cacheRead > 0) parts.push(`cached ${fmtTokens(bucket.cacheRead)} (${bucket.cacheHitPct}%)`);
            if (bucket.cacheWrite > 0) parts.push(`write ${fmtTokens(bucket.cacheWrite)}`);
            parts.push(`out ${fmtTokens(bucket.output)}`);
            card.add_child(text(parts.join(' · '), 'nook-card-meta'));
            if (extraLine)
                card.add_child(text(extraLine, 'nook-card-meta'));
            if (quotaRows.length)
                addQuotaRows(card, quotaRows);
            if (quotaNote)
                card.add_child(text(quotaNote, 'nook-card-meta'));
            for (let m of models.slice(0, 3)) {
                let row = new St.BoxLayout({ x_expand: true });
                row.add_child(text(shortModelName(m.model), 'nook-card-meta', { x_expand: true }));
                row.add_child(text(fmtTokens(m.total), 'nook-card-meta'));
                card.add_child(row);
            }
            ui.list.add_child(card);
        };

        let comb = t.data.combined[win];
        let cl = t.data.claude;
        let ag = t.data.antigravity;

        // Hero Split Bar (Claude Code vs Antigravity)
        let heroCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true });
        let clTot = cl[win]?.total || 0;
        let agTot = ag[win]?.total || 0;
        let sumTot = clTot + agTot;
        let clPct = sumTot > 0 ? Math.round((clTot / sumTot) * 100) : 50;
        let agPct = sumTot > 0 ? 100 - clPct : 50;
        let hHead = new St.BoxLayout({ x_expand: true });
        hHead.add_child(text(`${fmtTokens(comb.total)} tokens`, 'nn-claude-name', { x_expand: true }));
        hHead.add_child(text(sumTot > 0 ? `${clPct}% / ${agPct}%` : '—', 'nook-card-meta'));
        heroCard.add_child(hHead);
        let splitBar = new St.BoxLayout({ style_class: 'nn-tok-bar', x_expand: true, style: 'spacing: 2px;' });
        let clBar = new St.Widget({ style_class: 'nn-tok-bar-claude', x_expand: true });
        clBar.set_width(Math.max(clPct > 0 ? 4 : 0, Math.round(clPct * 4.4)));
        let agBar = new St.Widget({ style_class: 'nn-tok-bar-agy', x_expand: true });
        agBar.set_width(Math.max(agPct > 0 ? 4 : 0, Math.round(agPct * 4.4)));
        if (clPct > 0) splitBar.add_child(clBar);
        if (agPct > 0) splitBar.add_child(agBar);
        heroCard.add_child(splitBar);
        let legend = new St.BoxLayout({ x_expand: true });
        legend.add_child(text(`● Claude ${fmtTokens(clTot)}`, 'nook-card-meta', { x_expand: true, style: 'color: #a3bcff;' }));
        legend.add_child(text(`● AGY ${fmtTokens(agTot)}`, 'nook-card-meta', { style: 'color: #34d399;' }));
        heroCard.add_child(legend);
        ui.list.add_child(heroCard);

        let clQuotaRows = [];
        if (u?.fiveHour)
            clQuotaRows.push({ label: '5-hour', usedPct: u.fiveHour.pct, resetMs: u.fiveHour.resetsAt });
        if (u?.weekly)
            clQuotaRows.push({ label: 'Weekly', usedPct: u.weekly.pct, resetMs: u.weekly.resetsAt });
        addCard('CLAUDE CODE', cl[win], '', win === 'today' ? cl.byModelToday : cl.byModelWeek, clQuotaRows);

        let agExtra = ag.activeConversations > 0
            ? `${ag.activeConversations} active conversation${ag.activeConversations === 1 ? '' : 's'}`
            : 'No recent conversations';
        let agQuotaRows = [];
        let agQuotaNotes = [];
        if (t.agyQuota?.groups?.length) {
            let primary = t.agyQuota.groups.find(g => /gemini/i.test(g.name)) || t.agyQuota.groups[0];
            if (primary.fiveHour)
                agQuotaRows.push({ label: `${primary.shortName} 5-hour`, ...primary.fiveHour });
            if (primary.weekly)
                agQuotaRows.push({ label: `${primary.shortName} weekly`, ...primary.weekly });
            for (let g of t.agyQuota.groups) {
                if (g === primary) continue;
                let touched = (g.fiveHour?.usedPct || 0) > 0 || (g.weekly?.usedPct || 0) > 0;
                if (touched) {
                    if (g.fiveHour) agQuotaRows.push({ label: `${g.shortName} 5-hour`, ...g.fiveHour });
                    if (g.weekly) agQuotaRows.push({ label: `${g.shortName} weekly`, ...g.weekly });
                } else {
                    agQuotaNotes.push(`${g.shortName} · 5h 0% · weekly 0% used`);
                }
            }
        } else if (t.agyQuotaLoading) {
            agQuotaNotes.push('Fetching Antigravity quota…');
        } else if (t.agyQuotaError) {
            agQuotaNotes.push('Antigravity quota unavailable (run agy login)');
        }
        addCard('ANTIGRAVITY', ag[win], agExtra, win === 'today' ? ag.byModelToday : ag.byModelWeek, agQuotaRows, agQuotaNotes.join(' · '));
    },

    // ---- Rules view ----
    async _loadClaudeRules() {
        let r = this._claude.rules;
        let seq = ++r.seq;
        r.key = this._claudeFoldersKey();
        r.loading = true;
        try {
            let files = claudeSettingsFiles(r.key ? r.key.split('\n') : []);
            let read = await Promise.all(files.map(f => readSettingsAsync(f.path).then(x => ({ ...f, ...x, file: f.path }))));
            if (this._destroyed || seq !== r.seq)
                return;
            r.files = read;
        } catch (e) {
            r.error = `Couldn’t read settings (${e.message})`;
        } finally {
            if (seq === r.seq) {
                r.loading = false;
                r.loaded = true;   // even after an error: no reload loop
            }
        }
        if (!this._destroyed && seq === r.seq)
            this._updateClaudeTab(false);
    },

    _updateClaudeRules(ui) {
        let r = this._claude.rules;
        let user = r.files.find(f => f.scope === 'user');
        let mode = user?.settings?.permissions?.defaultMode ?? 'default';
        for (let [id, b] of Object.entries(ui.modeBtns)) {
            if (id === mode)
                b.add_style_class_name('nook-segment-active');
            else
                b.remove_style_class_name('nook-segment-active');
        }
        ui.note.set_text(r.error || (SAFE_MODES.includes(mode) ? 'New sessions start in this mode'
            : `New sessions start in ${mode}, set outside the notch`));

        let canEdit = !!editorApp(this._config.claudeEditor, lookupApp);
        let agyRules = this._claude.agyConfig?.data?.rules ?? [];
        let sig = JSON.stringify([r.loaded, canEdit, r.files.map(f => [f.file, f.error, rulesOf(f.settings)]), agyRules]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        this._disarmClaudeRule();
        ui.list.destroy_all_children();
        let any = false;
        for (let f of r.files) {
            let rules = f.error ? [] : rulesOf(f.settings);
            if (!rules.length && !f.error)
                continue;
            any = true;
            let head = new St.BoxLayout({ x_expand: true });
            head.add_child(text(f.label, 'nook-card-meta nn-claude-group', { x_expand: true }));
            if (canEdit) {
                // The file's own folder (~/.claude, or the session's folder).
                let folder = f.scope === 'user' ? CLAUDE_DIR : GLib.path_get_dirname(GLib.path_get_dirname(f.file));
                head.add_child(iconBtn('document-edit-symbolic', 'nook-mini-btn', () => this._openInEditor([folder, f.file]),
                    `Open ${f.label} in the editor`));
            }
            ui.list.add_child(head);
            if (f.error)
                ui.list.add_child(text(f.error, 'nook-card-meta'));
            for (let rule of rules)
                ui.list.add_child(this._buildRuleRow(f, rule));
        }
        if (agyRules.length) {
            any = true;
            ui.list.add_child(text('ANTIGRAVITY RULES', 'nook-card-eyebrow nn-claude-group'));
            for (let ar of agyRules) {
                let row = new St.BoxLayout({ style_class: 'nn-claude-row nn-claude-rule', x_expand: true });
                row.add_child(text(ar.label, 'nn-claude-rule-text', { x_expand: true }));
                if (canEdit) {
                    row.add_child(iconBtn('document-edit-symbolic', 'nook-mini-btn',
                        () => this._openInEditor([GLib.path_get_dirname(ar.path), ar.path]),
                        `Open ${ar.label} in the editor`));
                }
                ui.list.add_child(row);
            }
        }
        if (!any) {
            let empty = new St.BoxLayout({ style_class: 'nook-empty', ...VERTICAL, x_expand: true });
            empty.add_child(new St.Icon({ icon_name: 'security-high-symbolic', icon_size: 22,
                style_class: 'nook-dim', x_align: Clutter.ActorAlign.CENTER }));
            empty.add_child(new St.Label({ text: r.loaded ? 'No permission rules' : 'Reading settings…',
                style_class: 'nook-empty-title', x_align: Clutter.ActorAlign.CENTER }));
            ui.list.add_child(empty);
        }
        this._resizeClaudeTab();
    },

    _buildRuleRow(f, { kind, rule }) {
        let row = new St.BoxLayout({ style_class: 'nn-claude-row nn-claude-rule', x_expand: true });
        row.add_child(text(kind, 'nn-claude-badge', { style: `color: ${KIND_COLOR[kind]};` }));
        row.add_child(text(rule, 'nn-claude-rule-text', { x_expand: true }));
        let del = iconBtn('window-close-symbolic', 'nook-mini-btn',
            () => this._armOrRun(del, () => this._editRules(f.path, s => removeRule(s, kind, rule), f.scope === 'user')),
            `Remove ${kind} rule ${rule}`);
        row.add_child(del);
        return row;
    },

    // × once arms it ("Remove?" for 3 s), a second click runs `action`.
    // `label` / `icon`: the armed text and the icon it goes back to (the Dev
    // tab's stop buttons use them).
    _armOrRun(btn, action, { label = 'Remove?', icon = 'window-close-symbolic' } = {}) {
        let r = this._claude.rules;
        if (r.armed?.btn === btn) {
            this._disarmClaudeRule();
            action();
            return;
        }
        this._disarmClaudeRule();
        btn.set_child(new St.Label({ text: label, y_align: Clutter.ActorAlign.CENTER }));
        btn.add_style_class_name('nook-danger');
        let armed = { btn, id: 0, sig: 0, icon };
        armed.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIRM_MS, () => {
            armed.id = 0;
            this._disarmClaudeRule();
            return GLib.SOURCE_REMOVE;
        });
        // A rebuilt list destroys the button: forget it without touching it.
        armed.sig = btn.connect('destroy', () => {
            if (armed.id)
                GLib.Source.remove(armed.id);
            if (r.armed === armed)
                r.armed = null;
        });
        r.armed = armed;
    },

    _disarmClaudeRule() {
        let r = this._claude?.rules;
        let a = r?.armed;
        if (!a)
            return;
        r.armed = null;
        if (a.id)
            GLib.Source.remove(a.id);
        a.btn.disconnect(a.sig);
        a.btn.set_child(new St.Icon({ icon_name: a.icon, icon_size: 14 }));
        a.btn.remove_style_class_name('nook-danger');
    },

    _setClaudeMode(mode) {
        let user = this._claude.rules.files.find(f => f.scope === 'user');
        if ((user?.settings?.permissions?.defaultMode ?? 'default') === mode)
            return;
        this._editRules(user?.path ?? SETTINGS_PATH, s => setDefaultMode(s, mode), true);
    },

    async _editRules(path, edit, backup) {
        let r = this._claude.rules;
        r.error = await this._editClaudeSettings(path, edit, backup);
        if (!this._destroyed)
            this._loadClaudeRules();
    },

    // Re-read right before writing (Claude Code may have changed the file),
    // apply `edit`, write in the file's own layout. → '' or what went wrong.
    // Edits queue up, so two quick clicks can't both start from the same
    // copy and undo each other. `backup` only for the user's own file.
    _editClaudeSettings(path, edit, backup = false) {
        let c = this._claude;
        let run = c.edits.then(() => this._editClaudeSettingsNow(path, edit, backup));
        c.edits = run.catch(() => {});
        return run;
    },

    async _editClaudeSettingsNow(path, edit, backup) {
        let cur = await readSettingsAsync(path);
        if (cur.error)
            return cur.error;
        let next = edit(cur.settings);
        if (next === cur.settings)
            return '';
        try {
            await writeSettingsAsync(cur.path, next, cur.layout, { backup });
            return '';
        } catch (e) {
            return `Couldn’t write ${cur.path} (${e.message})`;
        }
    },

    // ---- Plugins view: plugins (claude CLI) and skills (skillOverrides) ----

    // Personal skills follow the user's settings; a folder's own skills its
    // settings.local.json (not committed). Plugin skills follow their plugin.
    // `plugins: false` re-reads only the skills (a skill toggle doesn't change
    // the plugin list, and listing plugins spawns claude). Plugins and skills
    // each keep their own newest-wins counter.
    async _loadClaudeExtras({ plugins = true } = {}) {
        let x = this._claude.extras;
        let seq = ++x.seq;
        let pseq = plugins ? ++x.pseq : 0;
        x.key = this._claudeFoldersKey();
        x.loading = true;
        try {
            let cwds = x.key ? x.key.split('\n') : [];
            let [listed, ctx] = await Promise.all([
                plugins ? new Promise(resolve => this._runClaude(['plugin', 'list', '--json'], { timeoutS: 30 },
                    (out, err) => resolve({ list: parsePluginList(out ?? ''), err }))) : null,
                this._readSkillSettings(cwds),
            ]);
            let skills = (await Promise.all(skillSources(cwds).map(src => this._readSkills(src, ctx)))).flat();
            if (this._destroyed)
                return;
            if (listed && pseq === x.pseq) {
                x.plugins = listed.list;
                x.error = listed.list ? '' : (listed.err ?? 'claude plugin list printed nothing');
            }
            if (seq !== x.seq)
                return;
            x.skills = skills;
            x.overrides = ctx.overrides;
        } catch (e) {
            x.error = `Couldn’t read plugins and skills (${e.message})`;
        } finally {
            if (seq === x.seq) {
                x.loading = false;
                x.loaded = true;
            }
        }
        if (!this._destroyed && seq === x.seq)
            this._updateClaudeTab(false);
    },

    // Every file that can decide a skill: admin policy, the user's settings,
    // and each live folder's settings.json + settings.local.json, plus the
    // overrides those folders hold (listed so they can be removed).
    async _readSkillSettings(cwds) {
        let get = async path => (await readSettingsAsync(path)).settings ?? {};
        let [policy, user] = await Promise.all([get(MANAGED_SETTINGS_PATH), get(SETTINGS_PATH)]);
        let folders = await Promise.all(cwds.map(async cwd => {
            let projectPath = `${cwd}/.claude/settings.json`;
            let localPath = `${cwd}/.claude/settings.local.json`;
            // A session in ~: its project file is the user's own.
            let [project, local] = await Promise.all([projectPath === SETTINGS_PATH ? null : get(projectPath), get(localPath)]);
            return { cwd, name: GLib.path_get_basename(cwd), project, local, projectPath, localPath };
        }));
        let overrides = [];
        for (let f of folders) {
            for (let [scope, path, settings] of [['local', f.localPath, f.local], ['project', f.projectPath, f.project]]) {
                for (let [name, value] of Object.entries(settings?.skillOverrides ?? {})) {
                    if (typeof value === 'string')
                        overrides.push({ name, value, path, scope, folder: f.name });
                }
            }
        }
        overrides.sort((a, b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder));
        return { policy, user, folders, overrides };
    },

    // One skills folder → [{ name, description, state, scope, lower, settings,
    // where, notes }]. Personal skills: the toggle sets the user-level default
    // (the one setting every project sees); `notes` say where a live folder
    // decides otherwise. A folder's own skills: its local file, as /skills does.
    async _readSkills(src, ctx) {
        // All async: a session folder can sit on a network mount.
        let names = await new Promise(resolve => {
            Gio.File.new_for_path(src.dir).enumerate_children_async('standard::name,standard::type',
                Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, (dir, res) => {
                    let en;
                    try {
                        en = dir.enumerate_children_finish(res);
                    } catch (e) {
                        resolve([]);   // no skills folder: no skills
                        return;
                    }
                    let out = [];
                    let more = () => en.next_files_async(64, GLib.PRIORITY_LOW, null, (e, r) => {
                        let infos = [];
                        try {
                            infos = e.next_files_finish(r);
                        } catch (err) {
                            // stop at a read error
                        }
                        for (let info of infos) {
                            if (info.get_file_type() === Gio.FileType.DIRECTORY)
                                out.push(info.get_name());
                        }
                        if (infos.length) {
                            more();
                            return;
                        }
                        en.close_async(GLib.PRIORITY_LOW, null, (e2, r2) => {
                            try {
                                e2.close_finish(r2);
                            } catch (err) {
                                // closing can't lose anything here
                            }
                        });
                        resolve(out);
                    });
                    more();
                });
        });
        let home = ctx.folders.find(f => f.cwd === src.cwd);
        let skills = await Promise.all(names.map(async dirName => {
            let text = await read(`${src.dir}/${dirName}/SKILL.md`, null);
            if (text === null)
                return null;
            let meta = parseSkillMeta(text);
            let name = meta.name || dirName;
            let eff, lower, notes = [];
            if (!home) {
                eff = effectiveSkill(name, { policy: ctx.policy, user: ctx.user });
                lower = 'on';
                for (let f of ctx.folders) {
                    let there = effectiveSkill(name, { policy: ctx.policy, local: f.local, project: f.project, user: ctx.user });
                    if (there.scope in SCOPE_TEXT && there.state !== eff.state)
                        notes.push(`${OVERRIDE_TEXT[there.state] ?? there.state} in ${f.name}`);
                }
            } else {
                eff = effectiveSkill(name, { policy: ctx.policy, local: home.local, project: home.project, user: ctx.user });
                lower = effectiveSkill(name, { project: home.project, user: ctx.user }).state;
            }
            return { name, description: meta.description, state: eff.state, scope: eff.scope, lower, notes,
                settings: src.settings, where: src.where };
        }));
        return skills.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name));
    },

    _updateClaudeExtras(ui) {
        let x = this._claude.extras;
        let agyCfg = this._claude.agyConfig?.data;
        let agyPlugins = agyCfg?.plugins ?? [];
        let baseNote = x.actionError || x.error || x.note || (x.loaded ? 'Plugin changes reach open sessions after /reload-plugins'
            : 'Reading plugins and skills…');
        if (agyCfg?.sharedSkills && !x.actionError && !x.error)
            baseNote = `${baseNote} · personal skills shared with Antigravity`;
        ui.note.set_text(baseNote);
        let canEdit = !!editorApp(this._config.claudeEditor, lookupApp);
        let sig = JSON.stringify([x.loaded, x.plugins, x.skills, x.overrides, [...x.busy], agyPlugins, canEdit]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        this._disarmClaudeRule();
        ui.list.destroy_all_children();
        if (x.plugins?.length) {
            ui.list.add_child(text('Plugins', 'nook-card-meta nn-claude-group'));
            for (let p of x.plugins) {
                let item = this._ccRow(ui.list, p.name, () => this._toggleClaudePlugin(p));
                item.update(p.enabled, [p.marketplace, p.version, p.scope !== 'user' && p.scope].filter(Boolean).join(' · '),
                    'application-x-addon-symbolic');
                // ponytail: user-scope only — a project plugin's folder isn't
                // in the list output, so toggling from ~ could hit the wrong one.
                item.setEnabled(p.scope === 'user' && !x.busy.has(p.id));
            }
        }
        if (agyPlugins.length) {
            ui.list.add_child(text('ANTIGRAVITY PLUGINS', 'nook-card-eyebrow nn-claude-group'));
            for (let p of agyPlugins) {
                let row = new St.BoxLayout({ style_class: 'nn-claude-row', x_expand: true });
                row.add_child(dot(p.enabled ? SYS.green : DONE_GREY));
                let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
                col.add_child(text(p.name, 'nn-claude-name'));
                row.add_child(col);
                row.add_child(text(p.enabled ? 'Enabled' : 'Disabled', 'nn-claude-state',
                    { style: `color: ${p.enabled ? SYS.green : DONE_GREY};` }));
                if (canEdit && p.path) {
                    row.add_child(iconBtn('document-edit-symbolic', 'nook-mini-btn',
                        () => this._openInEditor([p.path]), `Open ${p.name} plugin folder`));
                }
                ui.list.add_child(row);
            }
        }
        if (x.skills.length) {
            ui.list.add_child(text('Skills', 'nook-card-meta nn-claude-group'));
            for (let sk of x.skills) {
                let on = sk.state !== 'off';
                let item = this._ccRow(ui.list, sk.name, () => this._toggleClaudeSkill(sk));
                let sub = [sk.where, OVERRIDE_TEXT[sk.state], sk.scope === 'policy' && 'set by policy', ...sk.notes,
                    sk.description].filter(Boolean).join(' · ');
                item.update(on, sub, 'accessories-text-editor-symbolic');
                item.setEnabled(sk.scope !== 'policy' && !x.busy.has(`skill:${sk.settings}:${sk.name}`));
            }
        }
        if (x.overrides.length) {
            ui.list.add_child(text('Overrides in live folders', 'nook-card-meta nn-claude-group'));
            for (let o of x.overrides) {
                let row = new St.BoxLayout({ style_class: 'nn-claude-row nn-claude-rule', x_expand: true });
                row.add_child(text(OVERRIDE_TEXT[o.value] ?? o.value, 'nn-claude-badge',
                    { style: `color: ${OVERRIDE_COLOR[o.value] ?? SYS.orange};` }));
                row.add_child(text(`${o.name} · ${o.folder} (${SCOPE_TEXT[o.scope]})`, 'nn-claude-rule-text', { x_expand: true }));
                let del = iconBtn('window-close-symbolic', 'nook-mini-btn', () => this._armOrRun(del, () => this._removeSkillOverride(o)),
                    `Remove the ${o.name} override in ${o.folder}`);
                row.add_child(del);
                ui.list.add_child(row);
            }
        }
        this._resizeClaudeTab();
    },

    _toggleClaudePlugin(p) {
        let x = this._claude.extras;
        if (x.busy.has(p.id) || p.scope !== 'user')
            return;
        x.busy.add(p.id);
        this._updateClaudeTab(false);
        this._runClaude(['plugin', p.enabled ? 'disable' : 'enable', p.id, '--scope', p.scope], { timeoutS: 60 }, (out, err) => {
            x.busy.delete(p.id);
            x.actionError = err ?? '';
            x.note = err ? '' : `${p.name} ${p.enabled ? 'off' : 'on'}: open sessions pick it up after /reload-plugins`;
            this._loadClaudeExtras();
        });
    },

    async _toggleClaudeSkill(sk) {
        let x = this._claude.extras;
        let key = `skill:${sk.settings}:${sk.name}`;
        if (x.busy.has(key))
            return;
        x.busy.add(key);
        this._updateClaudeTab(false);
        let off = sk.state !== 'off';
        let err = await this._editClaudeSettings(sk.settings, skillEdit(sk.name, !off, sk.lower),
            sk.settings === SETTINGS_PATH);
        if (this._destroyed)
            return;
        x.busy.delete(key);
        x.actionError = err;
        x.note = err ? '' : `${sk.name} ${off ? 'off' : 'on'} for new sessions`;
        this._loadClaudeExtras({ plugins: false });
    },

    // Drop one folder's override, so the skill follows the next setting down.
    async _removeSkillOverride(o) {
        let x = this._claude.extras;
        let err = await this._editClaudeSettings(o.path, s => setSkillOverride(s, o.name, true));
        if (this._destroyed)
            return;
        x.actionError = err;
        x.note = err ? '' : `${o.name}: ${o.folder}'s override removed`;
        this._loadClaudeExtras({ plugins: false });
    },

    // ---- MCP view: problems first, then counts ----
    _updateClaudeMcp(ui) {
        let m = this._claude.mcp;
        let sum = mcpSummary(m.auth ?? new Map(), m.check);
        // No session, no check: the desktop's PATH would fail servers that
        // need the terminal's (nvm & co.), and Claude Code caches those
        // failures for every session for a while.
        let hasSession = [...this._claude.sessions.values()].some(s => s.cwd);
        ui.btn.label = m.running ? 'Checking…' : 'Check now';
        ui.btn.reactive = !m.running && hasSession;
        ui.btn.opacity = ui.btn.reactive || m.running ? 255 : 110;
        let age = m.check && fmtAge(Date.now() - m.check.at);
        ui.meta.set_text(m.running ? 'Starting each server, this takes a few seconds'
            : m.error || (m.check ? `Checked ${age === 'now' ? 'just now' : `${age} ago`} in ${m.check.folder}`
                : hasSession ? 'Check now tests every server'
                    : 'Open a Claude Code session to check: it uses that session’s PATH'));

        let agyMcp = this._claude.agyConfig?.data?.mcp ?? [];
        let canEdit = !!editorApp(this._config.claudeEditor, lookupApp);
        let sig = JSON.stringify([sum, !!m.check, agyMcp, canEdit]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        ui.list.destroy_all_children();
        for (let p of sum.problems)
            ui.list.add_child(this._buildMcpRow(p));
        if (sum.ok.length) {
            ui.list.add_child(text('Connected', 'nook-card-meta nn-claude-group'));
            for (let p of sum.ok)
                ui.list.add_child(this._buildMcpRow({ ...p, detail: p.target }));
        }
        if (sum.off)
            ui.list.add_child(text(`${sum.off} not configured`, 'nook-card-meta nn-claude-mcp-sum'));
        if (agyMcp.length) {
            ui.list.add_child(text('ANTIGRAVITY MCP', 'nook-card-eyebrow nn-claude-group'));
            for (let s of agyMcp) {
                let btn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
                    accessible_name: `${s.name}: ${s.tools} tools` });
                let row = new St.BoxLayout({ x_expand: true });
                row.add_child(dot(SYS.green));
                let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
                col.add_child(text(s.name, 'nn-claude-name'));
                col.add_child(text(`${s.tools} tool${s.tools === 1 ? '' : 's'}`, 'nook-card-meta'));
                row.add_child(col);
                row.add_child(text('Connected', 'nn-claude-state', { style: `color: ${SYS.green};` }));
                btn.set_child(row);
                btn.connect('clicked', () => {
                    if (canEdit && s.path)
                        this._openInEditor([s.path]);
                    else
                        this._raiseAntigravityWindow();
                });
                addPressFeedback(btn);
                ui.list.add_child(btn);
            }
        }
        if (!sum.problems.length && !sum.ok.length && !sum.off && !agyMcp.length) {
            let empty = new St.BoxLayout({ style_class: 'nook-empty', ...VERTICAL, x_expand: true });
            empty.add_child(new St.Icon({ icon_name: 'network-server-symbolic', icon_size: 22,
                style_class: 'nook-dim', x_align: Clutter.ActorAlign.CENTER }));
            empty.add_child(new St.Label({ text: m.check ? 'No MCP servers' : 'No MCP problems known',
                style_class: 'nook-empty-title', x_align: Clutter.ActorAlign.CENTER }));
            ui.list.add_child(empty);
        }
        this._resizeClaudeTab();
    },

    // Clicking brings the newest session's terminal forward, to run /mcp.
    _buildMcpRow(p) {
        let [state, color, hint] = MCP_TEXT[p.status];
        let btn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
            accessible_name: `${p.name}: ${state}` });
        let row = new St.BoxLayout({ x_expand: true });
        row.add_child(dot(color));
        let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
        col.add_child(text(p.name, 'nn-claude-name'));
        if (p.detail || hint)
            col.add_child(text(p.detail || hint, 'nook-card-meta'));
        row.add_child(col);
        row.add_child(text(state, 'nn-claude-state', { style: `color: ${color};` }));
        btn.set_child(row);
        btn.connect('clicked', () => {
            let newest = sortSessions(this._claude.sessions.values()).sort((a, b) => b.startedAt - a.startedAt)[0];
            if (newest)
                this._raiseClaudeTerminal(newest.pid);
        });
        addPressFeedback(btn);
        return btn;
    },

    // `claude mcp list` in the newest session's folder (results depend on
    // it) and with that session's own environment from /proc, so servers
    // started with npx & co. see the terminal's PATH and variables without
    // running the user's shell rc. No session: no check (see _updateClaudeMcp).
    // ponytail: one folder per check; other live folders' .mcp.json servers
    // aren't tested.
    async _checkClaudeMcp() {
        let c = this._claude;
        let m = c.mcp;
        if (m.running)
            return;
        let newest = [...c.sessions.values()].filter(s => s.cwd).sort((a, b) => b.startedAt - a.startedAt)[0];
        if (!newest)
            return;
        m.running = true;
        m.error = '';
        this._updateClaudeTab(false);
        let env = parseEnviron(await read(`/proc/${newest.pid}/environ`, null) ?? '');
        if (this._destroyed)
            return;
        // The session ended meanwhile (environ unreadable): the desktop's
        // environment would be wrong, so no check.
        if (!env.length) {
            m.running = false;
            m.error = `${newest.name} ended before the check started`;
            this._updateClaudeTab(false);
            return;
        }
        let folder = newest.folder || '~';
        this._runClaude(['mcp', 'list'], { cwd: newest.cwd, env, timeoutS: MCP_CHECK_TIMEOUT_S }, (out, err, timedOut) => {
            m.running = false;
            let result = mcpCheckOutcome(out, err, timedOut);
            if (result.servers)
                m.check = { at: Date.now(), folder, servers: result.servers };
            else
                m.error = result.error;
            this._updateClaudeTab(false);
        });
    },

    // Run `claude <args>`; done(stdout | null, error | null, timedOut). `env` (a list
    // of NAME=value) replaces the environment when given. After timeoutS
    // it gets SIGTERM (claude stops the servers it started), SIGKILL 5 s
    // later; disable() kills at once.
    _runClaude(args, { cwd = null, env = null, timeoutS = 30 } = {}, done) {
        let bin = claudeBinary();
        if (!bin) {
            done(null, 'Claude Code (claude) isn\u2019t on this computer\u2019s PATH');
            return;
        }
        run([bin, ...args], { cwd, env, timeoutS, procs: this._claude.procs }, r => {
            if (this._destroyed)
                return;
            if (!r.started)
                done(null, `Couldn\u2019t run claude (${r.err})`);
            else
                done(r.out, r.timedOut ? `claude ${args.join(' ')} took too long`
                    : (r.ok ? null : `claude ${args.join(' ')} failed`), r.timedOut);
        });
    },

    _buildAgyRow(s, ui) {
        let state = s.state === 'waiting' ? 'question' : s.state;
        let line = new St.BoxLayout({ style_class: 'nn-claude-session', x_expand: true });
        let btn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
            accessible_name: `${s.name}: ${STATE_TEXT[state]}` });
        let row = new St.BoxLayout({ x_expand: true });
        row.add_child(dot(stateColor(state)));
        let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
        col.add_child(text(s.name, 'nn-claude-name'));
        let sub = [s.activity || s.model, s.tokens ? `${fmtTokens(s.tokens)} tok` : ''].filter(Boolean).join(' · ');
        if (sub)
            col.add_child(text(sub, 'nook-card-meta', { style: s.state === 'working' ? `color: ${accentHex()};` : null }));
        row.add_child(col);
        row.add_child(text(STATE_TEXT[state], 'nn-claude-state', { style: `color: ${stateColor(state)};` }));
        let age = text('', 'nn-claude-age');
        row.add_child(age);
        ui.ages.push({ label: age, since: s.since });
        btn.set_child(row);
        btn.connect('clicked', () => this._raiseAntigravityWindow());
        addPressFeedback(btn);
        line.add_child(btn);
        return line;
    },

    _buildClaudeRow(s, ui) {
        let line = new St.BoxLayout({ style_class: 'nn-claude-session', x_expand: true });
        let btn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
            accessible_name: `${s.name}: ${STATE_TEXT[s.state]}` });
        let row = new St.BoxLayout({ x_expand: true });
        row.add_child(dot(stateColor(s.state)));
        let col = new St.BoxLayout({ ...VERTICAL, x_expand: true, style_class: 'nn-claude-col' });
        col.add_child(text(s.name, 'nn-claude-name'));
        // The folder, or while it works and activity is connected, what it's doing.
        let meta = text('', 'nook-card-meta', { visible: false });
        col.add_child(meta);
        row.add_child(col);
        // How full its context is, and what it has cost (from the status line).
        let ctx = text('', 'nn-claude-stats', { visible: false });
        let cost = text('', 'nn-claude-stats nn-claude-cost', { visible: false });
        row.add_child(ctx);
        row.add_child(cost);
        (ui.metas ??= []).push({ label: meta, ctx, cost, s });
        row.add_child(text(STATE_TEXT[s.state], 'nn-claude-state', { style: `color: ${stateColor(s.state)};` }));
        let age = text('', 'nn-claude-age');
        row.add_child(age);
        ui.ages.push({ label: age, since: s.since });
        btn.set_child(row);
        btn.connect('clicked', () => this._raiseClaudeTerminal(s.pid));
        addPressFeedback(btn);
        line.add_child(btn);
        let compactBtn = new St.Button({ style_class: 'nn-dev-chip', label: '/compact', can_focus: true,
            visible: false, y_align: Clutter.ActorAlign.CENTER,
            accessible_name: `Copy /compact and open ${s.name}’s terminal` });
        compactBtn.connect('clicked', () => this._pasteToClaude(s, '/compact'));
        line.add_child(compactBtn);
        let metaEntry = (ui.metas ?? [])[(ui.metas ?? []).length - 1];
        if (metaEntry)
            metaEntry.compactBtn = compactBtn;
        for (let [icon, cmd, what] of [['phone-symbolic', '/rc', 'start Remote Control'],
            ['document-edit-symbolic', '/rename ', 'rename it']]) {
            line.add_child(iconBtn(icon, 'nook-mini-btn', () => this._pasteToClaude(s, cmd),
                `Copy ${cmd.trim()} and open ${s.name}’s terminal to ${what}`));
        }
        return line;
    },

    // Each row's second line: what a working session is doing (accent), else
    // its folder. In place, so a tool call never rebuilds the list.
    _updateClaudeMetas(ui) {
        let c = this._claude;
        let resized = false;
        for (let { label, ctx, cost, compactBtn, s } of ui.metas ?? []) {
            // The list rebuilds on state changes only: read the live session.
            let st = c.sessions.get(s.pid)?.stats;
            let pct = st?.contextPct ?? null;
            ctx.visible = pct !== null;
            if (pct !== null) {
                ctx.set_text(`${pct}% ctx`);
                ctx.set_style(`color: ${statColor(pct)};`);
            }
            if (compactBtn)
                compactBtn.visible = pct !== null && pct >= 80;
            cost.visible = st?.costUsd != null;
            if (cost.visible)
                cost.set_text(fmtCost(st.costUsd));
            let act = s.state === 'working' ? c.activity.get(s.sessionId) : null;
            let t = act ?? (s.folder && s.folder !== s.name ? s.folder : '');
            if (label.text !== t)
                label.set_text(t);
            label.set_style(act ? `color: ${accentHex()};` : null);
            if (label.visible !== !!t) {
                label.visible = !!t;
                resized = true;
            }
        }
        if (resized)
            this._resizeClaudeTab();
    },

    // A running session only takes /rc and /rename at its own prompt: put
    // the command on the clipboard and bring its terminal forward. The new
    // name shows here by itself (the row reads Claude Code's own name).
    _pasteToClaude(s, cmd) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, cmd);
        this._raiseClaudeTerminal(s.pid);
        this._pushAlert({ kind: 'claude-paste', icon: 'edit-paste-symbolic', color: accentHex(),
            title: s.name, value: `paste ${cmd.trim()}`, valueColor: accentHex(), ms: ALERT_MS });
    },

    // Remote Control for new sessions: remoteControlAtStartup in the user's
    // settings.json (project and local files can't turn it on).
    _toggleClaudeRemote() {
        let r = this._claude.rules;
        let user = r.files.find(f => f.scope === 'user');
        if (!r.loaded || user?.error)
            return;
        let on = !remoteAtStartup(user?.settings);
        this._editRules(user?.path ?? SETTINGS_PATH, st => setRemoteAtStartup(st, on), true);
    },

    // Open `paths` (a folder, then files) in the editor from Preferences.
    // → false when no editor is installed.
    _openInEditor(paths) {
        let app = editorApp(this._config.claudeEditor, lookupApp);
        if (!app)
            return false;
        if (this.isExpanded)
            this._collapseImmediately();
        try {
            app.launch(paths.filter(Boolean).map(p => Gio.File.new_for_path(p)), global.create_app_launch_context(0, -1));
        } catch (e) {
            logError(`Couldn’t open ${app.get_name()}`, e);
        }
        return true;
    },

    // ============================================================ Knowledge Base

    _kbPaths() {
        let vault = `${HOME_DIR}/Projetos/pessoal/${KB_VAULT_NAME}`;
        let cache = `${HOME_DIR}/.cache/${KB_VAULT_NAME}`;
        return { vault, cache };
    },

    _openObsidianUri(uri) {
        if (this.isExpanded)
            this._collapseImmediately();
        try {
            Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1));
        } catch (e) {
            logError(`Couldn't open URI ${uri}`, e);
            this._pushAlert({ kind: 'kb-err', icon: 'dialog-warning-symbolic', color: SYS.orange,
                title: 'Obsidian', value: 'URI handler unavailable', ms: ALERT_MS });
        }
    },

    _openKbGraph() {
        let hasAdv = Boolean(this._claude.kb.state?.hasAdvancedUri);
        if (!this._claude.kb.state) {
            let { vault } = this._kbPaths();
            hasAdv = Gio.File.new_for_path(`${vault}/.obsidian/plugins/obsidian-advanced-uri/main.js`).query_exists(null);
        }
        this._openObsidianUri(obsidianGraphUri(KB_VAULT_NAME, hasAdv));
    },

    _openKbDaily() {
        let d = new Date();
        let iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, `daily/${iso}`));
    },

    _openKbGuides() {
        this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, '_dashboards/06-guides-catalog'));
    },

    _openKbSub(sub) {
        let valid = ['insights', 'repos', 'tasks', 'inbox', 'search', 'ask'];
        this._claude.kb.sub = valid.includes(sub) ? sub : 'insights';
        if (sub === 'ask') this._claude.kb.mode = 'ask';
        else if (sub === 'search') this._claude.kb.mode = 'search';
        this._openClaudeView('kb');
    },

    _generateKbGuide(topic) {
        let t = String(topic ?? '').trim();
        let kb = this._claude.kb;
        if (!t || kb.maintBusy)
            return;
        kb.maintBusy = true;
        kb.showEmbedLog = true;
        kb.embedLog = `Generating guide: ${t}…`;
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        this._startKbEmbedPoll();
        run(['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, 'generate-guide', t, '--out', 'inbox'],
            { timeoutS: 180, procs: this._claude.procs }, (r) => {
                if (this._destroyed) return;
                kb.maintBusy = false;
                this._stopKbEmbedPoll();
                this._pollKbEmbedLog();
                if (r.ok) {
                    kb.sub = 'inbox';
                    this._pushAlert({ kind: 'kb-guide', icon: 'object-select-symbolic', color: SYS.green,
                        title: 'dev-kb', value: 'Guide draft saved to inbox', ms: ALERT_MS });
                }
                this._loadKbState(true);
            });
    },

    _learnKbTopic(topic, academic = false, depth = 'quick') {
        let t = String(topic ?? '').trim();
        let kb = this._claude.kb;
        if (!t || kb.maintBusy)
            return;
        kb.maintBusy = true;
        kb.showEmbedLog = true;
        kb.embedLog = `Researching: ${t}…`;
        this._openClaudeView('kb');
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        this._startKbEmbedPoll();
        let argv = ['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`,
            'learn', t, '--depth', depth === 'deep' ? 'deep' : 'quick', '--out', 'inbox'];
        if (academic) argv.push('--academic');
        run(argv, { timeoutS: 300, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            kb.maintBusy = false;
            this._stopKbEmbedPoll();
            this._pollKbEmbedLog();
            if (r.ok) {
                kb.sub = 'inbox';
                this._pushAlert({ kind: 'kb-learn', icon: 'object-select-symbolic', color: SYS.green,
                    title: 'dev-kb', value: 'Research notes saved to inbox', ms: ALERT_MS });
            }
            this._loadKbState(true);
        });
    },

    _processKbRepo(target = 'all', customSteps = null) {
        let kb = this._claude.kb;
        if (kb.maintBusy)
            return;
        let stepKeys = Array.isArray(customSteps)
            ? customSteps
            : Object.entries(kb.processSteps).filter(([, on]) => on).map(([k]) => k);
        if (target === 'all' && !customSteps && (kb.processSteps.openwiki || kb.processSteps.analyze || kb.processSteps.extract || kb.processSteps.guide) && !kb.armedProcessAll) {
            kb.armedProcessAll = true;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedProcessAll = false;
        let maxRepos = target === 'all' ? (customSteps ? null : kb.batchLimit) : null;
        let args = buildProcessArgs(target, stepKeys, maxRepos);
        kb.maintBusy = true;
        kb.showEmbedLog = true;
        kb.embedLog = `Starting kb-maintain ${args.join(' ')}…`;
        this._openClaudeView('kb');
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        this._startKbEmbedPoll();
        run(['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, ...args],
            { timeoutS: 3600, procs: this._claude.procs }, () => {
                if (this._destroyed) return;
                kb.maintBusy = false;
                this._stopKbEmbedPoll();
                this._pollKbEmbedLog();
                this._loadKbState(true);
            });
    },

    _reindexKb() {
        run([`${HOME_DIR}/.local/bin/kb-reindex`, '--sync-repo-docs'], { timeoutS: 120, procs: this._claude.procs }, () => {
            if (!this._destroyed) this._loadKbState(true);
        });
        this._pushAlert({ kind: 'kb-reidx', icon: 'view-refresh-symbolic', color: accentHex(),
            title: 'dev-kb', value: 'Reindexing & mirroring repo-docs…', ms: 2500 });
    },

    _pushKb() {
        this._pushAlert({ kind: 'kb-push', icon: 'view-refresh-symbolic', color: accentHex(),
            title: 'dev-kb', value: 'Pushing dev-kb…', ms: 2500 });
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'push'], { timeoutS: 45, procs: this._claude.procs }, (r) => {
            if (this._destroyed) return;
            this._pushAlert({
                kind: 'kb-push-done',
                icon: r.ok ? 'object-select-symbolic' : 'dialog-warning-symbolic',
                color: r.ok ? SYS.green : SYS.red,
                title: 'dev-kb',
                value: r.ok ? 'Pushed to GitHub' : 'Push failed',
                ms: ALERT_MS,
            });
            this._loadKbState(true);
        });
    },

    _resetKbCooldown() {
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'reset-cooldown'], { timeoutS: 10, procs: this._claude.procs }, () => {
            if (!this._destroyed) this._loadKbState(true);
        });
    },

    _armCancelKbJob() {
        let kb = this._claude.kb;
        if (!kb.armedStopJob) {
            kb.armedStopJob = true;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedStopJob = false;
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'cancel'], { timeoutS: 10, procs: this._claude.procs }, () => {
            if (this._destroyed) return;
            kb.maintBusy = false;
            this._stopKbEmbedPoll();
            this._loadKbState(true);
        });
    },

    _openKbSearch(query) {
        let q = String(query ?? '').trim();
        this._claude.kb.query = q;
        this._claude.kb.sub = 'search';
        this._claude.kb.mode = 'search';
        this._openClaudeView('kb');
        if (this._claudeUi?.kb?.entry)
            this._claudeUi.kb.entry.set_text(q);
        if (q)
            this._searchKbAgentic(q);
    },

    _searchKbAgentic(query) {
        let q = String(query ?? '').trim();
        if (!q)
            return;
        let kb = this._claude.kb;
        kb.sub = 'search';
        kb.query = q;
        kb.searching = true;
        kb.searchRes = null;
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        run([`${HOME_DIR}/.local/bin/kb-ask`, '--agentic', q], { timeoutS: 90, procs: this._claude.procs }, (r) => {
            if (this._destroyed)
                return;
            if (kb.query.trim() !== q)
                return;
            kb.searching = false;
            let parsed = r.ok
                ? parseAskResponse(r.out)
                : { answer: String(r.err || 'kb-ask failed.').slice(0, 220), provider: 'error', sources: [], steps: [] };
            kb.searchRes = { q, ...parsed };
            if (this._activeTab === 'claude' && this._claudeView === 'kb') {
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            }
        });
    },

    _kbQuickCapture(bodyText) {
        let body = String(bodyText ?? '').trim();
        if (!body)
            return;
        let { vault } = this._kbPaths();
        let d = new Date();
        let iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        let slug = slugifyKb(body);
        let target = `${vault}/inbox/${iso}-${slug}.md`;
        let md = formatQuickCaptureMarkdown(body, iso);
        try {
            let file = Gio.File.new_for_path(target);
            file.get_parent()?.make_directory_with_parents(null);
            let bytes = new GLib.Bytes(new TextEncoder().encode(md));
            file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.NONE, null, () => {
                run([`${HOME_DIR}/.local/bin/kb-reindex`], { timeoutS: 20, procs: this._claude.procs }, () => {
                    if (!this._destroyed) this._loadKbState(true);
                });
            });
            this._pushAlert({ kind: 'kb-cap', icon: 'document-save-symbolic', color: SYS.green,
                title: 'dev-kb', value: 'Saved to inbox', ms: ALERT_MS });
        } catch (e) {
            logError('KB quick capture failed', e);
        }
    },

    _runKbLint() {
        run([`${HOME_DIR}/.local/bin/kb-lint`], { timeoutS: 60, procs: this._claude.procs }, () => {
            if (!this._destroyed) this._loadKbState(true);
        });
        this._pushAlert({ kind: 'kb-lint', icon: 'view-refresh-symbolic', color: accentHex(),
            title: 'dev-kb', value: 'Running lint…', ms: 2500 });
    },

    _stopKbEmbedPoll() {
        let kb = this._claude?.kb;
        if (kb?.embedTimer) {
            GLib.Source.remove(kb.embedTimer);
            kb.embedTimer = 0;
        }
    },

    _stopKbTasksPoll() {
        let kb = this._claude?.kb;
        if (kb?.tasksTimer) {
            GLib.Source.remove(kb.tasksTimer);
            kb.tasksTimer = 0;
        }
    },

    _pollKbTasksOnly() {
        let kb = this._claude?.kb;
        if (!kb || this._destroyed || !kb.state)
            return;
        let { cache } = this._kbPaths();
        read(`${cache}/tasks.json`, this._claude.cancellable).then((tasksRaw) => {
            if (this._destroyed || !this._claude?.kb?.state)
                return;
            let obj = {};
            try { obj = JSON.parse(tasksRaw || '{}'); } catch (e) { return; }
            let list = Object.values(obj && typeof obj === 'object' ? obj : {})
                .filter(t => t && typeof t === 'object')
                .map(normalizeTask)
                .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
                .filter(t => t.status === 'active' || t.isSubstantial);
            let nextTasks = list.slice(0, 15);
            let nextActive = list.filter(t => t.status === 'active').length;
            if (taskSignature(nextTasks) !== taskSignature(kb.state.tasks) || nextActive !== kb.state.counts.activeTasks) {
                kb.state = {
                    ...kb.state,
                    counts: { ...kb.state.counts, activeTasks: nextActive },
                    tasks: nextTasks,
                };
                if (this._activeTab === 'claude' && this._claudeView === 'kb')
                    this._updateKbView(this._claudeUi?.kb);
            }
        }).catch(() => {});
    },

    _startKbTasksPoll() {
        let kb = this._claude?.kb;
        if (!kb || kb.tasksTimer)
            return;
        kb.tasksTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
            if (this._destroyed || this._activeTab !== 'claude' || this._claudeView !== 'kb') {
                if (this._claude?.kb)
                    this._claude.kb.tasksTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pollKbTasksOnly();
            return GLib.SOURCE_CONTINUE;
        });
    },

    _kbLogPath() {
        let j = `${HOME_DIR}/.cache/dev-kb/logs/job-latest.log`;
        return GLib.file_test(j, GLib.FileTest.EXISTS)
            ? j
            : `${HOME_DIR}/.cache/dev-kb/logs/embed-latest.log`;
    },

    _openKbEmbedLog() {
        let logPath = this._kbLogPath();
        if (!GLib.file_test(logPath, GLib.FileTest.EXISTS)) {
            this._pushAlert({ kind: 'kb-log', icon: 'dialog-information-symbolic', color: SYS.orange,
                title: 'dev-kb', value: 'No job log yet', ms: 2500 });
            return;
        }
        this._openTerminal(null, ['tail', '-f', '-n', '200', logPath], { hold: true });
    },

    _pollKbEmbedLog() {
        let logPath = this._kbLogPath();
        let statusPath = `${HOME_DIR}/.cache/dev-kb/job-status.json`;
        read(statusPath, this._claude.cancellable).then((rawSt) => {
            if (this._destroyed || !this._claude?.kb)
                return;
            let kb = this._claude.kb;
            if (rawSt) {
                try {
                    let parsed = JSON.parse(rawSt);
                    if (parsed && typeof parsed === 'object') {
                        kb.insights = { ...(kb.insights || {}), job: parsed };
                        if (parsed.running === false && kb.maintBusy) {
                            kb.maintBusy = false;
                            this._stopKbEmbedPoll();
                            this._loadKbState(true);
                        }
                    }
                } catch (e) {}
            }
            if (this._activeTab === 'claude' && this._claudeView === 'kb')
                this._updateKbView(this._claudeUi?.kb);
        }).catch(() => {});
        run(['tail', '-n', '6', logPath], { timeoutS: 5, procs: this._claude.procs }, (r) => {
            if (this._destroyed)
                return;
            if (r.ok && r.out) {
                let lines = r.out.trim().split('\n').slice(-5);
                this._claude.kb.embedLog = lines.join('\n');
                if (this._activeTab === 'claude' && this._claudeView === 'kb')
                    this._updateKbView(this._claudeUi?.kb);
            }
        });
    },

    _startKbEmbedPoll() {
        this._stopKbEmbedPoll();
        this._pollKbEmbedLog();
        this._claude.kb.embedTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, () => {
            if (this._destroyed || !this._claude.kb.maintBusy) {
                if (this._claude?.kb)
                    this._claude.kb.embedTimer = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pollKbEmbedLog();
            return GLib.SOURCE_CONTINUE;
        });
    },

    _embedKb(target = 'all', force = false) {
        let kb = this._claude.kb;
        if (kb.maintBusy)
            return;
        if (force && !kb.armedForceEmbed) {
            kb.armedForceEmbed = true;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedForceEmbed = false;
        kb.maintBusy = true;
        kb.showEmbedLog = true;
        kb.embedLog = `Starting kb-maintain embed ${target}${force ? ' --force' : ''}…`;
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        this._startKbEmbedPoll();
        let argv = ['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, 'embed', target];
        if (force) argv.push('--force');
        run(argv, { timeoutS: 3600, procs: this._claude.procs }, () => {
            if (this._destroyed) return;
            kb.maintBusy = false;
            this._stopKbEmbedPoll();
            this._pollKbEmbedLog();
            this._loadKbState(true);
        });
    },

    _consolidateKb() {
        if (this._claude.kb.maintBusy)
            return;
        this._claude.kb.maintBusy = true;
        this._pushAlert({ kind: 'kb-consolidate', icon: 'view-refresh-symbolic', color: accentHex(),
            title: 'dev-kb', value: 'Weekly consolidation…', ms: 3000 });
        run(['nice', '-n', '15', 'ionice', '-c', '3', `${HOME_DIR}/.local/bin/kb-maintain`, 'consolidate'],
            { timeoutS: 600, procs: this._claude.procs }, () => {
                if (this._destroyed) return;
                this._claude.kb.maintBusy = false;
                this._loadKbState(true);
            });
    },

    _syncKbRepo(repoArg = '') {
        let kb = this._claude.kb;
        let repo = String(repoArg || '').trim();
        if (!repo) {
            let typed = String(kb.query || '').trim();
            let known = extractRepoNames(kb.indexMd);
            if (typed && known.includes(typed))
                repo = typed;
            else if (kb.state?.tasks?.length)
                repo = String(kb.state.tasks.find(t => t.repo && known.includes(t.repo))?.repo || '');
        }
        if (!repo) {
            this._pushAlert({ kind: 'kb-sync', icon: 'dialog-information-symbolic', color: SYS.orange,
                title: 'dev-kb', value: 'Use: kb-sync <repo>', ms: 3500 });
            return;
        }
        this._pushAlert({ kind: 'kb-sync', icon: 'view-refresh-symbolic', color: accentHex(),
            title: 'dev-kb', value: `Syncing ${repo}…`, ms: 3000 });
        run([`${HOME_DIR}/.local/bin/kb-maintain`, 'sync-repo', repo], { timeoutS: 180, procs: this._claude.procs }, () => {
            if (!this._destroyed) this._loadKbState(true);
        });
    },

    _askKb(question) {
        let q = String(question ?? '').trim();
        if (!q)
            return;
        let kb = this._claude.kb;
        kb.sub = 'ask';
        kb.mode = 'ask';
        kb.asking = true;
        kb.chat = [...kb.chat.slice(-5), { q, answer: '', provider: 'thinking', sources: [], steps: [] }];
        this._openClaudeView('kb');
        if (this._claudeUi?.kb?.entry)
            this._claudeUi.kb.entry.set_hint_text('Ask dev-kb (Enter = Claude / AGY agent)…');
        if (this._claudeUi?.kb?.clearBtn)
            this._claudeUi.kb.clearBtn.visible = true;
        this._updateKbView(this._claudeUi?.kb);
        this._resizeClaudeTab();
        let idx = kb.chat.length - 1;
        run([`${HOME_DIR}/.local/bin/kb-ask`, '--agentic', q], { timeoutS: 90, procs: this._claude.procs }, (r) => {
            if (this._destroyed)
                return;
            kb.asking = false;
            let parsed = r.ok
                ? parseAskResponse(r.out)
                : { answer: String(r.err || 'kb-ask failed.').slice(0, 220), provider: 'error', sources: [], steps: [] };
            if (kb.chat[idx] && kb.chat[idx].q === q)
                kb.chat[idx] = { q, ...parsed };
            if (this._activeTab === 'claude' && this._claudeView === 'kb') {
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            }
        });
    },

    _clearKbArmTimer() {
        let kb = this._claude?.kb;
        if (kb?.armTimer) {
            GLib.Source.remove(kb.armTimer);
            kb.armTimer = 0;
        }
    },

    _armKbReset() {
        this._clearKbArmTimer();
        this._claude.kb.armTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, CONFIRM_MS, () => {
            if (this._claude?.kb) {
                this._claude.kb.armTimer = 0;
                this._claude.kb.armedDiscard = null;
                this._claude.kb.armedQmd = false;
                this._claude.kb.armedProcessAll = false;
                this._claude.kb.armedForceEmbed = false;
                this._claude.kb.armedStopJob = false;
            }
            if (!this._destroyed && this._activeTab === 'claude' && this._claudeView === 'kb')
                this._updateKbView(this._claudeUi?.kb);
            return GLib.SOURCE_REMOVE;
        });
    },

    _armRestartKbQmd() {
        let kb = this._claude.kb;
        if (!kb.armedQmd) {
            kb.armedQmd = true;
            kb.armedDiscard = null;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedQmd = false;
        this._restartKbQmd();
    },

    _restartKbQmd() {
        run(['systemctl', '--user', 'restart', 'qmd-mcp.service'], { timeoutS: 15, procs: this._claude.procs }, () => {
            if (!this._destroyed) this._loadKbState(true);
        });
    },

    _discardKbDraft(fileName) {
        let kb = this._claude.kb;
        if (kb.armedDiscard !== fileName) {
            kb.armedDiscard = fileName;
            kb.armedQmd = false;
            this._armKbReset();
            this._updateKbView(this._claudeUi?.kb);
            return;
        }
        this._clearKbArmTimer();
        kb.armedDiscard = null;
        let { vault } = this._kbPaths();
        let f = Gio.File.new_for_path(`${vault}/inbox/${fileName}`);
        try {
            f.delete(null);
            run([`${HOME_DIR}/.local/bin/kb-reindex`], { timeoutS: 20, procs: this._claude.procs }, () => {
                if (!this._destroyed) this._loadKbState(true);
            });
        } catch (e) {
            logError('KB discard failed', e);
        }
    },

    _loadKbState(force = false) {
        let kb = this._claude.kb;
        if (kb.loading || (!force && kb.state && Date.now() - kb.at < 15000))
            return;
        kb.loading = true;
        let { vault, cache } = this._kbPaths();
        let safeJson = (s) => { try { return JSON.parse(s || '{}'); } catch (e) { return {}; } };

        let listDir = (dirPath) => new Promise((resolve) => {
            run(['ls', '-1', dirPath], { timeoutS: 10, procs: this._claude.procs }, (r) => {
                resolve(r.ok && r.out ? r.out.split('\n').filter(Boolean) : []);
            });
        });

        let checkQmd = () => new Promise((resolve) => {
            run(['sh', '-c', `curl -fsS -m 1 ${KB_QMD_URL}/health >/dev/null && systemctl --user show qmd-mcp.service -p MemoryCurrent --value`],
                { timeoutS: 5, procs: this._claude.procs }, (r) => {
                    if (!r.ok) { resolve({ ok: false, mem: 0 }); return; }
                    let n = parseInt(String(r.out || '').trim(), 10);
                    resolve({ ok: true, mem: Number.isFinite(n) ? n : 0 });
                });
        });

        let checkMaintain = () => new Promise((resolve) => {
            run([`${HOME_DIR}/.local/bin/kb-maintain`, 'insights'], { timeoutS: 15, procs: this._claude.procs }, (r) => {
                if (!r.ok) { resolve(null); return; }
                resolve(parseInsightsPayload(r.out));
            });
        });

        let canc = this._claude.cancellable;
        Promise.all([
            read(`${cache}/tasks.json`, canc),
            read(`${vault}/_index.md`, canc),
            listDir(`${vault}/inbox`),
            read(`${vault}/_dashboards/05-stale-notes.md`, canc),
            read(`${vault}/_dashboards/03-open-questions.md`, canc),
            read(`${cache}/provider-cooldown.json`, canc),
            read(`${vault}/.obsidian/plugins/obsidian-advanced-uri/manifest.json`, canc),
            checkQmd(),
            checkMaintain(),
        ]).then(([tasksRaw, indexMd, inboxFiles, staleMd, openQMd, cooldownRaw, advManifest, qmd, vecStatus]) => {
            if (this._destroyed)
                return;
            kb.loading = false;
            kb.at = Date.now();
            kb.indexMd = indexMd || '';
            kb.vec = vecStatus || kb.vec;
            kb.insights = vecStatus || kb.insights;
            let qMatch = /·\s*(\d+)\s*aberta/i.exec(openQMd || '');
            let openQCount = qMatch ? parseInt(qMatch[1], 10) : null;
            let hasAdv = Boolean(advManifest);
            // Parse stale count cleanly from _dashboards/05-stale-notes.md
            let staleMatch = /·\s*(\d+)\s*encontrada/i.exec(staleMd || '');
            let fakeLint = staleMatch ? `desatualizadas (stale):** ${staleMatch[1]}` : '';
            kb.state = parseKbState({
                tasksObj: safeJson(tasksRaw),
                indexMd: kb.indexMd,
                inboxFiles,
                lintMd: fakeLint,
                openQuestionsCount: openQCount,
                cooldownObj: safeJson(cooldownRaw),
                qmdOk: qmd.ok,
                qmdMemBytes: qmd.mem,
                hasAdvancedUri: hasAdv,
            });
            if (this._activeTab === 'claude' && this._claudeView === 'kb') {
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            }
        }).catch(() => {
            kb.loading = false;
        });
    },

    _updateKbView(ui) {
        if (!ui || this._destroyed)
            return;
        let kb = this._claude.kb;
        let st = kb.state;
        const modeLabels = { search: 'Search ▾', ask: 'Ask ▾', guide: '+ Guide', note: '+ Note' };
        if (ui.modeBtn)
            ui.modeBtn.set_label(modeLabels[kb.mode] || 'Search ▾');
        if (ui.statBtns) {
            for (let [tid, b] of Object.entries(ui.statBtns)) {
                let on = tid === kb.sub;
                if (on)
                    b.add_style_class_name('nn-kb-stat-active');
                else
                    b.remove_style_class_name('nn-kb-stat-active');
            }
        }
        if (st) {
            let ins = kb.insights;
            let lintIssues = (ins?.lint?.broken || 0) + (ins?.lint?.stale || 0) + (ins?.lint?.orphans || 0) + (ins?.lint?.guides_issues || 0);
            let reposArr = ins?.repos || [];
            let analyzedCnt = reposArr.filter(r => r.has_analysis).length;
            let totalRepos = reposArr.length || ins?.counts?.repos || 0;
            for (let [k, lbl] of Object.entries(ui.kpis)) {
                if (k === 'stale') {
                    lbl.set_text(lintIssues > 0 ? String(lintIssues) : '✓');
                    lbl.set_style(`color: ${lintIssues > 0 ? SYS.orange : SYS.green};`);
                } else if (k === 'repos') {
                    lbl.set_text(totalRepos > 0 ? `${analyzedCnt}/${totalRepos}` : '0');
                    lbl.set_style(null);
                } else {
                    let cnt = st.counts[k] ?? 0;
                    lbl.set_text(String(cnt));
                    if (k === 'inbox' && cnt > 0)
                        lbl.set_style(`color: ${accentHex()};`);
                    else
                        lbl.set_style(null);
                }
            }
        }
        if (ui.clearBtn)
            ui.clearBtn.visible = kb.mode === 'ask' && kb.chat.length > 0;

        // Reconcile running vs finished job state symmetrically (prevents stuck Working… / Stop!)
        let job = kb.insights?.job || kb.vec?.embed || null;
        if (job && job.running === true) {
            if (!kb.maintBusy) {
                kb.maintBusy = true;
                kb.showEmbedLog = true;
                this._startKbEmbedPoll();
            }
        } else if (job && job.running === false && kb.maintBusy) {
            kb.maintBusy = false;
            this._stopKbEmbedPoll();
        }

        if (ui.stopJobBtn) {
            ui.stopJobBtn.visible = Boolean(kb.maintBusy);
            ui.stopJobBtn.set_label(kb.armedStopJob ? 'Confirm?' : 'Stop');
            if (kb.armedStopJob) {
                ui.stopJobBtn.remove_style_class_name('nn-btn-danger-ghost');
                ui.stopJobBtn.add_style_class_name('nn-btn-danger');
            } else {
                ui.stopJobBtn.remove_style_class_name('nn-btn-danger');
                ui.stopJobBtn.add_style_class_name('nn-btn-danger-ghost');
            }
        }
        if (ui.hideBtn)
            ui.hideBtn.visible = !kb.maintBusy;
        if (ui.toggleLinesBtn)
            ui.toggleLinesBtn.set_label(kb.jobExpanded ? 'Hide' : 'Lines');
        if (ui.embedLines) {
            let showLines = Boolean(kb.jobExpanded);
            ui.embedLines.visible = showLines;
            if (showLines)
                ui.embedLines.set_text(kb.embedLog || job?.last_line || 'Waiting for log output…');
        }
        if (ui.embedBox) {
            let showBox = Boolean(kb.maintBusy || kb.showEmbedLog);
            let wasVis = ui.embedBox.visible;
            ui.embedBox.visible = showBox;
            if (showBox) {
                let pct = Number.isFinite(job?.progress) ? ` (${Math.round(job.progress * 100)}%)` : '';
                let labelTarget = `${job?.kind || 'job'}${job?.target ? ` ${job.target}` : ''}`;
                let titleTxt;
                let titleColor = 'rgba(255,255,255,0.88)';
                if (kb.maintBusy) {
                    titleTxt = `● ${labelTarget} · ${job?.phase || 'running'}${pct}`;
                    titleColor = accentHex();
                } else if (job?.ok === false) {
                    titleTxt = `✕ ${labelTarget} · failed`;
                    titleColor = SYS.red;
                } else {
                    titleTxt = `✓ ${labelTarget} · ${job?.last_line || 'done'}`;
                    titleColor = SYS.green;
                }
                ui.embedTitle?.set_text(titleTxt.slice(0, 62));
                ui.embedTitle?.set_style(`color: ${titleColor};`);
            }
            if (showBox !== wasVis)
                this._resizeClaudeTab();
        }
        let sig = JSON.stringify([
            kb.sub, kb.mode, kb.query, kb.at, kb.asking, kb.searching, kb.searchRes,
            kb.chat, kb.vec, kb.insights, kb.processSteps, kb.repoFilter, kb.batchLimit,
            kb.armedDiscard, kb.armedProcessAll, kb.armedForceEmbed, kb.armedQmd,
            kb.maintBusy, taskSignature(st?.tasks), st?.inbox,
        ]);
        if (sig === ui.sig)
            return;
        ui.sig = sig;
        ui.list.destroy_all_children();

        if (!st) {
            ui.list.add_child(text('Loading dev-kb…', 'nook-card-meta'));
            return;
        }
        if (kb.sub === 'insights') {
            let ins = kb.insights || parseInsightsPayload({});
            let c = ins.counts;
            let l = ins.lint;
            let g = ins.git;
            let col = ins.collections;
            let mem = st.qmd.memMb ? ` ${st.qmd.memMb}M` : '';

            // Card 1: VAULT (compact, clickable issue chips, zero scroll)
            let vCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true, style: 'margin-bottom: 6px; spacing: 5px;' });
            let vHead = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px;' });
            vHead.add_child(text('VAULT', 'nook-card-eyebrow', { x_expand: true }));
            let gBtn = new St.Button({ style_class: 'nn-kb-stage', label: 'Graph', can_focus: true });
            gBtn.connect('clicked', () => this._openKbGraph());
            let dBtn = new St.Button({ style_class: 'nn-kb-stage', label: 'Daily', can_focus: true });
            dBtn.connect('clicked', () => this._openKbDaily());
            vHead.add_child(gBtn);
            vHead.add_child(dBtn);
            vCard.add_child(vHead);

            vCard.add_child(text(`${c.total || 0} notes · ${c.guides} guides · ${c.pitfalls} pitfalls · ${c.decisions} decisions · ${c.patterns} patterns`, 'nook-card-meta'));

            let issueRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px;' });
            let anyIssue = false;
            if (l.broken > 0) {
                anyIssue = true;
                let bb = new St.Button({ style_class: 'nn-kb-issue-chip', label: `Broken ${l.broken} ↗`, can_focus: true });
                bb.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, l.week ? `_reports/lint-${l.week}` : '_index')));
                issueRow.add_child(bb);
            }
            if (l.stale > 0) {
                anyIssue = true;
                let sb = new St.Button({ style_class: 'nn-kb-issue-chip', label: `Stale ${l.stale} ↗`, can_focus: true });
                sb.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, '_dashboards/05-stale-notes')));
                issueRow.add_child(sb);
            }
            if (l.orphans > 0) {
                anyIssue = true;
                issueRow.add_child(text(`Orphans ${l.orphans}`, 'nook-card-meta', { style: `color: ${SYS.orange};` }));
            }
            if (l.guides_issues > 0) {
                anyIssue = true;
                issueRow.add_child(text(`Guide issues ${l.guides_issues}`, 'nook-card-meta', { style: `color: ${SYS.orange};` }));
            }
            if (!anyIssue)
                issueRow.add_child(text('✓ Vault healthy · no broken or stale notes', 'nook-card-meta', { style: `color: ${SYS.green};` }));
            vCard.add_child(issueRow);

            let gRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
            gRow.add_child(text(`git ${g.branch || 'main'} · ${g.dirty} dirty · ${g.ahead} ahead`, 'nook-card-meta', { x_expand: true }));
            let pushB = new St.Button({
                style_class: (g.dirty > 0 || g.ahead > 0) ? 'nn-btn-primary' : 'nn-chip-subtle',
                label: 'Push KB', can_focus: true,
            });
            pushB.connect('clicked', () => this._pushKb());
            gRow.add_child(pushB);
            vCard.add_child(gRow);
            ui.list.add_child(vCard);

            // Card 2: ENGINE (QMD + providers + single canonical action row)
            let qCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true, style: 'spacing: 5px;' });
            let qHead = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px;' });
            qHead.add_child(text('ENGINE', 'nook-card-eyebrow', { x_expand: true }));
            let guBtn = new St.Button({ style_class: 'nn-kb-stage', label: 'Guides', can_focus: true });
            guBtn.connect('clicked', () => this._openKbGuides());
            qHead.add_child(guBtn);
            qCard.add_child(qHead);

            let qmdDot = st.qmd.ok ? '●' : '○';
            let vecTxt = `${qmdDot} QMD${mem} · ${ins.vectors} vec${ins.pending > 0 ? ` (${ins.pending} pend)` : ' ✓'} · kb ${col.kb} · skills ${col.skills} · docs ${col.repo_docs}`;
            qCard.add_child(text(vecTxt, 'nook-card-meta', { style: `color: ${st.qmd.ok ? 'rgba(255,255,255,0.78)' : SYS.red};` }));

            let pRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
            pRow.add_child(text(formatProviderStatus(ins.providers), 'nook-card-meta', { x_expand: true }));
            if (!ins.providers.claude.ready || !ins.providers.agy.ready) {
                let cdB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Reset CD', can_focus: true });
                cdB.connect('clicked', () => this._resetKbCooldown());
                pRow.add_child(cdB);
            }
            let rqB = new St.Button({
                style_class: kb.armedQmd ? 'nn-btn-danger' : 'nn-btn-danger-ghost',
                label: kb.armedQmd ? 'Confirm?' : 'Restart QMD',
                can_focus: true,
            });
            rqB.connect('clicked', () => this._armRestartKbQmd());
            pRow.add_child(rqB);
            qCard.add_child(pRow);

            let actRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 5px; margin-top: 2px;' });
            for (let [lbl, fn, cls] of [
                ['Lint', () => this._runKbLint(), 'nn-chip-subtle'],
                [kb.maintBusy ? 'Working…' : 'Embed', () => this._embedKb('all', false), 'nn-chip-subtle'],
                ['Reindex', () => this._reindexKb(), 'nn-chip-subtle'],
                ['Weekly', () => this._consolidateKb(), 'nn-chip-subtle'],
                [kb.armedForceEmbed ? 'Confirm -f?' : 'Force', () => this._embedKb('all', true), kb.armedForceEmbed ? 'nn-btn-danger' : 'nn-btn-danger-ghost'],
            ]) {
                let b = new St.Button({ style_class: cls, label: lbl, x_expand: true, can_focus: true });
                b.connect('clicked', fn);
                actRow.add_child(b);
            }
            qCard.add_child(actRow);
            ui.list.add_child(qCard);
        } else if (kb.sub === 'repos') {
            let ins = kb.insights || parseInsightsPayload({});
            let allRepos = ins.repos || [];
            let analyzedCnt = allRepos.filter(r => r.has_analysis).length;
            let unanalyzedCnt = allRepos.length - analyzedCnt;

            let pCard = new St.BoxLayout({ style_class: 'nn-cc-card nn-cc-list', ...VERTICAL, x_expand: true, style: 'margin-bottom: 6px; spacing: 5px;' });
            // Row 1: progress + filter chips
            let fRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 4px;' });
            fRow.add_child(text(`${analyzedCnt}/${allRepos.length} analyzed`, 'nook-card-meta', { x_expand: true }));
            for (let [fk, fl] of [
                ['unanalyzed', `Unanalyzed (${unanalyzedCnt})`],
                ['all', `All (${allRepos.length})`],
                ['analyzed', `Analyzed (${analyzedCnt})`],
            ]) {
                let on = kb.repoFilter === fk;
                let fb = new St.Button({
                    style_class: on ? 'nn-kb-stage nn-kb-stage-active' : 'nn-kb-stage',
                    label: fl, can_focus: true,
                });
                fb.connect('clicked', () => {
                    kb.repoFilter = fk;
                    if (ui.scroll?.vadjustment) ui.scroll.vadjustment.value = 0;
                    this._updateKbView(this._claudeUi?.kb);
                });
                fRow.add_child(fb);
            }
            pCard.add_child(fRow);

            // Row 2: distinct compact stage toggles
            let sRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 3px;' });
            for (let [sk, sl] of [['openwiki', 'OpenWiki'], ['sync', 'Sync'], ['analyze', 'Analyze'], ['extract', 'Extract'], ['guide', 'Guide'], ['embed', 'Embed'], ['lint', 'Lint']]) {
                let on = Boolean(kb.processSteps[sk]);
                let b = new St.Button({
                    style_class: on ? 'nn-kb-stage nn-kb-stage-active' : 'nn-kb-stage',
                    label: sl, x_expand: true, can_focus: true, style: 'padding: 0 5px;',
                });
                b.connect('clicked', () => {
                    kb.processSteps[sk] = !kb.processSteps[sk];
                    kb.armedProcessAll = false;
                    this._updateKbView(this._claudeUi?.kb);
                });
                sRow.add_child(b);
            }
            pCard.add_child(sRow);

            // Row 3: batch selector (5 / 15 / All) + honest compact CTA
            let actRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
            let batchLabel = kb.batchLimit === 0 ? 'Batch: All ▾' : `Batch: ${kb.batchLimit} ▾`;
            let batchBtn = new St.Button({
                style_class: 'nn-chip-subtle', label: batchLabel, can_focus: true,
                accessible_name: 'Cycle LLM batch limit: 5, 15, or All repos',
            });
            batchBtn.connect('clicked', () => {
                let order = [5, 15, 0];
                kb.batchLimit = order[(order.indexOf(kb.batchLimit) + 1) % order.length];
                kb.armedProcessAll = false;
                this._updateKbView(this._claudeUi?.kb);
            });
            let ctaLabel = kb.armedProcessAll
                ? 'Confirm?'
                : formatProcessButtonLabel(kb.processSteps, kb.batchLimit, unanalyzedCnt, allRepos.length);
            let procAllBtn = new St.Button({
                style_class: kb.armedProcessAll ? 'nn-btn-danger' : 'nn-btn-primary',
                label: ctaLabel, can_focus: true,
            });
            procAllBtn.connect('clicked', () => this._processKbRepo('all'));
            let syncAllBtn = new St.Button({ style_class: 'nn-chip-subtle', label: `Sync ${allRepos.length || 'All'}`, can_focus: true });
            syncAllBtn.connect('clicked', () => this._processKbRepo('all', ['sync', 'embed', 'lint']));
            actRow.add_child(batchBtn);
            actRow.add_child(new St.Widget({ x_expand: true }));
            actRow.add_child(syncAllBtn);
            actRow.add_child(procAllBtn);
            pCard.add_child(actRow);
            ui.list.add_child(pCard);

            let repos = filterAndSortRepos(allRepos, kb.repoFilter, kb.query);
            if (!repos.length) {
                ui.list.add_child(text('No matching repository hubs.', 'nook-card-meta'));
                return;
            }
            for (let r of repos) {
                let row = new St.BoxLayout({ style_class: 'nn-claude-row', x_expand: true, style: 'spacing: 6px; padding: 5px 8px;' });
                let dot = text(r.has_analysis ? '●' : '○', 'nook-card-meta', {
                    style: `color: ${r.has_analysis ? SYS.green : 'rgba(255,255,255,0.28)'};`,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                row.add_child(dot);
                let infoBtn = new St.Button({ x_expand: true, can_focus: true });
                let col = new St.BoxLayout({ ...VERTICAL, x_expand: true });
                col.add_child(text(r.name, 'nn-claude-name'));
                let meta = [r.domain || 'repo', `${r.docs_count || 0} docs`, r.has_openwiki ? 'openwiki' : null].filter(Boolean).join(' · ');
                col.add_child(text(meta, 'nook-card-meta'));
                infoBtn.set_child(col);
                infoBtn.connect('clicked', () => {
                    let sub = r.product ? `repos/${r.domain}/${r.product}/${r.name}` : `repos/${r.domain}/${r.name}`;
                    this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, sub));
                });
                let procB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Process', can_focus: true });
                procB.connect('clicked', () => this._processKbRepo(r.name));
                let syncB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Sync', can_focus: true });
                syncB.connect('clicked', () => this._syncKbRepo(r.name));
                row.add_child(infoBtn);
                row.add_child(procB);
                row.add_child(syncB);
                ui.list.add_child(row);
            }
        } else if (kb.sub === 'tasks') {
            let hdr = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-bottom: 6px;' });
            hdr.add_child(text('AGENT TASKS', 'nook-card-eyebrow', { x_expand: true }));
            let openActB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Open Active', can_focus: true });
            openActB.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, 'tasks/active')));
            let ym = new Date().toISOString().slice(0, 7);
            let openArchB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Archive', can_focus: true });
            openArchB.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, `tasks/archive/${ym}`)));
            hdr.add_child(openActB);
            hdr.add_child(openArchB);
            ui.list.add_child(hdr);

            if (!st.tasks.length) {
                ui.list.add_child(text('No agent tasks recorded yet.', 'nook-card-meta'));
                return;
            }
            const toneColor = (tone) => {
                if (tone === 'accent') return accentHex();
                if (tone === 'green') return SYS.green;
                if (tone === 'orange') return SYS.orange;
                if (tone === 'red') return SYS.red;
                return 'rgba(255,255,255,0.55)';
            };
            for (let rawT of st.tasks.slice(0, 12)) {
                let t = rawT.badge ? rawT : normalizeTask(rawT);
                let row = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
                    style: 'padding: 6px 8px; margin-bottom: 4px;' });
                let box = new St.BoxLayout({ ...VERTICAL, x_expand: true, style: 'spacing: 2px;' });
                let head = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px;' });
                let badgeLbl = text(`${t.badge.icon} ${t.badge.label}`, 'nn-claude-name', {
                    style: `color: ${toneColor(t.badge.tone)};`,
                });
                head.add_child(badgeLbl);
                head.add_child(text(`${t.repoLabel} (${t.agent})`, 'nn-claude-name', { x_expand: true }));
                let counters = `E:${t.editedCount} C:${t.commitCount}${t.errorCount ? ` !${t.errorCount}` : ''}`;
                head.add_child(text(counters, 'nook-card-meta'));
                box.add_child(head);
                if (t.title)
                    box.add_child(text(String(t.title).slice(0, 82), 'nook-card-meta'));
                if (t.status === 'active' && (t.currentStep || t.focus))
                    box.add_child(text(`→ ${String(t.currentStep || t.focus).slice(0, 72)}`, 'nook-card-meta',
                        { style: `color: ${accentHex()}; opacity: 0.85;` }));
                let extras = [];
                if (t.hasPlan) extras.push('Plan');
                if (t.artifactsCount > 0) extras.push(`${t.artifactsCount} art`);
                if (t.notesCount > 0) extras.push(`${t.notesCount} KB`);
                if (extras.length)
                    box.add_child(text(extras.join(' · '), 'nook-card-meta', { style: 'opacity: 0.72;' }));
                row.set_child(box);
                row.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, 'tasks/active')));
                ui.list.add_child(row);
            }
        } else if (kb.sub === 'inbox') {
            if (!st.inbox.length) {
                ui.list.add_child(text('Inbox is clean!', 'nook-card-meta'));
                return;
            }
            for (let fn of st.inbox.slice(0, 12)) {
                let row = new St.BoxLayout({ style_class: 'nn-claude-row', x_expand: true,
                    style: 'spacing: 6px;' });
                row.add_child(text(fn.replace(/\.md$/, ''), 'nn-claude-name', { x_expand: true }));
                let openB = new St.Button({ style_class: 'nn-chip-subtle', label: 'Open', can_focus: true });
                openB.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, `inbox/${fn}`)));
                let armed = kb.armedDiscard === fn;
                let delB = new St.Button({
                    style_class: armed ? 'nn-btn-danger' : 'nn-btn-danger-ghost',
                    label: armed ? 'Confirm?' : 'Discard',
                    can_focus: true,
                });
                delB.connect('clicked', () => this._discardKbDraft(fn));
                row.add_child(openB);
                row.add_child(delB);
                ui.list.add_child(row);
            }
        } else if (kb.sub === 'ask') {
            let hdr = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-bottom: 4px;' });
            hdr.add_child(text('ASK DEV-KB', 'nook-card-eyebrow', { x_expand: true }));
            let backB = new St.Button({ style_class: 'nn-kb-stage', label: '← Back', can_focus: true });
            backB.connect('clicked', () => {
                kb.sub = kb.prevSub || 'insights';
                kb.mode = 'search';
                if (ui.entry) ui.entry.set_hint_text('Search dev-kb / filter repos…');
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            });
            hdr.add_child(backB);
            ui.list.add_child(hdr);
            if (!kb.chat.length) {
                ui.list.add_child(text('Ask a question above or type "?? <question>" in Super+/.', 'nook-card-meta'));
                return;
            }
            for (let turn of [...kb.chat].reverse()) {
                let card = new St.BoxLayout({ style_class: 'nn-cc-card', ...VERTICAL, x_expand: true,
                    style: 'padding: 6px 8px; margin-bottom: 6px; spacing: 4px;' });
                let qHead = new St.BoxLayout({ x_expand: true });
                qHead.add_child(text(`Q: ${turn.q}`, 'nn-claude-name', { x_expand: true }));
                qHead.add_child(text(turn.provider === 'thinking' ? '…' : turn.provider, 'nook-card-meta'));
                card.add_child(qHead);
                let ans = new St.Label({
                    text: turn.provider === 'thinking' ? 'Searching vault & thinking…' : turn.answer,
                    style_class: 'nook-card-meta',
                });
                ans.clutter_text.line_wrap = true;
                ans.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                card.add_child(ans);
                if (turn.steps?.length) {
                    let stTxt = text(`Trace: ${turn.steps.slice(0, 3).join(' → ')}`, 'nook-card-meta');
                    stTxt.opacity = 180;
                    card.add_child(stTxt);
                }
                if (turn.sources?.length) {
                    let sRow = new St.BoxLayout({ x_expand: true, style: 'spacing: 4px; margin-top: 2px;' });
                    for (let src of turn.sources.slice(0, 3)) {
                        let b = new St.Button({ style_class: 'nn-dev-chip', label: src.title.slice(0, 22), can_focus: true,
                            accessible_name: `${src.collection}: ${src.title}${src.reason ? ` — ${src.reason}` : ''}` });
                        b.connect('clicked', () => this._openObsidianUri(src.uri));
                        sRow.add_child(b);
                    }
                    card.add_child(sRow);
                }
                ui.list.add_child(card);
            }
        } else {
            let trimmed = String(kb.query || '').trim();
            let sHdr = new St.BoxLayout({ x_expand: true, style: 'spacing: 6px; margin-bottom: 4px;' });
            sHdr.add_child(text('SEARCH RESULTS', 'nook-card-eyebrow', { x_expand: true }));
            let sBack = new St.Button({ style_class: 'nn-kb-stage', label: '← Back', can_focus: true });
            sBack.connect('clicked', () => {
                kb.query = '';
                if (ui.entry) ui.entry.set_text('');
                kb.sub = kb.prevSub || 'insights';
                this._updateKbView(this._claudeUi?.kb);
                this._resizeClaudeTab();
            });
            sHdr.add_child(sBack);
            ui.list.add_child(sHdr);
            if (kb.searching) {
                ui.list.add_child(text('Agentic search running (Claude / AGY + QMD)…', 'nook-card-meta'));
            } else if (kb.searchRes && kb.searchRes.q === trimmed) {
                let res = kb.searchRes;
                let card = new St.BoxLayout({ style_class: 'nn-cc-card', ...VERTICAL, x_expand: true,
                    style: 'padding: 6px 8px; margin-bottom: 6px; spacing: 4px;' });
                let head = new St.BoxLayout({ x_expand: true });
                head.add_child(text('Agentic summary', 'nn-claude-name', { x_expand: true }));
                head.add_child(text(res.provider || 'agentic', 'nook-card-meta'));
                card.add_child(head);
                let ans = new St.Label({ text: res.answer, style_class: 'nook-card-meta' });
                ans.clutter_text.line_wrap = true;
                ans.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
                card.add_child(ans);
                if (res.steps?.length) {
                    let stTxt = text(`Steps (${res.steps.length}): ${res.steps.slice(0, 3).join(' → ')}`, 'nook-card-meta');
                    stTxt.opacity = 180;
                    card.add_child(stTxt);
                }
                for (let src of (res.sources || []).slice(0, 5)) {
                    let sBtn = new St.Button({ style_class: 'nn-claude-row', x_expand: true, can_focus: true,
                        style: 'padding: 4px 6px; margin-top: 2px;' });
                    let sBox = new St.BoxLayout({ ...VERTICAL, x_expand: true });
                    let sHead = new St.BoxLayout({ x_expand: true });
                    sHead.add_child(text(src.title, 'nn-claude-name', { x_expand: true }));
                    sHead.add_child(text(src.collection || 'kb', 'nook-card-meta'));
                    sBox.add_child(sHead);
                    if (src.reason)
                        sBox.add_child(text(src.reason, 'nook-card-meta'));
                    sBtn.set_child(sBox);
                    sBtn.connect('clicked', () => this._openObsidianUri(src.uri));
                    card.add_child(sBtn);
                }
                ui.list.add_child(card);
            } else if (trimmed) {
                ui.list.add_child(text('Press Enter for agentic search across dev-kb, skills & repo-docs', 'nook-card-meta'));
            }
            let hits = searchKbIndex(kb.indexMd, kb.query, 10);
            if (!hits.length) {
                if (!kb.searching && !(kb.searchRes && kb.searchRes.q === trimmed))
                    ui.list.add_child(text('No matching index notes — press Enter for agentic search.', 'nook-card-meta'));
                return;
            }
            if (kb.searchRes && kb.searchRes.q === trimmed)
                ui.list.add_child(text('Index matches', 'nook-card-eyebrow'));
            for (let h of hits) {
                let row = new St.Button({ style_class: 'nn-cc-card', x_expand: true, can_focus: true,
                    style: 'padding: 6px 8px; margin-bottom: 4px;' });
                let box = new St.BoxLayout({ ...VERTICAL, x_expand: true });
                let head = new St.BoxLayout({ x_expand: true });
                head.add_child(text(h.title, 'nn-claude-name', { x_expand: true }));
                if (h.meta)
                    head.add_child(text(h.meta, 'nook-card-meta'));
                box.add_child(head);
                if (h.summary)
                    box.add_child(text(h.summary.slice(0, 72), 'nook-card-meta'));
                row.set_child(box);
                row.connect('clicked', () => this._openObsidianUri(obsidianOpenUri(KB_VAULT_NAME, h.stem)));
                ui.list.add_child(row);
            }
        }
    },
};

export function installClaude(proto) {
    for (let [name, fn] of Object.entries(ClaudeFeatures))
        proto[name] = fn;
}
